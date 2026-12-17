// Project categories are owned by the portal (backend helpers/projectCategories.js) and arrive with
// the sales catalogue; the website never hardcodes them. A key is permanent once created.
export const PROJECT_CATEGORY_KEY = /^[a-z][a-z0-9_]{2,39}$/;
export type ProjectCategory = { category: string; label: string; status?: "active" | "archived"; sortOrder?: number;
  /** What the package form needs from the portal: the base price a package is priced from, and what its dialog edits and warns about. */
  basePrice?: number | null; description?: string; startingNodeTitle?: string; customerSelectable?: boolean; locked?: boolean; usage?: { projects: number; features: number; packages: number };
  /** Terms & conditions of the category, one line each: a package priced from it gets them automatically. */
  terms?: string[] };
export type SalesPackage = {
  id: string; name: string; description: string; status: "draft" | "published" | "archived";
  category: string; regularPrice: number; discountedPrice: number; offerExtraPrice: number;
  offerSlug: string; inclusions: string[]; terms: string[]; linkedPlanIds: string[]; order: number;
  /** Whether universal offer/package T&C are included alongside package-specific terms (default true). */
  includeUniversalTerms?: boolean;
  /** Website package pages (lib/package-pages.ts) this package is shown on. Missing on packages saved before pages existed. */
  pages?: string[];
  /** Set by the portal (helpers/salesPackages.js, 12 Nov 2026): when the package was first saved, and when an admin last changed it. ISO text. Missing on packages saved before then; never invented. */
  createdAt?: string; updatedAt?: string;
  /** The design of its page /package/<id> (lib/package-design.ts). Missing on packages saved before 7 Nov 2026. */
  design?: import("./package-design").PackageDesign;
  /** How a customer buys it (src/docs/package.md decision 7). All three or none: missing on packages saved
   * before 8 Nov 2026, which keep working as before until the admin chooses them. */
  billing?: PackageBilling; portalUploads?: boolean; paymentOptions?: PackagePaymentOption[];
  /** A monthly package's settings (src/docs/monthlypackage.md); its prices are then per month. It runs as a plan. */
  monthly?: PackageMonthly;
  /** Unpaid grace days after due date before auto-pause / optional auto-cancel (0..365, default 0). */
  paymentDueDays?: number;
  /** One-time packages only: what happens after unpaid grace days end when paidAmount === 0. */
  graceEndAction?: "keep_open" | "auto_cancel";
  /** One-time package payment rule (UI / upcoming backend integration). */
  paymentRule?: OneTimePaymentRule;
  /** One-time paid inactivity deactivation days (0 = off). */
  inactivityDeactivateDays?: number;
  /** One-time paid inactivity deactivation condition. */
  inactivityCondition?: InactivityCondition;
  /** Days before inactivity deactivation to start showing portal countdown (default 3, 0 = off). */
  inactivityCountdownDays?: number;
  /** Packages priced from their category and add-ons (backend helpers/salesPackages.js, 10 + 11 Nov 2026; monthly: the price of a month): the add-ons chosen
   * (what the form sends) and the prices frozen when it was saved (read only; the backend ignores a copy sent back).
   * Missing on packages priced by hand. */
  services?: ServiceChoice[]; pricing?: PricingSnapshot;
};
export type ServiceChoice = { featureId: string; quantity: number };
/** The terms come from the category and the add-ons, frozen with the prices (missing on packages saved before add-on terms). */
export type PricingSnapshot = { categoryBasePrice: number; categoryTerms?: string[]; services: { featureId: string; name: string; unitPrice: number; isQuantityBased: boolean; quantity: number; terms?: string[] }[] };
/** An add-on service of the portal catalogue (Additional Features / Upgrades) a package can be priced from. */
export type AddOn = { id: string; name: string; unitPrice: number; description: string; isHidden: boolean; isQuantityBased: boolean; compatibleWith: string[];
  /** Terms & conditions of the add-on, one line each: a package that includes it gets them automatically. */
  terms: string[]; createdAt?: string; updatedAt?: string };
export type PackageBilling = "one_time" | "monthly";
export type PackagePaymentOption = "full" | "installments_2" | "installments_3";
export type OneTimePaymentMode = "current" | "advance" | "limited_uploads" | "pay_later";
export type OneTimePaymentRule = {
  mode: OneTimePaymentMode;
  advanceType?: "fixed" | "percentage";
  advanceValue?: number;
  balanceDueBasis?: "days" | "progress";
  balanceDueProgress?: number;
  uploadAllowance?: number;
  dueDays?: number;
  overdueDeactivateDays?: number;
};
export type InactivityCondition = "upload_pending" | "incomplete";
export type PackageCycle = import("./public-plans").BillingCycle;
export type GraceUploadRule = "same" | "limited" | "blocked";
/** One fixed monthly price (no per file, owner decision 11 Nov 2026). With portal uploads: `uploadsPerMonth` updates a
 * month, reset every month (null or missing = unlimited); without uploads the team posts work updates. */
export type MonthlyGraceEndAction = "pause_and_expire" | "keep_active";
export type PackageMonthly = {
  billingOptions: { billingCycle: PackageCycle; discountPercent: number }[]; maxTenureMonths: number; uploadsPerMonth?: number | null;
  graceUploadRule?: GraceUploadRule; graceUploadLimit?: number; preDueReminderDays?: number; graceReminderDays?: number;
  graceEndAction?: MonthlyGraceEndAction;
};
/** What a customer chooses on /package/<id>/customize (backend helpers/salesPackages.js quoteChoice). */
export type PackageChoice = { paymentOption?: PackagePaymentOption; advanceAmount?: number; billingCycle?: PackageCycle; tenureMonths?: number };
export type PackageChoiceQuote = {
  packageId: string; billing: PackageBilling; quoteKey: string; regularPrice: number; discountAmount: number; finalPrice: number; dueNow: number;
  offer: { slug: string; title: string; endsAt: string } | null;
  paymentOption?: PackagePaymentOption; installments?: { installmentNumber: number; percentage: number; amount: number; progressThreshold: number | null }[];
  advance?: {
    minimum: number;
    selected: number;
    type: "fixed" | "percentage";
    value: number;
    balanceDueBasis?: "days" | "progress";
    dueDays?: number;
    balanceDueProgress?: number;
  };
  monthly?: { billingCycle: PackageCycle; cycleMonths: number; tenureMonths: number; totalCycles: number;
    uploadsPerMonth: number | null; perMonthPrice: number; discountPercent: number; cyclePrice: number; totalPrice: number };
};
/** What the package's price means: a one-time price or a monthly price. */
export const priceUnit = (item: Pick<SalesPackage, "billing">) => (item.billing !== "monthly" ? "one-time" : "/ month");
/** What a monthly package gives each month, in words. */
export const monthlyGets = (item: Pick<SalesPackage, "portalUploads" | "monthly">) => !item.portalUploads
  ? "Progress updates from our team"
  : item.monthly?.uploadsPerMonth ? `${item.monthly.uploadsPerMonth} update${item.monthly.uploadsPerMonth === 1 ? "" : "s"} a month in the portal` : "Unlimited updates in the portal";
export const billingLabel = (item: Pick<SalesPackage, "billing">) => (item.billing === "monthly" ? "Monthly" : "One-time");
/** A package with its purchase settings has a customize page (package.md decision 15). */
export const customizable = (item: Pick<SalesPackage, "billing">) => !!item.billing;
export const packageCustomizePath = (id: string) => `/package/${encodeURIComponent(id)}/customize`;
export const PACKAGE_PAYMENT_OPTIONS: { value: PackagePaymentOption; label: string }[] = [
  { value: "full", label: "Full payment" },
  { value: "installments_2", label: "2 installments (50% + 50%)" },
  { value: "installments_3", label: "3 installments (30% + 30% + 40%)" },
];
export type SalesOffer = import("./offers").Offer & { resolvedTerms: string[]; quoteKey: string };
export type QuotedPackage = SalesPackage & { quoteKey: string; quote: { regularPrice: number; discountAmount: number; finalPrice: number; offer: SalesOffer | null; terms: string[] } };
/** A package's working copy (backend helpers/packageDrafts.js): the form as typed, checked only when published. */
export type PackageDraft = { packageId: string; name: string; data: { item: Record<string, unknown>; offer?: Record<string, unknown> | null }; version: number; createdAt?: string; updatedAt?: string };
export type SalesCatalogue = { packages: QuotedPackage[]; offers?: SalesOffer[]; plans?: { _id: string; serviceName: string; servicePlan?: { purchaseType?: string; capability?: string } }[]; categories?: ProjectCategory[]; addOns?: AddOn[]; drafts?: PackageDraft[] };

export const categoryLabel = (categories: ProjectCategory[] | undefined, key: string) =>
  categories?.find(entry => entry.category === key)?.label ?? key;

// Choices for an editor: active categories, plus any already selected one (e.g. archived since).
export const categoryChoices = (categories: ProjectCategory[] | undefined, selected: string[]): ProjectCategory[] => {
  const list = (categories || []).filter(entry => entry.status !== "archived" || selected.includes(entry.category));
  const missing = selected.filter(key => !list.some(entry => entry.category === key)).map(key => ({ category: key, label: key }));
  return [...list, ...missing];
};
