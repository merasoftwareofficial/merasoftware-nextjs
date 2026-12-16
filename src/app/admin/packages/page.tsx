import Link from "@/components/link";
import { AdminHeader } from "@/components/admin-layout";
import { requireStaffPage } from "@/lib/auth";
import { readSalesCatalogue } from "@/lib/sales-catalogue-server";
import { PackagesManager } from "./packages-manager";
import type { SalesCatalogue } from "@/lib/sales-packages";
import { readPackagePages } from "@/lib/package-pages-server";
import { packagePagePath } from "@/lib/package-pages";
import { getCachedSettings } from "@/lib/cached-settings";
import { resolvedOffers, DEFAULT_UNIVERSAL_TERMS } from "@/lib/offers";
export const metadata = { title: "Packages — Admin" };
// The one package form (src/docs/package-offers.md): packages, their page design and their offers.
// ?package=<id> opens that package (links from Offers and from an offer's old edit link); &offer=<slug> opens and scrolls to that offer.
export default async function AdminPackages({ searchParams }: { searchParams: Promise<{ package?: string; offer?: string }> }) {
  await requireStaffPage("/admin/packages", "admin");
  const [catalogueResult, pages, settings, query] = await Promise.all([
    readSalesCatalogue(true).then(
      data => ({ data, failure: "" }),
      error => ({ data: undefined as SalesCatalogue | undefined, failure: error instanceof Error ? error.message : "Could not connect to the portal." }),
    ),
    readPackagePages(),
    getCachedSettings(),
    searchParams,
  ]);
  const initial = catalogueResult.data;
  if (!initial) return <main className="admin-main"><AdminHeader eyebrow="PACKAGES" title="Packages unavailable" description={catalogueResult.failure} /><Link className="admin-action" href="/admin/packages">Try again →</Link></main>;
  return <main className="admin-main"><AdminHeader eyebrow="PACKAGES & OFFERS" title="Manage packages and offers" description="Each package has its own page. Add an offer to a package to show 3 prices and a countdown; without one the page shows 2 prices." action={pages[0] ? <Link className="admin-button" href={packagePagePath(pages[0].slug)} target="_blank" rel="noreferrer">Open customer page ↗</Link> : undefined} />
    <PackagesManager key={`${query.package || "list"}:${query.offer || ""}`} initial={initial} initialPages={pages} initialOffers={resolvedOffers(settings.offers)} universalTerms={settings.offerUniversalTerms ?? DEFAULT_UNIVERSAL_TERMS} openPackageId={query.package} openOfferSlug={query.offer} /></main>;
}
