/* eslint @next/next/no-img-element: off -- the logo is a static SVG in /public (see site-header.tsx). */
import Link from "@/components/link";
import { BRAND_LOGO } from "@/lib/brand";
import { atLeast, type Role } from "@/lib/auth";
import { StaffAlerts } from "@/components/staff-alerts";
import { ThemeToggle } from "@/components/theme-toggle";
import { AdminNavLinks, AdminNavResizeControls, type AdminNavGroup, type AdminNavItem } from "@/components/admin-nav-links";
import { COMMUNICATION_SECTIONS } from "@/app/admin/communication/communication-sections";
import type { PackagePage } from "@/lib/package-pages";

/**
 * Every nav entry, grouped so related work sits together, with the lowest role
 * that may open it. `also` = pages reached from inside that entry, which keep it
 * marked as the open one.
 */
const navigation: { title?: string; items: (AdminNavItem & { minimum: Role })[] }[] = [
  { items: [{ label: "Overview", href: "/admin", minimum: "moderator" }] },
  { title: "Business", items: [
    { label: "Leads", href: "/admin/leads", minimum: "editor" },
    { label: "Packages", href: "/admin/packages", minimum: "admin", also: ["/admin/offers", "/admin/plans", "/admin/add-ons"], soft: true, sub: [
      { label: "All Plans", href: "/admin/plans" },
      { label: "Add-ons", href: "/admin/add-ons" },
      { label: "Offers", href: "/admin/offers" },
    ] },
    { label: "Communication", href: "/admin/communication", minimum: "admin", also: ["/admin/email-control", "/admin/whatsapp"], soft: true, sub: [
      { label: "Overview", href: "/admin/communication", section: null },
      ...COMMUNICATION_SECTIONS.map(({ id, label, panel }) => ({ label, href: `/admin/communication?panel=${panel}`, section: id })),
    ] },
  ] },
  { title: "Website", items: [
    { label: "Content Management", href: "/admin/content", minimum: "editor", also: ["/admin/homepage-variants", "/admin/visuals", "/admin/portfolio", "/admin/media"], sub: [
      { label: "Page content", href: "/admin/content" },
      { label: "Homepage variants", href: "/admin/homepage-variants" },
      { label: "Section visuals", href: "/admin/visuals" },
      { label: "Portfolio", href: "/admin/portfolio" },
      { label: "Media library", href: "/admin/media" },
    ] },
  ] },
  { title: "Blog", items: [{ label: "Blog Management", href: "/admin/blog-management", minimum: "moderator", also: ["/admin/blog", "/admin/comments", "/admin/categories", "/admin/users"] }] },
  { title: "SEO", items: [
    { label: "SEO health", href: "/admin/seo", minimum: "editor" },
    { label: "Page SEO", href: "/admin/page-seo", minimum: "editor" },
  ] },
  { title: "System", items: [{ label: "Bandwidth & processes", href: "/admin/bandwidth", minimum: "admin" }] },
  { title: "Settings", items: [{ label: "Site settings", href: "/admin/settings", minimum: "admin" }] },
];
/** Pages that talk to the portal as its admin; shown only while the portal admin role is active. */
const SALES_PAGES = ["/admin/offers", "/admin/plans", "/admin/packages", "/admin/add-ons"];

/**
 * `role` comes from the signed-in user. The panel is staff-only; hiding what a
 * role cannot open keeps them out of pages that would only answer "Not allowed"
 * — every page still checks for itself (requireStaffPage).
 *
 * `pushKey` is the VAPID public key, passed only for an admin while push is
 * configured: then the admin-alert card asks this browser for permission
 * (owner decision, 3 Oct 2026: alerts go to admins only).
 */
export function AdminLayout({ children, role = "visitor", pushKey = null, salesAdmin = false, packagePages = [] }: { children: React.ReactNode; role?: Role; pushKey?: string | null; salesAdmin?: boolean; packagePages?: PackagePage[] }) {
  const packageSub = [
    ...packagePages.map(page => ({ label: page.title, href: `/admin/packages?page=${page.slug}`, pageSlug: page.slug })),
    { label: "All Plans", href: "/admin/plans" },
    { label: "Add-ons", href: "/admin/add-ons" },
    { label: "Offers", href: "/admin/offers" },
  ];
  // A group whose entries this role cannot open is dropped, heading and all.
  const visible: AdminNavGroup[] = navigation
    .map(({ title, items }) => ({ title, items: items.filter(({ href, minimum }) => atLeast(role, minimum) && (!SALES_PAGES.includes(href) || salesAdmin)).map(({ label, href, also, sub, soft }) => ({ label, href, also, sub: href === "/admin/packages" ? packageSub : sub, soft })) }))
    .filter(group => group.items.length);
  return <div className="admin-shell"><aside className="admin-nav"><div className="admin-nav-top"><Link className="brand brand-logo admin-brand" href="/"><img className="logo-on-light" src={BRAND_LOGO.light} alt={BRAND_LOGO.alt} width={BRAND_LOGO.width} height={BRAND_LOGO.height} /><img className="logo-on-dark" src={BRAND_LOGO.dark} alt={BRAND_LOGO.alt} width={BRAND_LOGO.width} height={BRAND_LOGO.height} /></Link><AdminNavResizeControls /></div><AdminNavLinks groups={visible} /><div className="admin-nav-foot"><ThemeToggle /><Link className="admin-nav-site" title="View website" href="/"><span className="admin-nav-label">View website</span><span aria-hidden="true">↗</span></Link></div></aside>{children}{pushKey ? <StaffAlerts publicKey={pushKey} /> : null}</div>;
}

export function AdminHeader({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <header className="admin-page-header"><div><p className="eyebrow"><i /> {eyebrow}</p><h1>{title}</h1><p className="admin-subtitle">{description}</p></div>{action}</header>;
}
