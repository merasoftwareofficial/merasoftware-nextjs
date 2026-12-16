"use client";

import { useSearchParams } from "next/navigation";
import Link from "@/components/link";
import { SeoChecklist } from "@/components/seo-checks";
import type { SeoAuditGroup, SeoAuditIssue, SeoAuditRow } from "@/lib/seo-audit";

const FILTERS = [
  { label: "All issues", value: "" },
  { label: "Errors", value: "error" },
  { label: "Warnings", value: "warning" },
] as const;

export function SeoAuditView({ auditRows, groups }: { auditRows: SeoAuditRow[]; groups: SeoAuditGroup[] }) {
  const searchParams = useSearchParams();
  const level = searchParams?.get("level") ?? "";
  const filter = level === "error" || level === "warning" ? level : "";

  const rows = auditRows
    .map(row => ({ ...row, issues: filter ? row.issues.filter(issue => issue.level === filter) : row.issues }))
    .filter(row => row.issues.length > 0);
  const total = rows.reduce((sum, row) => sum + row.issues.length, 0);

  return (
    <>
      <div className="admin-filters">
        {FILTERS.map(item => {
          const href = item.value ? `/admin/seo?level=${item.value}` : "/admin/seo";
          return (
            <a
              key={item.value}
              href={href}
              className={filter === item.value ? "filter-chip on" : "filter-chip"}
              onClick={event => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                window.history.pushState(null, "", href);
              }}
            >
              {item.label}
            </a>
          );
        })}
      </div>

      {rows.length === 0 ? (
        <div className="admin-empty">
          <b>{filter ? `No ${filter}s.` : "No SEO issues."}</b>
          <br />
          Everything checked passes.
        </div>
      ) : (
        <>
          <p className="field-hint">
            {total} issue{total === 1 ? "" : "s"} on {rows.length} item{rows.length === 1 ? "" : "s"}.
          </p>
          {groups.map(group => {
            const groupRows = rows.filter(row => row.group === group);
            if (!groupRows.length) return null;
            return (
              <section className="seo-group" key={group}>
                <h2>
                  {group} <span>({groupRows.length})</span>
                </h2>
                <div className="review-queue">
                  {groupRows.map(row => (
                    <article className="review-item" key={row.key}>
                      <div className="review-head">
                        <div>
                          <p className="eyebrow">
                            <i /> {row.meta.toUpperCase()}
                          </p>
                          <h2>{row.title}</h2>
                        </div>
                        {row.viewHref ? (
                          <Link className="admin-action" href={row.viewHref} target="_blank">
                            View ↗
                          </Link>
                        ) : null}
                      </div>
                      <SeoChecklist checks={row.issues} fixHref={check => (check as SeoAuditIssue).href} />
                    </article>
                  ))}
                </div>
              </section>
            );
          })}
        </>
      )}
    </>
  );
}
