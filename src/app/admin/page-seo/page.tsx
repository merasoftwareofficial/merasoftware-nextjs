import { AdminHeader } from "@/components/admin-layout";
import { requireStaffPage } from "@/lib/auth";
import { allPageSeoPages } from "@/lib/page-seo";
import { settingsRepo } from "@/lib/repo";
import { organizationSeoChecks, pageSeoChecks, resolvePageSeo, seoIssues } from "@/lib/seo-rules";
import { type PageCardItem } from "./page-seo-browser";
import { pageGroup, pageName, pageStatus } from "./page-seo-groups";
import { PageSeoShell } from "./page-seo-shell";

export const metadata = { title: "Page SEO" };

/**
 * Search title, description and share image for the site's main pages and
 * package pages (lib/page-seo.ts lists them). Blog posts keep theirs in the blog form.
 *
 * Two views, both on this one page:
 * - `?group=<tab>` (default Main): the tab's pages as cards, with search.
 * - `?page=<key>`: one page's editor, with the Google preview beside the form.
 * `?page=organization` is the business details. "Fix →" on /admin/seo links here with `?page=`.
 */
export default async function PageSeoAdmin() {
  const user = await requireStaffPage("/admin/page-seo", "editor");
  const [settings, pages] = await Promise.all([
    settingsRepo.get(),
    allPageSeoPages(),
  ]);
  const saved = settings.pageSeo ?? {};
  const organizationIssues = seoIssues(organizationSeoChecks(settings.organization)).length;
  const organizationHasText = Boolean(settings.organization?.logoUrl || settings.organization?.sameAs?.length);

  // Every page as one list item: its tab, short name, path and status.
  const items: PageCardItem[] = [
    ...pages.map(page => {
      // Custom text means a saved title or description; a share image alone does not count.
      const hasSaved = Boolean(saved[page.key]?.title?.trim() || saved[page.key]?.description?.trim());
      const issues = seoIssues(pageSeoChecks(resolvePageSeo(page, saved[page.key]))).length;
      return { key: page.key, name: pageName(page.label), path: page.path, group: pageGroup(page.key), status: pageStatus(issues, hasSaved) };
    }),
    { key: "organization", name: "Business details", path: "Logo and profile links", group: "Business", status: pageStatus(organizationIssues, organizationHasText) },
  ];

  return (
    <main className="admin-main seo-page">
      <AdminHeader
        eyebrow="SEO"
        title="Page SEO"
        description="What Google and social previews show for each page. Leave a field empty to use the page's built-in text."
      />
      <PageSeoShell items={items} pages={pages} saved={saved} organization={settings.organization} role={user.role} />
    </main>
  );
}
