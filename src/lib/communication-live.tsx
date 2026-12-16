"use client";

import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from "react";
import { getAdminCache, invalidateAdminCacheDomain, invalidateAdminCacheKey, isAdminCacheValid } from "@/lib/admin-cache";

type FeedNotifyReason = "ready" | "resync" | "changed" | "visible";
type FeedListener = (reason: FeedNotifyReason) => void;

function createFeed(url: string | null) {
  const listeners = new Map<FeedListener, string[]>();
  const changedDomains = new Set<string>();
  let refreshAll = false;
  let lastReason: FeedNotifyReason = "changed";
  let source: EventSource | null = null, retry: ReturnType<typeof setTimeout> | null = null;
  let batch: ReturnType<typeof setTimeout> | null = null;
  const feed = { connected: false, subscribe };
  function disconnect() {
    source?.close(); source = null; feed.connected = false;
    if (retry) clearTimeout(retry); retry = null;
    if (batch) clearTimeout(batch); batch = null; changedDomains.clear(); refreshAll = false;
  }
  function notify(domains?: string[], reason: FeedNotifyReason = "changed") {
    lastReason = reason;
    if (domains) for (const domain of domains) changedDomains.add(domain);
    else refreshAll = true;
    if (batch) return;
    batch = setTimeout(() => {
      batch = null;
      const changed = [...changedDomains], all = refreshAll, currentReason = lastReason;
      changedDomains.clear(); refreshAll = false;
      for (const [listener, domains] of listeners) if (all || domains.some(domain => changed.includes(domain))) listener(currentReason);
    }, 200);
  }
  function connect() {
    if (!url || source || !listeners.size || document.hidden || typeof EventSource === "undefined") return;
    const current = new EventSource(url, { withCredentials: true }); source = current;
    current.onmessage = event => {
      if (source !== current) return;
      let message; try { message = JSON.parse(event.data); } catch { return; }
      if (message.type === "denied") { disconnect(); return; }
      if (message.type === "unavailable") { failed(); return; }
      if (message.type === "ready") { feed.connected = true; notify(undefined, "ready"); }
      else if (message.type === "resync") notify(undefined, "resync");
      else if (message.resources?.length) notify(message.resources.map((entry: { domain: string }) => entry.domain), "changed");
    };
    current.onerror = () => { if (source === current) failed(); };
  }
  function failed() { disconnect(); if (listeners.size) retry = setTimeout(() => { retry = null; connect(); }, 5000); }
  function visible() {
    if (document.hidden) disconnect();
    else {
      connect();
      // A panel may have mounted while hidden. Reconcile even for website-only
      // admins/no feed; event-only panels have no polling timer to rescue them.
      notify(undefined, "visible");
    }
  }
  function subscribe(listener: FeedListener, domains = ["communication"]) {
    listeners.set(listener, domains);
    if (listeners.size === 1) { document.addEventListener("visibilitychange", visible); window.addEventListener("online", visible); }
    connect();
    return () => {
      listeners.delete(listener);
      if (!listeners.size) { disconnect(); document.removeEventListener("visibilitychange", visible); window.removeEventListener("online", visible); }
    };
  }
  return feed;
}
const unavailable = createFeed(null);
const FeedContext = createContext(unavailable);
export function CommunicationLiveProvider({ url, children }: { url: string | null; children: ReactNode }) {
  const feed = useMemo(() => createFeed(url), [url]);
  return <FeedContext.Provider value={feed}>{children}</FeedContext.Provider>;
}

export type AdminCacheRefreshOptions<T = unknown> = {
  cacheKey: string;
  domain?: string;
  listenDomains?: string[];
  onCached?: (data: T) => void;
  onInvalidate?: () => void;
  forceSeq?: number;
};

// No response storage by default. Pass `cache` for SSOT zero-blink caching on
// non-live admin tabs; pass fallbackMs > 0 only when polling fallback is needed.
export function useCommunicationRefresh<T = unknown>(
  load: (signal: AbortSignal) => Promise<unknown>,
  active: boolean,
  fallbackMs = 0,
  identity = "",
  resources = "communication",
  cache?: AdminCacheRefreshOptions<T>,
) {
  const feed = useContext(FeedContext);
  const callback = useRef(load);
  const cacheRef = useRef(cache);
  const lastForceSeq = useRef(cache?.forceSeq ?? 0);
  useEffect(() => { callback.current = load; }, [load]);
  useEffect(() => { cacheRef.current = cache; }, [cache]);

  const cacheKey = cache?.cacheKey ?? "";
  const cacheDomain = cache?.domain ?? "";
  const listenKey = (cache?.listenDomains ?? (cacheDomain ? [cacheDomain] : [])).join(",");
  const forceSeq = cache?.forceSeq ?? 0;

  // Soft-invalidation listener while mounted (even when inactive): marks cache dirty on SSE
  // domain changes without firing background API requests.
  useEffect(() => {
    if (!cacheKey || !listenKey) return;
    const domains = listenKey.split(",").filter(Boolean);
    if (!domains.length) return;
    return feed.subscribe(reason => {
      if (reason !== "changed" && reason !== "resync") return;
      if (cacheDomain) invalidateAdminCacheDomain(cacheDomain);
      else invalidateAdminCacheKey(cacheKey);
    }, domains);
  }, [feed, cacheKey, cacheDomain, listenKey]);

  useEffect(() => {
    const currentCache = cacheRef.current;
    const forced = forceSeq !== lastForceSeq.current;
    lastForceSeq.current = forceSeq;
    if (!active) return;

    if (currentCache && !forced && isAdminCacheValid(currentCache.cacheKey)) {
      const entry = getAdminCache<T>(currentCache.cacheKey);
      if (entry) {
        currentCache.onCached?.(entry.data);
        return;
      }
    }
    if (currentCache) {
      if (forced) invalidateAdminCacheKey(currentCache.cacheKey);
      currentCache.onInvalidate?.();
    }

    const controller = new AbortController();
    let pending = false, again = false;
    const refresh = async () => {
      if (document.hidden || controller.signal.aborted) return;
      if (pending) { again = true; return; }
      pending = true;
      try {
        do { again = false; await callback.current(controller.signal); } while (again && !controller.signal.aborted);
      } catch { /* each caller owns its visible read error */ }
      finally { pending = false; }
    };
    const domains = resources ? resources.split(",").filter(Boolean) : [];
    const unsubscribe = domains.length ? feed.subscribe(() => { void refresh(); }, domains) : null;
    const onVisibleOnce = () => { if (!document.hidden) void refresh(); };
    if (!domains.length && document.hidden) document.addEventListener("visibilitychange", onVisibleOnce, { once: true });
    void refresh();
    const timer = fallbackMs ? setInterval(() => { if (!feed.connected) void refresh(); }, fallbackMs) : null;
    return () => {
      controller.abort();
      unsubscribe?.();
      document.removeEventListener("visibilitychange", onVisibleOnce);
      if (timer) clearInterval(timer);
    };
  }, [active, feed, fallbackMs, identity, resources, cacheKey, forceSeq]);
}
