import Link from "@/components/link";
import { PageHero } from "@/components/page-hero";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { readOffersPage } from "@/lib/offers-page-server";
import { readPackagePages } from "@/lib/package-pages-server";
import { packagePagePath } from "@/lib/package-pages";
import { pageMetadata } from "@/lib/page-seo";
import { PLANS_PAGE_PATH, PLANS_PAGE_TITLE } from "@/lib/public-plans";

export const revalidate = false;

export function generateMetadata() {
  return pageMetadata("packages");
}

export default async function PackagesHubPage() {
  const [sections, offersData] = await Promise.all([
    readPackagePages().catch(() => []),
    readOffersPage().catch(() => null),
  ]);

  const hasLiveOffer = Boolean(offersData?.cards.some(card => !card.ended && Boolean(card.item.quote.offer)));

  return (
    <>
      <SiteHeader />
      <main className="packages-hub-main">
        <PageHero
          eyebrow="PACKAGES & PRICING"
          title="Pricing & Packages."
          text="Pick a category below to explore packages and pricing."
        />
        <section className="packages-hub-section">
          <div className="container">
            <div className="hub-tile-grid">
              {sections.map((section, index) => (
                <Link className="hub-tile" key={section.slug} href={packagePagePath(section.slug)}>
                  <span className="hub-tile-top">
                    <span className="hub-eyebrow">0{index + 1}</span>
                    <span className="hub-tile-arrow" aria-hidden="true">→</span>
                  </span>
                  <h2>{section.title}</h2>
                </Link>
              ))}

              <Link className="hub-tile" href={PLANS_PAGE_PATH}>
                <span className="hub-tile-top">
                  <span className="hub-eyebrow">PLANS</span>
                  <span className="hub-tile-arrow" aria-hidden="true">→</span>
                </span>
                <h2>{PLANS_PAGE_TITLE}</h2>
              </Link>

              <Link className="hub-tile" href="/offers">
                <span className="hub-tile-top">
                  <span className="hub-eyebrow">
                    OFFERS {hasLiveOffer ? <span className="hub-live-pill">LIVE</span> : null}
                  </span>
                  <span className="hub-tile-arrow" aria-hidden="true">→</span>
                </span>
                <h2>Special Offers</h2>
              </Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
