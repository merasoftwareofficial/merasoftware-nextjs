import "server-only";
import { cookies } from "next/headers";
import { settingsRepo } from "@/lib/repo";
import { portalApiRequest } from "@/lib/portal-api";
import { offerSchema, resolvedOffers, type Offer } from "@/lib/offers";
import { busyPackageMessage, offerRunning, offerSlugFor, packageOfferProblem, runningOfferForPackage, syncOfferWithPackage } from "@/lib/offer-packages";
import { OFFER_DESIGN_KEYS } from "@/lib/package-design";
import { invalidateBackendOffersCache, invalidateSalesCatalogueCache, readSalesCatalogue, salesBackend } from "@/lib/sales-catalogue-server";
import { invalidatePublicPages } from "@/lib/public-cache";
import type { QuotedPackage, SalesCatalogue } from "@/lib/sales-packages";

// Saving one offer: the offers route (offers without a package, edited in Offers) and the package form
// (every offer on a package, src/docs/package-offers.md) both come here, so every path applies the same rules.
export type OfferSaveOptions = { notifySubscribers?: boolean };
export type OfferSaveResult = { ok: true; offer: Offer; linkError?: string; campaignWarning?: string } | { ok: false; error: string; status: number };
const refuse = (error: string, status = 400): OfferSaveResult => ({ ok: false, error, status });


export async function saveOfferRecord(input: Offer, creating: boolean, catalogueIn?: SalesCatalogue, options?: OfferSaveOptions): Promise<OfferSaveResult> {
  const settings = await settingsRepo.get();
  const savedOffers = resolvedOffers(settings.offers);
  const saved = savedOffers.find(offer => offer.slug === input.slug);
  if (creating && saved) return refuse("An offer already uses this URL slug.", 409);
  if (!creating && !saved) return refuse("Offer not found.", 404);
  let catalogue: SalesCatalogue | null = catalogueIn ?? null;
  const loadCatalogue = async () => catalogue ??= await readSalesCatalogue(true);
  // Package offers (lib/offer-packages.ts): every new offer names its package, the package is fixed after
  // creation. Service-plan offers target plans only.
  const isServicePlanOnly = Boolean(input.targets?.includes("service_plans") && !input.targets?.includes("projects"));
  if (creating && !input.packageId && !isServicePlanOnly) return refuse("Choose the package this offer is for.");
  if (!creating && saved?.packageId && saved.packageId !== input.packageId) return refuse("An offer's package cannot be changed. Create a new offer for the other package.");
  let offer = input;
  let source: QuotedPackage | undefined;
  const now = Date.now();
  const archiving = !creating && offer.status === "archived";
  if (offer.packageId) {
    source = (await loadCatalogue()).packages.find(item => item.id === offer.packageId);
    if (!creating && !saved?.packageId && (!source || source.offerSlug !== saved?.slug)) {
      return refuse("An offer's package cannot be changed. Create a new offer for the other package.");
    }
    if (!archiving) {
      if (!source) return refuse("This offer's package no longer exists in the portal.");
      const problem = packageOfferProblem(offer, source);
      if (problem) return refuse(problem);
      if (source.billing === "monthly" && offer.paymentPolicy?.minimumAdvance) return refuse("Advance token payment is only available for one-time project packages.");
      // The package's current values, not whatever an open form last loaded.
      offer = syncOfferWithPackage(offer, source);
      // A new offer on a package stores no page design: the package owns it (lib/package-design.ts).
      if (creating) for (const key of OFFER_DESIGN_KEYS) delete offer[key];
      const busy = offerRunning(offer, now) && runningOfferForPackage(source, savedOffers, now, offer.slug);
      if (busy) return refuse(busyPackageMessage(source, busy), 409);
    }
  }
  const targets = offer.targets || ["projects"];
  if (offer.paymentPolicy?.minimumAdvance && !targets.includes("projects")) return refuse("Minimum advance payment applies only to project offers.");
  if (offer.status === "published" && targets.includes("projects") && (!offer.applicableCategories?.length || !offer.pricingRule)) return refuse("Select applicable project categories and a pricing rule before publishing.");
  if (offer.status === "published" && targets.includes("projects") && offer.paymentPolicy?.mode === "advance" && !offer.paymentPolicy.minimumAdvance) return refuse("Set the minimum advance payment before publishing.");
  if (offer.status === "published" && targets.includes("projects")) {
    // Categories are portal-owned: each must exist there, and only one already on this saved offer may
    // stay selected after being archived.
    const current = await loadCatalogue();
    const unavailable = (offer.applicableCategories || []).some(key => {
      const category = current.categories?.find(entry => entry.category === key);
      return !category || (category.status === "archived" && !saved?.applicableCategories?.includes(key));
    });
    if (unavailable) return refuse("Choose active project categories from the portal before publishing.");
  }
  if (offer.status === "published" && targets.includes("service_plans")) {
    if (!offer.planIds?.length || !offer.paymentPolicy || offer.paymentPolicy.mode === "current") return refuse("Select service plans and a payment policy before publishing.");
    const current = await loadCatalogue();
    const plans = offer.planIds.map(id => current.plans?.find(plan => plan._id === id));
    if (plans.some(plan => !plan) || (offer.paymentPolicy.mode === "limited_uploads" && plans.some(plan => plan?.servicePlan?.capability !== "upload_data"))) return refuse("Choose active plans. Limited uploads requires upload-capable plans.");
  }
  if (!await settingsRepo.saveOffer(offer, creating)) return refuse("An offer already uses this URL slug.", 409);
  invalidateSalesCatalogueCache();
  invalidatePublicPages(`/offer/${offer.slug}`, `/offers/${offer.slug}`);
  await invalidateBackendOffersCache();
  // The backend prices a package from its link (package.offerSlug), through the existing offer-links route.
  // A running offer holds the link; a draft or deleted (archived) offer releases it. An expired offer leaves
  // it alone, so it can never take a package back.
  const linked = source?.offerSlug === offer.slug;
  const link = source && (offerRunning(offer, now) ? !linked : linked && offer.status !== "published");
  const isFirstPublish = offer.status === "published" && saved?.status !== "published";
  if (source && link) {
    try { await salesBackend(true, { offerSlug: offer.slug, packageIds: offerRunning(offer, now) ? [source.id] : [], offer }, "sales-packages/offer-links"); }
    catch (error) {
      const reason = error instanceof Error ? error.message : "please try again";
      return { ok: true, offer, linkError: `Offer saved, but its package link was not updated (${reason}). Save again to retry.` };
    }
  }
  let campaignWarning: string | undefined;
  if (isFirstPublish && options?.notifySubscribers !== false) {
    try {
      const token = (await cookies()).get("token")?.value ?? "";
      if (token) {
        await portalApiRequest("Auto-publish campaign", "/api/broadcast/auto-publish", "POST", { cookie: `token=${token}` }, {
          slug: offer.slug,
          title: offer.title,
          offerPrice: offer.offerPrice,
        });
      }
    } catch (error) {
      campaignWarning = error instanceof Error ? error.message : "Offer saved, but auto-publish campaign could not be queued.";
    }
  }
  return { ok: true, offer, ...(campaignWarning ? { campaignWarning } : {}) };
}

/**
 * A new offer from the package form: it gets its link from its name. A link taken at the same moment moves to
 * the next number (the save only creates when the link is still free).
 */
export async function createPackageOffer(input: Omit<Offer, "slug">, catalogue?: SalesCatalogue, options?: OfferSaveOptions): Promise<OfferSaveResult> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const taken = new Set(Object.keys((await settingsRepo.get()).offers ?? {}));
    const parsed = offerSchema.safeParse({ ...input, slug: offerSlugFor(input.title, taken) });
    if (!parsed.success) return refuse(parsed.error.issues[0]?.message ?? "Check the offer fields.");
    const result = await saveOfferRecord(parsed.data, true, catalogue, options);
    if (result.ok || result.status !== 409 || result.error !== "An offer already uses this URL slug.") return result;
  }
  return refuse("Could not give this offer a link. Please save again.", 409);
}

/** A new standalone service-plan offer from Plans: gets a unique link from its name. */
export const createServicePlanOffer = (input: Omit<Offer, "slug">, catalogue?: SalesCatalogue, options?: OfferSaveOptions) => createPackageOffer(input, catalogue, options);
