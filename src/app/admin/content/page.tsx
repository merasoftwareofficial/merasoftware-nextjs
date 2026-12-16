import { redirect } from "next/navigation";
import { atLeast, requireStaffPage } from "@/lib/auth";
import { legacyOfferDestination } from "@/lib/admin-offers";
import { linkGroups } from "@/lib/link-options";
import { findMediaUsage } from "@/lib/media-usage";
import { portfolioRepo } from "@/lib/portfolio/repo";
import { mediaRepo, settingsRepo } from "@/lib/repo";
import { contentTabOf } from "./content-sections";
import { ContentShell } from "./content-shell";

export const metadata = { title: "Content Management — Admin" };

export default async function WebsiteContent({ searchParams }: { searchParams: Promise<{ page?: string; section?: string; tab?: string }> }) {
  const query = await searchParams;
  if (query.page === "offers") redirect(legacyOfferDestination(query.section));
  const user = await requireStaffPage("/admin/content", "editor");
  const tab = contentTabOf(query.tab);
  const [settings, assets, links, portfolioEntries] = await Promise.all([
    settingsRepo.get(),
    mediaRepo.list(),
    linkGroups(),
    portfolioRepo.list(),
  ]);
  const initialMediaItems = tab === "media"
    ? await findMediaUsage(assets).then(usage => assets.map(asset => ({ asset, uses: usage.get(asset._id) ?? [] })))
    : null;
  const portalUrl = (process.env.PORTAL_URL || "").replace(/\/$/, "");
  return (
    <ContentShell
      settings={settings}
      assets={assets}
      links={links}
      portfolioEntries={portfolioEntries}
      portalUrl={portalUrl}
      canDeleteMedia={atLeast(user.role, "admin")}
      initialMediaItems={initialMediaItems}
    />
  );
}
