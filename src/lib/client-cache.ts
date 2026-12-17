"use client";

/**
 * SSOT in-memory client cache with zero-blink contract:
 * - Valid entries (`!dirty && (validUntil === null || Date.now() < validUntil)`) render
 *   immediately with 0 network requests.
 * - Dirty or expired entries are NEVER flashed before refetching; callers show a clean
 *   loader until fresh data arrives.
 * - Memory-only (`Map`): personal/business data is never written to Web Storage.
 */

export type ClientCacheEntry<T = unknown> = {
  data: T;
  loadedAt: number;
  validUntil: number | null;
  dirty: boolean;
  domain: string;
};

const store = new Map<string, ClientCacheEntry<unknown>>();
const listeners = new Set<() => void>();
let version = 0;

function emit() {
  version++;
  for (const listener of listeners) listener();
}

export function subscribeClientCache(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getClientCacheVersion(): number {
  return version;
}

export function getClientCache<T = unknown>(key: string): ClientCacheEntry<T> | null {
  return (store.get(key) as ClientCacheEntry<T> | undefined) ?? null;
}

export function isClientCacheValid(key: string, now = Date.now()): boolean {
  const entry = store.get(key);
  if (!entry || entry.dirty) return false;
  if (entry.validUntil !== null && now >= entry.validUntil) return false;
  return true;
}

export function setClientCache<T>(
  key: string,
  data: T,
  options?: { domain?: string; validUntil?: number | null },
): ClientCacheEntry<T> {
  const entry: ClientCacheEntry<T> = {
    data,
    loadedAt: Date.now(),
    validUntil: options?.validUntil ?? null,
    dirty: false,
    domain: options?.domain ?? "default",
  };
  store.set(key, entry);
  emit();
  return entry;
}

export function invalidateClientCacheKey(key: string): void {
  const entry = store.get(key);
  if (entry && !entry.dirty) {
    entry.dirty = true;
    emit();
  }
}

export function invalidateClientCacheDomain(...domains: string[]): void {
  if (!domains.length) return;
  const set = new Set(domains);
  let changed = false;
  for (const entry of store.values()) {
    if (set.has(entry.domain) && !entry.dirty) {
      entry.dirty = true;
      changed = true;
    }
  }
  if (changed) emit();
}

export function clearClientCacheByPrefix(prefix: string): void {
  let changed = false;
  for (const key of [...store.keys()]) {
    if (key.startsWith(prefix)) {
      store.delete(key);
      changed = true;
    }
  }
  if (changed) emit();
}

export function clearClientCache(): void {
  if (!store.size) return;
  store.clear();
  emit();
}
