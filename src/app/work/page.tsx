import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { WorkCatalogue } from "@/components/work-catalogue";
import { portfolioRepo } from "@/lib/portfolio/repo";
import { publicPortfolio } from "@/lib/portfolio/types";
import c from "@/components/campaign/campaign.module.css";

export const revalidate = false;
export const metadata = { title: "Our Work", description: "Explore websites, apps and software built by Mera Software." };

export default async function Work() {
  const entries = (await portfolioRepo.list(true)).map(publicPortfolio);
  const reactionCounts = entries.length > 0 ? await portfolioRepo.reactionCounts(entries.map(entry => entry._id)) : {};
  const categoryCounts = new Map<string, number>();
  for (const row of entries) {
    if (row.category) categoryCounts.set(row.category, (categoryCounts.get(row.category) ?? 0) + 1);
  }
  const categories = [...categoryCounts.keys()].sort().map(category => ({
    value: category,
    label: category.replaceAll("_", " "),
    count: categoryCounts.get(category) ?? 0,
  }));
  return (
    <>
      <SiteHeader />
      <main className={c.page}>
        <div className={c.wrap}>
          <div className={c.staff}>
            <header className={c.pkgHero}>
              <p className={c.kicker}>SELECTED WORK</p>
              <h1>Digital work for real business needs.</h1>
              <p>See the websites, apps, software and service work we create for our clients.</p>
            </header>
            <WorkCatalogue entries={entries} categories={categories} reactionCounts={reactionCounts} />
          </div>
        </div>
      </main>
      <SiteFooter />
    </>
  );
}
