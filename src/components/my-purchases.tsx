"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "@/components/link";
import { InlineLoader, onLeaveClick } from "@/components/loading/navigation";
import {
  ACCOUNT_OFFERS_KEY,
  ACCOUNT_PURCHASES_KEY,
  getAccountCache,
  invalidateAccountSection,
  loadAccountOffers,
  loadAccountPurchases,
  type AccountOffersPayload,
} from "@/lib/account-cache";
import { getClientCacheVersion, subscribeClientCache } from "@/lib/client-cache";
import { offersLine, purchasesLine, type Purchase } from "@/lib/my-purchases";
import styles from "./my-purchases.module.css";

const boughtOn = (value: string | null) => value
  ? new Date(value).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })
  : "";

const serverVersion = () => 0;

/**
 * My Account -> My purchases: every bought plan with its live status, each opening in the client portal.
 * Reads from user-scoped SSOT account-cache; valid cache renders immediately with zero API calls.
 */
export function MyPurchases({ newOrderId, onAuthError }: { newOrderId?: string; onAuthError?: () => void }) {
  useSyncExternalStore(subscribeClientCache, getClientCacheVersion, serverVersion);
  const cached = getAccountCache<Purchase[]>(ACCOUNT_PURCHASES_KEY);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const freshRef = useRef<HTMLElement>(null);
  const newOrderHandledRef = useRef<string | undefined>(undefined);

  const refresh = useCallback(async (force = false) => {
    setRefreshing(true);
    setError("");
    try {
      await loadAccountPurchases(force);
    } catch (err) {
      if (err instanceof Error && err.name === "AccountAuthError") {
        onAuthError?.();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not load your purchases");
    } finally {
      setRefreshing(false);
    }
  }, [onAuthError]);

  useEffect(() => {
    let active = true;
    const needsFreshForNew = Boolean(newOrderId && newOrderHandledRef.current !== newOrderId);
    if (needsFreshForNew) {
      newOrderHandledRef.current = newOrderId;
      invalidateAccountSection("purchases");
      void loadAccountPurchases(true).then(
        () => { if (active) setError(""); },
        err => {
          if (!active) return;
          if (err instanceof Error && err.name === "AccountAuthError") onAuthError?.();
          else setError(err instanceof Error ? err.message : "Could not load your purchases");
        },
      );
      return () => { active = false; };
    }
    if (!getAccountCache<Purchase[]>(ACCOUNT_PURCHASES_KEY)) {
      void loadAccountPurchases(false).then(
        () => { if (active) setError(""); },
        err => {
          if (!active) return;
          if (err instanceof Error && err.name === "AccountAuthError") onAuthError?.();
          else setError(err instanceof Error ? err.message : "Could not load your purchases");
        },
      );
    }
    return () => { active = false; };
  }, [newOrderId, onAuthError]);

  useEffect(() => {
    if (cached && newOrderId) freshRef.current?.scrollIntoView({ block: "center" });
  }, [cached, newOrderId]);

  return <div>
    <div className={styles.introRow}>
      <p className={styles.intro}>You use every plan and package in your client portal: send files, follow the work and see bills there.</p>
      <button
        type="button"
        className={styles.refreshBtn}
        disabled={refreshing}
        onClick={() => {
          invalidateAccountSection("purchases");
          void refresh(true);
        }}
      >
        {refreshing ? "Refreshing…" : "Refresh"}
      </button>
    </div>
    {error && <p role="alert" className="admin-empty">{error} <button type="button" className="text-link" onClick={() => void refresh(true)}>Retry</button></p>}
    {!cached && !error && <p className="admin-empty" role="status"><InlineLoader />Loading your purchases…</p>}
    {cached?.length === 0 && <div className="admin-empty"><b>You have not bought anything yet.</b><br /><Link className="text-link" href="/plans">See plans →</Link></div>}
    {cached?.map(row => <article key={row.id} ref={row.id === newOrderId ? freshRef : undefined} className={`${styles.card}${row.id === newOrderId ? ` ${styles.fresh}` : ""}`}>
      {row.id === newOrderId && <p className={styles.freshLabel}>✓ Your new {row.kind}</p>}
      <div className={styles.head}>
        <h2>{row.name}</h2>
        <span className={styles.status} data-tone={row.tone}>{row.status}</span>
      </div>
      <p className={styles.meta}>{row.kind === "package" ? "Package" : "Plan"}{row.boughtAt ? ` · bought ${boughtOn(row.boughtAt)}` : ""}</p>
      {row.code === "pending_approval" && <p>{row.kind === "package" ? "We are checking your payment. Your work starts once it is approved." : "We are checking your payment. You can send your data once it is approved."}</p>}
      {row.code === "rejected" && <p>Your payment was not approved. See the reason in your client portal.</p>}
      <a className={styles.open} href={row.href} onClick={onLeaveClick}>Open in portal →</a>
    </article>)}
  </div>;
}

/**
 * The live line on an Overview card: reads from user-scoped SSOT account-cache so cached
 * data renders immediately in 0ms without "Checking..." flashes, and invalidated data
 * shows an inline loader until fresh data arrives.
 */
export function AccountLiveLine({ kind }: { kind: "purchases" | "offers" }) {
  useSyncExternalStore(subscribeClientCache, getClientCacheVersion, serverVersion);
  const [failed, setFailed] = useState(false);

  const cachedPurchases = kind === "purchases" ? getAccountCache<Purchase[]>(ACCOUNT_PURCHASES_KEY) : null;
  const cachedOffers = kind === "offers" ? getAccountCache<AccountOffersPayload>(ACCOUNT_OFFERS_KEY) : null;

  const line = kind === "purchases"
    ? (cachedPurchases ? purchasesLine(cachedPurchases) : null)
    : (cachedOffers ? offersLine(cachedOffers.reservations, Date.parse(cachedOffers.serverNow) || 0) : null);

  useEffect(() => {
    if (line !== null) return;
    let active = true;
    const load = kind === "purchases" ? loadAccountPurchases(false) : loadAccountOffers(false);
    load.then(
      () => { if (active) setFailed(false); },
      () => { if (active) setFailed(true); },
    );
    return () => { active = false; };
  }, [kind, line]);

  if (failed && line === null) return null;
  return (
    <p className={styles.live} aria-live="polite">
      {line ?? <span className={styles.loading}><InlineLoader />Updating…</span>}
    </p>
  );
}
