"use client";
import { useState } from "react";
import { useServerTime } from "@/components/use-server-time";
import { arrangePackages, categoryFilterChoices, DEFAULT_PACKAGE_LIST, publicEntry, typeFilterChoices, usableOptions, type PackageListOptions, type PackageSort } from "@/lib/package-list";
import { type ProjectCategory, type QuotedPackage } from "@/lib/sales-packages";
import { PackageCard, packageOfferRunning } from "./package-card";
import { SortMenu } from "./sort-menu";
import s from "./campaign.module.css";

const SORTS: { value: PackageSort; label: string }[] = [
  { value: "default", label: "Default (offers first)" },
  { value: "price_asc", label: "Price: low to high" },
  { value: "price_desc", label: "Price: high to low" },
  { value: "added", label: "Recently added" },
  { value: "modified", label: "Recently modified" },
];

/** One row of filter chips: All plus the choices this page has, each with its count. */
function FilterRow({ label, choices, selected, onPick }: { label: string; choices: { value: string; label: string; count: number }[]; selected: string; onPick: (value: string) => void }) {
  return <div className={s.pkgFilterRow} role="group" aria-label={`Filter by ${label.toLowerCase()}`}>
    <span className={s.pkgFilterLabel}>{label}</span>
    {choices.map(choice => <button key={choice.value} type="button" className={s.pkgChip} aria-pressed={selected === choice.value} onClick={() => onPick(choice.value)}>{choice.label} <span className={s.pkgCount}>{choice.count}</span></button>)}
  </div>;
}

/**
 * One package page (lib/package-pages.ts): its own heading and introduction above its packages.
 * Filters (lib/package-list.ts): type (one-time / monthly) and category, each row shown only when the page has
 * more than one choice; a sort (default, price, recently added, recently modified). The default is offers first, then
 * the admin's order, so an offer never leaves a half-empty row. "All packages" / "Offers running" switch the list while an
 * offer runs. Plans are not packages and never appear here.
 */
export function StaffPackages({ title, intro, items, categories, startsEnabled = false }: { title: string; intro: string; items: QuotedPackage[]; categories: ProjectCategory[]; startsEnabled?: boolean }) {
  const hasLiveOffer = items.some(item => Boolean(item.quote.offer));
  const now = useServerTime(hasLiveOffer);
  const [chosen, setChosen] = useState<PackageListOptions>(DEFAULT_PACKAGE_LIST);
  const isOffer = (item: QuotedPackage) => packageOfferRunning(item, now);
  const entries = items.map(item => publicEntry(item, isOffer(item)));
  const offers = entries.filter(entry => entry.offer);
  // The options that apply to this page right now: a filter that no longer has packages falls back to All.
  const options = usableOptions({ ...chosen, offersOnly: chosen.offersOnly && offers.length > 0 }, entries);
  const shown = arrangePackages(entries, options).map(entry => entry.item);
  const types = typeFilterChoices(entries);
  const cats = categoryFilterChoices(entries, categories);
  const change = (patch: Partial<PackageListOptions>) => setChosen(current => ({ ...current, ...patch }));
  return <div className={s.staff}>
    <header className={s.pkgHero}><h1>{title}</h1>{intro && <p>{intro}</p>}</header>
    {!items.length && <p>No packages are available right now. Contact us for a quotation.</p>}
    {items.length > 0 && <div className={s.pkgFilters}>
      {types.length > 1 && <FilterRow label="Type" choices={[{ value: "all", label: "All", count: items.length }, ...types]} selected={options.type} onPick={value => change({ type: value as PackageListOptions["type"] })} />}
      {cats.length > 1 && <FilterRow label="Category" choices={[{ value: "all", label: "All", count: items.length }, ...cats]} selected={options.category} onPick={value => change({ category: value })} />}
      {offers.length > 0 && <button type="button" className={`${s.pkgChip} ${s.pkgOfferChip}`} aria-pressed={options.offersOnly} onClick={() => change({ offersOnly: !options.offersOnly })}><i aria-hidden="true" />Offers <span className={s.pkgCount}>{offers.length}</span></button>}
      {items.length > 1 && <SortMenu options={SORTS} value={options.sort} onChange={sort => change({ sort })} />}
    </div>}
    {items.length > 0 && !shown.length && <div className={s.pkgFilterEmpty}><p>No packages match this filter.</p><button type="button" className={s.pkgChip} onClick={() => setChosen(DEFAULT_PACKAGE_LIST)}>Show all packages</button></div>}
    <div className={s.pkgGrid}>{shown.map(item => <PackageCard key={item.id} item={item} now={now} startsEnabled={startsEnabled} />)}</div>
  </div>;
}
