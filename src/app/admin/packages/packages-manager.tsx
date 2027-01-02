"use client";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { useNavigate } from "@/components/loading/navigation";
import Link from "@/components/link";
import { categoryChoices, categoryLabel, PACKAGE_PAYMENT_OPTIONS, priceUnit, type AddOn, type GraceUploadRule, type InactivityCondition, type OneTimePaymentMode, type OneTimePaymentRule, type PackageCycle, type PackageDraft, type PackageMonthly, type SalesCatalogue, type SalesPackage } from "@/lib/sales-packages";
import { addOnLine, addOnOffered, buildInclusionEntries, buildTermEntries, choicesForCategory, isAddOnLine, moveArrayItem, moveInclusionWithOptionalTerms, previewPrice, syncInclusionLines, type SavedPricing } from "@/lib/package-pricing";
import { PackagePriceBuilder } from "./package-price-builder";
import { StructuredScopeList } from "./structured-scope-list";
import { readPriceMode, rememberPriceMode, type PriceMode } from "@/lib/package-price-mode";
import { AddOnDialog } from "@/components/add-on-dialog";
import { UniversalTermsModal } from "@/components/universal-terms-modal";
import { CYCLE_MONTHS, PURCHASE_LABELS } from "@/lib/public-plans";
import { useServerTime } from "@/components/use-server-time";
import { packagePagePath, type PackagePage } from "@/lib/package-pages";
import { DEFAULT_HOLD_HOURS, DEFAULT_RESERVE_WINDOW_HOURS } from "@/lib/offer-reservation-rules";
import { offerDiscountPercent, resolvedTerms, type Offer } from "@/lib/offers";
import { offerRunning } from "@/lib/offer-packages";
import { defaultPackageDesign, inheritedDesign, offerView, packageDesignSchema, packageView, type PackageDesign } from "@/lib/package-design";
import { indiaInputToUtc, toIndiaInput, formatIndiaDateTime, formatIndiaDate } from "@/lib/date-time";
import { adminEntry, arrangePackages, draftEntry, type Entry, type PackageSort } from "@/lib/package-list";
import { ADMIN_DEFAULT_SORT, readAdminSort, rememberAdminSort } from "@/lib/package-sort-memory";
import { PublicInteraction, type ReservationPreview } from "@/components/campaign/public-interaction/page-content";
import { ProjectCategoryDialog } from "@/components/project-category-dialog";
import { NumberInput } from "@/components/number-input";
import type { ProjectCategory as SavedCategory } from "@/lib/service-plans";
import { CapsuleSelect } from "@/components/capsule-select";
import { InfoTip } from "@/components/info-tip";
import { AdminModal, ConfirmDialog, DangerButton, DeleteIconButton, useConfirmDialog } from "@/components/admin-confirm-dialog";
import { VisualTextEditor } from "@/components/visual-text-editor";
import { mergeSupportingLineIntoDescription, visualHtmlToPlainText } from "@/lib/visual-text";
import { setAdminCache } from "@/lib/admin-cache";
import { useUnsavedGuard } from "@/components/unsaved-guard";
import s from "./packages-manager.module.css";

// The one package form (src/docs/project.md, owner decisions 9 Nov 2026): 1. the project it sells (name, category,
// how it is bought, price, included work), 2. an optional offer, 3. where the website shows it, 4. its page design.
// The package ID and the offer link are made from their names on first save.
// Nothing about the offer is needed until "Add offer" is pressed; then every field the system needs is.
// Save draft keeps the whole form as a working copy with only the package name (and the offer name) filled;
// nothing in prices, pages or the portal sees it. Publish checks everything and makes it live. A published
// package keeps its own copy until "Publish changes" or "Discard draft" (owner decisions 7 Nov 2026).

// repriceFromCurrent: "Update to current prices" was pressed; it is sent with the save and is not kept on the package.
// repriceServiceIds: add-ons edited inline via AddOnDialog; only those refresh from the live catalogue on save.
type Item = SalesPackage & { design: PackageDesign; repriceFromCurrent?: boolean; repriceServiceIds?: string[] };
type OfferForm = {
  base?: Offer; title: string; status: "draft" | "published"; offerPrice: string; endsAt: string;
  reserveWindowHours: string; reservationHoldHours: string; notifySubscribers: boolean;
};
type Errors = Record<string, string>;
// A new project category is saved by the portal backend through the plan catalogue route, as the plan form does.
async function sendCategory<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch("/api/plans", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "The portal did not accept this. Please try again.");
  return result as T;
}

const blankPaymentRule: OneTimePaymentRule = { mode: "current", advanceType: "fixed", balanceDueBasis: "days", balanceDueProgress: 50, uploadAllowance: 1, dueDays: 7 };
// A new package starts one-time and fully paid; whether it has portal uploads and its category are always chosen.
const blank: SalesPackage = { id: "", name: "", description: "", status: "draft", category: "", regularPrice: 0, discountedPrice: 0, offerExtraPrice: 0, offerSlug: "", inclusions: [], terms: [], linkedPlanIds: [], order: 0, pages: [],
  billing: "one_time", portalUploads: undefined, paymentOptions: ["full"], monthly: undefined, paymentDueDays: 0,
  paymentRule: { ...blankPaymentRule }, inactivityDeactivateDays: 0, inactivityCondition: "incomplete", inactivityCountdownDays: 3,
  // A new one-time package is priced from its category and add-ons (services: []); an older package has none and keeps its typed price.
  services: [], pricing: undefined };
// A package switched to monthly starts billed every month, for up to a year, at one fixed monthly price, with
// unlimited updates when it has portal uploads (src/docs/monthlypackage.md; no price per file).
const blankMonthly: PackageMonthly = { billingOptions: [{ billingCycle: "monthly", discountPercent: 0 }], maxTenureMonths: 12, uploadsPerMonth: null, graceUploadRule: "same", graceUploadLimit: 1, preDueReminderDays: 5, graceReminderDays: 1, graceEndAction: "pause_and_expire" };
// Only today's monthly settings: a copy saved with the old price-per-file fields loses them (the portal refuses them).
const cleanMonthly = (raw: Partial<PackageMonthly> & Record<string, unknown>): PackageMonthly => ({
  billingOptions: Array.isArray(raw.billingOptions) ? raw.billingOptions : blankMonthly.billingOptions,
  maxTenureMonths: Number.isInteger(raw.maxTenureMonths) ? Number(raw.maxTenureMonths) : 12,
  uploadsPerMonth: Number.isInteger(raw.uploadsPerMonth) ? Number(raw.uploadsPerMonth) : null,
  graceUploadRule: raw.graceUploadRule === "limited" || raw.graceUploadRule === "blocked" ? raw.graceUploadRule : "same",
  graceUploadLimit: Number.isInteger(raw.graceUploadLimit) && Number(raw.graceUploadLimit) >= 1 ? Number(raw.graceUploadLimit) : 1,
  preDueReminderDays: Number.isInteger(raw.preDueReminderDays) && Number(raw.preDueReminderDays) >= 0 ? Number(raw.preDueReminderDays) : 5,
  graceReminderDays: Number.isInteger(raw.graceReminderDays) && Number(raw.graceReminderDays) >= 0 ? Number(raw.graceReminderDays) : 1,
  graceEndAction: raw.graceEndAction === "keep_active" ? "keep_active" : "pause_and_expire" });
const CYCLES = Object.keys(CYCLE_MONTHS) as PackageCycle[];
const KEYS = Object.keys(blank) as (keyof SalesPackage)[];
const rupee = (value: number) => `₹${Number(value || 0).toLocaleString("en-IN")}`;
const lines = (value: string[]) => value.map(line => line.trim()).filter(Boolean);
const idFromName = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70).replace(/-+$/, "") || "package";
const offerSlugFromName = (name: string) => name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 70).replace(/-+$/, "") || "offer";

// A package saved before page design existed opens with its last offer's design (lib/package-design.ts).
function toItem(row: SalesPackage, offers: Offer[] = []): Item {
  const config = Object.fromEntries(KEYS.map(key => [key, row[key]])) as SalesPackage;
  if (config.discountedPrice === undefined) config.discountedPrice = config.regularPrice;
  if (config.paymentDueDays === undefined) config.paymentDueDays = 0;
  if (config.billing !== "monthly") {
    config.paymentDueDays = 0;
    config.graceEndAction = undefined;
  }
  config.paymentRule = { ...blankPaymentRule, ...(row.paymentRule ?? {}) };
  config.inactivityDeactivateDays = typeof row.inactivityDeactivateDays === "number" && Number.isFinite(row.inactivityDeactivateDays) ? row.inactivityDeactivateDays : 0;
  config.inactivityCondition = row.inactivityCondition ?? "incomplete";
  config.inactivityCountdownDays = typeof row.inactivityCountdownDays === "number" && Number.isFinite(row.inactivityCountdownDays) ? row.inactivityCountdownDays : 3;
  if (!config.pages) config.pages = [];
  // What the form edits of the frozen pricing is only which add-ons and how many. A hand-priced package has none (its row has no
  // services either); a new package starts with an empty list, so it is priced from its category and add-ons.
  if (row.pricing) config.services = row.pricing.services.map(({ featureId, quantity }) => ({ featureId, quantity }));
  // Keep full ordered terms in item.terms so reordering terms is tracked in dirty/drafts/publish.
  config.terms = Array.isArray(row.terms) ? row.terms : [];
  const design = inheritedDesign(row, offers.filter(offer => offer.packageId === row.id)) ?? defaultPackageDesign(row);
  // Preserve any legacy supportingLine by appending it onto a new line in description before clearing it.
  if (design.supportingLine?.trim()) {
    config.description = mergeSupportingLineIntoDescription(config.description, design.supportingLine);
  }
  // Live packages are published or archived; an older hidden package goes live when it is published.
  if (config.status === "draft") config.status = "published";
  return { ...config, design: { ...design, supportingLine: "" } };
}
// A new offer still marked draft is not published with the package; it stays in the working copy.
const keptOffer = (form: OfferForm | null) => form && !form.base && form.status === "draft" ? form : null;
const ENDED_NOTE ="The offer in this draft was ended meanwhile, so it was left out. Add a new offer if you want one.";
// A working copy holds the form as typed. Its offer is matched to that offer as it is now: one that was ended
// meanwhile is left out, so it is never published again.
function fromDraft(draft: PackageDraft, offers: Offer[]): { item: Item; form: OfferForm | null; dropped: boolean } {
  const raw = draft.data.item as Partial<Item>;
  const item: Item = { ...blank, status: "published", ...raw, id: draft.packageId, name: String(raw.name ?? draft.name),
    inclusions: Array.isArray(raw.inclusions) ? raw.inclusions : [], terms: Array.isArray(raw.terms) ? raw.terms : [],
    linkedPlanIds: Array.isArray(raw.linkedPlanIds) ? raw.linkedPlanIds : [], pages: Array.isArray(raw.pages) ? raw.pages : [],
    // Only what the copy holds: an older package's copy gets no purchase settings it never had.
    billing: raw.billing, portalUploads: raw.portalUploads, paymentOptions: raw.paymentOptions, monthly: raw.monthly ? cleanMonthly(raw.monthly as PackageMonthly & Record<string, unknown>) : undefined,
    paymentDueDays: raw.billing === "monthly" && typeof raw.paymentDueDays === "number" && Number.isFinite(raw.paymentDueDays) ? raw.paymentDueDays : 0,
    graceEndAction: raw.billing === "monthly" ? raw.graceEndAction : undefined,
    paymentRule: { ...blankPaymentRule, ...(raw.paymentRule ?? {}) },
    inactivityDeactivateDays: typeof raw.inactivityDeactivateDays === "number" && Number.isFinite(raw.inactivityDeactivateDays) ? raw.inactivityDeactivateDays : 0,
    inactivityCondition: raw.inactivityCondition ?? "incomplete",
    inactivityCountdownDays: typeof raw.inactivityCountdownDays === "number" && Number.isFinite(raw.inactivityCountdownDays) ? raw.inactivityCountdownDays : 3,
    // A copy made before add-on pricing has no services and keeps its typed price; nothing is filled in for it.
    services: Array.isArray(raw.services) ? raw.services : undefined, pricing: raw.pricing, repriceFromCurrent: raw.repriceFromCurrent === true ? true : undefined,
    repriceServiceIds: Array.isArray(raw.repriceServiceIds) ? raw.repriceServiceIds : undefined,
    design: { ...defaultPackageDesign({ name: String(raw.name ?? draft.name) }), ...(raw.design ?? {}) } };
  if (item.design.supportingLine?.trim()) {
    item.description = mergeSupportingLineIntoDescription(item.description, item.design.supportingLine);
    item.design = { ...item.design, supportingLine: "" };
  }
  const saved = draft.data.offer as OfferForm | null | undefined;
  if (!saved) return { item, form: null, dropped: false };
  if (!saved.base) return { item, form: { ...blankOffer(), ...saved }, dropped: false };
  const base = offers.find(offer => offer.slug === saved.base!.slug);
  if (!base || base.status === "archived") return { item, form: null, dropped: true };
  return { item, form: { ...saved, base }, dropped: false };
}
function blankOffer(): OfferForm {
  const end = new Date(Date.now() + 7 * 86400000);
  const day = toIndiaInput(end).slice(0, 10);
  return { title: "", status: "draft", offerPrice: "", endsAt: `${day}T23:59`, reserveWindowHours: "", reservationHoldHours: "", notifySubscribers: true };
}
function formFromOffer(offer: Offer): OfferForm {
  return { base: offer, title: offer.title, status: offer.status === "published" ? "published" : "draft", offerPrice: String(offer.offerPrice), endsAt: toIndiaInput(offer.endsAt),
    reserveWindowHours: offer.reserveWindowHours ? String(offer.reserveWindowHours) : "",
    reservationHoldHours: offer.reservationHoldHours ? String(offer.reservationHoldHours) : "",
    notifySubscribers: true };
}
const hours = (value: string) => value.trim() === "" ? undefined : Number(value);

/** The offer part of a save: what the admin typed; the server adds the package values and checks it all. */
function offerPayload(form: OfferForm, item: Item): Partial<Offer> {
  const payload: Partial<Offer> = {
    ...(form.base ?? {}), title: form.title.trim(), status: form.status, offerPrice: Number(form.offerPrice),
    endsAt: indiaInputToUtc(form.endsAt, true), order: item.order,
    paymentPolicy: form.base?.paymentPolicy ?? { mode: "current", uploadAllowance: 0, dueDays: 0, cycleScope: "first_purchase", reminderOffsets: [] },
  };
  const window = hours(form.reserveWindowHours), hold = hours(form.reservationHoldHours);
  if (window === undefined) delete payload.reserveWindowHours; else payload.reserveWindowHours = window;
  if (hold === undefined) delete payload.reservationHoldHours; else payload.reservationHoldHours = hold;
  return payload;
}

function check(item: Item, offer: OfferForm | null, now: number, extra: Errors = {}): Errors {
  const errors: Errors = {};
  if (!item.name.trim()) errors.name = "Enter the package name.";
  if (!item.category) errors.category = "Choose a project category.";
  if (!visualHtmlToPlainText(item.description).trim()) errors.description = "Enter a description.";
  else if (item.description.length > 3000) errors.description = "Description is too long.";
  if (!lines(item.inclusions).length) errors.inclusions = "List at least one item.";
  if (!(item.regularPrice > 0)) errors.regularPrice = item.services !== undefined ? "The main price must be above ₹0: set the category's base price or tick an add-on." : "Enter a main price above ₹0.";
  if (!(item.discountedPrice >= 0) || item.discountedPrice > item.regularPrice) errors.discountedPrice = "Must not be more than the main price.";
  if (!Number.isInteger(item.order) || item.order < 0 || item.order > 9999) errors.order = "Enter a whole number from 0 to 9999.";
  if (item.billing === "monthly" && item.paymentDueDays !== undefined && (!Number.isInteger(item.paymentDueDays) || item.paymentDueDays < 0 || item.paymentDueDays > 365)) errors.paymentDueDays = "Enter whole days between 0 and 365.";
  if (item.billing) {
    const rule = item.paymentRule;
    if (rule?.mode === "advance") {
      const advType = rule.advanceType ?? "fixed";
      const advVal = Number(rule.advanceValue ?? 0);
      if (!(advVal > 0) || (advType === "percentage" && advVal > 100)) {
        errors.advanceValue = advType === "percentage" ? "Enter a percentage from 0.01 to 100." : "Enter a minimum advance above ₹0.";
      } else if (advType === "fixed" && item.discountedPrice > 0 && advVal > item.discountedPrice) {
        errors.advanceValue = "Cannot exceed the normal price.";
      }
      if (item.billing !== "monthly" && rule.balanceDueBasis === "progress") {
        const prog = Number(rule.balanceDueProgress ?? 0);
        if (!Number.isInteger(prog) || prog < 1 || prog > 100) {
          errors.balanceDueProgress = "Enter whole percentage from 1 to 100.";
        }
      }
    }
    if (rule?.mode === "limited_uploads" && !(Number.isInteger(Number(rule.uploadAllowance)) && Number(rule.uploadAllowance) >= 1)) {
      errors.uploadAllowance = "Allow at least 1 upload.";
    }
    if (rule?.mode && rule.mode !== "current") {
      const due = Number(rule.dueDays ?? -1);
      if (rule.dueDays === undefined || !Number.isInteger(due) || due < 0 || due > 365) errors.dueDays = "Between 0 and 365 days.";
    }
    if (item.billing !== "monthly" && item.inactivityDeactivateDays !== undefined && (!Number.isInteger(item.inactivityDeactivateDays) || item.inactivityDeactivateDays < 0 || item.inactivityDeactivateDays > 365)) {
      errors.inactivityDeactivateDays = "Enter whole days between 0 and 365.";
    }
    if (item.billing !== "monthly" && (item.inactivityDeactivateDays ?? 0) > 0 && item.inactivityCountdownDays !== undefined && (!Number.isInteger(item.inactivityCountdownDays) || item.inactivityCountdownDays < 0 || item.inactivityCountdownDays > 365)) {
      errors.inactivityCountdownDays = "Enter whole days between 0 and 365.";
    }
  }
  // How customers buy it: all three together (package.md decision 7). An older package without them may stay as it is.
  if (item.billing || item.portalUploads !== undefined || item.paymentOptions?.length) {
    if (!item.billing) errors.billing = "Choose how this package is billed.";
    if (item.portalUploads === undefined) errors.portalUploads = "Choose whether the client sends files in the portal.";
    if (item.billing !== "monthly" && !item.paymentOptions?.length) errors.paymentOptions = "Tick at least one way to pay.";
  }
  // A monthly package (src/docs/monthlypackage.md); the portal backend checks the same rules again (servicePlanPricing.js).
  const m = item.billing === "monthly" ? item.monthly : undefined;
  if (m) {
    const whole = (value: unknown, min: number, max: number) => Number.isInteger(value) && Number(value) >= min && Number(value) <= max;
    if (!m.billingOptions.length) errors.monthlyCycles = "Tick at least one billing cycle.";
    else if (m.billingOptions.some(option => !(option.discountPercent >= 0 && option.discountPercent < 100))) errors.monthlyCycles = "Discounts are from 0 up to 99%.";
    if (!whole(m.maxTenureMonths, 1, 12)) errors.monthlyLength = "From 1 to 12 months.";
    else if (m.billingOptions.some(option => CYCLE_MONTHS[option.billingCycle] > m.maxTenureMonths)) errors.monthlyLength = "Must not be shorter than a ticked billing cycle.";
    if (item.portalUploads && m.uploadsPerMonth !== null && m.uploadsPerMonth !== undefined && !whole(m.uploadsPerMonth, 1, 31)) errors.monthlyUploads = "From 1 to 31 updates a month, or unlimited.";
    if (item.portalUploads && (item.paymentDueDays ?? 0) > 0 && m.graceUploadRule === "limited" && !whole(m.graceUploadLimit, 1, 100)) errors.graceUploadLimit = "From 1 to 100 uploads.";
    if (m.preDueReminderDays !== undefined && !whole(m.preDueReminderDays, 0, 30)) errors.preDueReminderDays = "From 0 to 30 days.";
    if ((item.paymentDueDays ?? 0) > 0 && m.graceReminderDays !== undefined && !whole(m.graceReminderDays, 0, 365)) errors.graceReminderDays = "From 0 to 365 days.";
  }
  const design = packageDesignSchema.safeParse(item.design);
  if (!design.success) for (const issue of design.error.issues) errors[`design.${String(issue.path[0])}`] ??= issue.message;
  if (offer) {
    const normal = item.discountedPrice;
    if (!offer.title.trim()) errors.offerTitle = "Enter the offer name.";
    if (offer.offerPrice === "") errors.offerPrice = "Enter the offer price.";
    else if (!(Number(offer.offerPrice) >= 0) || Number(offer.offerPrice) >= normal) errors.offerPrice = `Must be below the normal price (${rupee(normal)}).`;
    let end = NaN;
    try { end = Date.parse(indiaInputToUtc(offer.endsAt, true)); } catch { /* reported below */ }
    if (!Number.isFinite(end) || (offer.status === "published" && end <= now)) errors.endsAt = "Choose a date and time in the future.";
    for (const key of ["reserveWindowHours", "reservationHoldHours"] as const) {
      const value = hours(offer[key]);
      if (value !== undefined && !(Number.isInteger(value) && value >= 1 && value <= 720)) errors[key] = "Between 1 and 720 hours.";
    }
    if (offer.status === "published" && item.status !== "published") errors.packageStatus = "Change to 'Show on the website' so the offer can go live.";
  }
  return { ...errors, ...extra };
}

// The list's filter and sort (lib/package-list.ts, owner decisions 12 Nov 2026): type and category chips only for what the open
// tab has, and a sort that opens by "Recently modified" and then remembers the admin's last pick (lib/package-sort-memory.ts).
type FormSectionId = "package" | "offer" | "display" | "design";
const ERROR_FIELD_META: Record<string, { label: string; section: FormSectionId }> = {
  name: { label: "Package name", section: "package" },
  billing: { label: "Billing", section: "package" },
  portalUploads: { label: "Portal uploads", section: "package" },
  description: { label: "Description", section: "package" },
  paymentOptions: { label: "Ways to pay", section: "package" },
  advanceValue: { label: "Minimum advance", section: "package" },
  balanceDueProgress: { label: "Due at progress (%)", section: "package" },
  uploadAllowance: { label: "Uploads allowed before payment", section: "package" },
  dueDays: { label: "Payment due days", section: "package" },
  inactivityDeactivateDays: { label: "Auto-deactivate days", section: "package" },
  inactivityCountdownDays: { label: "Deactivation countdown days", section: "package" },
  monthlyUploads: { label: "Updates a month", section: "package" },
  monthlyCycles: { label: "Billing cycles", section: "package" },
  monthlyLength: { label: "Longest length", section: "package" },
  paymentDueDays: { label: "Renewal grace days", section: "package" },
  graceUploadLimit: { label: "Max uploads in grace", section: "package" },
  preDueReminderDays: { label: "Pre-due reminder days", section: "package" },
  graceReminderDays: { label: "Grace reminder days", section: "package" },
  category: { label: "Project category", section: "package" },
  services: { label: "Add-ons pricing", section: "package" },
  regularPrice: { label: "Main price", section: "package" },
  discountedPrice: { label: "Normal / Discount price", section: "package" },
  inclusions: { label: "Included work", section: "package" },
  offerTitle: { label: "Offer name", section: "offer" },
  offerStatus: { label: "Offer status", section: "offer" },
  packageStatus: { label: "When published", section: "display" },
  offerPrice: { label: "Offer price", section: "offer" },
  endsAt: { label: "Expires at", section: "offer" },
  reserveWindowHours: { label: "Reserve opens", section: "offer" },
  reservationHoldHours: { label: "Reservation lasts", section: "offer" },
  order: { label: "Card priority", section: "display" },
  "design.eyebrow": { label: "Eyebrow text", section: "design" },
  "design.badge": { label: "Card badge", section: "design" },
  "design.heading": { label: "Main heading", section: "design" },
  "design.headingHighlight": { label: "Highlighted heading", section: "design" },
  "design.subheading": { label: "Benefits subheading", section: "design" },
  "design.tagline": { label: "Price-card tagline", section: "design" },
  "design.priceDescription": { label: "Short price description", section: "design" },
  "design.ctaLabel": { label: "Enquiry button text", section: "design" },
  "design.contactHref": { label: "Contact link", section: "design" },
};
const ADVANCED_ERROR_KEYS = new Set([
  "inactivityDeactivateDays",
  "inactivityCountdownDays",
  "paymentDueDays",
  "graceUploadLimit",
  "preDueReminderDays",
  "graceReminderDays",
]);
function errorMeta(key: string): { label: string; section: FormSectionId } {
  if (ERROR_FIELD_META[key]) return ERROR_FIELD_META[key];
  if (key.startsWith("design.")) return { label: key.replace("design.", "Design "), section: "design" };
  return { label: key, section: "package" };
}

const ADMIN_SORTS: { value: PackageSort; label: string }[] = [
  { value: "modified", label: "Recently modified" },
  { value: "added", label: "Recently added" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "price_desc", label: "Price: high to low" },
  { value: "default", label: "Display order" },
];
const noSubscription = () => () => {};
type ListLine = { row: SalesPackage; copyLine: boolean } | { draft: PackageDraft };
/** Inline list priority control: edits the package's SSOT `order` directly from the list row. */
function PriorityControl({ name, order, disabled, title, onCommit }: { name: string; order: number; disabled: boolean; title?: string; onCommit: (next: number) => Promise<void> }) {
  const [draft, setDraft] = useState<number>(order);
  const [synced, setSynced] = useState<number>(order);
  const cancelled = useRef(false);
  if (!Object.is(synced, order)) { setSynced(order); setDraft(order); }
  const submit = () => {
    if (cancelled.current) { cancelled.current = false; setDraft(order); return; }
    if (!Number.isInteger(draft) || draft < 0 || draft > 9999) { setDraft(order); return; }
    if (draft !== order) void onCommit(draft);
  };
  return <label className={s.priorityControl} title={title ?? "Card priority (lower number appears first)"}>
    <span>P</span>
    <NumberInput
      className={s.priorityInput}
      aria-label={`Priority of ${name}`}
      min={0}
      max={9999}
      step={1}
      disabled={disabled}
      value={draft}
      emptyOnBlur="revert"
      onValueChange={setDraft}
      onEmpty={() => setDraft(Number.NaN)}
      onBlur={submit}
      onKeyDown={event => {
        if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
        else if (event.key === "Escape") { cancelled.current = true; setDraft(order); event.currentTarget.blur(); }
      }}
    />
  </label>;
}

export function PackagesManager({ initial, initialPages, initialOffers, universalTerms: initialUniversalTerms, openPackageId, openOfferSlug }: { initial: SalesCatalogue; initialPages: PackagePage[]; initialOffers: Offer[]; universalTerms: string[]; openPackageId?: string; openOfferSlug?: string }) {
  const router = useNavigate();
  const searchParams = useSearchParams();
  const [catalogue, setCatalogue] = useState(initial);
  const [offers, setOffers] = useState(initialOffers);
  const [universalTerms, setUniversalTerms] = useState(initialUniversalTerms);
  const [universalTermsOpen, setUniversalTermsOpen] = useState(false);
  const [linkInclusionTerms, setLinkInclusionTerms] = useState(false);
  const [pages, setPages] = useState(initialPages);
  const [listTab, setListTab] = useState<"live" | "drafts" | "archived">("live");
  const urlPage = searchParams?.get("page") ?? "";
  const selectedPageSlug = pages.some(page => page.slug === urlPage) ? urlPage : (pages[0]?.slug ?? "");
  // The sort the admin picked this visit wins; before a pick, the one remembered in this browser (server and first paint use the default).
  const rememberedSort = useSyncExternalStore(noSubscription, () => readAdminSort(), () => ADMIN_DEFAULT_SORT);
  const [pickedSort, setPickedSort] = useState<PackageSort | null>(null);
  const listSort = pickedSort ?? rememberedSort;
  const pickSort = (sort: PackageSort) => { setPickedSort(sort); rememberAdminSort(sort); };
  const [pageDraft, setPageDraft] = useState<{ title: string; intro: string } | null>(null);
  const [pageBusy, setPageBusy] = useState(false);
  const [pageError, setPageError] = useState("");
  const [drafts, setDrafts] = useState<PackageDraft[]>(initial.drafts ?? []);
  // ?package=<id> opens its working copy when it has one, else the live package.
  // ?offer=<slug> loads that exact offer (even if expired/archived) and scrolls to 2. Offer.
  const openedDraft = openPackageId ? (initial.drafts ?? []).find(row => row.packageId === openPackageId) : undefined;
  const opened = openPackageId && !openedDraft ? initial.packages.find(row => row.id === openPackageId) : undefined;
  const openedCopy = openedDraft ? fromDraft(openedDraft, initialOffers) : undefined;
  const requestedOffer = openPackageId && openOfferSlug
    ? initialOffers.find(offer => offer.slug === openOfferSlug && (offer.packageId === openPackageId || opened?.offerSlug === offer.slug))
      ?? initialOffers.find(offer => offer.slug === openOfferSlug)
    : undefined;
  const initialItem = openedCopy?.item ?? (opened ? toItem(opened, initialOffers) : null);
  const initialOfferForm = requestedOffer
    ? (openedCopy?.form?.base?.slug === requestedOffer.slug ? openedCopy.form : formFromOffer(requestedOffer))
    : (openedCopy?.form ?? null);
  const [item, setItem] = useState<Item | null>(initialItem);
  // creating = not live yet: a new package, or a draft that was never published.
  const [creating, setCreating] = useState(!!openedDraft && !initial.packages.some(row => row.id === openPackageId));
  const [offerForm, setOfferForm] = useState<OfferForm | null>(initialOfferForm);
  // The working copy's version (0 = no copy saved yet); a save or publish from an older one is refused.
  const [draftVersion, setDraftVersion] = useState(openedDraft?.version ?? 0);
  const [baseline, setBaseline] = useState(initialItem ? JSON.stringify({ next: initialItem, form: initialOfferForm }) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(openedCopy?.dropped ? ENDED_NOTE : "");
  // After a refused Save, the marked fields follow every change until they are right.
  const [tried, setTried] = useState(false);
  const [message, setMessage] = useState("");
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [previewState, setPreviewState] = useState<ReservationPreview>("normal");
  const [newCategory, setNewCategory] = useState(false);
  const [categoryNote, setCategoryNote] = useState("");
  const [editCategory, setEditCategory] = useState(false);
  const [addOnDialog, setAddOnDialog] = useState<{ edit?: AddOn } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [designOpen, setDesignOpen] = useState(false);
  const [syncModal, setSyncModal] = useState<{
    packageId: string;
    packageName: string;
    changes: Array<{
      key: "preDueReminderDays" | "graceReminderDays";
      label: string;
      oldValue: number;
      newValue: number;
      changedAt: string;
    }>;
    selectedChangeKeys: Array<"preDueReminderDays" | "graceReminderDays">;
    orders: Array<{
      orderId: string;
      clientName: string;
      clientEmail: string;
      orderTitle: string;
      status: string;
      servicePlanStatus: string | null;
      isMonthly: boolean;
      currentPreDueReminderDays: number | null;
      currentGraceReminderDays: number | null;
      createdAt?: string;
    }>;
    selectedIds: string[];
    fromPurchaseAt: string;
    busy: boolean;
    error: string;
  } | null>(null);
  const now = useServerTime();
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  const snapshot = (next: Item | null, form: OfferForm | null) => JSON.stringify({ next, form });
  const dirty = !!item && snapshot(item, offerForm) !== baseline;

  // A package is priced from its category and add-on services (package-price-builder.tsx, lib/package-pricing.ts); the portal
  // backend reads the real prices and freezes them on save. A monthly package's parts make its monthly price (owner decision
  // 11 Nov 2026). A package saved before this keeps its typed price.
  const addOns = catalogue.addOns ?? [];
  const savedRow = item?.id ? catalogue.packages.find(row => row.id === item.id) : undefined;
  const savedPricing: SavedPricing = savedRow?.pricing ? { category: savedRow.category, pricing: savedRow.pricing } : undefined;
  const autoPriced = !!item && !!item.billing && item.services !== undefined;
  const categoryEntry = item ? (catalogue.categories ?? []).find(row => row.category === item.category) : undefined;
  const auto = autoPriced && item && item.category ? previewPrice({ category: item.category, basePrice: categoryEntry?.basePrice, categoryTerms: categoryEntry?.terms ?? [], choices: item.services ?? [], addOns, saved: savedPricing, refresh: item.repriceFromCurrent === true, refreshServiceIds: item.repriceServiceIds }) : null;
  const autoErrors: Errors = auto?.problems.length ? { services: auto.problems[0] } : {};
  const autoTotal = auto?.total ?? null;
  // The main price follows the parts. The discount price follows it while there is no discount, so a new package starts without one.
  // (State is adjusted while rendering, guarded so it settles at once: no effect and no extra paint with a stale price.)
  if (item && autoPriced && autoTotal !== null && item.regularPrice !== autoTotal) {
    setItem({ ...item, regularPrice: autoTotal, discountedPrice: item.discountedPrice === item.regularPrice ? autoTotal : item.discountedPrice });
  }

  // The offer the package form edits: its running offer, else its latest draft. Every other one is history.
  const ownOffers = (id: string, list = offers) => list.filter(offer => offer.packageId === id);
  const currentOffer = (id: string, list = offers) => {
    if (!id || now === null) return undefined;
    const own = ownOffers(id, list);
    return own.find(offer => offerRunning(offer, now)) ?? own.filter(offer => offer.status === "draft").sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt))[0];
  };
  // Opening a package from a link (?package=) loads its offer once the clock is known; a working copy or explicit ?offer= has its own.
  const loadedFor = useRef<string | null>(openedDraft ? openedDraft.packageId : (requestedOffer && opened ? opened.id : null));
  const packageSectionRef = useRef<HTMLElement | null>(null);
  const offerSectionRef = useRef<HTMLElement | null>(null);
  const displaySectionRef = useRef<HTMLElement | null>(null);
  const designSectionRef = useRef<HTMLElement | null>(null);
  const scrolledForOffer = useRef<string | null>(null);
  useEffect(() => {
    if (!openOfferSlug || !item || !offerSectionRef.current || scrolledForOffer.current === openOfferSlug) return;
    scrolledForOffer.current = openOfferSlug;
    offerSectionRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [openOfferSlug, item]);
  function focusErrorField(key: string) {
    const needsExpand = key.startsWith("design.") || ADVANCED_ERROR_KEYS.has(key);
    if (key.startsWith("design.")) setDesignOpen(true);
    if (ADVANCED_ERROR_KEYS.has(key)) setAdvancedOpen(true);
    const locate = () => {
      const marker = document.querySelector<HTMLElement>(`[data-error-field="${CSS.escape(key)}"]`);
      if (!marker) return;
      const host = marker.closest<HTMLElement>(".admin-field, [role='group'], section") ?? marker;
      host.scrollIntoView({ behavior: "smooth", block: "center" });
      const target = host.querySelector<HTMLElement>("input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [contenteditable='true']");
      target?.focus({ preventScroll: true });
    };
    requestAnimationFrame(() => (needsExpand ? requestAnimationFrame(locate) : locate()));
  }
  type ModeSnapshot = Pick<Item, "category" | "services" | "pricing" | "repriceFromCurrent" | "regularPrice" | "discountedPrice" | "inclusions" | "terms">;
  // Temporary in-session cache for Manual <-> Automatic switching before Save/Publish/Discard.
  const modeCacheRef = useRef<{ manual?: ModeSnapshot; automatic?: ModeSnapshot }>({});
  useEffect(() => {
    if (!item || creating || now === null || loadedFor.current === item.id) return;
    loadedFor.current = item.id;
    const current = currentOffer(item.id);
    const form = current ? formFromOffer(current) : null;
    setOfferForm(form); setBaseline(snapshot(item, form));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once per opened package when the clock is ready
  }, [item?.id, creating, now]);
  const { guard: guardUnsaved, dialog: unsavedDialog } = useUnsavedGuard({
    dirty,
    busy,
    saveLabel: "Save draft",
    discardLabel: "Discard changes",
    onSave: () => saveDraft(),
    onDiscard: () => show(null, null, false, 0),
  });

  function show(config: Item | null, form: OfferForm | null, isNew: boolean, version: number, note = "") {
    loadedFor.current = config && config.id ? config.id : null;
    modeCacheRef.current = {};
    setItem(config); setCreating(isNew); setOfferForm(form); setDraftVersion(version); setBaseline(snapshot(config, form));
    setError(note); setTried(false); setMessage(""); setConfirmEnd(false);
  }
  // A package opens its working copy when it has one, else the live package and its current offer.
  function open(id: string, list = drafts, live = catalogue.packages, offerList = offers) {
    const draft = list.find(row => row.packageId === id);
    const row = live.find(entry => entry.id === id);
    if (draft) { const copy = fromDraft(draft, offerList); return show(copy.item, copy.form, !row, draft.version, copy.dropped ? ENDED_NOTE : ""); }
    if (!row) return show(null, null, false, 0);
    const current = now !== null ? currentOffer(id, offerList) : undefined;
    show(toItem(row, offerList), current ? formFromOffer(current) : null, false, 0);
  }
  function choose(next: SalesPackage | null, isNew = false) {
    guardUnsaved(() => {
      if (next && !isNew) return open(next.id);
      show(next ? toItem(next, []) : null, null, isNew, 0);
    });
  }
  function chooseDraft(draft: PackageDraft) {
    guardUnsaved(() => open(draft.packageId));
  }
  function update<K extends keyof Item>(key: K, value: Item[K]) {
    setItem(current => {
      if (!current) return current;
      const next = { ...current, [key]: value };
      // A new package's pre-filled heading follows its name until the admin writes their own.
      if (key === "name" && creating && current.design.heading === defaultPackageDesign(current).heading) next.design = { ...current.design, heading: defaultPackageDesign({ name: String(value) }).heading };
      return next;
    });
  }
  function setPaymentRule(patch: Partial<OneTimePaymentRule>) {
    setItem(current => current ? { ...current, paymentRule: { ...blankPaymentRule, ...(current.paymentRule ?? {}), ...patch } } : current);
  }
  // One-time is sold with payment options; monthly with its billing cycles and length (package.md decision 7).
  function chooseBilling(billing: SalesPackage["billing"]) {
    setError("");
    // The price method stays as it is (automatic or manual, both for one-time and monthly); a package without settings yet takes the remembered one.
    setItem(current => {
      if (!current) return current;
      const services = current.services ?? (savedRow || readPriceMode() === "manual" ? undefined : []);
      const rule = current.paymentRule ?? { ...blankPaymentRule };
      const next: Item = { ...current, billing, services, ...(billing === "monthly"
        ? { paymentOptions: undefined, monthly: current.monthly ?? { ...blankMonthly }, offerExtraPrice: 0,
            paymentRule: rule.balanceDueBasis === "progress" ? { ...rule, balanceDueBasis: "days" } : rule }
        : { paymentOptions: current.paymentOptions?.length ? current.paymentOptions : ["full"], monthly: undefined, paymentDueDays: 0, graceEndAction: undefined,
            paymentRule: rule, inactivityDeactivateDays: current.inactivityDeactivateDays ?? 0, inactivityCondition: current.inactivityCondition ?? "incomplete", inactivityCountdownDays: current.inactivityCountdownDays ?? 3 }) };
      return services === undefined ? withTypedCategory(next) : next;
    });
  }
  // The category of a package whose price is typed (manual or monthly): the portal still starts its projects from it. The
  // first active category in display order is used; a category already chosen is kept.
  const defaultCategory = () => [...(catalogue.categories ?? [])].filter(row => row.status !== "archived")
    .sort((a, b) => (a.sortOrder ?? 9999) - (b.sortOrder ?? 9999))[0]?.category ?? "";
  const withTypedCategory = <T extends { category: string }>(row: T): T => row.category ? row : { ...row, category: defaultCategory() };
  // Any package (new or saved) can choose or switch how it is priced.
  // Before saving, switching modes caches the current mode's scope/prices/inclusions/terms and starts the target mode clean
  // (or restores it if already edited in this session). Save draft / Publish / Discard clears this cache permanently.
  function choosePriceMode(mode: PriceMode) {
    rememberPriceMode(mode);
    setItem(current => {
      if (!current) return current;
      const currentMode: PriceMode = current.services !== undefined ? "automatic" : "manual";
      if (mode === currentMode) return current;
      modeCacheRef.current[currentMode] = {
        category: current.category,
        services: current.services ? current.services.map(row => ({ ...row })) : undefined,
        pricing: current.pricing,
        repriceFromCurrent: current.repriceFromCurrent,
        regularPrice: current.regularPrice,
        discountedPrice: current.discountedPrice,
        inclusions: [...current.inclusions],
        terms: [...current.terms],
      };
      const cached = modeCacheRef.current[mode];
      const next: Item = cached
        ? {
            ...current,
            category: cached.category,
            services: cached.services ? cached.services.map(row => ({ ...row })) : undefined,
            pricing: cached.pricing,
            repriceFromCurrent: cached.repriceFromCurrent,
            regularPrice: cached.regularPrice,
            discountedPrice: cached.discountedPrice,
            inclusions: [...cached.inclusions],
            terms: [...cached.terms],
          }
        : {
            ...current,
            repriceFromCurrent: undefined,
            services: mode === "automatic" ? [] : undefined,
            pricing: undefined,
            regularPrice: 0,
            discountedPrice: 0,
            inclusions: [],
            terms: [],
          };
      return mode === "manual" ? withTypedCategory(next) : next;
    });
  }
  function changeCategory(value: string) {
    const kept = item?.services ? choicesForCategory(item.services, value, addOns, savedPricing) : undefined;
    const dropped = item?.services && kept ? item.services.length - kept.length : 0;
    setCategoryNote(dropped ? dropped + (dropped === 1 ? " add-on was" : " add-ons were") + " not offered for this category and removed." : "");
    setItem(current => current ? { ...current, category: value, ...(kept ? { services: kept } : {}) } : current);
  }
  function toggleService(addOn: AddOn, on: boolean) {
    setItem(current => {
      if (!current?.services) return current;
      const services = on ? [...current.services.filter(row => row.featureId !== addOn.id), { featureId: addOn.id, quantity: 1 }] : current.services.filter(row => row.featureId !== addOn.id);
      // The included work names each ticked add-on once (with its number when sold by quantity), and drops it again when it is unticked.
      const inclusions = on ? [...current.inclusions.filter(line => line.trim() && !isAddOnLine(line, addOn.name)), addOnLine(addOn.name, 1, addOn.isQuantityBased)] : current.inclusions.filter(line => !isAddOnLine(line, addOn.name));
      return { ...current, services, inclusions };
    });
  }
  // A new number also changes the add-on's line in the included work. The name comes from the price preview (the saved name for a saved add-on).
  function setQuantity(id: string, quantity: number) {
    const priced = auto?.lines.find(row => row.featureId === id);
    setItem(current => current?.services ? {
      ...current,
      services: current.services.map(row => row.featureId === id ? { ...row, quantity } : row),
      inclusions: priced ? current.inclusions.map(line => isAddOnLine(line, priced.name) ? addOnLine(priced.name, quantity, priced.isQuantityBased) : line) : current.inclusions,
    } : current);
  }
  // An add-on made, changed or deleted in its dialog: the list is read again; a new one is ticked when this category offers it,
  // and an edited one that is already selected refreshes its inclusion line and live price/details in this form.
  async function addOnChanged(result: { id: string; removed?: boolean }) {
    const editedBefore = addOnDialog?.edit;
    const isNew = !editedBefore;
    setAddOnDialog(null);
    // A deleted add-on leaves this form too, unless the saved package holds it (it then keeps it as it was saved, marked as no longer offered).
    const gone = result.removed ? addOns.find(row => row.id === result.id) : undefined;
    if (gone && !savedPricing?.pricing?.services.some(row => row.featureId === gone.id)) toggleService(gone, false);
    const fresh = await reloadCatalogue();
    const freshAddOns = fresh?.addOns ?? [];
    const target = !result.removed ? freshAddOns.find(row => row.id === result.id) : undefined;
    if (isNew) {
      if (target && item?.category && item.services && addOnOffered(target, item.category)) toggleService(target, true);
      return;
    }
    if (target && editedBefore) {
      setItem(current => {
        if (!current?.services) return current;
        const choice = current.services.find(row => row.featureId === target.id);
        if (!choice) return current;
        const frozenRow = savedPricing?.pricing?.services.find(row => row.featureId === target.id);
        const nameUpdates = [
          { oldName: editedBefore.name, name: target.name, quantity: choice.quantity, isQuantityBased: target.isQuantityBased },
          ...(frozenRow && frozenRow.name.trim().toLowerCase() !== editedBefore.name.trim().toLowerCase()
            ? [{ oldName: frozenRow.name, name: target.name, quantity: choice.quantity, isQuantityBased: target.isQuantityBased }]
            : []),
        ];
        const inclusions = syncInclusionLines(current.inclusions, nameUpdates);
        const repriceServiceIds = frozenRow && !current.repriceServiceIds?.includes(target.id)
          ? [...(current.repriceServiceIds ?? []), target.id]
          : current.repriceServiceIds;
        return { ...current, inclusions, repriceServiceIds };
      });
    }
  }
  function setMonthly(part: Partial<PackageMonthly>) { setItem(current => current?.monthly ? { ...current, monthly: { ...current.monthly, ...part } } : current); }
  function design<K extends keyof PackageDesign>(key: K, value: string) { setItem(current => current ? { ...current, design: { ...current.design, [key]: value } } : current); }
  function offerField<K extends keyof OfferForm>(key: K, value: OfferForm[K]) { setOfferForm(current => current ? { ...current, [key]: value } : current); }
  // Pages that still exist; a package showing none of them is flagged in the list and editor.
  const shownOn = (row: SalesPackage) => (row.pages || []).filter(slug => pages.some(page => page.slug === slug));
  async function reloadCatalogue(): Promise<SalesCatalogue | null> {
    const reload = await fetch("/api/packages", { cache: "no-store" });
    if (!reload.ok) return null;
    const next = await reload.json() as SalesCatalogue;
    setAdminCache("sales:catalogue", next, { domain: "sales" });
    setCatalogue(next); setDrafts(next.drafts ?? []);
    return next;
  }
  async function deletePackage(row: SalesPackage, hasDraft: boolean) {
    const stateNote = row.status === "published" ? " It is live and will disappear from the website." : "";
    const draftNote = hasDraft ? " Its draft in progress will be deleted too." : "";
    if (!(await confirm({
      title: "Force delete package?",
      dangerTitle: true,
      message: <>Force delete <strong>&ldquo;{row.name}&rdquo;</strong> permanently? It will be removed from the package catalogue.{stateNote}{draftNote} Existing customer projects, orders, invoices and payments will stay safe.</>,
      confirmLabel: "Delete permanently",
    }))) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/packages", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ packageId: row.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The package could not be deleted. Please try again.");
      // The portal response is the source of truth. This is not an optimistic removal.
      setCatalogue(current => ({ ...current, packages: current.packages.filter(item => item.id !== row.id) }));
      setDrafts(current => current.filter(draft => draft.packageId !== row.id));
      setMessage(`"${row.name}" was deleted permanently.`);
      if (!await reloadCatalogue()) setError("Package deleted. Reload the page to refresh the catalogue.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The package could not be deleted. Please try again."); }
    finally { setBusy(false); }
  }
  async function changePackageStatus(row: SalesPackage, action: "published" | "archived") {
    const publishing = action === "published";
    if (!(await confirm({
      title: `${publishing ? "Publish" : "Archive"} package?`,
      message: `${publishing ? "Publish" : "Archive"} "${row.name}"?${publishing ? " It will be available on the website." : " It will be hidden from new customers."}`,
      confirmLabel: publishing ? "Publish" : "Archive",
      variant: "primary",
    }))) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/packages/lifecycle", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ packageId: row.id, action }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The package status could not be changed. Please try again.");
      // The portal applies the existing package-save rules to its current row.
      // Keep the quoted list shape until the authoritative catalogue reloads.
      setCatalogue(current => ({ ...current, packages: current.packages.map(item => item.id === row.id ? { ...item, status: action } : item) }));
      setMessage(`"${row.name}" was ${publishing ? "published" : "archived"}.`);
      if (!await reloadCatalogue()) setError(`Package ${publishing ? "published" : "archived"}. Reload the page to refresh the catalogue.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The package status could not be changed. Please try again."); }
    finally { setBusy(false); }
  }
  async function changePackageOrder(row: SalesPackage, order: number) {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/packages/order", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ packageId: row.id, order }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The priority could not be updated. Please try again.");
      setCatalogue(current => ({ ...current, packages: current.packages.map(entry => entry.id === row.id ? { ...entry, order } : entry) }));
      setMessage(`Priority of "${row.name}" set to ${order}.`);
      if (!await reloadCatalogue()) setError("Priority updated. Reload the page to refresh the catalogue.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The priority could not be updated. Please try again."); }
    finally { setBusy(false); }
  }
  // A category made from the package form is selected at once and the list is read again from the portal.
  async function categorySaved(saved: SavedCategory) {
    const edited = editCategory;
    setNewCategory(false); setEditCategory(false); setCategoryNote("");
    if (!edited) update("category", saved.category);
    const entry = { ...(catalogue.categories || []).find(row => row.category === saved.category), ...saved, status: saved.status === "archived" ? "archived" as const : "active" as const };
    setCatalogue(current => ({ ...current, categories: [...(current.categories || []).filter(row => row.category !== saved.category), entry] }));
    try { if (!await reloadCatalogue()) throw new Error(); }
    catch { setCategoryNote(edited ? "Category saved. Reload the page to refresh the category list." : "Category created and selected. Reload the page to refresh the category list."); }
  }
  // Page create/delete save at once, separately from the package form.
  async function createPage() {
    if (!pageDraft) return;
    setPageBusy(true); setPageError("");
    try {
      const response = await fetch("/api/package-pages", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(pageDraft) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not create the page.");
      const created = (result as PackagePage[]).find(page => !pages.some(old => old.slug === page.slug));
      setPages(result); setPageDraft(null);
      if (created) setItem(current => current ? { ...current, pages: [...(current.pages || []), created.slug] } : current);
      router.refresh();
    } catch (cause) { setPageError(cause instanceof Error ? cause.message : "Could not create the page."); }
    finally { setPageBusy(false); }
  }
  async function deletePage(page: PackagePage) {
    const count = catalogue.packages.filter(row => row.pages?.includes(page.slug)).length;
    if (!(await confirm({
      title: "Delete package page?",
      message: <>Delete the page <strong>&ldquo;{page.title}&rdquo;</strong>? It leaves the Pricing &amp; Packages menu and its link stops working.{count ? ` It is removed from ${count} package(s); the packages themselves stay.` : ""}</>,
      confirmLabel: "Delete page",
    }))) return;
    setPageBusy(true); setPageError("");
    try {
      const response = await fetch(`/api/package-pages?slug=${encodeURIComponent(page.slug)}`, { method: "DELETE" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not delete the page.");
      setPages(result);
      // The portal already removed the page from saved packages, so the saved baseline drops it too.
      const drop = (row: Item) => ({ ...row, pages: (row.pages || []).filter(slug => slug !== page.slug) });
      setItem(current => current ? drop(current) : current);
      setBaseline(current => { if (!current) return current; const saved = JSON.parse(current); return JSON.stringify({ ...saved, next: saved.next ? drop(saved.next) : saved.next }); });
      await reloadCatalogue();
      router.refresh();
    } catch (cause) { setPageError(cause instanceof Error ? cause.message : "Could not delete the page."); }
    finally { setPageBusy(false); }
  }

  // Save draft: only the package name (and the offer name when an offer was added). Nothing goes live.
  async function saveDraft(): Promise<boolean> {
    if (!item) return false;
    setTried(false); setError(""); setMessage("");
    if (!item.name.trim()) { setError("Enter the package name to save a draft."); return false; }
    if (offerForm && !offerForm.title.trim()) { setError("Enter the offer name to save the offer in the draft."); return false; }
    setBusy(true);
    try {
      const response = await fetch("/api/packages/drafts", { method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save", ...(item.id ? { packageId: item.id, version: draftVersion } : {}), data: { item, offer: offerForm } }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The draft was not saved. Please try again.");
      const draft = result as PackageDraft;
      const next = { ...item, id: draft.packageId };
      setDrafts(current => [draft, ...current.filter(row => row.packageId !== draft.packageId)]);
      loadedFor.current = draft.packageId;
      modeCacheRef.current = {};
      setItem(next); setDraftVersion(draft.version); setBaseline(snapshot(next, offerForm));
      setMessage(creating ? `Draft saved. Its link /package/${draft.packageId} goes live when you publish.` : "Draft saved. The live page stays as it is until you publish the changes.");
      return true;
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The draft was not saved. Please try again."); return false; }
    finally { setBusy(false); }
  }
  // Only non-commercial monthly reminder timing preferences are syncable. Price, offers, scope,
  // terms, upload limits, renewal grace days, grace rules, and deactivation rules stay locked at purchase.
  const syncableChanges = (prevPkg: SalesPackage | undefined, nextPkg: SalesPackage) => {
    if (!prevPkg || nextPkg.billing !== "monthly") return [];
    const changedAt = formatIndiaDateTime(new Date().toISOString());
    const changes: Array<{
      key: "preDueReminderDays" | "graceReminderDays";
      label: string;
      oldValue: number;
      newValue: number;
      changedAt: string;
    }> = [];
    const prevPreDue = prevPkg.monthly?.preDueReminderDays ?? 5;
    const nextPreDue = nextPkg.monthly?.preDueReminderDays ?? 5;
    if (prevPreDue !== nextPreDue) {
      changes.push({
        key: "preDueReminderDays",
        label: "Pre-due reminder days",
        oldValue: prevPreDue,
        newValue: nextPreDue,
        changedAt,
      });
    }
    const prevGrace = prevPkg.monthly?.graceReminderDays ?? 1;
    const nextGrace = nextPkg.monthly?.graceReminderDays ?? 1;
    if (prevGrace !== nextGrace) {
      changes.push({
        key: "graceReminderDays",
        label: "Grace reminder days",
        oldValue: prevGrace,
        newValue: nextGrace,
        changedAt,
      });
    }
    return changes;
  };
  async function applySyncToOrders() {
    if (!syncModal || !syncModal.selectedIds.length || !syncModal.selectedChangeKeys.length) return;
    setSyncModal(curr => (curr ? { ...curr, busy: true, error: "" } : null));
    try {
      const response = await fetch("/api/packages/sync-orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          packageId: syncModal.packageId,
          orderIds: syncModal.selectedIds,
          fields: syncModal.selectedChangeKeys,
        }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not sync active orders.");
      const count = Number(result.updatedCount ?? syncModal.selectedIds.length);
      setMessage(`Package published and selected reminder timing synced to ${count} active order${count === 1 ? "" : "s"}.`);
      setSyncModal(null);
    } catch (cause) {
      setSyncModal(curr => (curr ? { ...curr, busy: false, error: cause instanceof Error ? cause.message : "Could not sync active orders." } : null));
    }
  }
  // Publish: everything is checked, then the package (portal) and its offer (website) are written, and the
  // working copy is removed. An offer still marked draft is not published; it stays in the copy.
  async function send(next: Item, form: OfferForm | null, isNew: boolean, done: string, draft?: { version: number; keepOffer?: OfferForm }, reopen = false) {
    const previousLivePkg = !isNew ? catalogue.packages.find(row => row.id === next.id) : undefined;
    setBusy(true); setError(""); setMessage("");
    try {
      const config = { ...next, inclusions: lines(next.inclusions), terms: lines(next.terms),
        ...(next.billing === "monthly" && next.monthly ? { monthly: { ...next.monthly, uploadsPerMonth: next.portalUploads ? next.monthly.uploadsPerMonth ?? null : null } } : {}) };
      const offerPart = form ? { creating: !form.base, offer: offerPayload(form, next), notifySubscribers: form.notifySubscribers } : undefined;
      const response = await fetch("/api/packages", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ item: config, creating: isNew, ...(offerPart ? { offer: offerPart } : {}), ...(draft ? { draft } : {}) }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Nothing was published. Please try again.");
      const saved = toItem(result.package as SalesPackage);
      if (isNew && saved.billing === "one_time") rememberPriceMode(saved.pricing ? "automatic" : "manual");
      setCatalogue(current => ({ ...current, packages: current.packages.some(row => row.id === saved.id) ? current.packages.map(row => row.id === saved.id ? { ...row, ...(result.package as SalesPackage) } : row) : [...current.packages, result.package as SalesCatalogue["packages"][number]] }));
      let savedForm = form;
      let offerList = offers;
      if (result.offer) {
        const offer = result.offer as Offer;
        offerList = [...offers.filter(row => row.slug !== offer.slug), offer];
        setOffers(offerList);
        savedForm = offer.status === "archived" ? null : formFromOffer(offer);
      }
      const keptDraft = result.draft as PackageDraft | null;
      if (draft && !result.offerError) {
        setDrafts(current => [...(keptDraft ? [keptDraft] : []), ...current.filter(row => row.packageId !== saved.id)]);
        setDraftVersion(keptDraft?.version ?? 0);
        if (keptDraft) savedForm = draft.keepOffer ?? null;
      }
      loadedFor.current = saved.id;
      modeCacheRef.current = {};
      setTried(false); setItem(saved); setCreating(false); setOfferForm(savedForm); setBaseline(snapshot(saved, result.offerError ? form : savedForm)); setConfirmEnd(false);
      if (!result.offerError) setMessage(done.replace("{link}", `/package/${saved.id}`));
      if (result.offerError) { setOfferForm(form); setError(`Package published, offer not published: ${result.offerError} The draft is kept.`); }
      else if (result.linkError) setError(result.linkError);
      else if (result.draftError) setError(`Published, but the draft: ${result.draftError}`);
      else if (result.unsynced?.length) setError(`Package saved, but these older drafts were not updated: ${result.unsynced.join(", ")}.`);
      const fresh = await reloadCatalogue();
      // Ending an offer leaves the rest of the working copy as it was: open it again as it is now.
      if (reopen && fresh) { open(saved.id, fresh.drafts ?? [], fresh.packages, offerList); setMessage(done.replace("{link}", `/package/${saved.id}`)); }
      if (!isNew && !result.offerError) {
        const policyChanges = syncableChanges(previousLivePkg, result.package as SalesPackage);
        if (policyChanges.length > 0) {
          const previewRes = await fetch(`/api/packages/sync-orders?packageId=${encodeURIComponent(saved.id)}`, { cache: "no-store" });
          const previewData = previewRes.ok ? await previewRes.json() : null;
          const activeOrders = Array.isArray(previewData?.orders) ? previewData.orders : [];
          if (activeOrders.length > 0) {
            setSyncModal({
              packageId: saved.id,
              packageName: saved.name,
              changes: policyChanges,
              selectedChangeKeys: policyChanges.map(c => c.key),
              orders: activeOrders,
              selectedIds: activeOrders.map((o: { orderId: string }) => o.orderId),
              fromPurchaseAt: "",
              busy: false,
              error: "",
            });
          }
        }
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Nothing was published. Please try again."); }
    finally { setBusy(false); }
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); if (!item || now === null) return;
    setTried(true); setError(""); setMessage("");
    const keep = keptOffer(offerForm);
    const sending = keep ? null : offerForm;
    const nextErrors = check(item, sending, now, autoErrors);
    const otherErrorKeys = Object.keys(nextErrors).filter(k => k !== "packageStatus");
    if (otherErrorKeys.length > 0) {
      focusErrorField(otherErrorKeys[0]);
      return;
    }
    let publishItem = item;
    if (nextErrors.packageStatus) {
      const ok = await confirm({
        title: "Show package and publish offer?",
        message: "This package is currently hidden (Archived). Make it visible on the website and publish the offer together?",
        confirmLabel: "Show package & publish",
        variant: "primary",
      });
      if (!ok) {
        focusErrorField("packageStatus");
        return;
      }
      publishItem = { ...item, status: "published" };
      update("status", "published");
    }
    const running = sending?.base && offerRunning(sending.base, now);
    if (running && !(await confirm({
      title: "Update live offer page?",
      message: `This updates the live page of "${sending!.base!.title}" at once. People who already reserved keep their saved price. Publish?`,
      confirmLabel: "Publish",
      variant: "primary",
    }))) return;
    const done = !sending ? (keep ? "Package published. The offer stays in the draft until you publish it." : creating ? "Package published. Its page is {link}. No offer: customers see 2 prices." : "Changes published. Existing client agreements stay unchanged.")
      : sending.status === "published" ? "Package and offer published. The offer is live on {link} with 3 prices and the countdown."
      : "Package published. The offer is not live: customers see 2 prices.";
    void send(publishItem, sending, creating, done, { version: draftVersion, ...(keep ? { keepOffer: keep } : {}) });
  }
  // End / delete offer = archive + unlink at once via DELETE /api/offers, preserving any unsaved package edits.
  async function archiveOffer(target: Offer) {
    if (!item) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/offers", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug: target.slug }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The offer could not be deleted. Please try again.");
      const archived = result.offer as Offer;
      setOffers(current => [...current.filter(row => row.slug !== archived.slug), archived]);
      if (offerForm?.base?.slug === archived.slug) setOfferForm(null);
      setItem(current => current && current.offerSlug === archived.slug ? { ...current, offerSlug: "" } : current);
      setCatalogue(current => ({ ...current, packages: current.packages.map(row => row.id === item.id && row.offerSlug === archived.slug ? { ...row, offerSlug: "" } : row) }));
      setBaseline(current => {
        if (!current) return current;
        const saved = JSON.parse(current) as { next: Item | null; form: OfferForm | null };
        const nextItem = saved.next && saved.next.offerSlug === archived.slug ? { ...saved.next, offerSlug: "" } : saved.next;
        const nextForm = saved.form?.base?.slug === archived.slug ? null : saved.form;
        return JSON.stringify({ next: nextItem, form: nextForm });
      });
      if (result.draftCleared) {
        setDraftVersion(v => (v > 0 ? v + 1 : v));
        setDrafts(current => current.map(row => row.packageId === item.id ? { ...row, version: row.version + 1, data: { ...row.data, offer: null } } : row));
      }
      setConfirmEnd(false);
      setMessage(now !== null && offerRunning(target, now) ? "Offer ended. The package page shows 2 prices again." : `"${target.title}" was deleted.`);
      if (result.linkError) setError(result.linkError);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The offer could not be deleted. Please try again."); }
    finally { setBusy(false); }
  }
  // Discard draft: a published package goes back to what is live; a never-published one is deleted.
  async function discardDraft() {
    if (!item || !draftVersion) return;
    if (!(await confirm({
      title: creating ? "Delete draft?" : "Discard draft?",
      message: creating ? `Delete the draft "${item.name}"? It was never published, so nothing on the website changes.` : "Discard the draft? The form goes back to what is live now.",
      confirmLabel: creating ? "Delete draft" : "Discard draft",
    }))) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/packages/drafts", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete", packageId: item.id, version: draftVersion }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "The draft was not discarded. Please try again.");
      const rest = drafts.filter(row => row.packageId !== item.id);
      setDrafts(rest);
      if (creating) show(null, null, false, 0); else open(item.id, rest);
      setMessage(creating ? "Draft deleted." : "Draft discarded. The form shows the live package.");
    } catch (cause) { setError(cause instanceof Error ? cause.message : "The draft was not discarded. Please try again."); }
    finally { setBusy(false); }
  }

  // The list (owner, 9 Nov 2026): three tabs, Live / Drafts / Archived, one line per package so the admin barely
  // scrolls. Every package has at most one draft (unique packageId in the backend); its line says so and opens
  // that draft, never a new copy.
  const onSelectedPage = (row: SalesPackage) => !selectedPageSlug || shownOn(row).includes(selectedPageSlug);
  const draftOnSelectedPage = (draft: PackageDraft) => !selectedPageSlug || (Array.isArray(draft.data.item?.pages) && draft.data.item.pages.includes(selectedPageSlug));
  const liveRows = catalogue.packages.filter(row => row.status === "published" && onSelectedPage(row));
  const hiddenRows = catalogue.packages.filter(row => row.status === "draft" && onSelectedPage(row)); // older hidden packages; one with a draft shows it on its line
  const archivedRows = catalogue.packages.filter(row => row.status === "archived" && onSelectedPage(row));
  const newDrafts = drafts.filter(draft => !catalogue.packages.some(row => row.id === draft.packageId) && draftOnSelectedPage(draft));
  const changeDrafts = drafts.filter(draft => {
    const row = catalogue.packages.find(entry => entry.id === draft.packageId);
    return !!row && row.status !== "draft" && onSelectedPage(row);
  });
  const draftCount = newDrafts.length + hiddenRows.length + changeDrafts.length;
  const savedAt = (draft: PackageDraft) => draft.updatedAt ? `saved ${formatIndiaDateTime(draft.updatedAt)}` : "";
  const packageRow = (row: SalesPackage, copyLine = false) => {
    const running = now === null ? undefined : ownOffers(row.id).find(offer => offerRunning(offer, now));
    const draftOffer = !running && ownOffers(row.id).some(offer => offer.status === "draft");
    const copy = drafts.find(draft => draft.packageId === row.id);
    const draftLocked = !!copy;
    const archiveDisabled = busy || draftLocked;
    const lockedTitle = draftLocked ? "Continue or discard the draft first." : undefined;
    const onPages = shownOn(row);
    const sortedDate = listSort === "modified" ? row.updatedAt : listSort === "added" ? row.createdAt : undefined;
    const dateNote = sortedDate ? `${listSort === "modified" ? "Modified" : "Added"} ${formatIndiaDate(sortedDate)}` : "";
    const subNote = copyLine
      ? `Changes to ${row.status === "published" ? "a live" : "an archived"} package (${row.status === "published" ? "live page unchanged" : "stays hidden"})`
      : dateNote;
    const statusLabel = copyLine
      ? "Draft changes"
      : row.status === "published"
        ? (copy ? "Live (draft)" : "Live")
        : row.status === "draft"
          ? "Draft"
          : "Archived";
    const statusClass = row.status === "published" && !copyLine && !copy ? "status status-live" : "status status-draft";
    return <tr key={`${copyLine ? "copy-" : ""}${row.id}`}>
      <td>
        <strong style={{ color: "var(--pn-text)" }}>{copy && copyLine ? copy.name : row.name}</strong>
        {subNote && <div style={{ fontSize: "var(--fs-meta)", color: "var(--pn-muted)", marginTop: 2 }}>{subNote}</div>}
      </td>
      <td>{categoryLabel(catalogue.categories, row.category)}</td>
      <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>{rupee(row.discountedPrice ?? row.regularPrice)}</td>
      <td style={{ whiteSpace: "nowrap" }}>
        {running ? <span className={s.ok} title={`Ends ${formatIndiaDateTime(running.endsAt)}`}>{running.title} · {rupee(running.offerPrice)}</span>
          : draftOffer ? <span className={s.chip}>Draft</span>
          : "—"}
      </td>
      <td>{onPages.length ? onPages.map(slug => pages.find(page => page.slug === slug)?.title).filter(Boolean).join(", ") : <span className={s.warn}>No page</span>}</td>
      <td style={{ whiteSpace: "nowrap" }}><span className={statusClass} title={copy ? savedAt(copy) : undefined}>{statusLabel}</span></td>
      <td style={{ whiteSpace: "nowrap" }}>
        {!copyLine ? <PriorityControl name={row.name} order={row.order} disabled={busy || draftLocked} title={lockedTitle} onCommit={next => changePackageOrder(row, next)} /> : "—"}
      </td>
      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
        <div style={{ display: "inline-flex", gap: 12, alignItems: "center" }}>
          <button type="button" className="admin-action" onClick={() => choose(row)}>{copy ? "Continue draft →" : "Edit →"}</button>
          {!copyLine && <button type="button" className="admin-action" onClick={() => choose({ ...row, id: "", name: `${row.name} copy`, status: "published", order: catalogue.packages.length, offerSlug: "" }, true)}>Duplicate</button>}
          {!copyLine && row.status !== "published" && <button type="button" className="admin-action" disabled={busy || draftLocked} title={lockedTitle} onClick={() => void changePackageStatus(row, "published")}>Publish</button>}
          {!copyLine && row.status !== "archived" && <button type="button" className="admin-action" disabled={archiveDisabled} title={running ? `Archive package and end "${running.title}".` : lockedTitle} onClick={() => void changePackageStatus(row, "archived")}>Archive</button>}
          {!copyLine && <DeleteIconButton disabled={busy} ariaLabel={`Force delete ${row.name} permanently`} title="Force delete permanently" onClick={() => void deletePackage(row, draftLocked)} />}
          {!copyLine && row.status === "published" && <Link className="admin-action" href={`/package/${encodeURIComponent(row.id)}`} target="_blank" rel="noreferrer">View ↗</Link>}
        </div>
      </td>
    </tr>;
  };
  const newDraftRow = (draft: PackageDraft) => <tr key={`draft-${draft.packageId}`}>
    <td>
      <strong style={{ color: "var(--pn-text)" }}>{draft.name}</strong>
      <div style={{ fontSize: "var(--fs-meta)", color: "var(--pn-muted)", marginTop: 2 }}>New package · /package/{draft.packageId}</div>
    </td>
    <td>—</td>
    <td style={{ whiteSpace: "nowrap" }}>—</td>
    <td>—</td>
    <td>—</td>
    <td style={{ whiteSpace: "nowrap" }}><span className="status status-draft" title={savedAt(draft)}>Draft</span></td>
    <td>—</td>
    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
      <button type="button" className="admin-action" onClick={() => chooseDraft(draft)}>Edit draft →</button>
    </td>
  </tr>;
  const tabs = [["live", "Live", liveRows.length], ["drafts", "Drafts", draftCount], ["archived", "Archived", archivedRows.length]] as const;
  // The lines of the open tab, with the facts the sort needs.
  const packageLineEntry = (row: SalesPackage, copyLine = false): Entry<ListLine> => adminEntry<ListLine>({ row, copyLine }, row, shownOn(row));
  const tabLines: Entry<ListLine>[] = listTab === "live" ? liveRows.map(row => packageLineEntry(row))
    : listTab === "archived" ? archivedRows.map(row => packageLineEntry(row))
    : [...newDrafts.map(draft => draftEntry<ListLine>({ draft }, draft, pages.map(page => page.slug))),
      ...changeDrafts.map(draft => packageLineEntry(catalogue.packages.find(row => row.id === draft.packageId)!, true)),
      ...hiddenRows.map(row => packageLineEntry(row))];
  const shownLines = arrangePackages(tabLines, { type: "all", category: "all", page: "all", sort: listSort, offersOnly: false });

  if (!item) return <div style={{ display: "grid", gap: 14 }}>
    <div className={s.listTop}><p>Each package has its own page with 2 prices; an offer adds a third price and a countdown. A package has only one draft, and editing it always opens that draft.</p>
      <button className="admin-button" onClick={() => { const manual = readPriceMode() === "manual"; const fresh: SalesPackage = { ...blank, status: "published", order: catalogue.packages.length, services: manual ? undefined : [] }; choose(manual ? withTypedCategory(fresh) : fresh, true); }}>New package +</button></div>
    {message && <p role="status">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className={s.tabsBar}>
      <div className={s.tabs} role="tablist" aria-label="Packages">{tabs.map(([key, label, count]) => <button key={key} type="button" role="tab" aria-selected={listTab === key} className={listTab === key ? s.tabOn : s.tab} onClick={() => setListTab(key)}>{label} <span className={s.count}>{count}</span></button>)}</div>
      {tabLines.length > 0 && <CapsuleSelect className={s.sortSelect} ariaLabel="Sort packages" prefix="Sort:" align="right" options={ADMIN_SORTS} value={listSort} onChange={pickSort} />}
    </div>
    <div role="tabpanel" aria-label={tabs.find(([key]) => key === listTab)?.[1]}>
      {!tabLines.length ? (
        <div className="admin-panel"><p>{listTab === "live" ? "No package is live." : listTab === "drafts" ? "No drafts." : "No archived packages."}</p></div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Package Name</th>
                <th>Category</th>
                <th>Price</th>
                <th>Offer</th>
                <th>Pages</th>
                <th>Status</th>
                <th>Priority</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {shownLines.map(({ item: line }) => "draft" in line ? newDraftRow(line.draft) : packageRow(line.row, line.copyLine))}
            </tbody>
          </table>
        </div>
      )}
    </div>
    {confirmDialog}
  </div>;

  const errors: Errors = tried && now !== null ? check(item, keptOffer(offerForm) ? null : offerForm, now, autoErrors) : {};
  const err = (key: string) => errors[key] ? <span className={s.msg} data-error-field={key}>{errors[key]}</span> : null;
  const bad = (key: string) => errors[key] ? s.bad : undefined;
  const errorKeys = Object.keys(errors);
  const sectionErrorCounts: Record<FormSectionId, number> = { package: 0, offer: 0, display: 0, design: 0 };
  for (const key of errorKeys) sectionErrorCounts[errorMeta(key).section] += 1;
  const monthly = item.billing === "monthly" ? item.monthly : undefined;
  const field = (key: keyof PackageDesign, label: string, max: number, required = true, hint?: string) => <label className={`admin-field ${bad(`design.${key}`) ?? ""}`}><span>{label}{required && " *"}{hint && <InfoTip text={hint} />}</span><input aria-label={label} maxLength={max} value={item.design[key]} onChange={e => design(key, e.target.value)} />{err(`design.${key}`)}</label>;
  const savedOffer = offerForm?.base;
  const running = !!savedOffer && now !== null && offerRunning(savedOffer, now);
  const isExpiredOffer = !!savedOffer && !running && savedOffer.status === "published";
  const isArchivedOffer = !!savedOffer && savedOffer.status === "archived";
  const past = item.id ? ownOffers(item.id).filter(offer => offer.slug !== savedOffer?.slug).sort((a, b) => Date.parse(b.endsAt) - Date.parse(a.endsAt)) : [];
  const lastEnded = !offerForm ? past[0] : undefined;
  const id = creating ? item.id || idFromName(item.name) : item.id;
  const offerLink = savedOffer?.slug ?? offerSlugFromName(offerForm?.title ?? "");
  let previewEnd = NaN;
  try { previewEnd = offerForm ? Date.parse(indiaInputToUtc(offerForm.endsAt, true)) : NaN; } catch { /* not a date yet */ }
  const showOffer = !!offerForm && offerForm.offerPrice !== "" && Number.isFinite(previewEnd);
  const shown = item;
  const inclusionEntries = buildInclusionEntries(item.inclusions, auto?.lines ?? [], autoPriced);
  const termEntries = buildTermEntries({
    category: item.category,
    categoryTerms: categoryEntry?.terms ?? [],
    choices: item.services ?? [],
    addOns,
    saved: savedPricing,
    refresh: item.repriceFromCurrent === true,
    refreshServiceIds: item.repriceServiceIds,
    customTerms: lines(item.terms),
  });
  const orderedTermTexts = termEntries.map(entry => entry.text);
  // The preview shows what the customer will read: inclusions and terms in their current managed order.
  const base = packageView({ ...shown, inclusions: inclusionEntries.map(entry => entry.text), terms: orderedTermTexts, id: id });
  const view = showOffer ? offerView({ ...base, title: offerForm!.title || "Offer name", offerPrice: Number(offerForm!.offerPrice), endsAt: new Date(previewEnd).toISOString(),
    ...(hours(offerForm!.reservationHoldHours) ? { reservationHoldHours: hours(offerForm!.reservationHoldHours) } : {}) }, shown) : base;
  const includeUniversal = item.includeUniversalTerms !== false;
  const packageTerms = [...new Set([...(includeUniversal ? universalTerms : []), ...orderedTermTexts])];
  const percent = showOffer ? offerDiscountPercent(view) : 0;
  const leftMs = running ? Date.parse(savedOffer!.endsAt) - (now ?? 0) : 0;
  const rule = item.paymentRule ?? blankPaymentRule;
  const isMonthly = item.billing === "monthly";
  const paymentRuleFields = <>
    <div className="admin-field"><span>{isMonthly ? "1st cycle / Demo payment rule" : "Payment rule"} <InfoTip text={isMonthly ? "Applies only to the 1st billing cycle (after that, regular monthly + grace rules apply)." : "Controls how a customer pays for and starts this one-time package at checkout."} /></span><CapsuleSelect ariaLabel="Payment rule" value={rule.mode} onChange={value => setPaymentRule({ mode: value as OneTimePaymentMode })} options={[{ value: "current", label: isMonthly ? "Standard (pay to start)" : "Keep current system rules" }, { value: "advance", label: isMonthly ? "Advance / Token (1st cycle demo)" : "Advance payment" }, { value: "limited_uploads", label: "Limited uploads before payment" }, { value: "pay_later", label: "Pay later (uploads stay available)" }]} /></div>
    {rule.mode !== "current" && <div className={s.dep}>
      <div className="form-columns">
        {rule.mode === "advance" && <>
          <div className="admin-field"><span>Minimum advance type *</span><CapsuleSelect ariaLabel="Minimum advance type" value={rule.advanceType ?? "fixed"} onChange={value => setPaymentRule({ advanceType: value as "fixed" | "percentage" })} options={[{ value: "fixed", label: "Fixed amount (₹)" }, { value: "percentage", label: "Percentage (%)" }]} /></div>
          <label className={`admin-field ${bad("advanceValue") ?? ""}`}><span>Minimum advance * <InfoTip text="Minimum amount or percentage the customer must pay at checkout to start the project." /></span><NumberInput aria-label="Minimum advance" min={0.01} max={(rule.advanceType ?? "fixed") === "percentage" ? 100 : 10000000} step="0.01" value={rule.advanceValue ?? Number.NaN} onValueChange={n => setPaymentRule({ advanceValue: n })} onEmpty={() => setPaymentRule({ advanceValue: undefined })} />{err("advanceValue")}</label>
          {!isMonthly && <>
            <div className="admin-field"><span>Balance due based on *</span><CapsuleSelect ariaLabel="Balance due based on" value={rule.balanceDueBasis ?? "days"} onChange={value => setPaymentRule({ balanceDueBasis: value as "days" | "progress" })} options={[{ value: "days", label: "Days (from project creation)" }, { value: "progress", label: "Project progress (%)" }]} /></div>
            {(rule.balanceDueBasis ?? "days") === "progress" && <label className={`admin-field ${bad("balanceDueProgress") ?? ""}`}><span>Due at progress (%) * <InfoTip text="Balance due timer starts once the project reaches this completion percentage." /></span><NumberInput aria-label="Due at progress (%)" min={1} max={100} value={rule.balanceDueProgress ?? Number.NaN} onValueChange={n => setPaymentRule({ balanceDueProgress: n })} onEmpty={() => setPaymentRule({ balanceDueProgress: undefined })} />{err("balanceDueProgress")}</label>}
          </>}
        </>}
        {rule.mode === "limited_uploads" && <label className={`admin-field ${bad("uploadAllowance") ?? ""}`}><span>Uploads allowed before payment *</span><NumberInput aria-label="Pre-payment upload allowance" min={1} max={10000} value={rule.uploadAllowance ?? Number.NaN} onValueChange={n => setPaymentRule({ uploadAllowance: n })} onEmpty={() => setPaymentRule({ uploadAllowance: undefined })} />{err("uploadAllowance")}</label>}
        <label className={`admin-field ${bad("dueDays") ?? ""}`}><span>{rule.mode === "advance" ? (!isMonthly && (rule.balanceDueBasis ?? "days") === "progress" ? "Due after reaching progress (days) *" : "Balance due after (days) *") : "Payment due after (days) *"} <InfoTip text={rule.mode === "advance" && !isMonthly && (rule.balanceDueBasis ?? "days") === "progress" ? "Days after reaching the target progress % (0 = due immediately). Payment reminders run automatically from this due date." : isMonthly ? "Days from 1st cycle start to pay the remaining 1st cycle bill. Payment reminders run automatically from this due date." : "Days from project creation to pay the due amount. Payment reminders run automatically from this due date."} /></span><NumberInput aria-label="Payment due days" min={0} max={365} value={rule.dueDays ?? Number.NaN} onValueChange={n => setPaymentRule({ dueDays: n })} onEmpty={() => setPaymentRule({ dueDays: undefined })} />{err("dueDays")}</label>
        {!isMonthly && rule.mode === "advance" && (
          <label className="admin-field"><span>Auto-deactivate if balance stays unpaid (days) <InfoTip text="0 = off (uploads stay locked & progress capped only). Days after balance due date to auto-deactivate and fire Project Deactivated." /></span><NumberInput aria-label="Advance balance overdue deactivate days" min={0} max={365} value={rule.overdueDeactivateDays ?? 0} emptyOnBlur="zero" onValueChange={n => setPaymentRule({ overdueDeactivateDays: n })} /></label>
        )}
      </div>
    </div>}
  </>;

  return <>
    <button className="admin-action" disabled={busy} onClick={() => choose(null)}>← All packages</button>
    <div className={s.layout}>
      <form className={`admin-form ${s.form}`} onSubmit={save} noValidate>
        <nav className={s.jumpBar} aria-label="Package form sections">
          {([
            ["package", "1. Package", packageSectionRef],
            ["offer", "2. Offer", offerSectionRef],
            ["display", "3. Display", displaySectionRef],
            ["design", "4. Design", designSectionRef],
          ] as const).map(([secId, label, ref]) => (
            <button key={secId} type="button" className={s.jumpPill} onClick={() => {
              if (secId === "design") setDesignOpen(true);
              requestAnimationFrame(() => ref.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
            }}>
              <span>{label}</span>
              {sectionErrorCounts[secId] > 0 && <span className={s.jumpDot}>{sectionErrorCounts[secId]}</span>}
            </button>
          ))}
        </nav>
        <fieldset disabled={busy} className={s.fields}>
        {/* 1. Project */}
        {draftVersion > 0 && <p className={s.warnNote}>{creating ? "Draft: not published yet. Save draft keeps your work; Publish checks every field and makes it live." : "You are editing the draft of a published package. The live page stays as it is until you press Publish changes."}</p>}
        <section ref={packageSectionRef} className={s.sec}><div className={s.sechead}><h2>1. Package details <InfoTip text="What the client gets. Every project created from this package starts with these settings, category step, and inclusions." /></h2><span className={s.tag}>Required to publish</span></div>
          {addOnDialog && <AddOnDialog edit={addOnDialog.edit} categories={catalogue.categories ?? []} usedInPackages={addOnDialog.edit ? catalogue.packages.filter(pkg => pkg.pricing?.services.some(row => row.featureId === addOnDialog.edit!.id)).map(pkg => ({ id: pkg.id, name: pkg.name })) : undefined} onCancel={() => setAddOnDialog(null)} onChanged={addOnChanged} />}
          <div className={s.packageIntro}>
            <div className={s.introFields}>
              <label className={`admin-field ${bad("name") ?? ""}`}><span>Package name * <InfoTip text="Required to save a draft or publish. Shown on package cards, customer portal, and invoices." /></span><input aria-label="Package name" maxLength={120} value={item.name} onChange={e => update("name", e.target.value)} />{err("name")}</label>
              <div className={`admin-field ${bad("billing") ?? ""}`}><span>Billing *</span><CapsuleSelect ariaLabel="Billing" value={item.billing ?? ""} onChange={value => chooseBilling((value || undefined) as SalesPackage["billing"])} options={[...(!item.billing ? [{ value: "", label: "Not chosen yet" }] : []), { value: "one_time", label: "One-time" }, { value: "monthly", label: "Monthly" }]} />{err("billing")}</div>
              <div className={`admin-field ${bad("portalUploads") ?? ""}`}><span>Portal uploads *</span><CapsuleSelect ariaLabel="Portal uploads" value={item.portalUploads === undefined ? "" : item.portalUploads ? "yes" : "no"} onChange={value => update("portalUploads", value === "" ? undefined : value === "yes")} options={[{ value: "", label: "Choose portal access", disabled: true }, { value: "yes", label: "Yes: the client sends files in the portal" }, { value: "no", label: "No: progress updates only" }]} />{err("portalUploads")}</div>
            </div>
            <div className={`admin-field ${s.introDescription} ${bad("description") ?? ""}`}><span>Description * <InfoTip text="Shown on the package card and under the page heading. Formatting and Enter line gaps show live." /></span><VisualTextEditor ariaLabel="Description" value={item.description} onChange={value => update("description", value)} placeholder="Describe what the client gets…" minHeight={120} />{err("description")}</div>
          </div>
          <fieldset className={s.pages}><legend>How customers buy this package <InfoTip text={item.billing === "monthly" ? "A monthly package runs as a plan in the client portal. Billing starts when the client makes the first payment; they can stop any time." : "Configure checkout payment options, payment rules, and pricing for this package."} /></legend>
            {!item.billing && item.portalUploads === undefined && !item.paymentOptions?.length && <p><span className={s.warn}>Older settings</span> This package works as before. Choose these options to turn on its customize page.</p>}
            {item.billing !== "monthly" ? <>
              <div className={`${s.choices} ${s.paymentChoices}`} role="group" aria-label="Ways to pay"><span>Ways to pay *</span>
                {PACKAGE_PAYMENT_OPTIONS.map(option => <label key={option.value}><input type="checkbox" checked={!!item.paymentOptions?.includes(option.value)} onChange={e => update("paymentOptions", PACKAGE_PAYMENT_OPTIONS.map(row => row.value).filter(value => value === option.value ? e.target.checked : !!item.paymentOptions?.includes(value)))} /> {option.label}</label>)}
                {err("paymentOptions")}</div>
              {paymentRuleFields}
              <div>
                <button type="button" className={s.collapseToggle} onClick={() => setAdvancedOpen(open => !open)}>
                  <span>{advancedOpen ? "▾" : "▸"} Advanced portal &amp; inactivity rules</span>
                  <small style={{ color: "var(--pn-muted)" }}>Auto-deactivate: {item.inactivityDeactivateDays ?? 0}d</small>
                </button>
              </div>
              {advancedOpen && <>
                <div className={s.twoFields}>
                  <label className={`admin-field ${bad("inactivityDeactivateDays") ?? ""}`}><span>Auto-deactivate inactive paid project (days) <InfoTip text="0 = off. Applies only to new paid projects under 100% progress; pauses inactive projects after this many days." /></span><NumberInput aria-label="Auto-deactivate inactive paid project days" min={0} max={365} value={item.inactivityDeactivateDays ?? 0} emptyOnBlur="zero" onValueChange={n => update("inactivityDeactivateDays", n)} />{err("inactivityDeactivateDays")}</label>
                  {(item.inactivityDeactivateDays ?? 0) > 0 && (
                    <div className="admin-field"><span>Deactivate when <InfoTip text="Soft-locks uploads and fires the Project Deactivated trigger in Automated Message System." /></span><CapsuleSelect ariaLabel="Deactivate when" value={item.inactivityCondition ?? "incomplete"} onChange={value => update("inactivityCondition", value as InactivityCondition)} options={[{ value: "upload_pending", label: "Client upload pending" }, { value: "incomplete", label: "Project incomplete (< 100%)" }]} /></div>
                  )}
                </div>
                {(item.inactivityDeactivateDays ?? 0) > 0 && (
                  <label className={`admin-field ${bad("inactivityCountdownDays") ?? ""}`}><span>Show expiry/deactivation countdown (days before) <InfoTip text="Default 3 days (0 = off). Shows a countdown on the customer portal before deactivation." /></span><NumberInput aria-label="Show deactivation countdown days before" min={0} max={365} value={item.inactivityCountdownDays ?? 3} emptyOnBlur="zero" onValueChange={n => update("inactivityCountdownDays", n)} />{err("inactivityCountdownDays")}</label>
                )}
              </>}
            </> : monthly && <>
              {item.portalUploads && <div className={s.twoFields}>
                <div className={`admin-field ${bad("monthlyUploads") ?? ""}`}><span>Updates a month *</span><CapsuleSelect ariaLabel="Updates a month" value={monthly.uploadsPerMonth !== null && monthly.uploadsPerMonth !== undefined ? "limited" : "unlimited"} onChange={value => setMonthly({ uploadsPerMonth: value === "limited" ? (Number.isInteger(monthly.uploadsPerMonth) && monthly.uploadsPerMonth! > 0 ? monthly.uploadsPerMonth : 4) : null })} options={[{ value: "unlimited", label: "Unlimited" }, { value: "limited", label: "Limited" }]} />{err("monthlyUploads")}</div>
                {monthly.uploadsPerMonth !== null && monthly.uploadsPerMonth !== undefined && <label className="admin-field"><span>Number of updates a month <InfoTip text="Monthly upload quota; resets automatically at the start of every billing month." /></span><NumberInput aria-label="Number of updates a month" min={1} max={31} value={monthly.uploadsPerMonth} onValueChange={n => setMonthly({ uploadsPerMonth: n })} onEmpty={() => setMonthly({ uploadsPerMonth: Number.NaN })} /></label>}
              </div>}
              <div className={`${s.choices} ${bad("monthlyCycles") ?? ""}`} role="group" aria-label="Billing cycles"><span>Billing cycles and discount *</span>
                {CYCLES.map(cycle => { const option = monthly.billingOptions.find(row => row.billingCycle === cycle); return <label key={cycle}>
                  <input type="checkbox" checked={!!option} onChange={e => setMonthly({ billingOptions: CYCLES.flatMap(value => value === cycle ? (e.target.checked ? [{ billingCycle: cycle, discountPercent: 0 }] : []) : monthly.billingOptions.filter(row => row.billingCycle === value)) })} /> {PURCHASE_LABELS[cycle]}
                  {option && <><NumberInput aria-label={`${PURCHASE_LABELS[cycle]} discount %`} min={0} max={99} step="0.01" className={s.percent} value={option.discountPercent} onValueChange={n => setMonthly({ billingOptions: monthly.billingOptions.map(row => row.billingCycle === cycle ? { ...row, discountPercent: n } : row) })} onEmpty={() => setMonthly({ billingOptions: monthly.billingOptions.map(row => row.billingCycle === cycle ? { ...row, discountPercent: Number.NaN } : row) })} /> % off</>}
                </label>; })}
                {err("monthlyCycles")}</div>
              <label className={`admin-field ${bad("monthlyLength") ?? ""}`}><span>Longest length (months) * <InfoTip text="Maximum duration (1 to 12 months) a client can buy in one go; after that they renew/buy again." /></span><NumberInput aria-label="Longest length in months" min={1} max={12} value={monthly.maxTenureMonths} onValueChange={n => setMonthly({ maxTenureMonths: n })} onEmpty={() => setMonthly({ maxTenureMonths: Number.NaN })} />{err("monthlyLength")}</label>
              {paymentRuleFields}
              <div>
                <button type="button" className={s.collapseToggle} onClick={() => setAdvancedOpen(open => !open)}>
                  <span>{advancedOpen ? "▾" : "▸"} Advanced grace &amp; reminder rules</span>
                  <small style={{ color: "var(--pn-muted)" }}>Grace: {item.paymentDueDays ?? 0}d · Pre-due: {monthly.preDueReminderDays ?? 5}d</small>
                </button>
              </div>
              {advancedOpen && <>
                <div className={s.twoFields}>
                  <label className={`admin-field ${bad("paymentDueDays") ?? ""}`}><span>Renewal grace days <InfoTip text="Extra days after the billing due date before the plan pauses (0 = ends immediately on due date)." /></span><NumberInput aria-label="Renewal grace days" min={0} max={365} value={item.paymentDueDays ?? 0} emptyOnBlur="zero" onValueChange={n => update("paymentDueDays", n)} />{err("paymentDueDays")}</label>
                  <div className="admin-field"><span>After grace period ends <InfoTip text="Controls whether an overdue plan auto-pauses and fires Monthly Plan / Package Expired, or stays active for reminders only." /></span><CapsuleSelect ariaLabel="After grace period ends" value={monthly.graceEndAction ?? "pause_and_expire"} onChange={value => setMonthly({ graceEndAction: value as "pause_and_expire" | "keep_active" })} options={[{ value: "pause_and_expire", label: "Pause plan & trigger Expired" }, { value: "keep_active", label: "Keep active (reminders only)" }]} /></div>
                </div>
                {item.portalUploads && (item.paymentDueDays ?? 0) > 0 && <div className={s.twoFields}>
                  <div className="admin-field"><span>Uploads during grace period <InfoTip text="Controls whether clients can still upload files while renewal payment is in the grace period." /></span><CapsuleSelect ariaLabel="Uploads during grace period" value={monthly.graceUploadRule ?? "same"} onChange={value => setMonthly({ graceUploadRule: value as GraceUploadRule })} options={[{ value: "same", label: "Same as monthly limit" }, { value: "limited", label: "Limited uploads during grace" }, { value: "blocked", label: "Pause uploads during grace (view only)" }]} /></div>
                  {monthly.graceUploadRule === "limited" && <label className={`admin-field ${bad("graceUploadLimit") ?? ""}`}><span>Max uploads in grace period *</span><NumberInput aria-label="Max uploads in grace period" min={1} max={100} value={monthly.graceUploadLimit ?? Number.NaN} onValueChange={n => setMonthly({ graceUploadLimit: n })} onEmpty={() => setMonthly({ graceUploadLimit: Number.NaN })} />{err("graceUploadLimit")}</label>}
                </div>}
                <div className={s.twoFields}>
                  <label className={`admin-field ${bad("preDueReminderDays") ?? ""}`}><span>Pre-due reminder starts (days before) <InfoTip text="0 = off. Automated Message System starts sending pre-due reminders this many days before the billing date." /></span><NumberInput aria-label="Pre-due reminder days" min={0} max={30} value={monthly.preDueReminderDays ?? 5} emptyOnBlur="zero" onValueChange={n => setMonthly({ preDueReminderDays: n })} />{err("preDueReminderDays")}</label>
                  {(item.paymentDueDays ?? 0) > 0 && <label className={`admin-field ${bad("graceReminderDays") ?? ""}`}><span>Grace reminder starts (days after due) <InfoTip text="Days after the due date when Automated Message System sends grace-period reminders." /></span><NumberInput aria-label="Grace reminder days" min={0} max={365} value={monthly.graceReminderDays ?? 1} emptyOnBlur="zero" onValueChange={n => setMonthly({ graceReminderDays: n })} />{err("graceReminderDays")}</label>}
                </div>
              </>}
            </>}
          <div className={s.pricingHeader}>
          <h3 className={s.pricingTitle}>Price &amp; project scope</h3>
          {item.billing && (
            <div className="admin-field"><span>Price method * <InfoTip text="Automatic calculates the main price from the category base price + ticked add-ons (frozen on save). Manual lets you type prices directly." /></span><CapsuleSelect ariaLabel="Price method" value={autoPriced ? "automatic" : "manual"} onChange={value => choosePriceMode(value as PriceMode)} options={[{ value: "automatic", label: "Automatic: category and add-ons" }, { value: "manual", label: "Manual: typed prices" }]} /></div>)}
          {/* Only an automatic package takes its base price and add-ons from its category, so only it shows the category. A typed
              package (manual) has no category field or buttons on screen; it still saves the default category. */}
          {autoPriced && <>
            <div><div className={`admin-field ${bad("category") ?? ""}`}><span>Project category *</span><CapsuleSelect ariaLabel="Project category" disabled={running} value={item.category} onChange={changeCategory} options={[...(!item.category ? [{ value: "", label: "Choose a category" }] : []), ...categoryChoices(catalogue.categories, item.category ? [item.category] : []).map(({ category: key, label, status }) => ({ value: key, label: `${label}${status === "archived" ? " (archived)" : ""}` }))]} />
              {running && <small>Fixed while its offer runs.</small>}
              {!catalogue.categories?.length && <span className={s.msg} role="alert">The category list did not load from the portal. Reload the page; until then only a new category can be chosen.</span>}
              {categoryNote && <small role="status">{categoryNote}</small>}{err("category")}</div>
            <div>{!running && <button type="button" className="admin-action" onClick={() => { setCategoryNote(""); setNewCategory(true); }}>+ New category</button>}{" "}
              {categoryEntry && <button type="button" className="admin-action" onClick={() => { setCategoryNote(""); setEditCategory(true); }}>Edit category</button>}</div></div>
            {editCategory && categoryEntry && <ProjectCategoryDialog edit={categoryEntry} nextSortOrder={categoryEntry.sortOrder ?? 0} onCancel={() => setEditCategory(false)} onSaved={categorySaved} send={sendCategory} />}
            {newCategory && <ProjectCategoryDialog nextSortOrder={Math.min(9999, Math.max(0, ...(catalogue.categories || []).map(row => row.sortOrder || 0)) + 1)} onCancel={() => setNewCategory(false)} onSaved={categorySaved} send={sendCategory} />}
          </>}
          </div>
          {item.billing === "monthly" && autoPriced && <p className={s.note}>The prices below are for one month; every billing period is worked out from them, with its discount.</p>}
          {autoPriced ? <PackagePriceBuilder category={item.category} categoryEntry={categoryEntry} addOns={addOns} choices={item.services ?? []} saved={savedPricing}
            refresh={item.repriceFromCurrent === true} preview={auto ?? { base: null, baseFrozen: false, lines: [], total: null, problems: [], terms: [] }} regularPrice={item.regularPrice} discountedPrice={item.discountedPrice}
            error={err} bad={bad} onToggle={toggleService} onQuantity={setQuantity} onRefresh={on => setItem(current => {
              if (!current) return current;
              if (!on || !current.services) return { ...current, repriceFromCurrent: undefined };
              const updates = current.services.flatMap(choice => {
                const live = addOns.find(row => row.id === choice.featureId);
                const prevLine = auto?.lines.find(row => row.featureId === choice.featureId);
                return live && prevLine ? [{ oldName: prevLine.name, name: live.name, quantity: choice.quantity, isQuantityBased: live.isQuantityBased }] : [];
              });
              return { ...current, repriceFromCurrent: true, repriceServiceIds: undefined, inclusions: syncInclusionLines(current.inclusions, updates) };
            })}
            onDiscount={value => update("discountedPrice", value)} onNewAddOn={() => setAddOnDialog({})} onEditAddOn={row => setAddOnDialog({ edit: row })} />
          : <>
            <div className={s.cols3} role="group" aria-label="Prices">
            <label className={`admin-field ${bad("regularPrice") ?? ""}`}><span>Main price (₹{item.billing === "monthly" ? ` ${priceUnit(item)}` : ""}) * <InfoTip text="Original price shown crossed out on package and offer cards." /></span><NumberInput aria-label="Main price (₹)" min={0} max={10000000} step="0.01" value={item.regularPrice} onValueChange={n => update("regularPrice", n)} onEmpty={() => update("regularPrice", Number.NaN)} />{err("regularPrice")}</label>
            <label className={`admin-field ${bad("discountedPrice") ?? ""}`}><span>Normal price (₹{item.billing === "monthly" ? ` ${priceUnit(item)}` : ""}) * <InfoTip text="What the customer pays when no offer is running." /></span><NumberInput aria-label="Normal price (₹)" min={0} max={10000000} step="0.01" value={item.discountedPrice} onValueChange={n => update("discountedPrice", n)} onEmpty={() => update("discountedPrice", Number.NaN)} />{err("discountedPrice")}</label>
          </div></>}
          </fieldset>
          <div className="form-columns">
            <StructuredScopeList
              title="Included work *"
              titleInfo={autoPriced ? "Add-on items stay synced with their add-on settings; drag ⋮⋮ to reorder." : "Work items shown to customers and saved into each client project. Drag ⋮⋮ to reorder."}
              entries={inclusionEntries}
              emptyText="No included work items yet. Tick add-ons above or add a custom item below."
              addPlaceholder="Add custom included work…"
              addLabel="+ Add item"
              maxLength={300}
              maxItems={50}
              allowAdd={!autoPriced}
              showLockedBadge={false}
              invalid={bad("inclusions")}
              error={err("inclusions")}
              headerControl={autoPriced ? (
                <label className={s.scopeLinkToggle}>
                  <input type="checkbox" checked={linkInclusionTerms} onChange={e => setLinkInclusionTerms(e.target.checked)} />
                  <span>Move matching T&amp;C together</span>
                </label>
              ) : undefined}
              onMove={(from, to) => {
                const moved = moveInclusionWithOptionalTerms(inclusionEntries, termEntries, from, to, linkInclusionTerms);
                if (linkInclusionTerms) {
                  setItem(current => current ? { ...current, inclusions: moved.inclusions, terms: moved.termsOrder } : current);
                } else {
                  update("inclusions", moved.inclusions);
                }
              }}
              onAdd={text => update("inclusions", [...inclusionEntries.map(e => e.text), text])}
              onEdit={(index, nextText) => update("inclusions", inclusionEntries.map((e, i) => (i === index && !e.locked ? nextText : e.text)))}
              onRemove={index => update("inclusions", inclusionEntries.filter((e, i) => !(i === index && !e.locked)).map(e => e.text))}
            />
            <StructuredScopeList
              title="Terms & exclusions"
              titleInfo={auto && auto.terms.length > 0 ? "Category and add-on terms are locked and stay synced; drag ⋮⋮ to reorder." : "Custom terms shown on the package and offer pages. Drag ⋮⋮ to reorder."}
              entries={termEntries}
              emptyText="No terms yet. Category or add-on terms appear here automatically, or add your own below."
              addPlaceholder="Add custom term…"
              addLabel="+ Add term"
              maxLength={1500}
              maxItems={50}
              allowAdd={!autoPriced}
              onMove={(from, to) => update("terms", moveArrayItem(termEntries, from, to).map(e => e.text))}
              onAdd={text => {
                if (termEntries.some(e => e.text === text)) return;
                update("terms", [...orderedTermTexts, text]);
              }}
              onEdit={(index, nextText) => {
                const target = termEntries[index];
                if (!target || target.locked) return;
                update("terms", orderedTermTexts.map((t, i) => (i === index ? nextText : t)));
              }}
              onRemove={index => {
                const target = termEntries[index];
                if (!target || target.locked) return;
                update("terms", orderedTermTexts.filter((_, i) => i !== index));
              }}
            />
          </div>
          <div className={s.row} style={{ justifyContent: "space-between", alignItems: "center", marginTop: 6 }}>
            <label style={{ display: "inline-flex", gap: 8, alignItems: "center", cursor: "pointer", fontSize: "var(--fs-ui)", fontWeight: 600 }}>
              <input type="checkbox" checked={item.includeUniversalTerms !== false} onChange={e => update("includeUniversalTerms", e.target.checked)} />
              <span>Include Universal Terms &amp; Conditions</span>
            </label>
            <button type="button" className="admin-action" onClick={() => setUniversalTermsOpen(true)}>View / Edit Universal T&amp;C</button>
          </div>
        </section>
        <UniversalTermsModal open={universalTermsOpen} terms={universalTerms} onClose={() => setUniversalTermsOpen(false)} onSaved={setUniversalTerms} />

        {/* 2. Offer */}
        <section ref={offerSectionRef} className={s.sec}><div className={s.sechead}><h2>2. Offer</h2><span className={running ? s.tagRun : isExpiredOffer || isArchivedOffer || lastEnded ? s.tagEnd : s.tagOpt}>{running ? "Running" : offerForm ? (savedOffer ? (isExpiredOffer ? "Expired" : isArchivedOffer ? "Archived" : "Draft") : "Being added") : lastEnded ? "Ended" : "Optional"}</span></div>
          {!offerForm && !lastEnded && <div className={s.emptyOffer}><p><b>No offer on this package.</b> The package page shows 2 prices (main crossed out + normal price) and no countdown. You can save the package without touching anything here.</p><button type="button" className="admin-action" onClick={() => setOfferForm(blankOffer())}>+ Add offer</button></div>}
          {!offerForm && lastEnded && <>
            <p className={s.warnNote}>The last offer &quot;{lastEnded.title}&quot; {lastEnded.status === "archived" ? "was ended" : `ended on ${formatIndiaDateTime(lastEnded.endsAt)}`}. The page is back to 2 prices. Customers who reserved keep their price until their hold ends.</p>
            <div className={s.row}>
              <button type="button" className="admin-action" onClick={() => setOfferForm(blankOffer())}>+ Start new offer</button>
              <button type="button" className="admin-action" onClick={() => setOfferForm(formFromOffer(lastEnded))}>Edit offer</button>
              {lastEnded.status !== "archived" && <DangerButton disabled={busy} onClick={async () => {
                if (await confirm({
                  title: "Delete offer?",
                  message: `Delete "${lastEnded.title}"? It leaves the website and is unlinked from this package. People who already reserved keep their saved price.`,
                  confirmLabel: "Delete offer",
                })) void archiveOffer(lastEnded);
              }}>Delete offer</DangerButton>}
            </div>
          </>}
          {offerForm && <div className={s.offerBox}>
            {running && <p className={s.idline}><span className={s.tagRun}>Running</span> Ends in <b>{Math.floor(leftMs / 86400000)}d {Math.floor(leftMs / 3600000) % 24}h</b>. Edit and save to update the live page. <Link className="admin-action" href={`/admin/offers/targets/${encodeURIComponent(savedOffer!.slug)}`}>Target people →</Link></p>}
            {(isExpiredOffer || isArchivedOffer) && <p className={s.warnNote}>Editing {isArchivedOffer ? "archived" : "ended"} offer &ldquo;{savedOffer!.title}&rdquo;. Set a future expiry date and Published status to run it again{isArchivedOffer ? "." : ", or delete it to remove it from this package."} Existing reservations keep their frozen price.</p>}
            <div className="form-columns">
              <label className={`admin-field ${bad("offerTitle") ?? ""}`}><span>Offer name * <InfoTip text="Shown on the offer card, sticky countdown bar, campaign emails, and My Offers." /></span><input aria-label="Offer name" maxLength={120} placeholder="e.g. Diwali Launch Offer" value={offerForm.title} onChange={e => offerField("title", e.target.value)} />{err("offerTitle")}</label>
              <div className={`admin-field ${bad("offerStatus") ?? ""}`}><span>Offer status * <InfoTip text="Draft keeps the offer hidden; Published makes it live on the website once the package itself is also Published." /></span><CapsuleSelect ariaLabel="Offer status" value={offerForm.status} onChange={value => offerField("status", value as OfferForm["status"])} options={[{ value: "draft", label: savedOffer ? "Draft (not on the website)" : "Draft (kept in the package draft)" }, { value: "published", label: "Published" }]} />{offerForm.status === "published" && savedOffer?.status !== "published" && <label style={{ display: "inline-flex", alignItems: "center", gap: 6, marginTop: 6, fontSize: 13 }}><input type="checkbox" checked={offerForm.notifySubscribers} onChange={e => offerField("notifySubscribers", e.target.checked)} /> Notify Offer Subscribers on publish</label>}{err("offerStatus")}</div>
            </div>
            <p className={s.idline}>Offer link: <code>/offer/{offerLink}</code> <span className={s.lock}>auto</span> <InfoTip text="Generated automatically from the offer name and never reused. Opens this package page with the offer active." /></p>
            <p className={s.inherit}>From the package: {shown.regularPrice > shown.discountedPrice ? <>main price <b>{rupee(shown.regularPrice)}</b> · normal price <b>{rupee(shown.discountedPrice)}</b></> : <>price <b>{rupee(shown.discountedPrice)}</b></>} · category, work, terms &amp; design.</p>
            <div className="form-columns">
              <label className={`admin-field ${bad("offerPrice") ?? ""}`}><span>Offer price (₹{item.billing === "monthly" ? ` ${priceUnit(item)}` : ""}) * <InfoTip text="Promotional price shown while the offer runs. Must be lower than the package normal price." /></span><input aria-label="Offer price (₹)" type="number" min={0} max={10000000} step="0.01" value={offerForm.offerPrice} onChange={e => offerField("offerPrice", e.target.value)} />{percent > 0 && <small>{`Shown as ${percent}% OFF the main price.`}</small>}{err("offerPrice")}</label>
              <label className={`admin-field ${bad("endsAt") ?? ""}`}><span>Expires at (India time / IST) * <InfoTip text="Fixed deadline in IST. Starts the live countdown; after expiry the page reverts to normal package pricing." /></span><input aria-label="Expires at (India time / IST)" type="datetime-local" value={offerForm.endsAt} onChange={e => offerField("endsAt", e.target.value)} />{err("endsAt")}</label>
            </div>
            <fieldset className={s.pages}><legend>Reservation (optional) <InfoTip text="Lets customers lock the offer price for a limited hold before the offer ends. Leave empty to use defaults." /></legend>
            <div className="form-columns">
              <label className={`admin-field ${bad("reserveWindowHours") ?? ""}`}><span>Reserve opens (hours before end) <InfoTip text={`How many hours before expiry the Reserve button appears (empty = ${DEFAULT_RESERVE_WINDOW_HOURS} hours).`} /></span><input aria-label="Reserve opens (hours before the offer ends)" type="number" min={1} max={720} placeholder={String(DEFAULT_RESERVE_WINDOW_HOURS)} value={offerForm.reserveWindowHours} onChange={e => offerField("reserveWindowHours", e.target.value)} />{err("reserveWindowHours")}</label>
              <label className={`admin-field ${bad("reservationHoldHours") ?? ""}`}><span>Reservation lasts (hours) <InfoTip text={`How long a customer's reserved price stays valid (empty = ${DEFAULT_HOLD_HOURS} hours; new reservations only).`} /></span><input aria-label="Reservation lasts (hours)" type="number" min={1} max={720} placeholder={String(DEFAULT_HOLD_HOURS)} value={offerForm.reservationHoldHours} onChange={e => offerField("reservationHoldHours", e.target.value)} />{err("reservationHoldHours")}</label>
            </div>
            </fieldset>
            <div className={s.row}>
              {!savedOffer && <button type="button" className="admin-action" onClick={() => setOfferForm(null)}>Remove offer</button>}
              {savedOffer && !running && savedOffer.status !== "draft" && <button type="button" className="admin-action" onClick={() => setOfferForm(null)}>Cancel edit</button>}
              {savedOffer && savedOffer.status !== "archived" && <DangerButton disabled={busy} onClick={() => setConfirmEnd(true)}>{running ? "End offer" : isExpiredOffer ? "Delete offer" : "Delete draft offer"}</DangerButton>}
            </div>
            <ConfirmDialog
              open={confirmEnd && Boolean(savedOffer)}
              title={running ? "End offer now?" : isExpiredOffer ? "Delete offer?" : "Delete draft offer?"}
              message={savedOffer ? (running ? `End "${savedOffer.title}" now? It leaves the website and the package goes back to 2 prices. People who reserved keep their price.` : isExpiredOffer ? `Delete "${savedOffer.title}"? It leaves the website and is unlinked from this package. People who already reserved keep their saved price.` : `Delete the draft "${savedOffer.title}"? It stays under past offers.`) : ""}
              confirmLabel={running ? "End offer" : isExpiredOffer ? "Delete offer" : "Delete draft"}
              cancelLabel="Keep it"
              busy={busy}
              onCancel={() => setConfirmEnd(false)}
              onConfirm={() => { if (savedOffer) void archiveOffer(savedOffer); }}
            />
          </div>}
          {past.length > 0 && <div className={s.past}><span>Past offers</span>{past.map(offer => <div key={offer.slug}><span><b>{offer.title}</b> <small>{rupee(offer.offerPrice)} · {offer.status === "archived" ? "ended (archived)" : offer.status === "draft" ? "draft" : `ended ${formatIndiaDateTime(offer.endsAt)}`}</small></span><span className={s.row}><button type="button" className="admin-action" disabled={busy} onClick={() => setOfferForm(formFromOffer(offer))}>Edit</button>{offer.status !== "archived" && <DangerButton disabled={busy} onClick={async () => {
            if (await confirm({
              title: "Delete offer?",
              message: `Delete "${offer.title}"? It leaves the website and is unlinked from this package. People who already reserved keep their saved price.`,
              confirmLabel: "Delete offer",
            })) void archiveOffer(offer);
          }}>Delete</DangerButton>}</span></div>)}</div>}
        </section>

        {/* 3. Website display: where the package is shown. It never changes a client project. */}
        <section ref={displaySectionRef} className={s.sec}><div className={s.sechead}><h2>3. Website display <InfoTip text="Controls where this package appears on the website. Changing display settings never affects existing client projects." /></h2></div>
          <p className={s.idline}>Link: <code>/package/{id}</code> {creating ? item.id ? <span className={s.lock}>reserved</span> : null : <span className={s.lock}>fixed</span>} <InfoTip text={creating ? (item.id ? "Reserved for this draft; goes live when you publish." : "Generated from the package name on first save (-2 added if taken).") : "Permanent URL; renaming the package does not change this link."} /></p>
          <div className="form-columns">
            <div className={`admin-field ${bad("packageStatus") ?? ""}`}><span>When published * <InfoTip text="Show on website makes the package public (and allows offers to run). Archived hides it from customers." /></span><CapsuleSelect ariaLabel="Status" value={item.status} onChange={value => update("status", value as SalesPackage["status"])} options={[{ value: "published", label: "Show on the website" }, ...(!running ? [{ value: "archived", label: "Archived (hidden)" }] : [])]} />{err("packageStatus")}</div>
            <label className={`admin-field ${bad("order") ?? ""}`}><span>Card priority (Display order) <InfoTip text="Sort priority on Pricing & Packages pages. Lower numbers appear first (0 = top)." /></span><NumberInput aria-label="Display order" min={0} max={9999} step={1} value={item.order} onValueChange={n => update("order", n)} onEmpty={() => update("order", Number.NaN)} />{err("order")}</label>
          </div>
          <fieldset className={s.pages} disabled={pageBusy}><legend>Show on pages</legend>
            {!shownOn(item).length && <p><span className={s.warn}>No page assigned</span> This package is not listed on a Pricing &amp; Packages page until you tick one. Its own page still works.</p>}
            {!pages.length && <p>No pages yet. Create one below; it appears under Pricing &amp; Packages in the website menu.</p>}
            {pages.length > 0 && <div className={s.pageGrid}>{pages.map(page => <div className={s.pageRow} key={page.slug}><label><input type="checkbox" checked={!!item.pages?.includes(page.slug)} onChange={e => update("pages", e.target.checked ? [...(item.pages || []), page.slug] : (item.pages || []).filter(slug => slug !== page.slug))} /><span>{page.title} <small>{packagePagePath(page.slug)}</small></span></label><DeleteIconButton ariaLabel={`Delete page ${page.title}`} title={`Delete page ${page.title}`} onClick={() => void deletePage(page)} /></div>)}</div>}
            {pageDraft ? <div className={s.newPage}>
              <label className="admin-field"><span>New page name</span><input aria-label="New page name" maxLength={80} value={pageDraft.title} onChange={e => setPageDraft({ ...pageDraft, title: e.target.value })} /><small>Becomes the menu entry and the link, e.g. Monthly Packages → /packages/monthly-packages. The link cannot be changed later.</small></label>
              <label className="admin-field"><span>Page introduction</span><textarea aria-label="Page introduction" maxLength={500} rows={3} value={pageDraft.intro} onChange={e => setPageDraft({ ...pageDraft, intro: e.target.value })} /><small>Shown under the page heading and used as its search description.</small></label>
              <div className="form-actions"><button type="button" className="admin-button" disabled={pageDraft.title.trim().length < 2 || pageDraft.intro.trim().length < 10} onClick={createPage}>{pageBusy ? "Creating…" : "Create page"}</button><button type="button" className="admin-action" onClick={() => { setPageDraft(null); setPageError(""); }}>Cancel</button></div>
            </div> : <div><button type="button" className="admin-action" onClick={() => setPageDraft({ title: "", intro: "" })}>+ New page</button></div>}
            {pageError && <p className="form-error" role="alert">{pageError}</p>}
          </fieldset>
        </section>

        {/* 4. Page design */}
        <section ref={designSectionRef} className={s.sec}><div className={s.sechead}><h2>4. Page design <InfoTip text="Headings, badge, and CTA text for this package page (with or without an offer). Pre-filled automatically for new packages." /></h2><button type="button" className={s.collapseToggle} onClick={() => setDesignOpen(open => !open)}>{designOpen ? "▾ Hide design fields" : "▸ Edit page design"}</button></div>
          {designOpen && <>
            <div className="form-columns">{field("eyebrow", "Eyebrow text", 100)}{field("badge", "Card badge", 60, true, "While an offer runs, a % OFF badge is added automatically.")}</div>
            <div className="form-columns">{field("heading", "Main heading", 160)}{field("headingHighlight", "Highlighted heading text", 120, false)}</div>
            <div className="form-columns">{field("subheading", "Benefits subheading", 160)}</div>
            <div className="form-columns">{field("tagline", "Price-card tagline", 100)}{field("priceDescription", "Short price description", 200)}</div>
            <div className="form-columns">{field("ctaLabel", "Enquiry button text", 80)}{field("contactHref", "Contact link", 500, true, "mailto:, tel: or an https link.")}</div>
          </>}
        </section>
      </fieldset>
      <div className={s.savebar}>
        <div className={s.result}>
          {errorKeys.length > 0 && (
            <div className="form-error" role="alert">
              <p>Not published. Fix {errorKeys.length} {errorKeys.length === 1 ? "field" : "fields"} below, or press Save draft to keep your work.</p>
              <div className={s.errorChips}>
                {errorKeys.map(key => {
                  const meta = errorMeta(key);
                  const secLabel = { package: "1. Package", offer: "2. Offer", display: "3. Display", design: "4. Design" }[meta.section];
                  return (
                    <button key={key} type="button" className={s.errorChip} onClick={() => focusErrorField(key)}>
                      {meta.label} ({secLabel}) →
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {error && <p className="form-error" role="alert">{error}</p>}
          {message && <p role="status">{message}</p>}
        </div>
        <div className={s.row}><button type="button" className="admin-action" disabled={busy || !dirty} onClick={() => { const saved = JSON.parse(baseline); modeCacheRef.current = {}; setItem(saved.next); setOfferForm(saved.form); setTried(false); setError(""); }}>Discard changes</button>{draftVersion > 0 && <DangerButton disabled={busy} onClick={() => void discardDraft()}>{creating ? "Delete draft" : "Discard draft"}</DangerButton>}<button type="button" className="admin-action" disabled={busy || (!dirty && (draftVersion > 0 || !creating))} onClick={saveDraft}>Save draft</button><button className="admin-button" disabled={busy || (!dirty && !creating && !draftVersion)}>{busy ? "Working…" : creating ? "Publish" : "Publish changes"}</button></div>
      </div>
      </form>

      {/* Live customer preview: no request is made. */}
      <aside className={s.aside} aria-label="Customer preview">
        <div className={s.pvHead}><h3>Customer sees</h3><CapsuleSelect ariaLabel="Preview state" align="right" disabled={!showOffer} value={showOffer ? previewState : "normal"} onChange={value => setPreviewState(value as ReservationPreview)} options={[{ value: "normal", label: "Normal" }, { value: "open", label: "Reserve open" }, { value: "reserved", label: "Reserved" }]} /></div>
        <p className={s.url}>merasoftware.com/package/{id}</p>
        <div className={s.pcard}>
          <p className={s.eb}>{item.design.eyebrow}</p>
          <p className={s.h}>{item.design.heading}{item.design.headingHighlight && <em>{item.design.headingHighlight}</em>}</p>
          <div className={s.ptop}><span>{item.design.tagline}</span><b>{item.design.badge}</b></div>
          <p className={s.ptitle}>{showOffer ? offerForm!.title || "Offer name" : item.name || "Package name"}</p>
          {showOffer ? <><p className={s.old}><del>{rupee(shown.regularPrice)}</del>{shown.regularPrice > shown.discountedPrice && <> → <del>{rupee(shown.discountedPrice)}</del></>}</p><p className={s.deal}><small>OFFER PRICE {percent > 0 && <b>{percent}% OFF</b>}</small><strong>{rupee(Number(offerForm!.offerPrice))}</strong></p><p className={s.timer}>Countdown to {formatIndiaDateTime(new Date(previewEnd).toISOString())}</p></>
            : <>{shown.regularPrice > shown.discountedPrice && <p className={s.old}><del>{rupee(shown.regularPrice)}</del></p>}<p className={s.deal}><small>PRICE</small><strong>{rupee(shown.discountedPrice)}</strong></p></>}
          <p className={s.pd}>{item.design.priceDescription}</p>
          <p className={s.cta}>{showOffer ? (previewState === "open" ? `Reserve price for ${hours(offerForm!.reservationHoldHours) || DEFAULT_HOLD_HOURS} hours${item.billing ? " · Get this package" : ""} · Arrange a callback` : previewState === "reserved" ? "Start my project · time left · Arrange a callback" : item.billing ? "Get this package · Arrange a callback" : "Arrange a callback") : item.billing ? "Get this package · Arrange a callback" : "Arrange a callback"} →</p>
        </div>
        <p className={s.note}>{showOffer ? "Offer mode: 3 prices and the countdown. When it ends the page shows 2 prices again without a reload." : "Package mode: 2 prices, no countdown. A package with purchase settings shows Get this package and Arrange a callback; any other shows Arrange a callback."}{offerForm?.status === "draft" && showOffer ? " This offer is a draft: customers still see package mode." : ""}</p>
        <button type="button" className="admin-action" onClick={() => setPreviewOpen(true)}>Preview full page ↗</button>
      </aside>
    </div>
    <AdminModal open={previewOpen} title="Unsaved page preview" size="xl" onClose={() => setPreviewOpen(false)}>
      <div style={{ background: "#041e31", color: "#fff", borderRadius: 10, overflow: "hidden" }}>
        <PublicInteraction offer={view} terms={showOffer ? resolvedTerms(view, universalTerms) : packageTerms} preview previewReservation={showOffer ? previewState : "normal"}
          pkg={{ id, name: item.name || "Package name", live: showOffer, back: { href: "#", label: "Packages" }, packageTerms, customize: item.billing ? "#" : undefined }} />
      </div>
    </AdminModal>
    <AdminModal open={!!syncModal} title="Sync reminder timing updates to active orders?" size="md" onClose={() => { if (!syncModal?.busy) setSyncModal(null); }}>
      {syncModal && (() => {
        const filterMs = syncModal.fromPurchaseAt ? Date.parse(indiaInputToUtc(syncModal.fromPurchaseAt) || "") : Number.NaN;
        const visibleOrders = Number.isFinite(filterMs)
          ? syncModal.orders.filter(o => o.createdAt && Date.parse(o.createdAt) >= filterMs)
          : syncModal.orders;
        return (
        <div className={s.stack}>
          <p className={s.note}>
            <strong>{syncModal.packageName}</strong> has {syncModal.orders.length} active order{syncModal.orders.length === 1 ? "" : "s"}. Select which reminder timing changes to apply:
          </p>
          <div style={{ display: "grid", gap: 6, border: "1px solid var(--admin-border, #e2e8f0)", borderRadius: 8, padding: 8 }}>
            {syncModal.changes.map(change => {
              const checked = syncModal.selectedChangeKeys.includes(change.key);
              return (
                <label key={change.key} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "4px 6px", cursor: "pointer" }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={syncModal.busy}
                    onChange={() => setSyncModal(curr => {
                      if (!curr) return null;
                      const nextKeys = checked
                        ? curr.selectedChangeKeys.filter(k => k !== change.key)
                        : [...curr.selectedChangeKeys, change.key];
                      return { ...curr, selectedChangeKeys: nextKeys };
                    })}
                  />
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>
                      {change.label}: {change.oldValue} → {change.newValue} days
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.75 }}>Changed on {change.changedAt}</div>
                  </div>
                </label>
              );
            })}
          </div>
          <p className={s.note}>
            Locked at purchase: Price, offer price, billing cycle, package name, scope, terms, upload limits, renewal grace days, grace rules, and data-upload deactivation rules never change for existing orders.
          </p>
          <div style={{ display: "grid", gap: 6 }}>
            <label style={{ fontSize: 12, fontWeight: 600, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
              <span>Filter orders purchased from (date &amp; time):</span>
              <input
                type="datetime-local"
                className="admin-input"
                value={syncModal.fromPurchaseAt}
                disabled={syncModal.busy}
                onChange={event => {
                  const val = event.target.value;
                  const nextMs = val ? Date.parse(indiaInputToUtc(val) || "") : Number.NaN;
                  setSyncModal(curr => {
                    if (!curr) return null;
                    const matchingIds = Number.isFinite(nextMs)
                      ? curr.orders.filter(o => o.createdAt && Date.parse(o.createdAt) >= nextMs).map(o => o.orderId)
                      : curr.orders.map(o => o.orderId);
                    return { ...curr, fromPurchaseAt: val, selectedIds: matchingIds };
                  });
                }}
              />
            </label>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
            <span className={s.note}>{syncModal.selectedIds.length} of {visibleOrders.length} shown orders selected</span>
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="admin-action" disabled={syncModal.busy} onClick={() => setSyncModal(curr => curr ? { ...curr, selectedIds: visibleOrders.map(o => o.orderId) } : null)}>Select all</button>
              <button type="button" className="admin-action" disabled={syncModal.busy} onClick={() => setSyncModal(curr => curr ? { ...curr, selectedIds: [] } : null)}>Clear all</button>
            </div>
          </div>
          <div style={{ maxHeight: 260, overflowY: "auto", border: "1px solid var(--admin-border, #e2e8f0)", borderRadius: 8, padding: 8, display: "grid", gap: 6 }}>
            {visibleOrders.length === 0 ? (
              <p className={s.note} style={{ margin: 0 }}>No active orders match the selected purchase date and time.</p>
            ) : visibleOrders.map(order => {
              const checked = syncModal.selectedIds.includes(order.orderId);
              return (
                <label key={order.orderId} style={{ display: "flex", alignItems: "flex-start", gap: 8, padding: "6px 8px", borderRadius: 6, cursor: "pointer", background: checked ? "rgba(15, 23, 42, 0.04)" : "transparent" }}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={syncModal.busy}
                    onChange={() => setSyncModal(curr => {
                      if (!curr) return null;
                      const nextIds = checked ? curr.selectedIds.filter(id => id !== order.orderId) : [...curr.selectedIds, order.orderId];
                      return { ...curr, selectedIds: nextIds };
                    })}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{order.clientName} <span style={{ fontWeight: 400, opacity: 0.7 }}>({order.isMonthly ? "Monthly" : "One-time"})</span></div>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>
                      {order.orderTitle}
                      {order.createdAt ? ` · Purchased: ${formatIndiaDateTime(order.createdAt)}` : ""}
                      {` · Status: ${order.servicePlanStatus || order.status}`}
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.75 }}>
                      Current reminder timing: Pre-due {order.currentPreDueReminderDays ?? "default"} days · Grace {order.currentGraceReminderDays ?? "default"} days
                    </div>
                  </div>
                </label>
              );
            })}
          </div>
          {syncModal.error && <p className="form-error" role="alert">{syncModal.error}</p>}
          <div className={s.row} style={{ justifyContent: "flex-end" }}>
            <button type="button" className="admin-action" disabled={syncModal.busy} onClick={() => setSyncModal(null)}>Only new orders</button>
            <button type="button" className="admin-button" disabled={syncModal.busy || !syncModal.selectedIds.length || !syncModal.selectedChangeKeys.length} onClick={() => void applySyncToOrders()}>
              {syncModal.busy ? "Syncing…" : `Apply to selected (${syncModal.selectedIds.length})`}
            </button>
          </div>
        </div>
        );
      })()}
    </AdminModal>
    {unsavedDialog}
    {confirmDialog}
  </>;
}
