"use client";

/**
 * One plan's own page (/plans/<name>-<id>): the visitor customizes the plan and sees its price,
 * without signing in. Every price is the portal backend's quote through /api/plan-quote.
 * Buying happens right here under the backend SSOT (customerCreateServicePlanOrder.js →
 * servicePlanPurchase.js) via /api/plan-purchase:
 *   - signed-in user → Wallet + UPI split (same payment UI as PackageBuilder)
 *   - visitor        → "Sign in to proceed →" (/login?next=...) keeps the customized choice.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BuyerBlockReason } from "@/lib/auth";
import { useHeaderSession } from "@/lib/header-session";
import { PhoneField, type PhoneCountry, type PhoneValue } from "@/components/phone-field";
import { InlineLoader, onLeaveClick } from "@/components/loading/navigation";
import {
  forgetKey, packagePaymentSplit, readPayInfo, storedKey, UpiStep, WalletSplit,
  type PayInfo, type PurchaseResult,
} from "@/components/packages/package-payment";
import { projectHref, PurchasedDialog } from "@/components/packages/package-purchase-dialogs";
import {
  BUY_WORDS, canChooseRelease, choiceQuery, choiceSummary, CYCLE_MONTHS, fileChoices, filePresets, formatMoney, initialChoice, lengthChoices,
  PERIOD_WORDS, planPagePath, purchaseChoices, PURCHASE_LABELS, quoteRequest, slabRows, tenureLabel, updateChoices,
  type BillingCycle, type PlanChoice, type PlanQuote, type PublicPlan,
} from "@/lib/public-plans";
import s from "./plans.module.css";

export type PlanViewer = "visitor" | "member" | "client";
const PLAN_KEY_PREFIX = "plan-purchase-key:";

export function Step({ title, extra, children, large }: { title: string; extra?: ReactNode; children: ReactNode; large?: boolean }) {
  return (
    <div className={s.step}>
      <div className={s.stepHead}><h3 className={large ? s.stepTitleLarge : undefined}>{title}</h3>{extra}</div>
      {children}
    </div>
  );
}

function InfoBubble({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !ref.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", close); };
  }, [open]);
  return (
    <span ref={ref} className={s.info}>
      <button type="button" aria-label={label} aria-expanded={open} onClick={() => setOpen(value => !value)}>ⓘ</button>
      {open && <div role="dialog" aria-label={label} className={s.bubble}>{children}</div>}
    </span>
  );
}

export const Row = ({ label, value, good }: { label: string; value: string; good?: boolean }) => (
  <div className={good ? `${s.row} ${s.good}` : s.row}><span>{label}</span><span>{value}</span></div>
);

function QuoteBill({ plan, quote, loading, error }: { plan: PublicPlan; quote: PlanQuote | null; loading: boolean; error: string }) {
  if (error) return <p className={s.error}>{error}</p>;
  if (!quote) return <p className={s.muted}>Working out the price…</p>;
  const flexible = plan.pricingMode === "flexible";
  const oneTime = quote.purchase === "one_time";
  const months = Number(quote.cycleMonths) || 1;
  const period = oneTime ? "" : PERIOD_WORDS[quote.purchase as BillingCycle];
  return (
    <div className={s.bill} data-loading={loading || undefined} aria-live="polite">
      <div className={s.rows}>
        {flexible && quote.updatePrice != null && <Row label={`1 update · ${quote.files} files`} value={formatMoney(quote.updatePrice)} />}
        {flexible && <Row label={`× ${quote.updates} update${quote.updates === 1 ? "" : "s"}${oneTime ? "" : " per month"}`} value={formatMoney(oneTime ? quote.totalPrice : quote.perMonthPrice ?? 0)} />}
        {!oneTime && months > 1 && <Row label={`× ${months} months`} value={formatMoney(quote.subtotal)} />}
        {!oneTime && quote.discount > 0 && <Row good label={`${quote.discountPercent}% period discount`} value={`− ${formatMoney(quote.discount)}`} />}
      </div>
      {oneTime ? (
        <div className={s.total}><span>Pay once</span><strong>{formatMoney(quote.firstPayment)}</strong></div>
      ) : (
        <div className={s.total}>
          <span>{months === 1 ? "Per month" : "Works out to"}</span>
          <strong>{formatMoney(Math.round(Number(quote.cyclePrice) / months))}<small> / month</small></strong>
          <span className={s.totalNote}>{months === 1 ? "Billed monthly" : `Pay every ${period}`}</span>
          {months > 1 && <span className={`${s.totalNote} ${s.num}`}>{formatMoney(quote.firstPayment)}</span>}
        </div>
      )}
      <div className={s.gives}>
        {plan.capability === "upload_data" && quote.allowancePerCycle ? (
          <b>You get {quote.allowancePerCycle} update{quote.allowancePerCycle === 1 ? "" : "s"}{quote.files ? ` · ${quote.files} files each` : ""}{oneTime ? "" : ` every ${period}`}</b>
        ) : null}
        {!oneTime && (
          <span>{quote.totalCycles > 1
            ? `${quote.tenureMonths} months in total: ${quote.totalCycles} payments of ${formatMoney(quote.cyclePrice)} (${formatMoney(quote.totalPrice)}).`
            : `${quote.tenureMonths} month${quote.tenureMonths === 1 ? "" : "s"}, paid at the start.`}</span>
        )}
        {!oneTime && quote.releaseMode === "monthly" && <span>Updates open month by month.</span>}
        {oneTime && plan.capability === "upload_data" && quote.validityDays ? <span>Use your updates within {quote.validityDays} days.</span> : null}
      </div>
    </div>
  );
}

export function PlanBuilder({ plan, initial, initialQuote = null, viewer, portalUrl, buyerBlocked = null, countries }: {
  plan: PublicPlan; initial: PlanChoice; initialQuote?: { quote: PlanQuote; quoteKey: string } | null; viewer: PlanViewer; portalUrl: string; buyerBlocked?: BuyerBlockReason | null; countries: PhoneCountry[];
}) {
  const flexible = plan.pricingMode === "flexible";
  const { session } = useHeaderSession(viewer !== "visitor" ? { displayName: "", username: "", role: "member", badge: "" } : null);
  const [resolvedViewer, setResolvedViewer] = useState<PlanViewer>(viewer);
  const [resolvedBlocked, setResolvedBlocked] = useState<BuyerBlockReason | null>(buyerBlocked);
  const signedIn = resolvedViewer !== "visitor";
  const blocked = Boolean(resolvedBlocked);
  const purchases = useMemo(() => purchaseChoices(plan), [plan]);
  const files = useMemo(() => fileChoices(plan), [plan]);
  const updates = useMemo(() => updateChoices(plan), [plan]);
  const presets = useMemo(() => filePresets(plan), [plan]);
  const slabs = useMemo(() => slabRows(plan), [plan]);
  const [choice, setChoice] = useState<PlanChoice>(initial);
  useEffect(() => {
    if (!window.location.search) return;
    const search = Object.fromEntries(new URLSearchParams(window.location.search).entries());
    const fromUrl = initialChoice(plan, search);
    if (fromUrl) setChoice(fromUrl);
  }, [plan]);
  useEffect(() => {
    if (viewer !== "visitor") return;
    if (!session.user) {
      setResolvedViewer("visitor");
      setResolvedBlocked(null);
      return;
    }
    let active = true;
    fetch("/api/plans/viewer", { cache: "no-store" })
      .then(res => (res.ok ? res.json() : null))
      .then((data: { viewer?: PlanViewer; buyerBlocked?: BuyerBlockReason | null } | null) => {
        if (!active || !data) return;
        setResolvedViewer(data.viewer ?? "member");
        setResolvedBlocked(data.buyerBlocked ?? null);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [viewer, session.user]);
  const oneTime = choice.purchase === "one_time";
  const cycleMonths = oneTime ? null : CYCLE_MONTHS[choice.purchase as BillingCycle];
  const lengths = useMemo(() => lengthChoices(plan, cycleMonths), [plan, cycleMonths]);
  const releaseChoice = canChooseRelease(plan, cycleMonths);
  const set = (part: Partial<PlanChoice>) => setChoice(current => ({ ...current, ...part }));

  const initialRequest = useMemo(() => JSON.stringify(quoteRequest(plan, initial)), [plan, initial]);
  const request = useMemo(() => JSON.stringify(quoteRequest(plan, choice)), [plan, choice]);
  const [answer, setAnswer] = useState<{ request: string; error: string; quote: PlanQuote | null; quoteKey: string }>(() =>
    initialQuote
      ? { request: initialRequest, error: "", quote: initialQuote.quote, quoteKey: initialQuote.quoteKey }
      : { request: "", error: "", quote: null, quoteKey: "" },
  );
  const ticket = useRef(0);
  useEffect(() => {
    if (request === initialRequest && initialQuote) return;
    const mine = ++ticket.current;
    const timer = setTimeout(async () => {
      try {
        const response = await fetch("/api/plan-quote", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: request });
        const result = await response.json().catch(() => ({}));
        if (ticket.current !== mine) return;
        if (!response.ok || !result.quote) throw new Error(result.error || "The price could not be worked out right now.");
        setAnswer({ request, error: "", quote: result.quote, quoteKey: String(result.quoteKey || "") });
      } catch (error) {
        if (ticket.current !== mine) return;
        setAnswer({ request, error: error instanceof Error ? error.message : "The price could not be worked out right now.", quote: null, quoteKey: "" });
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [request, initialRequest, initialQuote]);
  const loading = answer.request !== request;
  const error = loading ? "" : answer.error;
  const quote = answer.quote;
  const quoteKey = answer.quoteKey;
  const ready = Boolean(quote) && !loading && !error;

  const choosePurchase = (value: PlanChoice["purchase"]) => set({ purchase: value, tenureMonths: purchases.find(option => option.value === value)?.months ?? null });

  const summary = choiceSummary(plan, choice);
  const query = choiceQuery(plan, choice);
  const price = quote && !loading ? `${formatMoney(quote.firstPayment)} ${oneTime ? "one-time" : `/ ${PERIOD_WORDS[choice.purchase as BillingCycle]}`}` : "…";
  const loginHref = `/login?next=${encodeURIComponent(`${planPagePath(plan)}${query ? `?${query}` : ""}`)}`;

  // On-site SSOT payment state (same Wallet + UPI split pattern as PackageBuilder).
  const [info, setInfo] = useState<PayInfo | null>(null);
  const [infoReady, setInfoReady] = useState(false);
  const [step, setStep] = useState<"review" | "upi">("review");
  const [reference, setReference] = useState("");
  const [busy, setBusy] = useState(false);
  const [payError, setPayError] = useState("");
  const [needsPhone, setNeedsPhone] = useState(false);
  const [phone, setPhone] = useState<PhoneValue>({ countryCode: countries[0]?.code ?? "+91", phone: "" });
  const [purchased, setPurchased] = useState<PurchaseResult | null>(null);
  const [purchasedOpen, setPurchasedOpen] = useState(false);
  const sideRef = useRef<HTMLElement>(null);

  const signature = JSON.stringify({ planId: plan._id, request, quoteKey });
  const key = useRef({ signature: "", value: "" });
  useEffect(() => {
    if (key.current.signature !== signature) key.current = { signature, value: storedKey(signature, PLAN_KEY_PREFIX) };
  }, [signature]);

  useEffect(() => {
    if (!signedIn || blocked) { setInfoReady(true); return; }
    let active = true;
    setInfoReady(false);
    readPayInfo("/api/plan-purchase")
      .then(value => { if (active) setInfo(value); })
      .catch(() => {})
      .finally(() => { if (active) setInfoReady(true); });
    return () => { active = false; };
  }, [signedIn, blocked]);

  const split = useMemo(() => (info && quote ? packagePaymentSplit(quote.firstPayment, info.walletBalance) : null), [info, quote]);
  const upiLink = info && split && split.upi > 0
    ? `upi://pay?pa=${info.upiId}&pn=${encodeURIComponent(info.payeeName)}&am=${split.upi}&cu=INR&tn=${encodeURIComponent(`${plan.serviceName} plan`)}`
    : "";
  const referenceOk = /^\d{12,}$/.test(reference.trim());
  const upiStep = !purchased && step === "upi" && Boolean(upiLink);

  useEffect(() => {
    if (upiStep && window.matchMedia("(max-width: 900px)").matches) sideRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [upiStep]);

  const buy = useCallback(async (upiReference: string) => {
    if (!quote) return;
    if (key.current.signature !== signature) key.current = { signature, value: storedKey(signature, PLAN_KEY_PREFIX) };
    setBusy(true);
    setPayError("");
    try {
      const payload = {
        ...JSON.parse(request),
        quoteKey,
        purchaseKey: key.current.value,
        ...(upiReference ? { upiTransactionId: upiReference } : {}),
        ...(needsPhone && phone.phone.trim() ? { countryCode: phone.countryCode, phone: phone.phone.trim() } : {}),
      };
      const response = await fetch("/api/plan-purchase", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 428) {
        setStep("review");
        setNeedsPhone(true);
        setPayError(data.error || "Add your mobile number to buy this plan.");
        return;
      }
      if (!response.ok) {
        throw new Error(response.status === 503 ? "We could not confirm your payment yet. Press the button again in a moment; it will not charge you twice." : data.error || "The payment could not be completed");
      }
      forgetKey(signature, PLAN_KEY_PREFIX);
      setPurchased(data);
      setPurchasedOpen(true);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "The payment could not be completed");
    } finally {
      setBusy(false);
    }
  }, [quote, signature, request, quoteKey, needsPhone, phone]);

  const begin = useCallback(async () => {
    if (!quote) return;
    if (blocked) {
      setPayError(
        resolvedBlocked === "admin_or_staff"
          ? "You are signed in as Admin/Staff. Please sign in or sign up with a normal customer or member account to buy this plan."
          : "You are signed in under a staff role. Switch to your customer role in the portal to buy this plan."
      );
      return;
    }
    setBusy(true);
    setPayError("");
    try {
      const fresh = await readPayInfo("/api/plan-purchase");
      setInfo(fresh);
      if (packagePaymentSplit(quote.firstPayment, fresh.walletBalance).upi > 0) {
        // Non-blocking abandoned-checkout capture (5-min server rule; never blocks opening UPI).
        void fetch("/api/package-starts", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ itemType: "plan", planId: plan._id, choice: JSON.parse(request), kind: "buy" }),
        }).catch(() => {});
        setReference("");
        setStep("upi");
        setBusy(false);
        return;
      }
    } catch (err) {
      setPayError(err instanceof Error ? err.message : "Could not load your payment details");
      setBusy(false);
      return;
    }
    setBusy(false);
    await buy("");
  }, [quote, blocked, resolvedBlocked, buy]);

  const payView = {
    info,
    split,
    upiLink,
    busy,
    reference,
    referenceOk,
    setReference: (value: string) => setReference(value.replace(/\D/g, "")),
    sendUpi: () => void buy(reference.trim()),
    back: () => { setStep("review"); setPayError(""); },
  };

  const checkingWallet = signedIn && !blocked && !infoReady;
  const mainButton = (short = false) => signedIn ? (
    <button
      type="button"
      className={s.button}
      onClick={() => void begin()}
      disabled={!ready || checkingWallet || busy || !!purchased || (needsPhone && !phone.phone.trim())}
    >
      {busy ? <><InlineLoader />Processing…</> : checkingWallet ? <><InlineLoader />Checking wallet…</> : short ? "Proceed to buy →" : ready && split ? (split.upi === 0 ? `Pay ${formatMoney(split.wallet)} from wallet` : "Continue to UPI") : "Proceed to buy →"}
    </button>
  ) : (
    <a className={s.button} href={loginHref} onClick={onLeaveClick}>{short ? "Sign in →" : "Sign in to proceed →"}</a>
  );

  const steps: ReactNode[] = [];
  if (flexible && files.length) {
    steps.push(
      <Step key="files" title="How many files in each update?" extra={slabs.length > 0 && (
        <InfoBubble label="File pricing">
          <table aria-label="Price per file"><tbody>
            {slabs.map(row => <tr key={row.from} data-active={(choice.files ?? 0) >= row.from || undefined}><td>Files {row.from}–{row.to}</td><td>{formatMoney(row.rate)} / file</td></tr>)}
          </tbody></table>
        </InfoBubble>
      )}>
        <div className={s.bigNumber}><strong>{choice.files}</strong><span>files in each update</span></div>
        <input type="range" aria-label="Files per update" className={s.slider} min={files[0]} max={files[files.length - 1]} step={plan.files?.step || 1} value={choice.files ?? files[0]} onChange={event => set({ files: Number(event.target.value) })} />
        <div className={s.ends}><span>{files[0]}</span><span>{files[files.length - 1]}</span></div>
        {presets.length > 0 && <div className={s.pills}>{presets.map(value => <button key={value} type="button" className={s.pill} aria-pressed={choice.files === value} onClick={() => set({ files: value })}>{value} files</button>)}</div>}
      </Step>,
    );
  }
  if (flexible && updates.length) {
    steps.push(
      <Step key="updates" title={oneTime ? "How many updates do you need?" : "How many updates do you need each month?"}>
        <select aria-label={oneTime ? "Number of updates" : "Updates per month"} className={s.select} value={choice.updates ?? ""} onChange={event => set({ updates: Number(event.target.value) })}>
          {updates.map(value => <option key={value} value={value}>{value} update{value === 1 ? "" : "s"}{oneTime ? "" : " per month"}</option>)}
        </select>
        <p className={s.hint}>Each update gets its own {choice.files} files.</p>
      </Step>,
    );
  }
  if (purchases.length > 1 || !oneTime) {
    steps.push(
      <Step key="purchase" title="How do you want to pay?">
        <div className={s.segs}>
          {purchases.map(option => (
            <button key={option.value} type="button" className={s.seg} aria-pressed={choice.purchase === option.value} onClick={() => choosePurchase(option.value)}>
              <b>{PURCHASE_LABELS[option.value]}</b>
              <span className={option.discountPercent ? s.good : undefined}>{option.value === "one_time" ? "no repeat" : option.discountPercent ? `save ${option.discountPercent}%` : `billed every ${PERIOD_WORDS[option.value]}`}</span>
            </button>
          ))}
        </div>
      </Step>,
    );
  }
  if (!oneTime && lengths.length) {
    steps.push(
      <Step key="length" title="For how long?">
        <div className={s.pills}>{lengths.map(months => <button key={months} type="button" className={s.pill} aria-pressed={choice.tenureMonths === months} onClick={() => set({ tenureMonths: months })}>{tenureLabel(months)}</button>)}</div>
        <p className={s.hint}>The plan ends after this time. You pay one period at a time.</p>
      </Step>,
    );
  }
  if (!oneTime && releaseChoice) {
    steps.push(
      <Step key="release" title="When should your updates open?">
        <div className={`${s.segs} ${s.two}`}>
          <button type="button" className={s.seg} aria-pressed={choice.releaseMode === "all_at_once"} onClick={() => set({ releaseMode: "all_at_once" })}><b>All at once</b><span>use them any time in the period</span></button>
          <button type="button" className={s.seg} aria-pressed={choice.releaseMode === "monthly"} onClick={() => set({ releaseMode: "monthly" })}><b>Month by month</b><span>unused ones carry forward</span></button>
        </div>
      </Step>,
    );
  }

  return (
    <div className={s.builder}>
      <div className={s.steps}>{steps.length ? steps : <Step title="One-time purchase"><p className={s.hint}>Nothing to choose: this plan is bought once.</p></Step>}</div>
      <aside ref={sideRef} className={s.side} aria-label="Your plan">
        {upiStep ? <>
          <div><p className={s.fine}>Your plan</p><h2 className={s.choiceTitle}>Pay {formatMoney(split?.upi ?? 0)} by UPI</h2></div>
          <UpiStep pay={payView} itemNoun="plan" />
        </> : <>
          <div><p className={s.fine}>Your plan</p><h2 className={s.choiceTitle}>{flexible ? summary : `${plan.serviceName}, ${BUY_WORDS[choice.purchase]}`}</h2></div>
          <QuoteBill plan={plan} quote={quote} loading={loading} error={error} />
          {signedIn && !blocked && !purchased && ready && <WalletSplit pay={payView} itemNoun="plan" />}
          {needsPhone && !purchased && (
            <PhoneField className="auth-field" countries={countries.length ? countries : [{ code: "+91", label: "India", digits: 10 }]} value={phone} onChange={setPhone} />
          )}
          {purchased ? (
            <div className={s.sent} role="status">
              <b>{purchased.approved ? "✓ Plan started" : "✓ Payment submitted"}</b>
              <span>{purchased.approved ? "Your plan is active in your client portal." : "Our team is checking your UPI payment; your plan starts once approved."}</span>
              {portalUrl && <a className="text-link" href={projectHref(portalUrl, purchased.orderId, true)}>Open my plan →</a>}
            </div>
          ) : mainButton(false)}
        </>}
        {payError && <p className={s.error} role="alert">{payError}</p>}
        {!purchased && !signedIn && (
          <p className={s.note}>Sign in or create an account to buy this plan right here with your wallet or UPI.</p>
        )}
      </aside>
      {!upiStep && (
        <div className={s.mobileBar}>
          <div><span>Your plan</span><strong>{error ? "—" : price}</strong></div>
          {purchased ? <strong className={s.good}>✓ Paid</strong> : mainButton(true)}
        </div>
      )}
      <PurchasedDialog
        orderId={purchasedOpen && purchased ? purchased.orderId : null}
        approved={purchased?.approved ?? false}
        plan
        portalUrl={portalUrl}
        onStay={() => setPurchasedOpen(false)}
      />
    </div>
  );
}
