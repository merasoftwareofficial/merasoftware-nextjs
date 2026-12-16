"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/link";
import { AdminHeader } from "@/components/admin-header";
import { getAdminCache, isAdminCacheValid, setAdminCache } from "@/lib/admin-cache";
import { DEFAULT_HOMEPAGE_CONTENT } from "@/lib/homepage-content";
import type { LinkGroup } from "@/lib/link-options";
import type { MediaUse } from "@/lib/media-usage";
import { resolveAbout, resolveServices, sectionVisualIds, type ManagedPage } from "@/lib/page-content";
import type { PortfolioEntry } from "@/lib/portfolio/types";
import type { MediaAsset, Settings } from "@/lib/repo/types";
import { activeVisualSlots, resolveVisualConfigs } from "@/lib/visual-config";
import { CONTENT_PAGES } from "@/lib/website-content";
import { HomepageImageEditor } from "@/app/admin/homepage/homepage-image-editor";
import variantsStyles from "@/app/admin/homepage-variants/variants.module.css";
import { MediaUploader } from "@/app/admin/media/media-uploader";
import { PortfolioList } from "@/app/admin/portfolio/portfolio-list";
import { PortfolioSync } from "@/app/admin/portfolio/portfolio-sync";
import { VisualsEditor } from "@/app/admin/visuals/visuals-editor";
import { contentHref, contentTabOf } from "./content-sections";
import s from "./content.module.css";
import { PageSectionEditor } from "./page-section-editor";

export type MediaUsageItem = { asset: MediaAsset; uses: MediaUse[] };
const MEDIA_ITEMS_CACHE_KEY = "content:media-items";

export function ContentShell({
  settings,
  assets,
  links,
  portfolioEntries,
  portalUrl,
  canDeleteMedia,
  initialMediaItems,
}: {
  settings: Settings;
  assets: MediaAsset[];
  links: LinkGroup[];
  portfolioEntries: PortfolioEntry[];
  portalUrl: string;
  canDeleteMedia: boolean;
  initialMediaItems: MediaUsageItem[] | null;
}) {
  const searchParams = useSearchParams();
  const tab = contentTabOf(searchParams?.get("tab"));
  const pageParam = searchParams?.get("page") ?? "";
  const sectionParam = searchParams?.get("section") ?? "";
  const focusSlot = searchParams?.get("slot") ?? undefined;
  const focusAssetId = searchParams?.get("asset") ?? undefined;

  if (initialMediaItems && !getAdminCache<MediaUsageItem[]>(MEDIA_ITEMS_CACHE_KEY)) {
    setAdminCache(MEDIA_ITEMS_CACHE_KEY, initialMediaItems, { domain: "content" });
  }

  const [mediaItems, setMediaItems] = useState<MediaUsageItem[] | null>(
    () => getAdminCache<MediaUsageItem[]>(MEDIA_ITEMS_CACHE_KEY)?.data ?? initialMediaItems,
  );
  const [mediaLoading, setMediaLoading] = useState(false);
  const [mediaError, setMediaError] = useState("");

  const activeMediaItems = (isAdminCacheValid(MEDIA_ITEMS_CACHE_KEY)
    ? getAdminCache<MediaUsageItem[]>(MEDIA_ITEMS_CACHE_KEY)?.data
    : null) ?? mediaItems;

  useEffect(() => {
    if (tab !== "media" || isAdminCacheValid(MEDIA_ITEMS_CACHE_KEY)) return;
    let cancelled = false;
    setMediaLoading(true);
    setMediaError("");
    fetch("/api/media?usage=1", { cache: "no-store" })
      .then(async response => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || "Could not load media library.");
        }
        return response.json() as Promise<MediaUsageItem[]>;
      })
      .then(items => {
        if (cancelled) return;
        setAdminCache(MEDIA_ITEMS_CACHE_KEY, items, { domain: "content" });
        setMediaItems(items);
      })
      .catch(error => {
        if (cancelled) return;
        setMediaError(error instanceof Error ? error.message : "Could not load media library.");
      })
      .finally(() => {
        if (!cancelled) setMediaLoading(false);
      });
    return () => { cancelled = true; };
  }, [tab]);

  const softNavigate = (href: string) => {
    window.history.pushState(null, "", href);
  };

  if (tab === "variants") {
    return (
      <main className="admin-main">
        <AdminHeader eyebrow="SAVED DESIGNS" title="Homepage variants" description="Browse saved homepage designs and open their full previews." />
        <article className={variantsStyles.card}>
          <div className={variantsStyles.preview}>
            <iframe src="/preview/homepage-variants/digital-presence" title="Digital Presence homepage design preview" loading="lazy" tabIndex={-1} />
          </div>
          <div className={variantsStyles.content}>
            <span className={variantsStyles.badge}>VARIANT 01 · SAVED</span>
            <h2>Digital Presence</h2>
            <p>The original saved English design: white, navy and teal, website and social media visuals, service cards, starting prices and a contact section.</p>
            <dl>
              <div><dt>Language</dt><dd>English</dd></div>
              <div><dt>Layout</dt><dd>Desktop & mobile</dd></div>
              <div><dt>Status</dt><dd>Preview only</dd></div>
            </dl>
            <Link className={variantsStyles.button} href="/preview/homepage-variants/digital-presence" target="_blank" rel="noreferrer">Open full preview ↗</Link>
            <p className={variantsStyles.note}>The current homepage is unchanged. This saved variant is independent of the campaign page.</p>
          </div>
        </article>
      </main>
    );
  }

  if (tab === "visuals") {
    const slots = activeVisualSlots(settings);
    const initial = resolveVisualConfigs(settings, slots.map(slot => slot.id));
    return (
      <main className="admin-main">
        <AdminHeader eyebrow="SITE CONTENT" title="Section visuals" description="Set a meaningful pattern, image, animated GIF or silent looping video for every website section." />
        <VisualsEditor initial={initial} assets={assets} focusSlot={focusSlot} slots={slots} links={links} />
      </main>
    );
  }

  if (tab === "portfolio") {
    return (
      <main className="admin-main">
        <AdminHeader eyebrow="SITE CONTENT" title="Portfolio" description="Projects and purchased services arrive as drafts. Review screenshots and publish the work you want to show." />
        <PortfolioSync />
        <PortfolioList entries={portfolioEntries} portalUrl={portalUrl} />
      </main>
    );
  }

  if (tab === "media") {
    return (
      <main className="admin-main">
        <AdminHeader
          eyebrow="CLOUDINARY MEDIA"
          title="Media library"
          description="Upload images, animated GIFs and MP4 videos to Cloudinary. A file in use shows where it is used and cannot be deleted until it is removed from there."
        />
        {mediaError ? (
          <p role="alert" className="form-error">{mediaError}</p>
        ) : mediaLoading || !activeMediaItems ? (
          <p className="admin-subtitle">Loading media library...</p>
        ) : (
          <MediaUploader items={activeMediaItems} canDelete={canDeleteMedia} focusId={focusAssetId} />
        )}
      </main>
    );
  }

  const page = CONTENT_PAGES.find(item => item.id === pageParam) ?? CONTENT_PAGES[0];
  const section = page.sections.find(item => item.id === sectionParam) ?? page.sections[0];
  const managedPage: ManagedPage | undefined = page.id === "about" || page.id === "services" ? page.id : undefined;
  const resolved = managedPage ? (managedPage === "about" ? resolveAbout(settings) : resolveServices(settings)) : undefined;
  const managedContent = resolved ? (resolved as unknown as Record<string, unknown>)[section.id] : undefined;
  const managedVisuals = managedPage ? resolveVisualConfigs(settings, sectionVisualIds(managedPage, section.id, managedContent)) : {};
  const homeContent = settings.homepageContent ?? DEFAULT_HOMEPAGE_CONTENT;
  const homeVisuals = section.homeSection
    ? resolveVisualConfigs(settings, activeVisualSlots(settings).filter(slot => slot.pageId === "home").map(slot => slot.id))
    : {};

  return (
    <main className="admin-main">
      <AdminHeader
        eyebrow="SITE CONTENT"
        title="Content Management"
        description="Choose a page and section to manage its content. About and Services include their visual controls below."
        action={<button type="button" className="admin-button" onClick={() => softNavigate(contentHref("visuals"))}>Section visuals ↗</button>}
      />
      <div className={s.layout}>
        <nav className={s.navigation} aria-label="Website content sections">
          {CONTENT_PAGES.map(group => (
            <div className={s.group} key={group.id}>
              <h2>{group.label}</h2>
              {group.sections.map(item => {
                const href = contentHref("content", { page: group.id, section: item.id });
                const isCurrent = group.id === page.id && item.id === section.id;
                return (
                  <a
                    key={item.id}
                    href={href}
                    aria-current={isCurrent ? "page" : undefined}
                    onClick={event => {
                      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      softNavigate(href);
                    }}
                  >
                    {item.label}
                  </a>
                );
              })}
            </div>
          ))}
        </nav>
        <section className={s.editor} aria-labelledby="content-section-title">
          <div className={s.sectionHeader}>
            <div>
              <h2 id="content-section-title">{page.label} → {section.label}</h2>
              <p>{section.description}</p>
            </div>
            <Link className="admin-action" href={page.href} target="_blank" rel="noreferrer">View page ↗</Link>
          </div>
          {section.editor && (
            <p>
              {section.editor.href === "/admin/portfolio" ? (
                <button type="button" className="admin-action" onClick={() => softNavigate(contentHref("portfolio"))}>{section.editor.label} →</button>
              ) : (
                <Link className="admin-action" href={section.editor.href}>{section.editor.label} →</Link>
              )}
            </p>
          )}
          {managedPage && managedContent ? (
            <PageSectionEditor
              key={`${page.id}.${section.id}`}
              page={managedPage}
              section={section.id}
              initial={managedContent}
              initialVisuals={managedVisuals}
              assets={assets}
              links={links}
            />
          ) : section.homeSection ? (
            <HomepageImageEditor
              embedded
              key={`${page.id}.${section.id}`}
              initialSection={section.homeSection}
              initialContent={homeContent}
              initialVisuals={homeVisuals}
              assets={assets}
              links={links}
            />
          ) : section.editor ? (
            <div className={s.status}><p>Manage these entries in their existing editor. Published entries appear on the website.</p></div>
          ) : (
            <div className={s.status}>
              <span className={s.badge}>Not yet editable</span>
              <p>This content is currently maintained in the website source. Admin editing is not connected yet.</p>
              {section.reference && <Link className="admin-action" href={section.reference.href}>{section.reference.label} →</Link>}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
