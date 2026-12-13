import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/link";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { PackageBuilder } from "@/components/packages/package-builder";
import { VisualText } from "@/components/visual-text-editor";
import { buyerAccountNotice, getSession } from "@/lib/auth";
import { portalAddresses } from "@/lib/portal";
import { pageMetadata } from "@/lib/page-seo";
import { phoneCountries } from "@/lib/phone-countries";
import { initialPackageChoice } from "@/lib/package-choice";
import { packageCustomizePath, packagePath, readCustomizablePackages } from "@/lib/package-pages-server";
import { billingLabel } from "@/lib/sales-packages";
import { getCachedSettings } from "@/lib/cached-settings";
import { DEFAULT_UNIVERSAL_TERMS } from "@/lib/offers";
import c from "@/components/campaign/campaign.module.css";
import s from "@/components/plans/plans.module.css";
export const dynamic = "force-dynamic";

// A package's customize page (src/docs/package.md §3): choose how to buy it, see the backend's price, and
// send a package start request with that choice. Only a published package with purchase settings has
// one, while package requests are on; others are a 404. While its offer runs this page prices with the offer
// (the backend quote includes it), so Get this package works the same with or without an offer.
type Props = { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { id } = await params;
  return (await readCustomizablePackages()).some(item => item.id === id) ? pageMetadata(`package-${id}-customize`) : { title: "Package not found" };
}

export default async function Page({ params, searchParams }: Props) {
  const [{ id }, packages, resolvedSearch, session, settings] = await Promise.all([
    params,
    readCustomizablePackages(),
    searchParams,
    getSession(),
    getCachedSettings(),
  ]);
  const item = packages.find(row => row.id === id);
  if (!item) notFound();
  const initial = initialPackageChoice(item, resolvedSearch);
  const user = session?.user ?? null;
  const buyerBlocked = buyerAccountNotice(session);
  const countries = user && !buyerBlocked ? await phoneCountries() : [];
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
                terms={terms} initial={initial} signedIn={!!user} buyerBlocked={buyerBlocked} countries={countries} path={packageCustomizePath(item.id)} portalUrl={portalUrl} />
            : <p style={{ textAlign: "center" }}>This package cannot be bought right now. <a className="text-link" href="mailto:contact@merasoftware.com">Contact us →</a></p>}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
