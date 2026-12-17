import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/link";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { PlanBuilder } from "@/components/plans/plan-builder";
import { pageMetadata } from "@/lib/page-seo";
import { phoneCountries } from "@/lib/phone-countries";
import { portalAddresses } from "@/lib/portal";
import { initialChoice, planIdFromSegment, plainText, PLANS_PAGE_PATH, quoteRequest, type PlanQuote } from "@/lib/public-plans";
import { readPublicPlans } from "@/lib/public-plans-server";
import { readCachedPublicQuote } from "@/lib/sales-catalogue-server";
import c from "@/components/campaign/campaign.module.css";
import s from "@/components/plans/plans.module.css";
export const revalidate = false;
export function generateStaticParams() { return []; }

// One plan's own page (/plans/<name>-<id>, opened from a card on /plans). The visitor customizes the
// plan and sees the portal backend's price without signing in; components/plans/plan-builder.tsx.
// A plan that is not on sale is a 404. The id finds the plan, so an old name in the address still works.
type Props = { params: Promise<{ plan: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = planIdFromSegment((await params).plan);
  return id ? pageMetadata(`plans-${id}`) : {};
}

export default async function Page({ params }: Props) {
  const [resolvedParams, catalogue, countries] = await Promise.all([params, readPublicPlans(), phoneCountries()]);
  const id = planIdFromSegment(resolvedParams.plan);
  if (!id) notFound();
  const plan = catalogue.plans.find(entry => entry._id === id);
  if (!plan) notFound();

  let portalUrl = "";
  try { portalUrl = portalAddresses().portalUrl; } catch { /* Clients then ask the team instead. */ }

  const category = catalogue.categories.find(entry => entry.key === plan.categoryKey)?.label;
  const description = plainText(plan.description || "");
  // The page heading, as the portal's (frontend/src/components/CustomerPageHeader.js): a centred title
  // with the Back button at the left of its row (on a phone, on its own line above), the category and
  // description under it. It sits above both columns, so the steps and the "Your plan" card start level.
  const heading = (
    <header className={s.head}>
      <div className={s.titleRow}>
        <Link className={s.back} href={PLANS_PAGE_PATH}>← All plans</Link>
        <h1>{plan.serviceName}</h1>
      </div>
      {category && <p className={s.fine}>{category}</p>}
      {description && <p className={s.lead}>{description}</p>}
    </header>
  );
  const initial = initialChoice(plan, {});
  let initialQuote: { quote: PlanQuote; quoteKey: string } | null = null;
  if (initial) {
    try {
      const quoted = await readCachedPublicQuote<{ quote?: PlanQuote; quoteKey?: string }>("plan-catalogue/quote", quoteRequest(plan, initial));
      if (quoted?.quote) initialQuote = { quote: quoted.quote, quoteKey: String(quoted.quoteKey || "") };
    } catch { /* Client falls back to /api/plan-quote if backend quote fails during build. */ }
  }

  return (
    <>
      <SiteHeader />
      <main className={c.page}>
        <div className={c.wrap}>
          {heading}
          {initial
            ? <PlanBuilder plan={plan} initial={initial} initialQuote={initialQuote} viewer="visitor" portalUrl={portalUrl} buyerBlocked={null} countries={countries} />
            : <p style={{ textAlign: "center" }}>This plan cannot be bought right now. <a className="text-link" href="mailto:contact@merasoftware.com">Contact us →</a></p>}
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
