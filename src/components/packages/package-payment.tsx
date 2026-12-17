"use client";

/**
 * The payment of a package's customize page (src/docs/package.md), shown inside the "Your package" card the way
 * the client portal's package page shows it (frontend pages/StartProjectPackage.js): the customer pays the first
 * payment of the choice they made and the project is created with it (backend helpers/packagePurchase.js). The
 * wallet pays first and settles at once; a UPI remainder is shown as a QR with the customer's reference, and
 * the team approves it. The price is the quote's; the backend works it out again and refuses a changed one.
 *
 * `usePackagePayment` holds the whole flow; `WalletSplit` (what the wallet and UPI will pay) and `UpiStep`
 * (the QR and the reference) are what the card shows.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { InlineLoader } from "@/components/loading/navigation";
import type { PackageChoice, PackageChoiceQuote } from "@/lib/sales-packages";
import type { ActivePackageProject } from "@/lib/offer-reservations";
import s from "@/components/plans/plans.module.css";

const money = (value: number) => `₹${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const cents = (value: number) => Math.round(value * 100);
export type PayInfo = { walletBalance: number; upiId: string; payeeName: string };
/** `plan`: a monthly package bought as a plan (backend helpers/packagePlanOrder.js). */
export type PurchaseResult = { orderId: string; approved: boolean; walletPaid?: number; upiPending?: number; reused?: boolean; plan?: boolean };

// One purchase key per choice, kept in this tab (as the portal keeps it, frontend helpers/planCheckout.js) until the
// purchase succeeds: a retry after a slow answer, a second click or a reload is the same purchase, never a second one.
const KEY_PREFIX = "package-purchase-key:";
export function storedKey(signature: string, prefix = KEY_PREFIX): string {
  try {
    const kept = sessionStorage.getItem(prefix + signature);
    if (kept) return kept;
    const made = crypto.randomUUID();
    sessionStorage.setItem(prefix + signature, made);
    return made;
  } catch { return crypto.randomUUID(); }
}
export function forgetKey(signature: string, prefix = KEY_PREFIX) { try { sessionStorage.removeItem(prefix + signature); } catch { /* nothing kept */ } }

export function packagePaymentSplit(dueNow: number, walletBalance: number) {
  const wallet = Math.min(cents(walletBalance), cents(dueNow));
  return { wallet: wallet / 100, upi: (cents(dueNow) - wallet) / 100 };
}

export async function readPayInfo(endpoint = "/api/package-purchase"): Promise<PayInfo> {
  const response = await fetch(endpoint, { cache: "no-store" });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Could not load your payment details");
  return data;
}

export function usePackagePayment({ packageId, packageName, choice, quote, signedIn, confirmRepeat, onPaid, onAlreadyBought }: {
  packageId: string; packageName: string; choice: PackageChoice; quote: PackageChoiceQuote | null; signedIn: boolean;
  /** The customer said yes to a second purchase of a package they already bought. */
  confirmRepeat: boolean;
  onPaid: (result: PurchaseResult) => void;
  /** The backend found this package's project still running: the page asks the customer (nothing was bought). */
  onAlreadyBought: (project: ActivePackageProject) => void;
}) {
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [loadedForSignedIn, setLoadedForSignedIn] = useState(false);
  const infoReady = !signedIn || loadedForSignedIn;
  const [step, setStep] = useState<"review" | "upi">("review");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // One key per choice (kept in this tab): a retry of the same payment never makes a second project; a changed
  // choice, or a second purchase the customer confirmed, is a new one.
  const signature = JSON.stringify({ packageId, choice, quoteKey: quote?.quoteKey, dueNow: quote?.dueNow, repeat: confirmRepeat });
  const key = useRef({ signature: "", value: "" });
  useEffect(() => { if (key.current.signature !== signature) key.current = { signature, value: storedKey(signature) }; }, [signature]);

  // The wallet balance and the UPI payee, shown before the customer pays.
  useEffect(() => {
    if (!signedIn) return;
    let active = true;
    readPayInfo()
      .then(value => { if (active) setInfo(value); })
      .catch(() => {})
      .finally(() => { if (active) setLoadedForSignedIn(true); });
    return () => { active = false; };
  }, [signedIn]);

  const split = useMemo(() => (info && quote ? packagePaymentSplit(quote.dueNow, info.walletBalance) : null), [info, quote]);
  const upiLink = info && split && split.upi > 0
    ? `upi://pay?pa=${info.upiId}&pn=${encodeURIComponent(info.payeeName)}&am=${split.upi}&cu=INR&tn=${encodeURIComponent(`${packageName} project`)}` : "";
  const referenceOk = /^\d{12,}$/.test(reference.trim());

  // The purchase: the quote's key and amount, never a price of this page's own.
  const buy = useCallback(async (upiReference: string) => {
    if (!quote) return;
    if (key.current.signature !== signature) key.current = { signature, value: storedKey(signature) };
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/package-purchase", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packageId, choice, quoteKey: quote.quoteKey, dueNow: quote.dueNow, creationKey: key.current.value,
          ...(upiReference ? { upiTransactionId: upiReference } : {}), ...(confirmRepeat ? { confirmRepeat: true } : {}) }) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (data.code === "package_already_bought" && data.details?.project) { setStep("review"); onAlreadyBought(data.details.project); return; }
        // No answer in time: the payment may still have gone through. Sending it again is safe (the same key).
        throw new Error(response.status === 503 ? "We could not confirm your payment yet. Press the button again in a moment; it will not charge you twice." : data.error || "The payment could not be completed");
      }
      forgetKey(signature);
      onPaid(data);
    } catch (err) { setError(err instanceof Error ? err.message : "The payment could not be completed"); }
    finally { setBusy(false); }
  }, [packageId, choice, quote, confirmRepeat, signature, onPaid, onAlreadyBought]);

  /** After the buy request is sent: read the wallet again, then pay from it at once or ask for the UPI remainder. */
  const begin = useCallback(async () => {
    if (!quote) return;
    setBusy(true); setError("");
    try {
      const fresh = await readPayInfo();
      setInfo(fresh);
      if (packagePaymentSplit(quote.dueNow, fresh.walletBalance).upi > 0) { setReference(""); setStep("upi"); setBusy(false); return; }
    } catch (err) { setError(err instanceof Error ? err.message : "Could not load your payment details"); setBusy(false); return; }
    setBusy(false);
    await buy("");
  }, [quote, buy]);

  const upiOpen = step === "upi" && Boolean(upiLink);
  return {
    info, infoReady, split, upiLink, step: upiOpen ? "upi" as const : "review" as const, busy, error, reference, referenceOk,
    setReference: (value: string) => setReference(value.replace(/\D/g, "")),
    begin, sendUpi: () => buy(reference.trim()), back: () => { setStep("review"); setError(""); },
  };
}

export type PaymentView = {
  info: PayInfo | null;
  split: { wallet: number; upi: number } | null;
  upiLink: string;
  busy: boolean;
  reference: string;
  referenceOk: boolean;
  setReference: (value: string) => void;
  sendUpi: () => void;
  back: () => void;
};

/** What the wallet and UPI will pay of this payment, before the customer pays. */
export function WalletSplit({ pay, itemNoun = "project" }: { pay: PaymentView; itemNoun?: "project" | "plan" }) {
  if (!pay.info || !pay.split) return null;
  return (
    <div className={s.gives}>
      <div className={s.row}><span>Paid from wallet</span><span>{money(pay.split.wallet)}</span></div>
      {pay.split.upi > 0 && <div className={s.row}><span>To pay by UPI</span><span>{money(pay.split.upi)}</span></div>}
      <span>Wallet balance: {money(pay.info.walletBalance)}. {pay.split.upi > 0 ? `The UPI part is checked by our team; your ${itemNoun} starts when it is approved.` : `Your wallet covers it, so your ${itemNoun} is created at once.`}</span>
    </div>
  );
}

/** The UPI remainder: the QR, the payee, the reference of the customer's payment and the button that sends it. */
export function UpiStep({ pay, itemNoun = "project" }: { pay: PaymentView; itemNoun?: "project" | "plan" }) {
  const [copied, setCopied] = useState<"upi" | "amount" | null>(null);
  if (!pay.info || !pay.split) return null;
  const { upiId, payeeName } = pay.info;
  const upiAmount = pay.split.upi;
  const copyValue = (kind: "upi" | "amount", text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(kind);
      setTimeout(() => setCopied(current => (current === kind ? null : current)), 2000);
    }).catch(() => {});
  };
  return (
    <>
      {pay.split.wallet > 0 && <p className={s.note}>{money(pay.split.wallet)} comes from your wallet when you send this payment.</p>}
      <div className={s.payUpi}>
        <QRCodeSVG value={pay.upiLink} size={168} marginSize={2} title={`UPI payment of ${money(upiAmount)}`} />
        <p className={s.note}>Scan with any UPI app, or copy the UPI ID and amount to pay <b>{upiId}</b> ({payeeName}), then enter the UPI reference (UTR).</p>
        <div className={s.pills}>
          <button type="button" className={s.pill} onClick={() => copyValue("upi", upiId)}>
            {copied === "upi" ? "UPI ID copied ✓" : "Copy UPI ID"}
          </button>
          <button type="button" className={s.pill} onClick={() => copyValue("amount", String(upiAmount))}>
            {copied === "amount" ? "Amount copied ✓" : "Copy Amount"}
          </button>
        </div>
        <label className={s.payLabel}>UPI reference (12 digits or more)
          <input inputMode="numeric" autoComplete="off" disabled={pay.busy} value={pay.reference} onChange={event => pay.setReference(event.target.value)} aria-invalid={pay.reference !== "" && !pay.referenceOk} />
        </label>
      </div>
      <button type="button" className={s.button} onClick={pay.sendUpi} disabled={pay.busy || !pay.referenceOk}>
        {pay.busy ? <><InlineLoader />Processing…</> : `I have paid ${money(pay.split.upi)}`}
      </button>
      <button type="button" className={s.payQuiet} onClick={pay.back} disabled={pay.busy}>Back</button>
      <p className={s.note}>Your {itemNoun} is created with this payment. A UPI payment is checked by our team before work starts.</p>
    </>
  );
}
