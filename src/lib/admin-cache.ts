"use client";

/**
 * SSOT client-side cache for Admin Control Panel resources.
 * Backed by src/lib/client-cache.ts so all in-memory caching follows one contract.
 */

import {
  clearClientCache,
  getClientCache,
  invalidateClientCacheDomain,
  invalidateClientCacheKey,
  isClientCacheValid,
  setClientCache,
  type ClientCacheEntry,
} from "@/lib/client-cache";

export type AdminCacheEntry<T = unknown> = ClientCacheEntry<T>;

export const getAdminCache = getClientCache;
export const isAdminCacheValid = isClientCacheValid;
export const setAdminCache = setClientCache;
export const invalidateAdminCacheKey = invalidateClientCacheKey;
export const invalidateAdminCacheDomain = invalidateClientCacheDomain;
export const clearAdminCache = clearClientCache;
