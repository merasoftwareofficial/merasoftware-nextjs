"use client";

import { useEffect, useState } from "react";
import { clearAccountCache } from "@/lib/account-cache";
import type { Role } from "@/lib/repo/types";

export type SessionUser = { displayName: string; username: string; role: Role; badge: string };
export type PortalEntry = { label: string; href: string };
export type SessionState = { user: SessionUser | null; portal: PortalEntry | null };

const SESSION_CACHE_KEY = "ms_header_session_v1";
const SESSION_CHANGED_EVENT = "ms:session-changed";
const SESSION_CACHE_TTL_MS = 5 * 60_000;
const SESSION_HINT_COOKIE = "ms_logged_in";

function hasSessionHintCookie(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie.split(";").some(part => part.trim().startsWith(`${SESSION_HINT_COOKIE}=1`));
}

type CachedSession = SessionState & { expiresAt?: number };

let inflightSession: Promise<SessionState | null> | null = null;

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
  try { localStorage.removeItem(SESSION_CACHE_KEY); } catch { /* ignore storage errors */ }
  window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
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
    window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: next }));
    return next;
  } catch {
    return null;
  }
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
      window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: next }));
      return next;
    })
    .catch(() => null)
    .finally(() => {
      inflightSession = null;
    });
  return inflightSession;
}

/**
 * Shared client session state for both desktop SessionMenu and mobile bottom navigation.
 * Deduplicates `/api/auth` calls across mounted consumers and stays synchronized via localStorage + custom events.
 */
export function useHeaderSession(
  initialUser: SessionUser | null = null,
  initialPortal: PortalEntry | null = null,
) {
  const [mounted, setMounted] = useState(Boolean(initialUser));
  const [session, setSession] = useState<SessionState>({ user: initialUser, portal: initialPortal });

  useEffect(() => {
    if (initialUser) return;
    let cancelled = false;

    const loadSession = (forceFresh: boolean) => {
      if (!forceFresh) {
        const cached = readCachedSession();
        if (cached) {
          setSession({ user: cached.user ?? null, portal: cached.portal ?? null });
          setMounted(true);
          const staleGuestFromExternal = !cached.user && cameFromExternalOrigin();
          const fresh = Boolean(cached.expiresAt && cached.expiresAt > Date.now());
          if (!staleGuestFromExternal && fresh) return;
        } else if (!hasSessionHintCookie() && !cameFromExternalOrigin()) {
          const guest: SessionState = { user: null, portal: null };
          writeCachedSession(guest);
          setSession(guest);
          setMounted(true);
          return;
        }
      }
      void fetchSharedSession().then(next => {
        if (cancelled) return;
        if (next) setSession(next);
        setMounted(true);
      });
    };

    const onSessionChanged = (event: Event) => {
      const detail = (event as CustomEvent<SessionState | undefined>).detail;
      if (detail) {
        setSession({ user: detail.user ?? null, portal: detail.portal ?? null });
        setMounted(true);
        return;
      }
      loadSession(true);
    };

    const onStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_CACHE_KEY) return;
      if (!event.newValue) {
        setSession({ user: null, portal: null });
        return;
      }
      const cached = readCachedSession();
      if (cached) setSession({ user: cached.user ?? null, portal: cached.portal ?? null });
    };

    window.addEventListener(SESSION_CHANGED_EVENT, onSessionChanged);
    window.addEventListener("storage", onStorage);
    loadSession(false);

    return () => {
      cancelled = true;
      window.removeEventListener(SESSION_CHANGED_EVENT, onSessionChanged);
      window.removeEventListener("storage", onStorage);
    };
  }, [initialUser]);

  return { mounted, session, setSession };
}

/** Signs out of both the shared portal cookie and the website header cache. */
export async function signOutHeaderSession(portalApiUrl: string): Promise<SessionState> {
  await fetch(`${portalApiUrl}/api/userLogout`, { credentials: "include" });
  if (typeof document !== "undefined") document.cookie = `${SESSION_HINT_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  clearAccountCache();
  notifySessionChanged();
  const signedOut: SessionState = { user: null, portal: null };
  writeCachedSession(signedOut);
  return signedOut;
}

/** Up to two uppercase initials for the YouTube-style circular account avatar. */
export function userInitials(displayName: string): string {
  const parts = displayName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "U";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
