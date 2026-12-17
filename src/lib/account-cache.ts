"use client";

/**
 * User-scoped SSOT client cache for /account SPA.
 * Built on src/lib/client-cache.ts: valid entries render in 0ms with 0 network calls,
 * dirty entries show a clean section loader without flashing stale data, and all entries
 * clear automatically on sign-out or user switch.
 */

import type { Purchase } from "@/lib/my-purchases";
import type { OfferReservation } from "@/lib/offer-reservations";
import type { BlogStatus, BlogType, Role } from "@/lib/repo/types";
import {
  clearClientCacheByPrefix,
  getClientCache,
  invalidateClientCacheKey,
  isClientCacheValid,
  setClientCache,
} from "@/lib/client-cache";

export const ACCOUNT_CACHE_PREFIX = "account:";
export const ACCOUNT_SESSION_KEY = "account:session";
export const ACCOUNT_PURCHASES_KEY = "account:purchases";
export const ACCOUNT_OFFERS_KEY = "account:offers";
export const ACCOUNT_POSTS_KEY = "account:posts";
export const ACCOUNT_SAVED_KEY = "account:saved";
export const ACCOUNT_NOTIFICATIONS_KEY = "account:notifications";

export type AccountSectionCacheName =
  | "overview"
  | "purchases"
  | "offers"
  | "posts"
  | "saved"
  | "notifications";

export type AccountUser = {
  _id: string;
  username: string;
  displayName: string;
  email: string;
  role: Role;
  bio?: string;
  createdAt?: string;
};

export type AccountSessionPayload = {
  user: AccountUser;
  isClient: boolean;
};

export type AccountOffersPayload = {
  reservations: OfferReservation[];
  serverNow: string;
};

export type AccountPostItem = {
  _id: string;
  slug: string;
  title: string;
  excerpt: string;
  type: BlogType;
  status: BlogStatus;
  updatedAt?: string;
  reviewNote?: string;
  authorId: string;
  canEdit: boolean;
  canDelete: boolean;
};

export type AccountSavedItem = {
  _id: string;
  slug: string;
  title: string;
  excerpt: string;
  category?: string;
};

export type AccountEmailState = "off" | "pending" | "active" | "unsubscribed" | "bounced";

export type AccountNotificationsPayload = {
  subscriber: {
    email: string | null;
    emailStatus: AccountEmailState;
    categories: string[];
    offers: boolean;
  } | null;
  topics: { _id: string; name: string }[];
  pushKey: string | null;
  mailOn: boolean;
  preview: boolean;
};

export type AccountOverviewResponse = AccountSessionPayload & {
  purchases?: Purchase[];
  purchasesError?: string;
  reservations?: OfferReservation[];
  serverNow?: string;
  offersError?: string;
};

export class AccountAuthError extends Error {
  constructor(message = "Sign in to continue.") {
    super(message);
    this.name = "AccountAuthError";
  }
}

const SESSION_CACHE_KEY = "ms_header_session_v1";
const SESSION_CHANGED_EVENT = "ms:session-changed";

let activeOwnerKey: string | null = null;
let listenersBound = false;
const inflight = new Map<string, Promise<unknown>>();

export function clearAccountCache(): void {
  inflight.clear();
  clearClientCacheByPrefix(ACCOUNT_CACHE_PREFIX);
}

export function ensureAccountCacheOwner(ownerKey: string | null): void {
  if (!ownerKey) {
    if (activeOwnerKey !== null) {
      activeOwnerKey = null;
      clearAccountCache();
    }
    return;
  }
  if (activeOwnerKey !== null && activeOwnerKey !== ownerKey) {
    clearAccountCache();
  }
  activeOwnerKey = ownerKey;
}

function bindSessionListeners() {
  if (listenersBound || typeof window === "undefined") return;
  listenersBound = true;
  window.addEventListener(SESSION_CHANGED_EVENT, event => {
    const detail = (event as CustomEvent<{ user?: { username?: string } | null } | undefined>).detail;
    const nextOwner = detail?.user?.username ?? null;
    if (!nextOwner) {
      activeOwnerKey = null;
      clearAccountCache();
      return;
    }
    ensureAccountCacheOwner(nextOwner);
  });
  window.addEventListener("storage", event => {
    if (event.key !== SESSION_CACHE_KEY) return;
    if (!event.newValue) {
      activeOwnerKey = null;
      clearAccountCache();
      return;
    }
    try {
      const parsed = JSON.parse(event.newValue) as { user?: { username?: string } | null };
      ensureAccountCacheOwner(parsed.user?.username ?? null);
    } catch {
      activeOwnerKey = null;
      clearAccountCache();
    }
  });
}

export function getAccountCache<T>(key: string): T | null {
  return isClientCacheValid(key) ? (getClientCache<T>(key)?.data ?? null) : null;
}

export function invalidateAccountSection(...sections: AccountSectionCacheName[]): void {
  for (const section of sections) {
    if (section === "overview") invalidateClientCacheKey(ACCOUNT_SESSION_KEY);
    else if (section === "purchases") invalidateClientCacheKey(ACCOUNT_PURCHASES_KEY);
    else if (section === "offers") invalidateClientCacheKey(ACCOUNT_OFFERS_KEY);
    else if (section === "posts") invalidateClientCacheKey(ACCOUNT_POSTS_KEY);
    else if (section === "saved") invalidateClientCacheKey(ACCOUNT_SAVED_KEY);
    else if (section === "notifications") invalidateClientCacheKey(ACCOUNT_NOTIFICATIONS_KEY);
  }
}

async function fetchJson<T>(url: string, fallbackError: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    clearAccountCache();
    throw new AccountAuthError(typeof data.error === "string" ? data.error : "Sign in to continue.");
  }
  if (!response.ok) {
    throw new Error(typeof data.error === "string" ? data.error : fallbackError);
  }
  return data as T;
}

function dedupe<T>(key: string, work: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const run = work().finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

export async function loadAccountOverview(options?: {
  includeLive?: boolean;
  force?: boolean;
}): Promise<AccountOverviewResponse> {
  bindSessionListeners();
  const includeLive = Boolean(options?.includeLive);
  const force = Boolean(options?.force);

  const sessionCached = !force ? getAccountCache<AccountSessionPayload>(ACCOUNT_SESSION_KEY) : null;
  if (sessionCached && !includeLive) {
    return sessionCached;
  }
  if (sessionCached && includeLive) {
    const purchasesReady = !sessionCached.isClient || isClientCacheValid(ACCOUNT_PURCHASES_KEY);
    const offersReady = isClientCacheValid(ACCOUNT_OFFERS_KEY);
    if (purchasesReady && offersReady) {
      const purchases = sessionCached.isClient ? getAccountCache<Purchase[]>(ACCOUNT_PURCHASES_KEY) ?? [] : [];
      const offers = getAccountCache<AccountOffersPayload>(ACCOUNT_OFFERS_KEY);
      return {
        ...sessionCached,
        purchases,
        reservations: offers?.reservations ?? [],
        serverNow: offers?.serverNow,
      };
    }
  }

  const inflightKey = includeLive ? "overview:live" : "overview:lite";
  return dedupe(inflightKey, async () => {
    const url = includeLive ? "/api/account/overview?include=live" : "/api/account/overview";
    const data = await fetchJson<AccountOverviewResponse>(url, "Could not load your account.");
    ensureAccountCacheOwner(data.user.username);
    setClientCache<AccountSessionPayload>(
      ACCOUNT_SESSION_KEY,
      { user: data.user, isClient: data.isClient },
      { domain: "account:session" },
    );
    if (includeLive) {
      if (data.isClient && Array.isArray(data.purchases) && !data.purchasesError) {
        setClientCache<Purchase[]>(ACCOUNT_PURCHASES_KEY, data.purchases, { domain: "account:purchases" });
      }
      if (Array.isArray(data.reservations) && data.serverNow && !data.offersError) {
        setClientCache<AccountOffersPayload>(
          ACCOUNT_OFFERS_KEY,
          { reservations: data.reservations, serverNow: data.serverNow },
          { domain: "account:offers" },
        );
      }
    }
    return data;
  });
}

export async function loadAccountPurchases(force = false): Promise<Purchase[]> {
  bindSessionListeners();
  if (!force) {
    const cached = getAccountCache<Purchase[]>(ACCOUNT_PURCHASES_KEY);
    if (cached) return cached;
  }
  return dedupe(ACCOUNT_PURCHASES_KEY, async () => {
    const data = await fetchJson<{ purchases?: Purchase[] }>("/api/my-purchases", "Could not load your purchases");
    const list = Array.isArray(data.purchases) ? data.purchases : [];
    setClientCache<Purchase[]>(ACCOUNT_PURCHASES_KEY, list, { domain: "account:purchases" });
    return list;
  });
}

export async function loadAccountOffers(force = false): Promise<AccountOffersPayload> {
  bindSessionListeners();
  if (!force) {
    const cached = getAccountCache<AccountOffersPayload>(ACCOUNT_OFFERS_KEY);
    if (cached) return cached;
  }
  return dedupe(ACCOUNT_OFFERS_KEY, async () => {
    const data = await fetchJson<{ reservations?: OfferReservation[]; serverNow?: string }>(
      "/api/offer-reservations",
      "Could not load offers",
    );
    const payload: AccountOffersPayload = {
      reservations: Array.isArray(data.reservations) ? data.reservations : [],
      serverNow: data.serverNow || new Date().toISOString(),
    };
    setClientCache<AccountOffersPayload>(ACCOUNT_OFFERS_KEY, payload, { domain: "account:offers" });
    return payload;
  });
}

export async function loadAccountPosts(force = false): Promise<AccountPostItem[]> {
  bindSessionListeners();
  if (!force) {
    const cached = getAccountCache<AccountPostItem[]>(ACCOUNT_POSTS_KEY);
    if (cached) return cached;
  }
  return dedupe(ACCOUNT_POSTS_KEY, async () => {
    const data = await fetchJson<{ posts?: AccountPostItem[] }>("/api/account/posts", "Could not load your posts");
    const list = Array.isArray(data.posts) ? data.posts : [];
    setClientCache<AccountPostItem[]>(ACCOUNT_POSTS_KEY, list, { domain: "account:posts" });
    return list;
  });
}

export async function loadAccountSaved(force = false): Promise<AccountSavedItem[]> {
  bindSessionListeners();
  if (!force) {
    const cached = getAccountCache<AccountSavedItem[]>(ACCOUNT_SAVED_KEY);
    if (cached) return cached;
  }
  return dedupe(ACCOUNT_SAVED_KEY, async () => {
    const data = await fetchJson<{ posts?: AccountSavedItem[] }>(
      "/api/saved-posts?view=card",
      "Could not load saved posts",
    );
    const list = Array.isArray(data.posts) ? data.posts : [];
    setClientCache<AccountSavedItem[]>(ACCOUNT_SAVED_KEY, list, { domain: "account:saved" });
    return list;
  });
}

export async function loadAccountNotifications(force = false): Promise<AccountNotificationsPayload> {
  bindSessionListeners();
  if (!force) {
    const cached = getAccountCache<AccountNotificationsPayload>(ACCOUNT_NOTIFICATIONS_KEY);
    if (cached) return cached;
  }
  return dedupe(ACCOUNT_NOTIFICATIONS_KEY, async () => {
    const data = await fetchJson<AccountNotificationsPayload>(
      "/api/account/notifications",
      "Could not load notification preferences",
    );
    setClientCache<AccountNotificationsPayload>(ACCOUNT_NOTIFICATIONS_KEY, data, {
      domain: "account:notifications",
    });
    return data;
  });
}
