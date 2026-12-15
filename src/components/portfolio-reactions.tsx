"use client";
import { useEffect, useState } from "react";
import type { PortfolioReaction } from "@/lib/portfolio/types";

type Counts = Record<PortfolioReaction, number>;
type State = { counts: Counts; mine: PortfolioReaction[] };

const SESSION_CACHE_KEY = "ms_header_session_v1";
const SESSION_CHANGED_EVENT = "ms:session-changed";

function hasCachedUser(): boolean {
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { user?: unknown };
    return Boolean(parsed?.user);
  } catch {
    return false;
  }
}

// Coalesce signed-in reaction lookups from all mounted cards on a page into one batch request.
const pendingCallbacks = new Map<string, Set<(mine: PortfolioReaction[]) => void>>();
let flushScheduled = false;

function scheduleMyReactions(id: string, cb: (mine: PortfolioReaction[]) => void): () => void {
  let set = pendingCallbacks.get(id);
  if (!set) {
    set = new Set();
    pendingCallbacks.set(id, set);
  }
  set.add(cb);

  if (!flushScheduled) {
    flushScheduled = true;
    queueMicrotask(async () => {
      flushScheduled = false;
      const snapshot = new Map<string, Array<(mine: PortfolioReaction[]) => void>>();
      for (const [entryId, listeners] of pendingCallbacks.entries()) {
        if (listeners.size > 0) snapshot.set(entryId, [...listeners]);
      }
      pendingCallbacks.clear();
      const ids = [...snapshot.keys()];
      if (ids.length === 0) return;

      for (let i = 0; i < ids.length; i += 50) {
        const chunk = ids.slice(i, i + 50);
        try {
          const response = await fetch(`/api/portfolio/reactions?ids=${encodeURIComponent(chunk.join(","))}`, { cache: "no-store" });
          if (!response.ok) continue;
          const data = (await response.json()) as { mine?: Record<string, PortfolioReaction[]> };
          for (const entryId of chunk) {
            const mine = data.mine?.[entryId] ?? [];
            for (const listener of snapshot.get(entryId) ?? []) listener(mine);
          }
        } catch {
          /* Keep current state on transient network failure. */
        }
      }
    });
  }

  return () => {
    pendingCallbacks.get(id)?.delete(cb);
  };
}

export function PortfolioReactions({
  id,
  slug,
  compact = false,
  initialCounts,
}: {
  id: string;
  slug: string;
  compact?: boolean;
  initialCounts?: Counts;
}) {
  const [state, setState] = useState<State>({ counts: initialCounts ?? { like: 0, impressive: 0 }, mine: [] });
  const [ready, setReady] = useState(Boolean(initialCounts));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [login, setLogin] = useState(false);

  useEffect(() => {
    if (!initialCounts) return;
    setState(prev => ({ ...prev, counts: initialCounts }));
    setReady(true);
  }, [initialCounts]);

  useEffect(() => {
    if (!initialCounts) {
      const controller = new AbortController();
      async function refresh() {
        if (document.hidden) return;
        try {
          const response = await fetch(`/api/portfolio/${id}/reactions`, { cache: "no-store", signal: controller.signal });
          if (response.ok) {
            setState(await response.json());
            setReady(true);
          }
        } catch {
          /* Keep the last successful counts. */
        }
      }
      void refresh();
      return () => { controller.abort(); };
    }

    let active = true;
    let cancelBatch: (() => void) | undefined;

    const hydrateMine = (signedInHint?: boolean) => {
      if (!active || document.hidden) return;
      const signedIn = typeof signedInHint === "boolean" ? signedInHint : hasCachedUser();
      if (!signedIn) {
        setState(prev => (prev.mine.length > 0 ? { ...prev, mine: [] } : prev));
        return;
      }
      cancelBatch?.();
      cancelBatch = scheduleMyReactions(id, mine => {
        if (active) setState(prev => ({ ...prev, mine }));
      });
    };

    const onSessionChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ user?: unknown } | undefined>).detail;
      hydrateMine(detail ? Boolean(detail.user) : undefined);
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_CACHE_KEY) hydrateMine();
    };

    hydrateMine();
    window.addEventListener(SESSION_CHANGED_EVENT, onSessionChanged);
    window.addEventListener("storage", onStorage);
    return () => {
      active = false;
      cancelBatch?.();
      window.removeEventListener(SESSION_CHANGED_EVENT, onSessionChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, [id, initialCounts]);

  async function react(reaction: PortfolioReaction) {
    if (busy) return;
    setBusy(true);
    setError("");
    setLogin(false);
    try {
      const response = await fetch(`/api/portfolio/${id}/reactions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reaction, active: !state.mine.includes(reaction) }),
      });
      const result = await response.json();
      if (response.status === 401) {
        setLogin(true);
        return;
      }
      if (!response.ok) throw new Error(result.error || "Reaction could not be saved.");
      setState(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`portfolio-reactions${compact ? " compact" : ""}`}>
      <div>
        {([["like", "♡ Like"], ["impressive", "✦ Impressive"]] as const).map(([reaction, label]) => (
          <button
            key={reaction}
            type="button"
            disabled={busy || !ready}
            aria-pressed={state.mine.includes(reaction)}
            onClick={() => void react(reaction)}
          >
            {label} <span>{ready ? state.counts[reaction] : "—"}</span>
          </button>
        ))}
      </div>
      {login ? <p><a href={`/login?next=${encodeURIComponent(`/work/${slug}`)}`}>Sign in to react</a></p> : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}
