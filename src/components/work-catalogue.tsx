"use client";

import { Suspense } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/link";
import { PortfolioCard } from "@/components/portfolio";
import { PortfolioFilters, type WorkCategoryChoice } from "@/components/portfolio-filters";
import type { PortfolioReaction, PublicPortfolioEntry } from "@/lib/portfolio/types";

type ReactionCountsMap = Record<string, Record<PortfolioReaction, number>>;

function WorkCatalogueInner({
  entries,
  categories,
  reactionCounts,
}: {
  entries: PublicPortfolioEntry[];
  categories: WorkCategoryChoice[];
  reactionCounts?: ReactionCountsMap;
}) {
  const params = useSearchParams();
  const category = params.get("category") ?? "";
  const type = params.get("type") ?? "";
  const rawPage = params.get("page") ?? "";

  const filtered = entries.filter(
    row => (!category || row.category === category) && (!type || row.type === type),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / 12));
  const requested = Number(rawPage);
  const page = Math.min(pages, Math.max(1, Number.isFinite(requested) ? Math.floor(requested) : 1));
  const href = (target: number) =>
    `/work?${new URLSearchParams({
      ...(category ? { category } : {}),
      ...(type ? { type } : {}),
      page: String(target),
    })}`;

  return (
    <>
      {entries.length > 0 && (
        <PortfolioFilters
          totalCount={entries.length}
          categories={categories}
          selectedCategory={category}
          selectedType={type}
        />
      )}
      {filtered.length ? (
        <div className="portfolio-grid">
          {filtered.slice((page - 1) * 12, page * 12).map(entry => (
            <PortfolioCard key={entry._id} entry={entry} initialCounts={reactionCounts?.[entry._id]} />
          ))}
        </div>
      ) : (
        <p className="portfolio-empty">
          Our project showcase is being prepared. <Link href="/contact">Talk to us about your project ↗</Link>
        </p>
      )}
      {pages > 1 ? (
        <nav className="portfolio-pagination" aria-label="Portfolio pages">
          {page > 1 ? <Link href={href(page - 1)}>← Previous</Link> : null}
          <span>Page {page} of {pages}</span>
          {page < pages ? <Link href={href(page + 1)}>Next →</Link> : null}
        </nav>
      ) : null}
    </>
  );
}

function WorkCatalogueFallback({
  entries,
  categories,
  reactionCounts,
}: {
  entries: PublicPortfolioEntry[];
  categories: WorkCategoryChoice[];
  reactionCounts?: ReactionCountsMap;
}) {
  const pages = Math.max(1, Math.ceil(entries.length / 12));
  return (
    <>
      {entries.length > 0 && (
        <PortfolioFilters totalCount={entries.length} categories={categories} selectedCategory="" selectedType="" />
      )}
      {entries.length ? (
        <div className="portfolio-grid">
          {entries.slice(0, 12).map(entry => (
            <PortfolioCard key={entry._id} entry={entry} initialCounts={reactionCounts?.[entry._id]} />
          ))}
        </div>
      ) : (
        <p className="portfolio-empty">
          Our project showcase is being prepared. <Link href="/contact">Talk to us about your project ↗</Link>
        </p>
      )}
      {pages > 1 ? (
        <nav className="portfolio-pagination" aria-label="Portfolio pages">
          <span>Page 1 of {pages}</span>
          <Link href="/work?page=2">Next →</Link>
        </nav>
      ) : null}
    </>
  );
}

export function WorkCatalogue({
  entries,
  categories,
  reactionCounts,
}: {
  entries: PublicPortfolioEntry[];
  categories: WorkCategoryChoice[];
  reactionCounts?: ReactionCountsMap;
}) {
  return (
    <Suspense fallback={<WorkCatalogueFallback entries={entries} categories={categories} reactionCounts={reactionCounts} />}>
      <WorkCatalogueInner entries={entries} categories={categories} reactionCounts={reactionCounts} />
    </Suspense>
  );
}
