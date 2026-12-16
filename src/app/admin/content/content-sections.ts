/**
 * SSOT for the Website -> Content Management admin tabs (?tab=...).
 * Sidebar navigation, ContentShell, and legacy route redirects all read from here.
 */
export const CONTENT_TABS = [
  { id: "content", label: "Page content", href: "/admin/content" },
  { id: "variants", label: "Homepage variants", href: "/admin/content?tab=variants" },
  { id: "visuals", label: "Section visuals", href: "/admin/content?tab=visuals" },
  { id: "portfolio", label: "Portfolio", href: "/admin/content?tab=portfolio" },
  { id: "media", label: "Media library", href: "/admin/content?tab=media" },
] as const;

export type ContentTabId = (typeof CONTENT_TABS)[number]["id"];

export function contentTabOf(value?: string | null): ContentTabId {
  return CONTENT_TABS.find(tab => tab.id === value)?.id ?? "content";
}

export function contentHref(tab: ContentTabId = "content", query?: Record<string, string | undefined>): string {
  const params = new URLSearchParams();
  if (tab !== "content") params.set("tab", tab);
  if (query) {
    for (const [key, val] of Object.entries(query)) {
      if (val) params.set(key, val);
    }
  }
  const qs = params.toString();
  return qs ? `/admin/content?${qs}` : "/admin/content";
}
