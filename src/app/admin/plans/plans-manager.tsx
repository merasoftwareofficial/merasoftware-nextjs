"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "@/components/link";
import { CapsuleSelect } from "@/components/capsule-select";
import { DangerButton, useConfirmDialog } from "@/components/admin-confirm-dialog";
import { UniversalTermsModal } from "@/components/universal-terms-modal";
import { setAdminCache } from "@/lib/admin-cache";
import { useUnsavedGuard } from "@/components/unsaved-guard";
import { useServerTime } from "@/components/use-server-time";
import { formatIndiaDateTime, indiaInputToUtc, toIndiaInput } from "@/lib/date-time";
import { offerRunning } from "@/lib/offer-packages";
import type { Offer } from "@/lib/offers";
import {
  BILLING_CYCLES, DEPENDENCIES, LIMIT_SCOPES, TIMINGS, blankPlanForm, formFromPlan, planBody, planState, rangeText, rupees,
  type PlanCatalogue, type PlanForm, type StoredPlan,
} from "@/lib/service-plans";
import s from "./plans-manager.module.css";
import { NumberInput } from "@/components/number-input";
import { PlanCategoryPicker } from "./plan-category-picker";

type Quote = { firstPayment: number; totalPrice: number; cyclePrice: number; subtotal: number; discount: number; discountPercent: number; totalCycles: number; allowancePerCycle: number | null; updatePrice: number | null; validityDays: number | null };
type Choice = { purchase: string; tenureMonths: number; files: number; updates: number };

async function send<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/plans", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The portal did not accept this. Please try again.");
  return result as T;
}
async function reloadCatalogue(): Promise<PlanCatalogue> {
  const response = await fetch("/api/plans", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not reload plans.");
  return response.json();
}
const message = (cause: unknown, fallback: string) => cause instanceof Error ? cause.message : fallback;

type PlanOfferForm = {
  base?: Offer;
  title: string;
  status: "draft" | "published";
  endsAt: string;
  payMode: "limited_uploads" | "pay_later";
  uploadAllowance: string;
  dueDays: string;
  cycleScope: "first_purchase" | "every_cycle";
  includeUniversalTerms: boolean;
};

function blankPlanOffer(isUpload: boolean): PlanOfferForm {
  const end = new Date(Date.now() + 7 * 86400000);
  const day = toIndiaInput(end).slice(0, 10);
  return {
    title: "",
    status: "draft",
    endsAt: `${day}T23:59`,
    payMode: isUpload ? "limited_uploads" : "pay_later",
    uploadAllowance: "1",
    dueDays: "7",
    cycleScope: "first_purchase",
    includeUniversalTerms: true,
  };
}

function planOfferFormFromOffer(offer: Offer, isUpload: boolean): PlanOfferForm {
  const policy = offer.paymentPolicy;
  const mode = policy?.mode === "limited_uploads" && isUpload ? "limited_uploads" : "pay_later";
  return {
    base: offer,
    title: offer.title,
    status: offer.status === "published" ? "published" : "draft",
    endsAt: toIndiaInput(offer.endsAt),
    payMode: mode,
    uploadAllowance: String(policy?.uploadAllowance || 1),
    dueDays: String(policy?.dueDays ?? 7),
    cycleScope: policy?.cycleScope ?? "first_purchase",
    includeUniversalTerms: offer.termsMode !== "offer",
  };
}

export function PlansManager({ initial, initialOffers = [], initialUniversalTerms = [], openPlanId, openOfferSlug }: {
  initial: PlanCatalogue; initialOffers?: Offer[]; initialUniversalTerms?: string[]; openPlanId?: string; openOfferSlug?: string;
}) {
  const [catalogue, setCatalogue] = useState(initial);
  const [offers, setOffers] = useState<Offer[]>(initialOffers);
  const [universalTerms, setUniversalTerms] = useState<string[]>(initialUniversalTerms);
  const initialPlan = openPlanId ? initial.plans.find(p => p._id === openPlanId && !p.retired) : undefined;
  const [form, setForm] = useState<PlanForm | null>(() => initialPlan ? formFromPlan(initialPlan) : null);
  const [baseline, setBaseline] = useState(() => initialPlan ? JSON.stringify(formFromPlan(initialPlan)) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const dirty = !!form && JSON.stringify(form) !== baseline;

  const savePlanRef = useRef<() => Promise<boolean>>(async () => false);
  const { guard: guardUnsaved, dialog: unsavedDialog } = useUnsavedGuard({
    dirty,
    busy,
    saveLabel: form?.planId ? "Save plan" : "Create plan",
    discardLabel: "Discard changes",
    onSave: () => savePlanRef.current(),
    onDiscard: () => { setForm(null); setBaseline(""); setError(""); setNotice(""); },
  });

  async function reload() {
    const response = await fetch("/api/plans", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not reload plans.");
    const next = await response.json();
    setAdminCache("sales:plans", next, { domain: "sales" });
    setCatalogue(next);
  }
  function open(next: PlanForm | null) {
    guardUnsaved(() => {
      setForm(next); setBaseline(JSON.stringify(next)); setError(""); setNotice("");
    });
  }
  async function act(plan: StoredPlan, action: "hide" | "unhide" | "retire" | "restore" | "purge", confirmTitle?: string, confirmText?: string) {
    if (confirmText && !(await confirm({
      title: confirmTitle ?? "Confirm action",
      message: confirmText,
      confirmLabel: action === "purge" ? "Delete forever" : action === "retire" ? "Remove" : "Confirm",
      variant: action === "purge" || action === "retire" ? "danger" : "primary",
    }))) return;
    setBusy(true); setError(""); setNotice("");
    try {
      await send({ target: "plan", action, planId: plan._id, expectedUpdatedAt: plan.updatedAt ?? null });
      setNotice({ hide: "Plan hidden from customers.", unhide: "Plan is on sale.", retire: "Plan removed.", restore: "Plan restored.", purge: "Plan deleted." }[action]);
      await reload();
    } catch (cause) { setError(message(cause, "Could not change the plan.")); }
    finally { setBusy(false); }
  }

  if (form) return <><PlanEditor form={form} setForm={setForm} catalogue={catalogue} dirty={dirty}
    offers={offers} setOffers={setOffers} universalTerms={universalTerms} onUniversalTermsSaved={setUniversalTerms}
    openOfferSlug={openPlanId && form.planId === openPlanId ? openOfferSlug : undefined}
    onBack={() => open(null)}
    onSaved={async (saved) => { setBaseline(JSON.stringify(saved)); await reload(); }}
    onCategories={setCatalogue}
    saveRef={savePlanRef} />{unsavedDialog}</>;

  const known = new Set(catalogue.categories.map(category => category.key));
  const groups = [
    ...catalogue.categories.map(category => ({ key: category.key, label: category.label, archived: category.status === "archived", plans: catalogue.plans.filter(plan => plan.servicePlan?.categoryKey === category.key) })),
    { key: "", label: "No category yet", archived: false, plans: catalogue.plans.filter(plan => !known.has(plan.servicePlan?.categoryKey || "")) },
  ].filter(group => group.plans.length);
  return <div className={s.stack}>
    <p>A plan is repeat or ongoing work a client buys in the portal. Clients pay the price the portal works out from these settings; old purchases always keep what they bought.</p>
    <div className="form-actions"><button type="button" className="admin-action" disabled={busy} onClick={() => reload().catch(cause => setError(message(cause, "Could not reload plans.")))}>Refresh plans</button><button className="admin-button" onClick={() => open(blankPlanForm(catalogue.categories.find(c => !c.legacy && c.status === "active")?.key || ""))}>New plan +</button></div>
    {error && <p className="form-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {!catalogue.plans.length && <p className={s.muted}>No plans yet.</p>}
    {groups.map(group => <section key={group.key || "none"} className={s.group}>
      <h2>{group.label}{group.archived ? " (archived)" : ""}</h2>
      {group.plans.map(plan => <article className={`admin-form ${s.card}`} key={plan._id}>
        <div className={s.cardHead}><h3>{plan.serviceName}</h3><span className={s[planState(plan).replace(" ", "").toLowerCase()]}>{planState(plan)}</span></div>
        <p className={s.muted}>{plan.servicePlan?.pricingMode === "flexible" ? "Client chooses files and updates" : "Fixed price"} · {rangeText(plan.priceRange)}{plan.servicePlan?.capability === "send_reminders" ? " · no uploads" : ""}</p>
        {!plan.canBeOnSale && !plan.retired && <p className={s.warn}>This plan cannot currently be shown. Review its settings.</p>}
        <div className="form-actions">
          {!plan.retired && <button className="admin-action" disabled={busy} onClick={() => open(formFromPlan(plan))}>Edit plan →</button>}
          {!plan.retired && <button className="admin-action" disabled={busy} onClick={() => open({ ...formFromPlan(plan), planId: "", serviceName: `${plan.serviceName} copy`, isHidden: true })}>Duplicate</button>}
          {!plan.retired && (plan.isHidden
            ? <button className="admin-action" disabled={busy || !plan.canBeOnSale} onClick={() => act(plan, "unhide")}>Show to clients</button>
            : <button className="admin-action" disabled={busy} onClick={() => act(plan, "hide")}>Hide from clients</button>)}
          {!plan.retired && <DangerButton disabled={busy} onClick={() => void act(plan, "retire", "Remove plan?", `Remove "${plan.serviceName}"? If nobody bought it, it is deleted. If clients bought it, it moves to Retired and their purchases stay unchanged.`)}>Remove</DangerButton>}
          {plan.retired && <button className="admin-action" disabled={busy} onClick={() => void act(plan, "restore")}>Restore</button>}
          {plan.retired && <DangerButton disabled={busy} onClick={() => void act(plan, "purge", "Delete plan forever?", `Delete "${plan.serviceName}" for good? It leaves every list. Clients' purchases, bills and payments stay.`)}>Delete forever</DangerButton>}
        </div>
      </article>)}
    </section>)}
    <CategoriesPanel catalogue={catalogue} onChange={setCatalogue} />
    {confirmDialog}
  </div>;
}

function CategoriesPanel({ catalogue, onChange }: { catalogue: PlanCatalogue; onChange: (next: PlanCatalogue) => void }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const legacy = (catalogue.legacyCategories || []).filter(row => !row.linkedProjectCategory);
  return <section className={s.stack}>
    <p>Main project categories are used for plans. Create a new category from the plan form or manage it in Project Categories.</p>
    {legacy.length > 0 && <><h3>Older categories awaiting mapping</h3><p>Choose the main category for each older group. Existing plans and purchased agreements are preserved.</p>
      {legacy.map(row => <div key={row.key} className="admin-field"><span>{row.label}</span><CapsuleSelect ariaLabel={`Map ${row.label}`} value="" disabled={busy} onChange={async key => {
        if (!key) return;
        setBusy(true); setError("");
        try { await send({ target: "category", key: row.key, expectedUpdatedAt: row.updatedAt ?? null, linkedProjectCategory: key }); onChange(await reloadCatalogue()); }
        catch (cause) { setError(cause instanceof Error ? cause.message : "Could not map the category."); }
        finally { setBusy(false); }
      }} options={[{ value: "", label: "Choose main category" }, ...catalogue.projectCategories.filter(row => row.status !== "archived").map(row => ({ value: row.category, label: row.label }))]} /></div>)}
    </>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function PlanEditor({ form, setForm, catalogue, dirty, offers, setOffers, universalTerms, onUniversalTermsSaved, openOfferSlug, onBack, onSaved, onCategories, saveRef }: {
  form: PlanForm; setForm: (next: PlanForm) => void; catalogue: PlanCatalogue; dirty: boolean;
  offers: Offer[]; setOffers: React.Dispatch<React.SetStateAction<Offer[]>>;
  universalTerms: string[]; onUniversalTermsSaved: (next: string[]) => void;
  openOfferSlug?: string;
  onBack: () => void; onSaved: (saved: PlanForm) => Promise<void>; onCategories: (next: PlanCatalogue) => void;
  saveRef: React.MutableRefObject<() => Promise<boolean>>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const isUpload = form.capability === "upload_data";
  const [offerForm, setOfferForm] = useState<PlanOfferForm | null>(() => {
    if (!openOfferSlug || !form.planId) return null;
    const target = offers.find(offer => offer.slug === openOfferSlug && offer.targets?.includes("service_plans") && offer.planIds?.includes(form.planId));
    return target ? planOfferFormFromOffer(target, isUpload) : null;
  });
  const [universalOpen, setUniversalOpen] = useState(false);
  const now = useServerTime();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const offerSectionRef = useRef<HTMLFieldSetElement | null>(null);
  const scrolledForOffer = useRef<string | null>(null);
  useEffect(() => {
    if (!openOfferSlug || !offerSectionRef.current || scrolledForOffer.current === openOfferSlug) return;
    scrolledForOffer.current = openOfferSlug;
    offerSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [openOfferSlug]);
  const update = <K extends keyof PlanForm>(key: K, value: PlanForm[K]) => setForm({ ...form, [key]: value });
  const planOffers = form.planId ? offers.filter(offer => offer.targets?.includes("service_plans") && offer.planIds?.includes(form.planId)).sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt)) : [];
  const runningOffer = now !== null ? planOffers.find(offer => offerRunning(offer, now)) : undefined;

  async function archivePlanOffer(target: Offer) {
    setBusy(true); setError(""); setNotice("");
    try {
      const response = await fetch("/api/offers", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: target.slug }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not delete offer.");
      const archived = result.offer as Offer;
      setOffers(current => [...current.filter(row => row.slug !== archived.slug), archived]);
      if (offerForm?.base?.slug === archived.slug) setOfferForm(null);
      setNotice(`Offer "${target.title}" archived.`);
    } catch (cause) { setError(message(cause, "Could not delete offer.")); }
    finally { setBusy(false); }
  }
  const flexible = isUpload && form.pricingMode === "flexible";
  const oneTimePossible = flexible ? form.allowOneTime : form.purchaseType === "one_time";
  const recurringPossible = flexible || form.purchaseType === "recurring";
  const cycles = BILLING_CYCLES.filter(({ key }) => recurringPossible && form.billing[key].on);
  const purchases = [...(oneTimePossible ? [{ key: "one_time", label: "One-time", months: 0 }] : []), ...cycles];

  // Price preview: the unsaved settings are quoted by the portal (never worked out here).
  const [choice, setChoice] = useState<Choice>({ purchase: "", tenureMonths: 1, files: form.filesMin, updates: form.updatesMin });
  const active = purchases.find(p => p.key === choice.purchase) ?? purchases[0];
  const months = active && "months" in active ? active.months : 0;
  const tenure = months ? Math.max(months, Math.floor(Math.min(choice.tenureMonths, form.maxTenureMonths) / months) * months) : 0;
  const body = useMemo(() => planBody(form), [form]);
  const request = active ? JSON.stringify({ target: "quote", settings: body, purchase: active.key, tenureMonths: tenure || undefined, files: flexible ? choice.files : undefined, updates: flexible ? choice.updates : undefined }) : "";
  const [quote, setQuote] = useState<{ for: string; quote?: Quote; error?: string } | null>(null);
  useEffect(() => {
    if (!request) return;
    const timer = setTimeout(async () => {
      try { setQuote({ for: request, quote: (await send<{ quote: Quote }>(JSON.parse(request))).quote }); }
      catch (cause) { setQuote({ for: request, error: message(cause, "No price for these settings yet.") }); }
    }, 500);
    return () => clearTimeout(timer);
  }, [request]);
  const shown = quote && quote.for === request ? quote : null;

  async function savePlan(): Promise<boolean> {
    if (offerForm && !offerForm.title.trim()) { setError("Enter the offer name."); return false; }
    if (offerForm && isUpload && offerForm.payMode === "limited_uploads" && !(Number.isInteger(Number(offerForm.uploadAllowance)) && Number(offerForm.uploadAllowance) >= 1)) {
      setError("Enter uploads allowed before payment (at least 1).");
      return false;
    }
    setBusy(true); setError(""); setNotice("");
    try {
      const saved = await send<StoredPlan & { formattedDescriptions?: { content: string }[] }>({ target: "plan", ...body });
      const savedPlanId = String(saved._id);
      if (offerForm) {
        const endsAt = indiaInputToUtc(offerForm.endsAt, true);
        const existingIds = offerForm.base?.planIds?.length ? offerForm.base.planIds : [];
        const planIds = [...new Set([...existingIds, savedPlanId])];
        const offerPayload = {
          ...(offerForm.base ?? {}),
          title: offerForm.title.trim(),
          status: offerForm.status,
          endsAt,
          planIds,
          targets: ["service_plans"],
          termsMode: offerForm.includeUniversalTerms ? "combined" : "offer",
          paymentPolicy: {
            mode: isUpload ? offerForm.payMode : "pay_later",
            uploadAllowance: isUpload && offerForm.payMode === "limited_uploads" ? Math.max(1, Number(offerForm.uploadAllowance || 1)) : 0,
            dueDays: Math.max(0, Number(offerForm.dueDays || 0)),
            cycleScope: offerForm.cycleScope,
            reminderOffsets: offerForm.base?.paymentPolicy?.reminderOffsets ?? [],
          },
        };
        const offerRes = await fetch("/api/offers", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind: "plan_offer", creating: !offerForm.base, offer: offerPayload }),
        });
        const offerData = await offerRes.json();
        if (!offerRes.ok) throw new Error(offerData.error || "Plan saved, but offer could not be saved.");
        const savedOffer = offerData as Offer;
        setOffers(current => [...current.filter(row => row.slug !== savedOffer.slug), savedOffer]);
        setOfferForm(null);
      }
      const next = { ...form, planId: savedPlanId, expectedUpdatedAt: saved.updatedAt ?? null, isHidden: Boolean(saved.isHidden) };
      setForm(next); await onSaved(next);
      setNotice(offerForm ? "Plan and offer saved." : "Plan saved. Clients who already bought it keep what they bought.");
      return true;
    } catch (cause) { setError(message(cause, "Could not save the plan.")); return false; }
    finally { setBusy(false); }
  }
  useEffect(() => {
    saveRef.current = savePlan;
  });
  function save(e: React.FormEvent) {
    e.preventDefault();
    void savePlan();
  }
  async function reloadSaved() {
    if (!form.planId || !(await confirm({
      title: "Discard unsaved changes?",
      message: "Discard unsaved changes and reload the saved plan?",
      confirmLabel: "Discard & reload",
    }))) return;
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/plans", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not reload plans.");
      const current: PlanCatalogue = await response.json();
      const plan = current.plans.find(row => row._id === form.planId);
      if (!plan || plan.retired) throw new Error("This plan is no longer editable. Return to All plans.");
      const next = formFromPlan(plan); setForm(next); onCategories(current); await onSaved(next);
    } catch (cause) { setError(message(cause, "Could not reload the plan.")); }
    finally { setBusy(false); }
  }
  const num = (key: keyof PlanForm) => (value: number) => update(key, value as never);

  return <>
    <div className="form-actions"><button className="admin-action" disabled={busy} onClick={onBack}>← All plans</button>{form.planId && <button type="button" className="admin-action" disabled={busy} onClick={reloadSaved}>Reload saved plan</button>}</div>
    <form className="admin-form" onSubmit={save}><fieldset disabled={busy} className={s.plain}>
      <h2>{form.planId ? "Edit plan" : "New plan"}</h2>
      <div className="form-columns">
        <label className="admin-field"><span>Plan name</span><input required maxLength={120} value={form.serviceName} onChange={e => update("serviceName", e.target.value)} /></label>
        <PlanCategoryPicker catalogue={catalogue} categoryKey={form.categoryKey} busy={busy}
          onSelect={key => update("categoryKey", key)} onCatalogue={onCategories} send={send}
          reload={async () => {
            const response = await fetch("/api/plans", { cache: "no-store" });
            if (!response.ok) throw new Error("Could not reload categories.");
            return await response.json() as PlanCatalogue;
          }} />
      </div>
      <label className="admin-field"><span>Description</span><textarea maxLength={2000} rows={3} value={form.description} onChange={e => update("description", e.target.value)} /><small>What the client gets. Shown on the plan card.</small></label>

      <fieldset className={s.box}><legend>How the work reaches us</legend>
        <label className={s.radio}><input type="radio" checked={isUpload} onChange={() => update("capability", "upload_data")} /> The client sends data (files and notes) through the portal for every update</label>
        <label className={s.radio}><input type="radio" checked={!isUpload} onChange={() => setForm({ ...form, capability: "send_reminders", pricingMode: "fixed" })} /> We do the work ourselves — no uploads</label>
      </fieldset>

      <div className="form-columns">
        <div className="admin-field"><span>Who can buy it</span><CapsuleSelect ariaLabel="Who can buy it" value={form.dependency} onChange={value => update("dependency", value)} options={DEPENDENCIES.map(([value, label]) => ({ value, label }))} /></div>
        {form.dependency !== "standalone_only" && <div className="admin-field"><span>When it can be added to a project</span><CapsuleSelect ariaLabel="When it can be added to a project" value={form.timing} onChange={value => update("timing", value)} options={TIMINGS.map(([value, label]) => ({ value, label }))} /></div>}
      </div>

      <fieldset className={s.box}><legend>Price</legend>
        {isUpload && <div className={s.row}>
          <label className={s.radio}><input type="radio" checked={!flexible} onChange={() => update("pricingMode", "fixed")} /> Fixed price</label>
          <label className={s.radio}><input type="radio" checked={flexible} onChange={() => setForm({ ...form, pricingMode: "flexible" })} /> Client chooses files and updates (price per file)</label>
        </div>}
        {!flexible && <>
          <div className={s.row}>
            <label className={s.radio}><input type="radio" checked={form.purchaseType === "recurring"} onChange={() => update("purchaseType", "recurring")} /> Paid every period</label>
            <label className={s.radio}><input type="radio" checked={form.purchaseType === "one_time"} onChange={() => update("purchaseType", "one_time")} /> Paid once</label>
          </div>
          {form.purchaseType === "one_time"
            ? <label className="admin-field"><span>Price (₹)</span><NumberInput required min={1} max={10000000} value={form.oneTimePrice} onValueChange={num("oneTimePrice")} /></label>
            : <label className="admin-field"><span>Price per month (₹)</span><NumberInput required min={0} max={10000000} value={form.monthlyReferencePrice} onValueChange={num("monthlyReferencePrice")} /><small>Longer periods cost months × this price, less their discount.</small></label>}
          {isUpload && <div className="form-columns">
            <div className="admin-field"><span>Updates allowed</span><CapsuleSelect ariaLabel="Updates allowed" value={form.limitScope} onChange={value => update("limitScope", value)} options={LIMIT_SCOPES.map(([value, label]) => ({ value, label }))} /></div>
            {form.limitScope !== "unlimited" && <label className="admin-field"><span>Number of updates</span><NumberInput required min={1} max={1000} value={form.portalAccessCount} onValueChange={num("portalAccessCount")} /></label>}
            <label className="admin-field"><span>Files per update</span><NumberInput required min={1} max={100} value={form.filesLimit} onValueChange={num("filesLimit")} /></label>
          </div>}
        </>}
        {flexible && <>
          <div className="form-columns">
            <label className="admin-field"><span>Fewest files per update</span><NumberInput required min={1} max={100} value={form.filesMin} onValueChange={num("filesMin")} /></label>
            <label className="admin-field"><span>Most files per update</span><NumberInput required min={1} max={100} value={form.filesMax} onValueChange={num("filesMax")} /></label>
            <label className="admin-field"><span>Files go up in steps of</span><NumberInput required min={1} max={100} value={form.filesStep} onValueChange={num("filesStep")} /></label>
          </div>
          <label className="admin-field"><span>Cost per file (₹)</span><NumberInput required min={0} max={100000} value={form.ratePerFile} onValueChange={num("ratePerFile")} /></label>
          <div className={s.stack}><span className={s.label}>Cheaper price for more files (optional)</span>
            {form.slabs.map((slab, index) => <div className={s.inline} key={index}>
              <label>From file <NumberInput aria-label={`Cheaper price from file (row ${index + 1})`} required min={2} max={100} value={slab.fromFile} onValueChange={n => update("slabs", form.slabs.map((row, i) => i === index ? { ...row, fromFile: n } : row))} /></label>
              <label>₹ per file <NumberInput aria-label={`Cost per file from that file (row ${index + 1})`} required min={0} max={100000} value={slab.ratePerFile} onValueChange={n => update("slabs", form.slabs.map((row, i) => i === index ? { ...row, ratePerFile: n } : row))} /></label>
              <button type="button" className="admin-action" onClick={() => update("slabs", form.slabs.filter((_, i) => i !== index))}>Remove</button>
            </div>)}
            <div><button type="button" className="admin-action" onClick={() => update("slabs", [...form.slabs, { fromFile: (form.slabs.at(-1)?.fromFile ?? 1) + 10, ratePerFile: form.ratePerFile }])}>+ Add cheaper price</button></div>
          </div>
          <div className="form-columns">
            <label className="admin-field"><span>Fewest updates per month</span><NumberInput required min={1} max={100} value={form.updatesMin} onValueChange={num("updatesMin")} /></label>
            <label className="admin-field"><span>Most updates per month</span><NumberInput required min={1} max={100} value={form.updatesMax} onValueChange={num("updatesMax")} /></label>
          </div>
          <label className={s.radio}><input type="checkbox" checked={form.allowOneTime} onChange={e => update("allowOneTime", e.target.checked)} /> Can also be bought once (no repeat billing)</label>
        </>}
        {recurringPossible && <div className={s.stack}><span className={s.label}>Billing periods the client can pick</span>
          {BILLING_CYCLES.map(({ key, label }) => <div className={s.inline} key={key}>
            <label className={s.radio}><input type="checkbox" checked={form.billing[key].on} onChange={e => update("billing", { ...form.billing, [key]: { ...form.billing[key], on: e.target.checked } })} /> {label}</label>
            {form.billing[key].on && <label>Discount % <NumberInput aria-label={`${label} discount percent`} required min={0} max={99} value={form.billing[key].discountPercent} onValueChange={n => update("billing", { ...form.billing, [key]: { ...form.billing[key], discountPercent: n } })} /></label>}
          </div>)}
        </div>}
      </fieldset>

      <fieldset className={s.box}><legend>Length and updates</legend>
        <div className="form-columns">
          {recurringPossible && <label className="admin-field"><span>Longest length a client can buy (months)</span><NumberInput required min={1} max={12} value={form.maxTenureMonths} onValueChange={num("maxTenureMonths")} /></label>}
          {oneTimePossible && <label className="admin-field"><span>A one-time purchase lasts (days)</span><NumberInput required min={1} max={3650} value={form.oneTimeValidityDays} onValueChange={num("oneTimeValidityDays")} /></label>}
          <label className="admin-field"><span>Unpaid grace days</span><NumberInput required min={0} max={365} value={form.paymentDueDays} onValueChange={num("paymentDueDays")} /><small>Due date = billing cycle date. Plan stays active for this many grace days, then auto-pauses (0 = pause immediately).</small></label>
        </div>
        {isUpload && recurringPossible && <>
          <div className={s.row}>
            <label className={s.radio}><input type="radio" checked={form.releaseMode === "all_at_once"} onChange={() => update("releaseMode", "all_at_once")} /> All updates of a period open at once</label>
            <label className={s.radio}><input type="radio" checked={form.releaseMode === "monthly"} onChange={() => update("releaseMode", "monthly")} /> Updates open month by month</label>
          </div>
          <label className={s.radio}><input type="checkbox" checked={form.customerCanChooseRelease} onChange={e => update("customerCanChooseRelease", e.target.checked)} /> Let the client choose this</label>
        </>}
      </fieldset>

      <label className={s.radio}><input type="checkbox" checked={!form.isHidden} onChange={e => update("isHidden", !e.target.checked)} /> Show this plan to clients</label>

      <fieldset ref={offerSectionRef} className={s.box}><legend>Offer (optional)</legend>
        {!offerForm && <div className={s.row} style={{ justifyContent: "space-between", alignItems: "center" }}>
          <span className={s.muted}>{runningOffer ? `Running: "${runningOffer.title}" until ${formatIndiaDateTime(runningOffer.endsAt)}` : "Add a payment-timing offer for this service plan."}</span>
          <button type="button" className="admin-action" onClick={() => setOfferForm(blankPlanOffer(isUpload))}>+ Add offer</button>
        </div>}
        {offerForm && <div className={s.stack}>
          <div className="form-columns">
            <label className="admin-field"><span>Offer name *</span><input maxLength={120} placeholder="e.g. Zero Upfront Trial" value={offerForm.title} onChange={e => setOfferForm({ ...offerForm, title: e.target.value })} /></label>
            <div className="admin-field"><span>Offer status *</span><CapsuleSelect ariaLabel="Plan offer status" value={offerForm.status} onChange={value => setOfferForm({ ...offerForm, status: value as "draft" | "published" })} options={[{ value: "draft", label: "Draft" }, { value: "published", label: "Published" }]} /></div>
          </div>
          <div className="form-columns">
            <label className="admin-field"><span>Expires at (India time / IST) *</span><input type="datetime-local" value={offerForm.endsAt} onChange={e => setOfferForm({ ...offerForm, endsAt: e.target.value })} /></label>
            <div className="admin-field"><span>Payment rule *</span><CapsuleSelect ariaLabel="Plan offer payment rule" value={isUpload ? offerForm.payMode : "pay_later"} onChange={value => setOfferForm({ ...offerForm, payMode: value as PlanOfferForm["payMode"] })} options={[...(isUpload ? [{ value: "limited_uploads", label: "Limited uploads before payment" }] : []), { value: "pay_later", label: "Pay later (uploads stay available)" }]} /></div>
          </div>
          <div className="form-columns">
            {isUpload && offerForm.payMode === "limited_uploads" && <label className="admin-field"><span>Uploads allowed before payment *</span><NumberInput min={1} max={10000} value={offerForm.uploadAllowance === "" ? Number.NaN : Number(offerForm.uploadAllowance)} onValueChange={n => setOfferForm({ ...offerForm, uploadAllowance: String(n) })} onEmpty={() => setOfferForm({ ...offerForm, uploadAllowance: "" })} /></label>}
            <label className="admin-field"><span>Payment due after (days) *</span><NumberInput min={0} max={365} value={offerForm.dueDays === "" ? Number.NaN : Number(offerForm.dueDays)} emptyOnBlur="zero" onValueChange={n => setOfferForm({ ...offerForm, dueDays: String(n) })} onEmpty={() => setOfferForm({ ...offerForm, dueDays: "" })} /></label>
            <div className="admin-field"><span>Billing cycles *</span><CapsuleSelect ariaLabel="Plan offer cycles" value={offerForm.cycleScope} onChange={value => setOfferForm({ ...offerForm, cycleScope: value as PlanOfferForm["cycleScope"] })} options={[{ value: "first_purchase", label: "First purchase only" }, { value: "every_cycle", label: "Every billing cycle" }]} /></div>
          </div>
          <div className={s.row} style={{ justifyContent: "space-between", alignItems: "center" }}>
            <label className={s.radio}><input type="checkbox" checked={offerForm.includeUniversalTerms} onChange={e => setOfferForm({ ...offerForm, includeUniversalTerms: e.target.checked })} /> Include Universal Terms &amp; Conditions</label>
            <button type="button" className="admin-action" onClick={() => setUniversalOpen(true)}>View / Edit Universal T&amp;C</button>
          </div>
          <div className={s.row}>
            <button type="button" className="admin-action" onClick={() => setOfferForm(null)}>Cancel</button>
            {offerForm.base && offerForm.base.status !== "archived" && <DangerButton disabled={busy} onClick={() => void archivePlanOffer(offerForm.base!)}>Delete offer</DangerButton>}
          </div>
        </div>}
        {planOffers.length > 0 && <div className={s.stack} style={{ marginTop: 10 }}>
          {planOffers.map(offer => {
            const isRunning = now !== null && offerRunning(offer, now);
            return <div key={offer.slug} className={s.row} style={{ justifyContent: "space-between", alignItems: "center", paddingTop: 6, borderTop: "1px solid var(--pn-line)" }}>
              <span><strong>{offer.title}</strong> <small className={s.muted}>· {isRunning ? "Active" : offer.status === "archived" ? "Archived" : offer.status === "draft" ? "Draft" : "Expired"} · {formatIndiaDateTime(offer.endsAt)}</small></span>
              <span className={s.row}>
                {isRunning && <Link className="admin-action" href={`/admin/offers/targets/${encodeURIComponent(offer.slug)}`}>Target people →</Link>}
                <button type="button" className="admin-action" disabled={busy} onClick={() => setOfferForm(planOfferFormFromOffer(offer, isUpload))}>Edit</button>
                {offer.status !== "archived" && <DangerButton disabled={busy} onClick={() => void archivePlanOffer(offer)}>Delete</DangerButton>}
              </span>
            </div>;
          })}
        </div>}
      </fieldset>
      <UniversalTermsModal open={universalOpen} terms={universalTerms} onClose={() => setUniversalOpen(false)} onSaved={onUniversalTermsSaved} />


      {purchases.length > 0 && <div className={`${s.box} ${s.preview}`} aria-live="polite">
        <span className={s.label}>Price check (worked out by the portal)</span>
        <div className={s.inline}>
          <CapsuleSelect prefix="Bought:" ariaLabel="Preview purchase" value={active?.key ?? ""} onChange={purchase => setChoice({ ...choice, purchase })} options={purchases.map(p => ({ value: p.key, label: p.label }))} />
          {months > 0 && <label>for <NumberInput aria-label="Preview length in months" min={months} max={form.maxTenureMonths} step={months} value={tenure} emptyOnBlur="revert" onValueChange={n => setChoice({ ...choice, tenureMonths: n })} /> months</label>}
          {flexible && <label>Files <NumberInput aria-label="Preview files per update" min={form.filesMin} max={form.filesMax} step={form.filesStep} value={choice.files} emptyOnBlur="revert" onValueChange={n => setChoice({ ...choice, files: n })} /></label>}
          {flexible && <label>{active?.key === "one_time" ? "Updates" : "Updates / month"} <NumberInput aria-label="Preview updates" min={form.updatesMin} max={form.updatesMax} value={choice.updates} emptyOnBlur="revert" onValueChange={n => setChoice({ ...choice, updates: n })} /></label>}
        </div>
        <div className={s.quote}>{!shown ? <span className={s.muted}>Working out the price…</span>
          : shown.error ? <span className={s.warn}>{shown.error}</span>
          : shown.quote && <>
            <span>First payment <strong>{rupees(shown.quote.firstPayment)}</strong></span>
            {shown.quote.totalCycles > 1 && <span>Total {rupees(shown.quote.totalPrice)} over {shown.quote.totalCycles} periods</span>}
            {shown.quote.discount > 0 && <span>Discount {rupees(shown.quote.discount)} ({shown.quote.discountPercent}%)</span>}
            {shown.quote.updatePrice !== null && <span>One update {rupees(shown.quote.updatePrice)}</span>}
            {shown.quote.allowancePerCycle !== null && <span>{shown.quote.allowancePerCycle} update(s) {active?.key === "one_time" ? "in total" : "per period"}</span>}
            {shown.quote.validityDays && <span>Lasts {shown.quote.validityDays} days</span>}
          </>}</div>
      </div>}
    </fieldset>
    {error && <p className="form-error" role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    <button className="admin-button" disabled={busy || (!dirty && !offerForm && !!form.planId)}>{busy ? "Saving…" : form.planId ? "Save plan" : "Create plan"}</button>
    </form>
    {confirmDialog}
  </>;
}
