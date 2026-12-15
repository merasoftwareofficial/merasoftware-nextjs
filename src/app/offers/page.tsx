import { BackStepLink } from "@/components/back-step-link";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { OffersGrid } from "@/components/campaign/offers-grid";
import { readOffersPage } from "@/lib/offers-page-server";
import { phoneCountries } from "@/lib/phone-countries";
import { pageMetadata } from "@/lib/page-seo";
import s from "@/components/campaign/campaign.module.css";

// The offers page: every package offer, running first, then expired (lib/offers-page.ts). /offer opens
// here too (app/offer/page.tsx). An offer's own page stays at /offer/<slug> (app/offer/[slug]).
export const revalidate = false;
export function generateMetadata() { return pageMetadata("offers"); }
export default async function Page() {
  const [{ listing, catalogue, cards }, countries] = await Promise.all([readOffersPage(), phoneCountries()]);
  return <><SiteHeader /><main className={s.page}><div className={s.wrap}><BackStepLink href="/packages" label="Packages" />{catalogue
    ? <OffersGrid title={listing.title} emptyMessage={listing.emptyMessage} cards={cards} countries={countries} />
    : <section className={s.section}><h1>{listing.title}</h1><p>Offer details are temporarily unavailable. Please contact us for current offers and pricing.</p><a href="mailto:contact@merasoftware.com">Enquire about offers →</a></section>}</div></main><SiteFooter /></>;
}
