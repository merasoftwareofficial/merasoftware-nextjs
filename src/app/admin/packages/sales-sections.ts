/**
 * SSOT for the Sales / Packages admin sections (?section=...).
 * Sidebar navigation, SalesShell, and legacy route redirects all read from here.
 */
export const SALES_SECTIONS = [
  { id: "plans", label: "All Plans", href: "/admin/packages?section=plans" },
  { id: "add-ons", label: "Add-ons", href: "/admin/packages?section=add-ons" },
  { id: "offers", label: "Offers", href: "/admin/packages?section=offers" },
] as const;

export type SalesSectionId = (typeof SALES_SECTIONS)[number]["id"];

export function salesSectionOf(value?: string | null): SalesSectionId | null {
  return SALES_SECTIONS.find(section => section.id === value)?.id ?? null;
}

export function salesHref(section?: SalesSectionId | null, query?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  if (section) params.set("section", section);
  if (query) {
    for (const [key, val] of Object.entries(query)) {
      if (val) params.set(key, val);
    }
  }
  const qs = params.toString();
  return qs ? `/admin/packages?${qs}` : "/admin/packages";
}
