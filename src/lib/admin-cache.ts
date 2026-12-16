"use client";

/**
 * SSOT client-side cache for Admin Control Panel resources.
 *
 * Zero-blink contract:
 * - Valid entries (`!dirty && (validUntil === null || Date.now() < validUntil)`) render
 *   immediately with 0 network requests.
 * - Dirty or expired entries are NEVER flashed before refetching; callers clear stale
 *   state via `onInvalidate` and show a clean loader until fresh data arrives.
 */

export type AdminCacheEntry<T = unknown> = {
  data: T;
  loadedAt: number;
  validUntil: number | null;
  dirty: boolean;
  domain: string;
};

const store = new Map<string, AdminCacheEntry<unknown>>();

export function getAdminCache<T = unknown>(key: string): AdminCacheEntry<T> | null {
  return (store.get(key) as AdminCacheEntry<T> | undefined) ?? null;
}

export function isAdminCacheValid(key: string, now = Date.now()): boolean {
  const entry = store.get(key);
  if (!entry || entry.dirty) return false;
  if (entry.validUntil !== null && now >= entry.validUntil) return false;
  return true;
}

export function setAdminCache<T>(
  key: string,
  data: T,
  options?: { domain?: string; validUntil?: number | null },
): AdminCacheEntry<T> {
  const entry: AdminCacheEntry<T> = {
    data,
    loadedAt: Date.now(),
    validUntil: options?.validUntil ?? null,
    dirty: false,
    domain: options?.domain ?? "default",
  };
  store.set(key, entry);
  return entry;
}

export function invalidateAdminCacheKey(key: string): void {
  const entry = store.get(key);
  if (entry) entry.dirty = true;
}

export function invalidateAdminCacheDomain(...domains: string[]): void {
  if (!domains.length) return;
  const set = new Set(domains);
  for (const entry of store.values()) {
    if (set.has(entry.domain)) entry.dirty = true;
  }
}

export function clearAdminCache(): void {
  store.clear();
}
