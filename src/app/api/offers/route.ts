import { NextResponse } from "next/server";
import { z } from "zod";
import { invalidateBackendOffersCache, invalidateSalesCatalogueCache, requireSalesAdmin, salesBackend } from "@/lib/sales-catalogue-server";
import { invalidatePublicPages } from "@/lib/public-cache";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { errorResponse } from "@/lib/api";
import { settingsRepo } from "@/lib/repo";
import { offerSchema, offerSlugSchema, listingSchema } from "@/lib/offers";
import { createServicePlanOffer, saveOfferRecord } from "@/lib/offer-save-server";
const requestSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("plan_offer"), offer: z.record(z.string(), z.unknown()), creating: z.boolean(), notifySubscribers: z.boolean().optional() }).strict(),
  z.object({ kind: z.literal("terms"), terms: z.array(z.string().trim().min(1).max(1500)).max(50) }).strict(),
  z.object({ kind: z.literal("listing"), listing: listingSchema }).strict(),
]);
const deleteOfferSchema = z.object({
  slug: offerSlugSchema,
}).strict();
export async function PATCH(request: Request) {
  try {
    await requireSalesAdmin();
    const origin = request.headers.get("origin");
    if (origin && origin !== new URL(request.url).origin) return NextResponse.json({ error: "Invalid save origin." }, { status: 403 });
    const data = requestSchema.parse(await request.json());
    if (data.kind === "plan_offer") {
      const raw = data.offer as Record<string, unknown>;
      const base = {
        ...raw,
        targets: ["service_plans"],
        mainPrice: 0,
        discountPrice: 0,
        offerPrice: 0,
        inclusions: ["Service plan payment offer"],
        terms: Array.isArray(raw.terms) ? raw.terms : [],
        pricingRule: "fixed_price",
        order: typeof raw.order === "number" ? raw.order : 0,
      };
      if (data.creating) {
        const { slug: _drop, packageId: _pkg, ...rest } = base as Record<string, unknown>;
        void _drop; void _pkg;
        const result = await createServicePlanOffer(rest as Parameters<typeof createServicePlanOffer>[0], undefined, { notifySubscribers: data.notifySubscribers });
        if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
        return NextResponse.json(result.offer);
      }
      const checked = offerSchema.safeParse(base);
      if (!checked.success) return NextResponse.json({ error: checked.error.issues[0]?.message ?? "Check the offer fields." }, { status: 400 });
      const saved = (await settingsRepo.get()).offers?.[checked.data.slug];
      if (saved?.packageId) return NextResponse.json({ error: "This offer belongs to a package. Edit it in Packages." }, { status: 400 });
      const result = await saveOfferRecord(checked.data, false, undefined, { notifySubscribers: data.notifySubscribers });
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
      return NextResponse.json(result.offer);
    }
    if (data.kind === "terms") { await settingsRepo.update({ offerUniversalTerms: data.terms }); invalidateSalesCatalogueCache(); invalidatePublicPages(); void invalidateBackendOffersCache(); return NextResponse.json(data.terms); }
    await settingsRepo.update({ offerListing: data.listing });
    invalidateSalesCatalogueCache();
    invalidatePublicPages();
    return NextResponse.json(data.listing);
  } catch (error) { return errorResponse(error); }
}

// Archive (soft-delete) a package offer (and clear its draft) or a service-plan offer.
export async function DELETE(request: Request) {
  try {
    requireSameOrigin(request);
    await requireSalesAdmin();
    const parsed = deleteOfferSchema.safeParse(await request.json());
    if (!parsed.success) return NextResponse.json({ error: "Choose a valid offer." }, { status: 400 });
    const { slug } = parsed.data;
    const saved = (await settingsRepo.get()).offers?.[slug];
    if (!saved) return NextResponse.json({ error: "Offer not found." }, { status: 404 });
    if (!saved.packageId && !saved.targets?.includes("service_plans")) {
      return NextResponse.json({ error: "Choose a package or service-plan offer." }, { status: 400 });
    }
    const result = await saveOfferRecord({ ...saved, status: "archived" }, false);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    invalidateSalesCatalogueCache();
    let draftCleared = false;
    if (saved.packageId) {
      try {
        const draftRes = await salesBackend(true, { action: "clearOffer", packageId: saved.packageId, offerSlug: saved.slug }, "sales-packages/drafts") as { cleared?: boolean };
        draftCleared = Boolean(draftRes?.cleared);
      } catch { /* Non-fatal: draft may not exist or may not hold this offer. */ }
    }
    return NextResponse.json({
      offer: result.offer,
      draftCleared,
      ...(result.linkError ? { linkError: result.linkError } : {}),
    });
  } catch (error) { return errorResponse(error); }
}
