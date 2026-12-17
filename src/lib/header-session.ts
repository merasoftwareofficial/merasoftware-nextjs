"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { clearAccountCache } from "@/lib/account-cache";
import type { Role } from "@/lib/repo/types";

export type SessionUser = {
  displayName: string;
  username: string;
  role: Role;
  badge: string;
  isClient?: boolean;
};
export type PortalEntry = { label: string; href: string };
export type SessionState = { user: SessionUser | null; portal: PortalEntry | null };

const SESSION_CACHE_KEY = "ms_header_session_v1";
const SESSION_CHANGED_EVENT = "ms:session-changed";
const SESSION_CACHE_TTL_MS = 5 * 60_000;
const SESSION_HINT_COOKIE = "ms_logged_in";

type CachedSession = SessionState & { expiresAt?: number };
type HeaderStoreState = { mounted: boolean; session: SessionState };

const EMPTY_SESSION: SessionState = { user: null, portal: null };
const SERVER_SNAPSHOT: HeaderStoreState = { mounted: false, session: EMPTY_SESSION };

let inflightSession: Promise<SessionState | null> | null = null;
let clientSnapshot: HeaderStoreState | null = null;
const storeListeners = new Set<() => void>();
let listenersBound = false;

function hasSessionHintCookie(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie.split(";").some(part => part.trim().startsWith(`${SESSION_HINT_COOKIE}=1`));
}

function readCachedSession(): CachedSession | null {
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedSession;
    return { user: parsed.user ?? null, portal: parsed.portal ?? null, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

function updateClientSnapshot(next: HeaderStoreState) {
  clientSnapshot = next;
  for (const listener of storeListeners) listener();
}

export function writeCachedSession(next: SessionState) {
  try {
    localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify({ ...next, expiresAt: Date.now() + SESSION_CACHE_TTL_MS }));
  } catch {
    /* ignore storage errors */
  }
}

/** Clears cached header session and notifies mounted session listeners to re-check `/api/auth`. */
export function notifySessionChanged() {
  if (typeof window === "undefined") return;
  clientSnapshot = null;
  try { localStorage.removeItem(SESSION_CACHE_KEY); } catch { /* ignore storage errors */ }
  window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
}

function cameFromExternalOrigin(): boolean {
  if (typeof document === "undefined" || !document.referrer) return false;
  try {
    return new URL(document.referrer).origin !== window.location.origin;
  } catch {
    return false;
  }
}

function fetchSharedSession(): Promise<SessionState | null> {
  if (inflightSession) return inflightSession;
  inflightSession = fetch("/api/auth", { cache: "no-store" })
    .then(res => (res.ok ? res.json() : null))
    .then((data: SessionState | null) => {
      if (!data) return null;
      const next: SessionState = { user: data.user ?? null, portal: data.portal ?? null };
      writeCachedSession(next);
      updateClientSnapshot({ mounted: true, session: next });
      window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: next }));
      return next;
    })
    .catch(() => null)
    .finally(() => {
      inflightSession = null;
    });
  return inflightSession;
}

/** Fetches `/api/auth`, warms the header cache before redirect, and notifies mounted session listeners. */
export async function primeHeaderSession(timeoutMs = 4000): Promise<SessionState | null> {
  if (typeof window === "undefined") return null;
  try {
    const res = await fetch("/api/auth", { cache: "no-store", signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const data = (await res.json()) as SessionState | null;
    if (!data) return null;
    const next: SessionState = { user: data.user ?? null, portal: data.portal ?? null };
    writeCachedSession(next);
    updateClientSnapshot({ mounted: true, session: next });
    window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: next }));
    return next;
  } catch {
    return null;
  }
}

function getClientSnapshot(): HeaderStoreState {
  if (clientSnapshot) return clientSnapshot;
  const cached = readCachedSession();
  if (cached) {
    clientSnapshot = {
      mounted: true,
      session: { user: cached.user ?? null, portal: cached.portal ?? null },
    };
    return clientSnapshot;
  }
  if (!hasSessionHintCookie() && !cameFromExternalOrigin()) {
    writeCachedSession(EMPTY_SESSION);
    clientSnapshot = { mounted: true, session: EMPTY_SESSION };
    return clientSnapshot;
  }
  clientSnapshot = SERVER_SNAPSHOT;
  return clientSnapshot;
}

function getServerSnapshot(): HeaderStoreState {
  return SERVER_SNAPSHOT;
}

function bindGlobalListeners() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;

  window.addEventListener(SESSION_CHANGED_EVENT, event => {
    const detail = (event as CustomEvent<SessionState | undefined>).detail;
    if (detail) {
      updateClientSnapshot({ mounted: true, session: { user: detail.user ?? null, portal: detail.portal ?? null } });
      return;
    }
    void fetchSharedSession().then(next => {
      if (!next) updateClientSnapshot({ mounted: true, session: EMPTY_SESSION });
    });
  });

  window.addEventListener("storage", event => {
    if (event.key !== SESSION_CACHE_KEY) return;
    if (!event.newValue) {
      updateClientSnapshot({ mounted: true, session: EMPTY_SESSION });
      return;
    }
    const cached = readCachedSession();
    if (cached) {
      updateClientSnapshot({
        mounted: true,
        session: { user: cached.user ?? null, portal: cached.portal ?? null },
      });
    }
  });
}

function subscribeStore(listener: () => void): () => void {
  bindGlobalListeners();
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

/**
 * Shared client session state for desktop SessionMenu, mobile bottom navigation, and /account SPA.
 * Synchronously reads cached session on client navigation via useSyncExternalStore (zero frame-1 flash)
 * while matching SSR HTML on initial hydration.
 */
export function useHeaderSession(
  initialUser: SessionUser | null = null,
  initialPortal: PortalEntry | null = null,
) {
  const store = useSyncExternalStore(subscribeStore, getClientSnapshot, getServerSnapshot);

  useEffect(() => {
    if (initialUser) return;
    const cached = readCachedSession();
    if (cached) {
      const staleGuestFromExternal = !cached.user && cameFromExternalOrigin();
      const missingClientFlag = Boolean(cached.user && cached.user.isClient === undefined);
      const fresh = Boolean(cached.expiresAt && cached.expiresAt > Date.now());
      if (!staleGuestFromExternal && !missingClientFlag && fresh) return;
    } else if (!hasSessionHintCookie() && !cameFromExternalOrigin()) {
      return;
    }
    void fetchSharedSession().then(next => {
      if (!next && !clientSnapshot?.mounted) {
        updateClientSnapshot({ mounted: true, session: EMPTY_SESSION });
      }
    });
  }, [initialUser]);

  const setSession = useCallback((next: SessionState) => {
    writeCachedSession(next);
    updateClientSnapshot({ mounted: true, session: next });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: next }));
    }
  }, []);

  if (initialUser) {
    return {
      mounted: true,
      session: { user: initialUser, portal: initialPortal },
      setSession,
    };
  }

  return { mounted: store.mounted, session: store.session, setSession };
}

/** Signs out of both the shared portal cookie and the website header cache. */
export async function signOutHeaderSession(portalApiUrl: string): Promise<SessionState> {
  await fetch(`${portalApiUrl}/api/userLogout`, { credentials: "include" });
  if (typeof document !== "undefined") document.cookie = `${SESSION_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  clearAccountCache();
  const signedOut: SessionState = { user: null, portal: null };
  writeCachedSession(signedOut);
  updateClientSnapshot({ mounted: true, session: signedOut });
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: signedOut }));
  }
  return signedOut;
}

/** Up to two uppercase initials for the YouTube-style circular account avatar. */
export function userInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
