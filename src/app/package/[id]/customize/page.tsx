import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/link";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { PackageBuilder } from "@/components/packages/package-builder";
import { VisualText } from "@/components/visual-text-editor";
import { portalAddresses } from "@/lib/portal";
import { pageMetadata } from "@/lib/page-seo";
import { phoneCountries } from "@/lib/phone-countries";
import { cleanPackageChoice, initialPackageChoice } from "@/lib/package-choice";
import { packageCustomizePath, packagePath, readCustomizablePackages } from "@/lib/package-pages-server";
import { readCachedPublicQuote } from "@/lib/sales-catalogue-server";
import { billingLabel, type PackageChoiceQuote } from "@/lib/sales-packages";
import { getCachedSettings } from "@/lib/cached-settings";
import { DEFAULT_UNIVERSAL_TERMS } from "@/lib/offers";
import c from "@/components/campaign/campaign.module.css";
import s from "@/components/plans/plans.module.css";
export const revalidate = false;
export function generateStaticParams() { return []; }

// A package's customize page (src/docs/package.md §3): choose how to buy it, see the backend's price, and
// send a package start request with that choice. Only a published package with purchase settings has
// one, while package requests are on; others are a 404. While its offer runs this page prices with the offer
// (the backend quote includes it), so Get this package works the same with or without an offer.
type Props = { params: Promise<{ id: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return (await readCustomizablePackages()).some(item => item.id === id) ? pageMetadata(`package-${id}-customize`) : { title: "Package not found" };
}

export default async function Page({ params }: Props) {
  const [{ id }, packages, settings, countries] = await Promise.all([
    params,
    readCustomizablePackages(),
    getCachedSettings(),
    phoneCountries(),
  ]);
  const item = packages.find(row => row.id === id);
  if (!item) notFound();
  const initial = initialPackageChoice(item, {});
  let initialQuote: PackageChoiceQuote | null = null;
  if (initial) {
    try {
      const quoted = await readCachedPublicQuote<{ quote?: PackageChoiceQuote }>("sales-packages/quote", { packageId: item.id, choice: cleanPackageChoice(item, initial) });
      if (quoted?.quote) initialQuote = quoted.quote;
    } catch { /* Client falls back to /api/package-quote if backend quote fails during build. */ }
  }
  // Where "Open my project" goes after paying; without it the popup still works and links to the site's own portal page.
  let portalUrl = "";
  try { portalUrl = portalAddresses().portalUrl; } catch { /* The success link then points to the portal root. */ }
  // The same terms as the package page without an offer (app/package/[id]): universal, then the package's own.
  const terms = [...new Set([...(settings.offerUniversalTerms ?? DEFAULT_UNIVERSAL_TERMS), ...item.terms])];
  return (
    <>
      <SiteHeader />
      <main className={c.page}>
        <div className={c.wrap}>
          <header className={s.head}>
            <div className={s.titleRow}>
              <Link className={s.back} href={packagePath(item.id)}>← Package</Link>
              <h1>{item.name}</h1>
            </div>
            <p className={s.fine}>{billingLabel(item)} package</p>
            {item.description && <VisualText value={item.description} className={s.lead} />}
          </header>
          {initial
            ? <PackageBuilder item={{ id: item.id, name: item.name, billing: item.billing, portalUploads: item.portalUploads, paymentOptions: item.paymentOptions, monthly: item.monthly, inclusions: item.inclusions }}
                terms={terms} initial={initial} initialQuote={initialQuote} signedIn={false} buyerBlocked={null} countries={countries} path={packageCustomizePath(item.id)} portalUrl={portalUrl} />
            : <p style={{ textAlign: "center" }}>This package cannot be bought right now. <a className="text-link" href="mailto:contact@merasoftware.com">Contact us →</a></p>}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
