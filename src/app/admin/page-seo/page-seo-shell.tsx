"use client";

import { useSearchParams } from "next/navigation";
import type { Role } from "@/lib/auth";
import type { OrganizationSeo, PageSeo } from "@/lib/repo/types";
import { OrganizationForm } from "./organization-form";
import { PageSeoBrowser, type PageCardItem } from "./page-seo-browser";
import { PageSeoForm } from "./page-seo-form";
import { PAGE_GROUPS, STATUS_LABEL, type PageGroup } from "./page-seo-groups";

type SeoPage = Parameters<typeof PageSeoForm>[0]["page"];

export function PageSeoShell({
  items,
  pages,
  saved,
  organization,
  role,
}: {
  items: PageCardItem[];
  pages: SeoPage[];
  saved: Partial<Record<string, Partial<PageSeo>>>;
  organization?: OrganizationSeo;
  role: Role;
}) {
  const searchParams = useSearchParams();
  const key = searchParams?.get("page") ?? "";
  const groupParam = searchParams?.get("group") ?? "";

  const current = key ? items.find(item => item.key === key) : undefined;
  const currentPage = current && current.key !== "organization" ? pages.find(page => page.key === current.key) : undefined;
  const group: PageGroup = (PAGE_GROUPS as readonly string[]).includes(groupParam)
    ? (groupParam as PageGroup)
    : current
      ? (current.group as PageGroup)
      : "Main";
  const groupItems = items.filter(item => item.group === group);
  const counts = {
    total: items.length,
    custom: items.filter(item => item.status === "custom").length,
    todo: items.filter(item => item.status === "todo").length,
  };

  const softNavigate = (href: string) => {
    window.history.pushState(null, "", href);
  };

  return (
    <>
      <div className="seo-summary-row" aria-label="Summary">
        <span className="stat-pill"><b>{counts.total}</b> pages</span>
        <span className="stat-pill"><b>{counts.custom}</b> with custom text</span>
        <span className="stat-pill attention"><b>{counts.todo}</b> need attention</span>
      </div>

      {current ? (
        <>
          <nav className="seo-crumb" aria-label="Breadcrumb">
            <a
              href={`/admin/page-seo?group=${encodeURIComponent(group)}`}
              onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                softNavigate(`/admin/page-seo?group=${encodeURIComponent(group)}`);
              }}
            >
              Page SEO
            </a>
            <span aria-hidden="true">/</span>
            <a
              href={`/admin/page-seo?group=${encodeURIComponent(group)}`}
              onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                softNavigate(`/admin/page-seo?group=${encodeURIComponent(group)}`);
              }}
            >
              {group}
            </a>
            <span aria-hidden="true">/</span>
            <span>{current.name}</span>
          </nav>
          {current.key === "organization" ? (
            <OrganizationForm saved={organization} role={role} />
          ) : currentPage ? (
            <PageSeoForm key={currentPage.key} page={currentPage} name={current.name} saved={saved[currentPage.key]} role={role} />
          ) : null}
        </>
      ) : (
        <>
          <nav className="seo-tabs" aria-label="Page groups">
            {PAGE_GROUPS.map(name => {
              const href = `/admin/page-seo?group=${encodeURIComponent(name)}`;
              return (
                <a
                  key={name}
                  href={href}
                  className={name === group ? "seo-tab on" : "seo-tab"}
                  aria-current={name === group ? "page" : undefined}
                  onClick={event => {
                    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                    event.preventDefault();
                    softNavigate(href);
                  }}
                >
                  {name}
                </a>
              );
            })}
          </nav>
          <PageSeoBrowser
            key={group}
            items={groupItems}
            group={group}
            onOpenPage={pageKey => softNavigate(`/admin/page-seo?page=${encodeURIComponent(pageKey)}`)}
          />
          <p className="seo-legend">
            {(["todo", "custom", "builtin"] as const).map(status => (
              <span key={status} className={`seo-status seo-status-${status}`}>{STATUS_LABEL[status]}</span>
            ))}
          </p>
        </>
      )}
    </>
  );
}
