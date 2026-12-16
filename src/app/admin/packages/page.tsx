import Link from "@/components/link";
import { AdminHeader } from "@/components/admin-layout";
import { requireStaffPage } from "@/lib/auth";
import { readSalesCatalogue, requireSalesAdmin } from "@/lib/sales-catalogue-server";
import type { SalesCatalogue } from "@/lib/sales-packages";
import { readPackagePages } from "@/lib/package-pages-server";
import { readPlanCatalogue } from "@/lib/service-plans-server";
import { getCachedSettings } from "@/lib/cached-settings";
import { resolvedOffers, DEFAULT_UNIVERSAL_TERMS, DEFAULT_OFFER_LISTING } from "@/lib/offers";
import { portalAddresses } from "@/lib/portal";
import { SalesShell } from "./sales-shell";
import { salesSectionOf } from "./sales-sections";
export const metadata = { title: "Packages — Admin" };
// The one package form (src/docs/package-offers.md): packages, their page design and their offers.
// ?package=<id> opens that package (links from Offers and from an offer's old edit link); &offer=<slug> opens and scrolls to that offer.
export default async function AdminPackages({ searchParams }: { searchParams: Promise<{ package?: string; offer?: string; section?: string }> }) {
  await requireStaffPage("/admin/packages", "admin");
  const query = await searchParams;
  const section = salesSectionOf(query.section);
  const [catalogueResult, pages, settings, planCatalogue] = await Promise.all([
    readSalesCatalogue(true).then(
      data => ({ data, failure: "" }),
      error => ({ data: undefined as SalesCatalogue | undefined, failure: error instanceof Error ? error.message : "Could not connect to the portal." }),
    ),
    readPackagePages(),
    getCachedSettings(),
    section === "plans"
      ? (async () => { await requireSalesAdmin(); return readPlanCatalogue(); })().catch(() => null)
      : Promise.resolve(null),
  ]);
  const initial = catalogueResult.data;
  if (!initial) return <main className="admin-main"><AdminHeader eyebrow="PACKAGES" title="Packages unavailable" description={catalogueResult.failure} /><Link className="admin-action" href="/admin/packages">Try again →</Link></main>;
  return (
    <SalesShell
      initialCatalogue={initial}
      initialPages={pages}
      initialOffers={resolvedOffers(settings.offers)}
      initialTerms={settings.offerUniversalTerms ?? DEFAULT_UNIVERSAL_TERMS}
      initialListing={settings.offerListing ?? DEFAULT_OFFER_LISTING}
      initialPlanCatalogue={planCatalogue}
      portalUrl={portalAddresses().portalUrl}
    />
  );
}
