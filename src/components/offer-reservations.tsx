"use client";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { InlineLoader, useNavigate } from "@/components/loading/navigation";
import {
  ACCOUNT_OFFERS_KEY,
  getAccountCache,
  invalidateAccountSection,
  loadAccountOffers,
  type AccountOffersPayload,
} from "@/lib/account-cache";
import { getClientCacheVersion, subscribeClientCache } from "@/lib/client-cache";
import type { ActivePackageProject, OfferReservation, PackageStartKind, PackageStartList, PackageStartRequest, ReservationList } from "@/lib/offer-reservations";
import { useServerTime } from "@/components/use-server-time";
import { type PhoneCountry, type PhoneValue } from "@/components/phone-field";
import type { Offer } from "@/lib/offers";
import type { PackageChoice } from "@/lib/sales-packages";
import { reservationHoldHours, reservationPhase, reserveCta } from "@/lib/offer-reservation-rules";

const INDIA: PhoneCountry[] = [{ code: "+91", label: "India", digits: 10 }];

const intentKey = "pending-offer-reservation";
const serverVersion = () => 0;
const deadline = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) + " IST";
const price = (value: number) => `₹${value.toLocaleString("en-IN")}`;
function remaining(expiresAt: string, now: number) {
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  return `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m ${seconds % 60}s remaining`;
}
function ReservationCard({ row, now }: { row: OfferReservation; now: number }) {
  const review = row.status === "under_review";
  // Start my project pauses the clock until the team acts: never expired while paused.
  const paused = row.status === "start_requested";
  // The deadline in force (an admin extension moves it); the original stays as history.
  const due = row.deadline ?? row.expiresAt;
  const expired = row.status !== "confirmed" && !review && !paused && Date.parse(due) <= now;
  return <article className={`offer-reservation${expired ? " is-expired" : ""}`}>
    <h2>{row.title}</h2>
    <p className="offer-reservation-status"><b>{expired ? "Expired" : row.status === "confirmed" ? "Price locked" : review ? "Payment under review" : paused ? "Start requested" : "Reserved"}</b> {price(row.reservedPrice)}</p>
    {row.status === "reserved" && !expired && (
      <p aria-live="off">
        {row.periodEndsAt && Date.parse(row.periodEndsAt) > now
          ? `Hold starts after offer ends (${deadline(row.periodEndsAt)}) · ${remaining(due, now)}`
          : remaining(due, now)}
      </p>
    )}
    {paused && <p>Paused – our team is setting up your project.</p>}
    {review && <p>Your payment was submitted before the deadline and is being verified. Your reserved price is held.</p>}
    <p className="offer-reservation-meta">Reserved: {deadline(row.reservedAt)}<br />Payment deadline: {paused ? "paused until your project is set up" : `${deadline(due)}${row.extendedUntil ? " (extended by our team)" : ""}`}</p>
    {!row.projectId && !expired && <p>Our team will help you create your project and complete payment.</p>}
    <details><summary>Reserved terms</summary><ul>{row.terms.map((term, index) => <li key={index}>{term}</li>)}</ul></details>
  </article>;
}
export function MyOffers({ serverNow, onAuthError }: { serverNow?: string; onAuthError?: () => void }) {
  useSyncExternalStore(subscribeClientCache, getClientCacheVersion, serverVersion);
  const cached = getAccountCache<AccountOffersPayload>(ACCOUNT_OFFERS_KEY);
  const rows = cached?.reservations ?? null;
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);

  const hasActiveReserved = Boolean(rows?.some(row => row.status === "reserved"));
  const liveNow = useServerTime(hasActiveReserved);
  const parsedServerNow = Date.parse(cached?.serverNow || serverNow || "");
  const now = liveNow ?? (Number.isFinite(parsedServerNow) ? parsedServerNow : 0);

  const refresh = useCallback(async (force = false) => {
    setRefreshing(true);
    setError("");
    try {
      await loadAccountOffers(force);
    } catch (err) {
      if (err instanceof Error && err.name === "AccountAuthError") {
        onAuthError?.();
        return;
      }
      setError(err instanceof Error ? err.message : "Could not load offers");
    } finally {
      setRefreshing(false);
    }
  }, [onAuthError]);

  useEffect(() => {
    if (getAccountCache<AccountOffersPayload>(ACCOUNT_OFFERS_KEY)) return;
    let active = true;
    void loadAccountOffers(false).then(
      () => { if (active) setError(""); },
      err => {
        if (!active) return;
        if (err instanceof Error && err.name === "AccountAuthError") onAuthError?.();
        else setError(err instanceof Error ? err.message : "Could not load offers");
      },
    );
    return () => { active = false; };
  }, [onAuthError]);

  return <div>
    <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "12px" }}>
      <button
        type="button"
        className="admin-action"
        disabled={refreshing}
        onClick={() => {
          invalidateAccountSection("offers");
          void refresh(true);
        }}
      >
        {refreshing ? "Refreshing…" : "Refresh"}
      </button>
    </div>
    {error && <p role="alert" className="admin-empty">{error} <button type="button" className="text-link" onClick={() => void refresh(true)}>Retry</button></p>}
    {!rows && !error && <p className="admin-empty" role="status"><InlineLoader />Loading your offers…</p>}
    {rows?.length === 0 && <div className="admin-empty"><b>You have no reserved offers yet.</b><br />When an offer opens reservations, use Reserve on the offer page and it will appear here.</div>}
    {rows?.map(row => <ReservationCard key={row.id} row={row} now={now} />)}</div>;
}
/** What the offer page passes to its card; the card renders the state (page-content.tsx). */
export type ReservationConfig = { slug: string; quoteKey: string; signedIn: boolean; serverNow: string; countries?: PhoneCountry[] };
export type ReservationControl = ReturnType<typeof useOfferReservation>;

/**
 * The customer's reservation for one offer: load, reserve, sign-in continuation, phone request and
 * retry. It renders nothing itself; the offer card shows `cta` as its one main button and asks for
 * confirmation in a dialog (lib/offer-reservation-rules.ts). `config` is undefined when public
 * reservations are off or in previews; the hook then does nothing.
 */
export function useOfferReservation(config: ReservationConfig | undefined, offer: Pick<Offer, "status" | "endsAt" | "targets" | "reserveWindowHours" | "reservationHoldHours">) {
  const enabled = !!config, slug = config?.slug ?? "", quoteKey = config?.quoteKey ?? "", signedIn = !!config?.signedIn, endsAt = offer.endsAt;
  const countries = config?.countries?.length ? config.countries : INDIA;
  const router = useNavigate();
  const [row, setRow] = useState<OfferReservation | null>(null);
  const [loaded, setLoaded] = useState(!signedIn);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  // Older accounts without a phone are asked once (HTTP 428); the number is sent with the reservation.
  const [needsPhone, setNeedsPhone] = useState(false);
  const [phone, setPhoneState] = useState<PhoneValue>({ countryCode: countries[0].code, phone: "" });
  const phoneRef = useRef<PhoneValue | null>(null);
  const attempted = useRef(false);
  const now = useServerTime() ?? Date.parse(config?.serverNow ?? offer.endsAt);
  const reserve = useCallback(async () => {
    setBusy(true); setError("");
    try {
      const contact = phoneRef.current ? { countryCode: phoneRef.current.countryCode, phone: phoneRef.current.phone.trim() } : {};
      const response = await fetch("/api/offer-reservations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ offerSlug: slug, quoteKey, ...contact }) });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409) sessionStorage.removeItem(intentKey);
        if (response.status === 428) setNeedsPhone(true);
        throw new Error(data.error || "Could not reserve this offer");
      }
      setRow(data.reservation); sessionStorage.removeItem(intentKey); invalidateAccountSection("offers");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not reserve this offer"); }
    finally { setBusy(false); }
  }, [slug, quoteKey]);
  // Start my project: the team is told and the clock pauses (backend helpers/reservationStart.js).
  const startProject = useCallback(async (id: string) => {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/offer-reservations/${encodeURIComponent(id)}/start`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not send your request");
      setRow(data.reservation); invalidateAccountSection("offers");
    } catch (err) { setError(err instanceof Error ? err.message : "Could not send your request"); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    if (!enabled || !signedIn) return;
    let active = true;
    async function load() {
      try {
        const response = await fetch("/api/offer-reservations", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not check your reservation");
        if (!active) return;
        const found = (data as ReservationList).reservations.find(item => item.offerSlug === slug);
        setRow(found || null); setLoaded(true);
        let intent;
        try { intent = JSON.parse(sessionStorage.getItem(intentKey) || "null"); } catch { sessionStorage.removeItem(intentKey); }
        const renewable = found?.status === 'expired' && !found.projectId && found.periodEndsAt && Date.parse(found.periodEndsAt) < Date.parse(endsAt);
        if (found && !renewable) { if (intent?.slug === slug) sessionStorage.removeItem(intentKey); return; }
        if (intent?.slug !== slug || attempted.current) return;
        attempted.current = true;
        if (intent.quoteKey !== quoteKey || !Number.isFinite(intent.createdAt) || Date.now() - intent.createdAt > 15 * 60000 || Date.now() < intent.createdAt) {
          sessionStorage.removeItem(intentKey); setError("Please review the current offer and reserve again."); return;
        }
        await reserve();
      } catch (err) { if (active) setError(err instanceof Error ? err.message : "Could not check your reservation"); }
    }
    void load();
    return () => { active = false; };
  }, [enabled, signedIn, slug, quoteKey, endsAt, reserve, retry]);
  const phase = enabled ? reservationPhase(offer, row, loaded, now) : "none";
  return {
    phase, row, now, error, busy, loaded, signedIn, needsPhone, phone, countries,
    cta: reserveCta(phase, row, now, reservationHoldHours(offer)),
    setPhone(value: PhoneValue) { setPhoneState(value); phoneRef.current = value; },
    /** The dialog's confirm: reserve now, or keep the intent and sign in first (it reserves on return). */
    confirm() {
      if (signedIn) { void reserve(); return; }
      try { sessionStorage.setItem(intentKey, JSON.stringify({ slug, quoteKey, createdAt: Date.now() })); }
      catch { setError("Allow browser session storage to return to this reservation after signing in."); return; }
      router.push(`/login?next=${encodeURIComponent(`/offer/${slug}`)}`);
    },
    /** The dialog's confirm when the card shows Start my project. */
    start() { if (row) void startProject(row.id); },
    retry() { setError(""); setRetry(value => value + 1); },
  };
}

/** What a package page passes for Start my project without an offer; undefined while the feature is off.
 * The customize page (src/docs/package.md §3) adds the customer's choice and comes back to itself after sign-in. */
export type PackageStartConfig = { packageId: string; signedIn: boolean; countries?: PhoneCountry[]; choice?: PackageChoice; returnPath?: string };
const packageIntentKey = "pending-package-start";
/**
 * The two things a package asks of the team (backend helpers/packageStart.js): "Proceed to pay" on the customize page (kind buy:
 * the team is told, the customer goes on to pay) and "Arrange a callback" (kind callback: the team and the customer
 * are told). Loads the person's open request, sends one, continues after sign-in (the intent keeps the kind), asks
 * for a missing phone (HTTP 428). It renders nothing; the buttons and the callback dialog use it.
 */
export function usePackageStart(config: PackageStartConfig | undefined) {
  const enabled = !!config, packageId = config?.packageId ?? "", signedIn = !!config?.signedIn;
  // The newest choice, read when sending, so changing it never reloads the open request.
  const choiceRef = useRef(config?.choice);
  useEffect(() => { choiceRef.current = config?.choice; });
  const returnPath = config?.returnPath ?? `/package/${packageId}`;
  const countries = config?.countries?.length ? config.countries : INDIA;
  const router = useNavigate();
  const [request, setRequest] = useState<PackageStartRequest | null>(null);
  // This package's project the customer already bought and that still runs: the page asks before a second one.
  const [boughtProject, setBoughtProject] = useState<ActivePackageProject | null>(null);
  const [loaded, setLoaded] = useState(!signedIn);
  const [busyKind, setBusyKind] = useState<PackageStartKind | null>(null);
  const [error, setError] = useState("");
  // Which button's request failed, so only that button's own place shows the error (a buy's error never opens the callback dialog).
  const [errorKind, setErrorKind] = useState<PackageStartKind | null>(null);
  const [needsPhone, setNeedsPhone] = useState(false);
  const [phone, setPhoneState] = useState<PhoneValue>({ countryCode: countries[0].code, phone: "" });
  const phoneRef = useRef<PhoneValue | null>(null);
  const attempted = useRef(false);
  const send = useCallback(async (kind: PackageStartKind, confirmRepeat = false) => {
    setBusyKind(kind); setError(""); setErrorKind(null);
    try {
      const contact = phoneRef.current ? { countryCode: phoneRef.current.countryCode, phone: phoneRef.current.phone.trim() } : {};
      const response = await fetch("/api/package-starts", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageId, kind, ...(choiceRef.current ? { choice: choiceRef.current } : {}), ...contact, ...(confirmRepeat ? { confirmRepeat: true } : {}) }) });
      const data = await response.json();
      if (!response.ok) {
        // Bought already (in another tab, or the page was opened before): the page asks the customer, no error is shown.
        if (data.code === "package_already_bought" && data.details?.project) { setBoughtProject(data.details.project); sessionStorage.removeItem(packageIntentKey); return; }
        if (response.status === 428) setNeedsPhone(true);
        else sessionStorage.removeItem(packageIntentKey);
        throw new Error(data.error || "Could not send your request");
      }
      setRequest(data.request); sessionStorage.removeItem(packageIntentKey);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not send your request"); setErrorKind(kind); }
    finally { setBusyKind(null); }
  }, [packageId]);
  useEffect(() => {
    if (!enabled || !signedIn) return;
    let active = true;
    async function load() {
      try {
        const response = await fetch("/api/package-starts", { cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not check your request");
        if (!active) return;
        const open = (data as PackageStartList).requests.find(row => row.packageId === packageId && row.status === "requested");
        setRequest(open || null);
        setBoughtProject((data as PackageStartList).activeProjects?.find(row => row.packageId === packageId) ?? null);
        setLoaded(true);
        // Back from sign-in with a pending request: send it once (15 minutes at most). An intent without a kind is the
        // older "Start my project" dialog, which was a callback.
        let intent;
        try { intent = JSON.parse(sessionStorage.getItem(packageIntentKey) || "null"); } catch { sessionStorage.removeItem(packageIntentKey); }
        if (intent?.packageId !== packageId || attempted.current) return;
        attempted.current = true;
        const wanted: PackageStartKind = intent.kind === "buy" ? "buy" : "callback";
        // An open request is enough, except that a callback replaces an open buy.
        const covered = open && !(open.kind === "buy" && wanted === "callback");
        if (covered || !Number.isFinite(intent.createdAt) || Date.now() - intent.createdAt > 15 * 60000 || Date.now() < intent.createdAt) { sessionStorage.removeItem(packageIntentKey); return; }
        await send(wanted);
      } catch (err) { if (active) setError(err instanceof Error ? err.message : "Could not check your request"); }
    }
    void load();
    return () => { active = false; };
  }, [enabled, signedIn, packageId, send]);
  return {
    enabled, request, loaded, busy: busyKind !== null, busyKind, error, errorKind, signedIn, needsPhone, phone, countries, boughtProject,
    /** The page's own news: the project just bought (asked about next time), or none. */
    setBoughtProject,
    setPhone(value: PhoneValue) { setPhoneState(value); phoneRef.current = value; },
    /** A button's action: send now, or keep the intent and sign in first (it sends on return). `confirmRepeat`: the
     * customer said yes to a second purchase of a package they already bought. */
    confirm(kind: PackageStartKind, confirmRepeat = false) {
      if (signedIn) { void send(kind, confirmRepeat); return; }
      try { sessionStorage.setItem(packageIntentKey, JSON.stringify({ packageId, kind, createdAt: Date.now() })); }
      catch { setError("Allow browser session storage to return here after signing in."); return; }
      router.push(`/login?next=${encodeURIComponent(returnPath)}`);
    },
  };
}
