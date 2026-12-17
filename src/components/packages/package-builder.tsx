"use client";

/**
 * A package's customize page (/package/<id>/customize, src/docs/package.md §3), built like the plan page
 * (components/plans/plan-builder.tsx, same steps and "Your package" card). The customer chooses how to buy
 * the package; every price is the portal backend's quote (helpers/salesPackages.js quoteChoice) through
 * /api/package-quote. "Proceed to pay" sends a package start request of kind "buy" with this choice
 * (helpers/packageStart.js: the team is told at once, the customer is not), then opens the payment popup (package-payment.tsx): the first payment creates
 * the customer's project (helpers/packagePurchase.js) and the portal runs it from there.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BuyerBlockReason } from "@/lib/auth";
import { useHeaderSession } from "@/lib/header-session";
import { PhoneField, type PhoneCountry } from "@/components/phone-field";
import { NumberInput } from "@/components/number-input";
import { usePackageStart } from "@/components/offer-reservations";
import { InlineLoader, quietFetch } from "@/components/loading/navigation";
import { UpiStep, WalletSplit, usePackagePayment, type PurchaseResult } from "@/components/packages/package-payment";
import { PackageTermsButton } from "@/components/packages/package-terms-button";
import { AlreadyBoughtDialog, PurchasedDialog, projectHref } from "@/components/packages/package-purchase-dialogs";
import type { ActivePackageProject } from "@/lib/offer-reservations";
import { Row, Step } from "@/components/plans/plan-builder";
import { CYCLE_MONTHS, PERIOD_WORDS, PURCHASE_LABELS, tenureLabel } from "@/lib/public-plans";
import {
  cleanPackageChoice, cycleChoices, initialPackageChoice, lengthChoicesFor, packageChoiceQuery, PAYMENT_OPTION_WORDS,
} from "@/lib/package-choice";
import { monthlyGets, type PackageChoice, type PackageChoiceQuote, type PackageCycle, type SalesPackage } from "@/lib/sales-packages";
import s from "@/components/plans/plans.module.css";

export type BuilderPackage = Pick<SalesPackage, "id" | "name" | "billing" | "portalUploads" | "paymentOptions" | "monthly" | "inclusions">;
const money = (value: number) => `₹${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

type PackageAdvanceQuote = NonNullable<PackageChoiceQuote["advance"]>;

function installmentTiming(
  part: { installmentNumber: number; progressThreshold: number | null },
  advance?: PackageAdvanceQuote,
) {
  if (part.progressThreshold != null) return ` · at ${part.progressThreshold}% progress`;
  if (part.installmentNumber === 1) return " · at the start";
  if (advance?.balanceDueBasis === "days") {
    return advance.dueDays && advance.dueDays > 0
      ? ` · within ${advance.dueDays} day${advance.dueDays === 1 ? "" : "s"}`
      : " · remaining balance";
  }
  return "";
}

function advanceBalanceHint(advance?: Pick<PackageAdvanceQuote, "balanceDueBasis" | "dueDays" | "balanceDueProgress"> | null) {
  if (!advance?.balanceDueBasis) return null;
  if (advance.balanceDueBasis === "days") {
    return advance.dueDays && advance.dueDays > 0
      ? `Pay the advance now; the remaining balance is due within ${advance.dueDays} day${advance.dueDays === 1 ? "" : "s"}.`
      : "Pay the advance now; the remaining balance is due as configured.";
  }
  return advance.balanceDueProgress != null
    ? `Pay the advance now; the remaining balance is due at ${advance.balanceDueProgress}% progress.`
    : null;
}

function QuoteBill({ item, quote, loading, error }: { item: BuilderPackage; quote: PackageChoiceQuote | null; loading: boolean; error: string }) {
  if (error) return <p className={s.error}>{error}</p>;
  if (!quote) return <p className={s.muted}>Working out the price…</p>;
  const offerRow = quote.offer && quote.discountAmount > 0 ? <Row good label={`${quote.offer.title} offer`} value={`− ${money(quote.discountAmount)}`} /> : null;
  if (quote.monthly) {
    const m = quote.monthly;
    const months = m.cycleMonths;
    return (
      <div className={s.bill} data-loading={loading || undefined} aria-live="polite">
        <div className={s.rows}>
          <Row label="Monthly price" value={money(m.perMonthPrice)} />
          {months > 1 && <Row label={`× ${months} months`} value={money(m.perMonthPrice * months)} />}
          {m.discountPercent > 0 && <Row good label={`${m.discountPercent}% period discount`} value={`− ${money(m.perMonthPrice * months - m.cyclePrice)}`} />}
        </div>
        <div className={s.total}>
          <span>{months === 1 ? "Per month" : `Every ${PERIOD_WORDS[m.billingCycle]}`}</span>
          <strong>{money(m.cyclePrice)}</strong>
          <span className={s.totalNote}>{m.totalCycles > 1 ? `${m.totalCycles} payments, ${money(quote.finalPrice)} in total` : `${tenureLabel(m.tenureMonths)}, paid at the start`}</span>
        </div>
        {offerRow}
        <div className={s.gives}>
          <b>{monthlyGets(item)}</b>
          <span>Runs for {tenureLabel(m.tenureMonths)} at this price. You pay one {months === 1 ? "month" : "period"} at a time; work pauses while a payment is due. Stop any time: no bill after the period you paid for.</span>
        </div>
      </div>
    );
  }
  const parts = quote.installments ?? [];
  return (
    <div className={s.bill} data-loading={loading || undefined} aria-live="polite">
      <div className={s.rows}>
        <Row label="Package price" value={money(quote.regularPrice)} />
        {offerRow}
        {parts.map(part => <Row key={part.installmentNumber} label={`${quote.advance && part.installmentNumber === 1 ? "Advance" : `Installment ${part.installmentNumber}`} (${part.percentage}%)${installmentTiming(part, quote.advance)}`} value={money(part.amount)} />)}
      </div>
      <div className={s.total}>
        <span>{parts.length ? "Due at the start" : "Pay once"}</span>
        <strong>{money(quote.dueNow)}</strong>
        {parts.length > 0 && <span className={s.totalNote}>{money(quote.finalPrice)} in total</span>}
      </div>
    </div>
  );
}

export function PackageBuilder({ item, terms, initial, initialQuote = null, signedIn, buyerBlocked = null, countries, path, portalUrl }: {
  item: BuilderPackage; terms: string[]; initial: PackageChoice; initialQuote?: PackageChoiceQuote | null; signedIn: boolean; buyerBlocked?: BuyerBlockReason | null; countries: PhoneCountry[]; path: string; portalUrl: string;
}) {
  const { session } = useHeaderSession(signedIn ? { displayName: "", username: "", role: "member", badge: "" } : null);
  const [resolvedSignedIn, setResolvedSignedIn] = useState(signedIn);
  const [resolvedBlocked, setResolvedBlocked] = useState<BuyerBlockReason | null>(buyerBlocked);
  const blocked = Boolean(resolvedBlocked);
  const canBuy = resolvedSignedIn && !blocked;
  const monthly = item.billing === "monthly";
  const [choice, setChoice] = useState<PackageChoice>(initial);
  const [fullSelected, setFullSelected] = useState(() => !(initial.advanceAmount != null && initialQuote?.advance && initial.advanceAmount < initialQuote.finalPrice));
  useEffect(() => {
    if (!window.location.search) return;
    const search = Object.fromEntries(new URLSearchParams(window.location.search).entries());
    const fromUrl = initialPackageChoice(item, search);
    if (fromUrl) {
      setChoice(fromUrl);
      setFullSelected(!(fromUrl.paymentOption === "full" && fromUrl.advanceAmount != null));
    }
  }, [item]);
  useEffect(() => {
    if (signedIn) return;
    if (!session.user) {
      setResolvedSignedIn(false);
      setResolvedBlocked(null);
      return;
    }
    let active = true;
    fetch("/api/plans/viewer", { cache: "no-store" })
      .then(res => (res.ok ? res.json() : null))
      .then((data: { viewer?: string; buyerBlocked?: BuyerBlockReason | null } | null) => {
        if (!active || !data) return;
        setResolvedSignedIn(data.viewer !== "visitor");
        setResolvedBlocked(data.buyerBlocked ?? null);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [signedIn, session.user]);
  const set = (part: Partial<PackageChoice>) => setChoice(current => ({ ...current, ...part }));
  const cycles = useMemo(() => cycleChoices(item), [item]);
  const lengths = useMemo(() => lengthChoicesFor(item, choice.billingCycle), [item, choice.billingCycle]);

  // The quote; its JSON is also the key of the answer, so "loading" is "the last answer was for a different choice".
  const initialRequest = useMemo(() => JSON.stringify({ packageId: item.id, choice: cleanPackageChoice(item, initial) }), [item, initial]);
  const [answer, setAnswer] = useState<{ request: string; error: string; quote: PackageChoiceQuote | null; lastAdvance: { minimum: number; finalPrice: number; balanceDueBasis?: "days" | "progress"; dueDays?: number; balanceDueProgress?: number } | null }>(() =>
    initialQuote
      ? { request: initialRequest, error: "", quote: initialQuote, lastAdvance: initialQuote.advance ? { minimum: initialQuote.advance.minimum, finalPrice: initialQuote.finalPrice, balanceDueBasis: initialQuote.advance.balanceDueBasis, dueDays: initialQuote.advance.dueDays, balanceDueProgress: initialQuote.advance.balanceDueProgress } : null }
      : { request: "", error: "", quote: null, lastAdvance: null },
  );
  const advanceMeta = useMemo(
    () => (answer.quote?.advance ? { minimum: answer.quote.advance.minimum, finalPrice: answer.quote.finalPrice, balanceDueBasis: answer.quote.advance.balanceDueBasis, dueDays: answer.quote.advance.dueDays, balanceDueProgress: answer.quote.advance.balanceDueProgress } : answer.lastAdvance),
    [answer.quote, answer.lastAdvance],
  );
  const effectiveChoice = useMemo(
    () => (choice.paymentOption === "full" && fullSelected && advanceMeta ? { ...choice, advanceAmount: advanceMeta.finalPrice } : choice),
    [choice, fullSelected, advanceMeta],
  );
  const effectiveClean = useMemo(() => cleanPackageChoice(item, effectiveChoice), [item, effectiveChoice]);
  const effectiveRequest = useMemo(() => JSON.stringify({ packageId: item.id, choice: effectiveClean }), [item.id, effectiveClean]);
  const ticket = useRef(0);
  useEffect(() => {
    if (effectiveRequest === initialRequest && initialQuote && !(fullSelected && initialQuote.advance && initialQuote.dueNow < initialQuote.finalPrice)) return;
    const mine = ++ticket.current;
    const timer = setTimeout(async () => {
      try {
        // The live price while the customer chooses: a request nobody waits for on screen, so no balls.
        const response = await quietFetch("/api/package-quote", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: effectiveRequest });
        const result = await response.json().catch(() => ({}));
        if (ticket.current !== mine) return;
        if (!response.ok || !result.quote) throw new Error(result.error || "The price could not be worked out right now.");
        const nextAdvance = result.quote.advance ? { minimum: result.quote.advance.minimum, finalPrice: result.quote.finalPrice, balanceDueBasis: result.quote.advance.balanceDueBasis, dueDays: result.quote.advance.dueDays, balanceDueProgress: result.quote.advance.balanceDueProgress } : null;
        setAnswer({ request: effectiveRequest, error: "", quote: result.quote, lastAdvance: nextAdvance });
      } catch (error) {
        if (ticket.current !== mine) return;
        setAnswer(current => ({ request: effectiveRequest, error: error instanceof Error ? error.message : "The price could not be worked out right now.", quote: null, lastAdvance: current.lastAdvance }));
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [effectiveRequest, initialRequest, initialQuote, fullSelected]);
  const loading = answer.request !== effectiveRequest;
  const error = loading ? "" : answer.error;
  const quote = answer.quote;
  const ready = Boolean(quote) && !loading && !error;

  // The request carries this choice; after sign-in the customer comes back to this same choice.
  const query = packageChoiceQuery(effectiveClean);
  const start = usePackageStart({ packageId: item.id, signedIn: canBuy, countries, choice: effectiveClean, returnPath: `${path}${query ? `?${query}` : ""}` });
  // A buy that is open continues to the payment. This page only buys; a callback is asked for on the package page.
  const requested = start.request?.kind === "buy";
  const [purchased, setPurchased] = useState<PurchaseResult | null>(null);
  const [purchasedOpen, setPurchasedOpen] = useState(false);
  // A package bought already (owner decision 11 Nov 2026): "Proceed to pay" asks first; "Yes, buy another one" is a
  // second purchase (its own key, confirmRepeat to the backend).
  const [asking, setAsking] = useState<ActivePackageProject | null>(null);
  const [confirmRepeat, setConfirmRepeat] = useState(false);
  const [blockedNotice, setBlockedNotice] = useState(false);
  const { setBoughtProject } = start;
  const onPaid = useCallback((result: PurchaseResult) => {
    setPurchased(result); setPurchasedOpen(true); setConfirmRepeat(false);
    setBoughtProject({ orderId: result.orderId, packageId: item.id, name: item.name, boughtAt: new Date().toISOString(), approved: result.approved, plan: result.plan });
  }, [item.id, item.name, setBoughtProject]);
  const onAlreadyBought = useCallback((project: ActivePackageProject) => { setBoughtProject(project); setAsking(project); }, [setBoughtProject]);
  const pay = usePackagePayment({ packageId: item.id, packageName: item.name, choice: effectiveClean, quote: ready ? quote : null, signedIn: canBuy, confirmRepeat, onPaid, onAlreadyBought });
  const upiStep = !purchased && pay.step === "upi";
  // "Proceed to pay" sends the request first (the team is told), then pays from the wallet or asks for the UPI remainder.
  const wantsToPay = useRef(false);
  const { begin } = pay;
  useEffect(() => { if (wantsToPay.current && start.request) { wantsToPay.current = false; void begin(); } }, [start.request, begin]);
  // The request was refused because the package is bought already (found when sending it): ask instead.
  useEffect(() => { if (wantsToPay.current && start.boughtProject && !confirmRepeat) { wantsToPay.current = false; setAsking(start.boughtProject); } }, [start.boughtProject, confirmRepeat]);
  const sideRef = useRef<HTMLElement>(null);
  // On a phone the card is below the steps: bring the UPI step into view when it opens.
  useEffect(() => { if (upiStep && window.matchMedia("(max-width: 900px)").matches) sideRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); }, [upiStep]);
  function proceed(repeat: boolean) {
    if (resolvedSignedIn && start.request) { void pay.begin(); return; }
    wantsToPay.current = true;
    start.confirm("buy", repeat);
    if (start.needsPhone && window.matchMedia("(max-width: 900px)").matches) sideRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function get() {
    if (blocked) { setBlockedNotice(true); return; }
    if (canBuy && start.boughtProject && !confirmRepeat) { setAsking(start.boughtProject); return; }
    proceed(confirmRepeat);
  }
  // "Yes, buy another one": the payment hook takes the new answer on the next render, then the purchase goes on.
  const repeatPending = useRef(false);
  function buyAnother() { setAsking(null); repeatPending.current = true; setConfirmRepeat(true); }
  useEffect(() => { if (confirmRepeat && repeatPending.current) { repeatPending.current = false; proceed(true); } });
  // The phone bar has room for a short label only.
  const checkingWallet = canBuy && !pay.infoReady;
  const advanceMissing = Boolean(
    advanceMeta && choice.paymentOption === "full" && !fullSelected &&
    (choice.advanceAmount == null || choice.advanceAmount < advanceMeta.minimum || choice.advanceAmount > advanceMeta.finalPrice),
  );
  const mainButton = (short = false) => (
    <button type="button" className={s.button} onClick={get} disabled={!ready || advanceMissing || checkingWallet || start.busy || pay.busy || !!purchased || (canBuy && !start.loaded) || (start.needsPhone && !start.phone.phone.trim())}>
      {start.busyKind === "buy" || pay.busy ? <><InlineLoader />Processing…</> : checkingWallet ? <><InlineLoader />Checking wallet…</> : resolvedSignedIn ? (short ? "Pay now →" : ready && pay.split ? (pay.split.upi === 0 ? `Pay ${money(pay.split.wallet)} from wallet` : "Continue to UPI") : "Proceed to buy →") : short ? "Sign in →" : "Sign in to proceed →"}
    </button>
  );
  const price = quote && !loading ? (quote.monthly ? `${money(quote.monthly.cyclePrice)} / ${PERIOD_WORDS[quote.monthly.billingCycle]}` : money(quote.dueNow)) : "…";

  const steps = [];
  if (monthly) {
    steps.push(
      <Step key="cycle" title="How often do you want to pay?">
        <div className={s.segs}>
          {cycles.map(option => (
            <button key={option.billingCycle} type="button" className={s.seg} aria-pressed={choice.billingCycle === option.billingCycle}
              onClick={() => { const next = lengthChoicesFor(item, option.billingCycle); set({ billingCycle: option.billingCycle as PackageCycle, tenureMonths: next.includes(choice.tenureMonths ?? 0) ? choice.tenureMonths : next[next.length - 1] }); }}>
              <b>{PURCHASE_LABELS[option.billingCycle]}</b>
              <span className={option.discountPercent ? s.good : undefined}>{option.discountPercent ? `save ${option.discountPercent}%` : `billed every ${PERIOD_WORDS[option.billingCycle]}`}</span>
            </button>
          ))}
        </div>
      </Step>,
      <Step key="length" title="For how long?">
        <div className={s.pills}>{lengths.map(months => <button key={months} type="button" className={s.pill} aria-pressed={choice.tenureMonths === months} onClick={() => set({ tenureMonths: months })}>{tenureLabel(months)}</button>)}</div>
        <p className={s.hint}>The package ends after this time. To continue, you buy it again.</p>
      </Step>,
    );
  }
  steps.push(
    <Step key="included" title="What's included" large>
      <ul className={s.inclusions}>{item.inclusions.map((line, index) => <li key={index}>{line}</li>)}</ul>
      {terms.length > 0 && <PackageTermsButton className={s.termsLink} name={item.name} lines={terms} />}
    </Step>,
  );

  const summary = monthly
    ? `${item.name}, ${choice.billingCycle ? PURCHASE_LABELS[choice.billingCycle].toLowerCase() : ""} for ${tenureLabel(choice.tenureMonths ?? CYCLE_MONTHS.monthly)}`
    : `${item.name}, ${choice.paymentOption ? PAYMENT_OPTION_WORDS[choice.paymentOption].title.toLowerCase() : ""}`;
  return (
    <div className={s.builder}>
      <div className={s.steps}>{steps}</div>
      <aside ref={sideRef} className={s.side} aria-label="Your package">
        {upiStep ? <>
          <div><p className={s.fine}>Your package</p><h2 className={s.choiceTitle}>Pay {money(pay.split?.upi ?? 0)} by UPI</h2></div>
          <UpiStep pay={pay} />
        </> : <>
          <div><p className={s.fine}>Your package</p><h2 className={s.choiceTitle}>{summary}</h2></div>
          {!monthly && (() => {
            const options = item.paymentOptions ?? [];
            const selectedMode = choice.paymentOption === "full" && advanceMeta && !fullSelected ? "advance" : (choice.paymentOption ?? "full");
            return (
              <div className={s.payChoice}>
                <label className={s.payLabel}>
                  Select payment mode
                  <select
                    aria-label="Select payment mode"
                    className={s.select}
                    value={selectedMode}
                    onChange={event => {
                      const next = event.target.value;
                      if (next === "full") {
                        setFullSelected(true);
                        set({ paymentOption: "full", advanceAmount: advanceMeta ? advanceMeta.finalPrice : undefined });
                      } else if (next === "advance" && advanceMeta) {
                        setFullSelected(false);
                        const nextAdv = choice.advanceAmount != null && choice.advanceAmount < advanceMeta.finalPrice ? choice.advanceAmount : undefined;
                        set({ paymentOption: "full", advanceAmount: nextAdv });
                      } else if (next === "installments_2" || next === "installments_3") {
                        setFullSelected(false);
                        set({ paymentOption: next, advanceAmount: undefined });
                      }
                    }}
                  >
                    {options.flatMap(option => {
                      if (option === "full" && advanceMeta) {
                        return [
                          <option key="full" value="full">{`Full payment (${money(advanceMeta.finalPrice)})`}</option>,
                          <option key="advance" value="advance">{`Advance payment (${money(advanceMeta.minimum)} - ${money(advanceMeta.finalPrice)})`}</option>,
                        ];
                      }
                      return [
                        <option key={option} value={option}>{`${PAYMENT_OPTION_WORDS[option].title} (${PAYMENT_OPTION_WORDS[option].detail})`}</option>,
                      ];
                    })}
                  </select>
                </label>
                {advanceMeta && selectedMode === "advance" && (
                  <label className={s.payLabel}>Advance to pay now
                    <NumberInput
                      aria-label="Advance to pay now"
                      min={advanceMeta.minimum}
                      max={advanceMeta.finalPrice}
                      step="0.01"
                      value={choice.advanceAmount}
                      placeholder={`Enter amount (${money(advanceMeta.minimum)} - ${money(advanceMeta.finalPrice)})`}
                      emptyOnBlur="keep"
                      onEmpty={() => set({ advanceAmount: undefined })}
                      onValueChange={n => set({ advanceAmount: n })}
                    />
                    <span>Minimum {money(advanceMeta.minimum)}. You may pay up to {money(advanceMeta.finalPrice)}.</span>
                    {advanceBalanceHint(advanceMeta) && <span>{advanceBalanceHint(advanceMeta)}</span>}
                  </label>
                )}
                {choice.paymentOption !== "full" && <p className={s.hint}>The first part starts your project; each next part is due as the work reaches its stage.</p>}
              </div>
            );
          })()}
          <QuoteBill item={item} quote={quote} loading={loading} error={error} />
          {!purchased && canBuy && ready && <WalletSplit pay={pay} />}
          {blockedNotice && resolvedBlocked === "admin_or_staff" && (
            <p className={s.error} role="alert">You are signed in as Admin/Staff. Please sign in or sign up with a normal customer or member account to buy this package.</p>
          )}
          {blockedNotice && resolvedBlocked === "switch_role" && (
            <p className={s.error} role="alert">You are signed in under a staff role. Switch to your customer role in the portal to buy this package.</p>
          )}
          {purchased ? (
            <div className={s.sent} role="status">
              <b>✓ {purchased.approved ? "Payment received" : "Payment submitted"}</b>
              <span>{purchased.plan ? (purchased.approved ? "Your plan is active in your client portal." : "Your plan is created. It starts once our team confirms your UPI payment.")
                : purchased.approved ? "Your project is created in your client portal. Your work will start within 4 to 24 hours." : "Your project is created. Once our team confirms your UPI payment, your work will start within 4 to 24 hours."}</span>
              <a className="text-link" href={projectHref(portalUrl, purchased.orderId, purchased.plan)}>Open my {purchased.plan ? "plan" : "project"} in the portal →</a>
            </div>
          ) : <>
            {!requested && start.needsPhone && <PhoneField className="auth-field" countries={start.countries} value={start.phone} onChange={start.setPhone} />}
            <div className={s.actions}>{mainButton()}</div>
          </>}
        </>}
        {start.error && <p className={s.error} role="alert">{start.error}</p>}
        {pay.error && <p className={s.error} role="alert">{pay.error}</p>}
      </aside>
      <AlreadyBoughtDialog project={asking} portalUrl={portalUrl} onBuyAnother={buyAnother} onClose={() => setAsking(null)} />
      <PurchasedDialog orderId={purchasedOpen && purchased ? purchased.orderId : null} approved={!!purchased?.approved} plan={!!purchased?.plan} portalUrl={portalUrl} onStay={() => setPurchasedOpen(false)} />
      {/* Phones: the price and the button stay in reach while the steps scroll. */}
      {!upiStep && (
        <div className={s.mobileBar}>
          <div><span>Your package</span><strong>{error ? "—" : price}</strong></div>
          {purchased ? <strong className={s.good}>✓ Paid</strong> : mainButton(true)}
        </div>
      )}
    </div>
  );
}
