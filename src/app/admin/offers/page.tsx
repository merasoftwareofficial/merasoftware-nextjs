import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { readSalesCatalogue } from "@/lib/sales-catalogue-server";
import { getCachedSettings } from "@/lib/cached-settings";
import { resolvedOffers } from "@/lib/offers";
import { offerSection } from "@/lib/admin-offers";
import { salesHref } from "../packages/sales-sections";

export const metadata = { title: "Offers — Admin" };

export default async function OffersPage({ searchParams }: { searchParams: Promise<{ section?: string; offer?: string; new?: string }> }) {
  await requireStaffPage("/admin/offers", "admin");
  const query = await searchParams;
  if (query.new === "1") redirect("/admin/packages");
  if (query.offer) {
    const [settings, catalogue] = await Promise.all([getCachedSettings(), readSalesCatalogue(true).catch(() => null)]);
    const offers = resolvedOffers(settings.offers);
    const targetOffer = offers.find(offer => offer.slug === query.offer);
    const linkedPkg = targetOffer && !targetOffer.packageId ? catalogue?.packages.find(pkg => pkg.offerSlug === targetOffer.slug) : undefined;
    const targetPackageId = targetOffer?.packageId || linkedPkg?.id;
    if (targetOffer && targetPackageId) redirect(salesHref(null, { package: targetPackageId, offer: targetOffer.slug }));
    if (targetOffer?.targets?.includes("service_plans") && targetOffer.planIds?.length) {
      redirect(salesHref("plans", { plan: targetOffer.planIds[0], offer: targetOffer.slug }));
    }
  }
  redirect(salesHref("offers", { offerSection: offerSection(query.section) }));
}
