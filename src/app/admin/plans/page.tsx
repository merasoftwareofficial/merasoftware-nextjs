import Link from "@/components/link";
import { AdminHeader } from "@/components/admin-layout";
import { requireStaffPage } from "@/lib/auth";
import { requireSalesAdmin } from "@/lib/sales-catalogue-server";
import { readPlanCatalogue } from "@/lib/service-plans-server";
import type { PlanCatalogue } from "@/lib/service-plans";
import { getCachedSettings } from "@/lib/cached-settings";
import { DEFAULT_UNIVERSAL_TERMS, resolvedOffers } from "@/lib/offers";
import { PlansManager } from "./plans-manager";
export const metadata = { title: "Plans — Admin" };
export default async function AdminPlans({ searchParams }: { searchParams: Promise<{ plan?: string; offer?: string }> }) {
  await requireStaffPage("/admin/plans", "admin");
  const [catalogueResult, settings, query] = await Promise.all([
    (async () => {
      await requireSalesAdmin();
      return readPlanCatalogue();
    })().then(
      data => ({ data, failure: "" }),
      error => ({ data: undefined as PlanCatalogue | undefined, failure: error instanceof Error ? error.message : "Could not connect to the portal." }),
    ),
    getCachedSettings(),
    searchParams,
  ]);
  const initial = catalogueResult.data;
  if (!initial) return <main className="admin-main"><AdminHeader eyebrow="PLANS" title="Plans unavailable" description={catalogueResult.failure} /><Link className="admin-action" href="/admin/plans">Try again →</Link></main>;
  return <main className="admin-main"><AdminHeader eyebrow="PLANS" title="Manage plans" description="Repeat or ongoing work your clients buy in the portal: what each plan includes, how it is priced and which category it belongs to. Prices are always worked out by the portal." />
    <PlansManager key={`${query.plan || "list"}:${query.offer || ""}`} initial={initial} initialOffers={resolvedOffers(settings.offers)} initialUniversalTerms={settings.offerUniversalTerms ?? DEFAULT_UNIVERSAL_TERMS} openPlanId={query.plan} openOfferSlug={query.offer} /></main>;
}
