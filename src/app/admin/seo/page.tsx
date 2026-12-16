import { AdminHeader } from "@/components/admin-layout";
import { requireStaffPage } from "@/lib/auth";
import { SEO_AUDIT_GROUPS, seoAudit } from "@/lib/seo-audit";
import { SeoAuditView } from "./seo-audit-view";

export const metadata = { title: "SEO health" };

/**
 * One place to see every SEO issue on the live site, each with a link that
 * opens the admin page at the field to fix (lib/seo-audit.ts says what is
 * covered). Nothing is stored: fixing a field removes its issue on the next visit.
 *
 * Editors and admins only — the people who can fix what it lists.
 */
export default async function SeoHealth() {
  await requireStaffPage("/admin/seo", "editor");
  const auditRows = await seoAudit();

  return (
    <main className="admin-main">
      <AdminHeader
        eyebrow="SEO"
        title="SEO health"
        description="Issues search engines can see on live and scheduled posts, homepage images and the Media Library. Fix → opens the place to change it."
      />
      <SeoAuditView auditRows={auditRows} groups={[...SEO_AUDIT_GROUPS]} />
    </main>
  );
}
