import { redirect } from "next/navigation";
import Link from "@/components/link";
import { AdminHeader } from "@/components/admin-layout";
import { requireStaffPage } from "@/lib/auth";
import { readSalesCatalogue, requireSalesAdmin } from "@/lib/sales-catalogue-server";
import { getCachedSettings } from "@/lib/cached-settings";
import { resolvedOffers, DEFAULT_UNIVERSAL_TERMS, DEFAULT_OFFER_LISTING } from "@/lib/offers";
import { OFFER_SECTIONS, offerSection } from "@/lib/admin-offers";
import { portalAddresses } from "@/lib/portal";
import { OffersManager } from "./offers-manager";
import s from "./offers-manager.module.css";

export const metadata = { title: "Offers — Admin" };
export default async function OffersPage({ searchParams }: { searchParams: Promise<{ section?: string; offer?: string; new?: string }> }) {
  await requireStaffPage("/admin/offers", "admin");
  try { await requireSalesAdmin(); }
  catch (error) {
    return <main className="admin-main"><AdminHeader eyebrow="OFFERS" title="Offers unavailable" description={error instanceof Error ? error.message : "Admin access is required."} /></main>;
  }
  const query = await searchParams;
  const section = offerSection(query.section);
  const [settings, catalogue] = await Promise.all([getCachedSettings(), readSalesCatalogue(true).catch(() => null)]);
  const offers = resolvedOffers(settings.offers);
  if (query.new === "1") redirect("/admin/packages");
  const targetOffer = query.offer ? offers.find(offer => offer.slug === query.offer) : undefined;
  const linkedPkg = targetOffer && !targetOffer.packageId ? catalogue?.packages.find(pkg => pkg.offerSlug === targetOffer.slug) : undefined;
  const targetPackageId = targetOffer?.packageId || linkedPkg?.id;
  if (targetOffer && targetPackageId) redirect(`/admin/packages?package=${encodeURIComponent(targetPackageId)}&offer=${encodeURIComponent(targetOffer.slug)}`);
  if (targetOffer?.targets?.includes("service_plans") && targetOffer.planIds?.length) redirect(`/admin/plans?plan=${encodeURIComponent(targetOffer.planIds[0])}&offer=${encodeURIComponent(targetOffer.slug)}`);
  return <main className="admin-main">
    <AdminHeader eyebrow="OFFERS" title="Offer overview" description="All offers are created and edited directly inside their Package or Service Plan. Use this page for a quick overview and global settings." action={<Link className="admin-button" href="/offers" target="_blank" rel="noreferrer">View public offers ↗</Link>} />
    <nav className={s.tabs} aria-label="Offer management sections">{OFFER_SECTIONS.map(item => <Link key={item.id} href={`/admin/offers?section=${item.id}`} aria-current={section === item.id ? "page" : undefined}>{item.label}</Link>)}</nav>
    <div className={s.actions}><Link className="admin-action" href="/admin/packages">Manage packages →</Link><Link className="admin-action" href="/admin/plans">Manage service plans →</Link></div>
    <p className="admin-subtitle">{OFFER_SECTIONS.find(item => item.id === section)!.description}</p>
    <OffersManager key={section} section={section} initialOffers={offers} initialTerms={settings.offerUniversalTerms ?? DEFAULT_UNIVERSAL_TERMS} initialListing={settings.offerListing ?? DEFAULT_OFFER_LISTING} packages={catalogue?.packages ?? []} plans={catalogue?.plans ?? []} portalUrl={portalAddresses().portalUrl} />
  </main>;
}
