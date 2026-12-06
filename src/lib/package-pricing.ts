import type { AddOn, PricingSnapshot, ServiceChoice } from "./sales-packages";

// A one-time package is priced from its category and add-on services (owner decision 10 Nov 2026). This is the
// admin form's preview of what the portal backend decides (helpers/salesPackages.js priceFromCatalogue): the
// backend reads every price itself and refuses a main price that does not match. The same fixtures run against
// both (tests/package-pricing.test.ts here, backend tests/packageServicesPricing.test.js).
//   · a new package takes today's category base price and add-on prices;
//   · a saved package keeps the prices it was saved with (only the quantity of an add-on may change);
//   · an add-on added later takes today's price; a different category, or "Update to current prices", takes all afresh.

const money = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

/** What the portal's own add-on list offers for a category: not hidden, for all categories or this one. */
export const addOnOffered = (addOn: AddOn, category: string) => !addOn.isHidden && (!addOn.compatibleWith.length || addOn.compatibleWith.includes(category));

export type PricedLine = { featureId: string; name: string; unitPrice: number; quantity: number; price: number; frozen: boolean; isQuantityBased: boolean; offered: boolean };
/** `terms`: the terms the package gets automatically (category, then each add-on), as the backend freezes them. */
export type PricePreview = { base: number | null; baseFrozen: boolean; lines: PricedLine[]; total: number | null; problems: string[]; terms: string[] };

/** An add-on's line in the package's included work: "5 × Reels" when it is sold by quantity, otherwise just its name. */
export const addOnLine = (name: string, quantity: number, isQuantityBased: boolean) =>
  isQuantityBased && Number.isInteger(quantity) && quantity >= 1 && quantity <= 1000 ? `${quantity} × ${name}` : name;

/** Whether a line of the included work is this add-on's: its bare name (older packages) or "N × name" (case-insensitive). */
export function isAddOnLine(line: string, name: string): boolean {
  const text = line.trim().toLowerCase();
  const target = name.trim().toLowerCase();
  const tail = ` × ${target}`;
  return text === target || (text.endsWith(tail) && /^\d+$/.test(text.slice(0, text.length - tail.length)));
}

/** The saved package this one is edited from: its category and frozen prices (missing for a new or hand-priced package). */
export type SavedPricing = { category: string; pricing?: PricingSnapshot } | undefined;

/** Replaces an add-on's inclusion line when its name or quantity-mode changes, preserving line order. */
export function syncInclusionLines(
  inclusions: string[],
  updates: { oldName: string; name: string; quantity: number; isQuantityBased: boolean }[],
): string[] {
  if (!updates.length) return inclusions;
  return inclusions.map(line => {
    const match = updates.find(u => isAddOnLine(line, u.oldName));
    return match ? addOnLine(match.name, match.quantity, match.isQuantityBased) : line;
  });
}

export type ScopeEntry = {
  text: string;
  locked: boolean;
  badge: string;
  featureId?: string;
};

/** Moves one item inside a list without mutating the source array. */
export function moveArrayItem<T>(list: readonly T[], fromIndex: number, toIndex: number): T[] {
  if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) {
    return [...list];
  }
  const next = [...list];
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/** Maps package inclusions into structured rows: add-on lines are locked badges in automatic mode. */
export function buildInclusionEntries(
  inclusions: readonly string[],
  autoLines: readonly PricedLine[],
  autoPriced: boolean,
): ScopeEntry[] {
  return inclusions
    .map(line => line.trim())
    .filter(Boolean)
    .map(text => {
      if (autoPriced) {
        const matched = autoLines.find(row => isAddOnLine(text, row.name));
        if (matched) return { text, locked: true, badge: "Add-on", featureId: matched.featureId };
      }
      return { text, locked: false, badge: autoPriced ? "Custom" : "" };
    });
}

/** Maps package terms into structured rows with source badges (Category, Add-on name, or Custom). */
export function buildTermEntries({
  category,
  categoryTerms = [],
  choices,
  addOns,
  saved,
  refresh = false,
  refreshServiceIds = [],
  customTerms,
  preferredOrder,
}: {
  category: string;
  categoryTerms?: readonly string[];
  choices: readonly ServiceChoice[];
  addOns: readonly AddOn[];
  saved?: SavedPricing;
  refresh?: boolean;
  refreshServiceIds?: readonly string[];
  customTerms: readonly string[];
  preferredOrder?: readonly string[];
}): ScopeEntry[] {
  const reuse = !!saved?.pricing && saved.category === category && !refresh;
  const refreshIds = new Set(refreshServiceIds);
  const byText = new Map<string, ScopeEntry>();
  const addEntry = (entry: ScopeEntry) => {
    const text = entry.text.trim();
    if (!text || byText.has(text)) return;
    byText.set(text, { ...entry, text });
  };

  for (const line of reuse ? (saved!.pricing!.categoryTerms ?? []) : categoryTerms) {
    addEntry({ text: line, locked: true, badge: "Category" });
  }
  const frozen = new Map(reuse ? saved!.pricing!.services.filter(row => !refreshIds.has(row.featureId)).map(row => [row.featureId, row]) : []);
  const catalogue = new Map(addOns.map(row => [row.id, row]));
  for (const choice of choices) {
    const kept = frozen.get(choice.featureId);
    const live = catalogue.get(choice.featureId);
    const label = kept?.name ?? live?.name ?? "Add-on";
    for (const line of kept ? (kept.terms ?? []) : (live?.terms ?? [])) {
      addEntry({ text: line, locked: true, badge: label, featureId: choice.featureId });
    }
  }
  for (const line of customTerms) {
    const text = line.trim();
    if (!text) continue;
    if (!byText.has(text)) {
      const wasPrevAuto = saved?.pricing ? automaticTermsOf(saved.pricing).includes(text) : false;
      if (!wasPrevAuto) addEntry({ text, locked: false, badge: "Custom" });
    }
  }

  const hasAutoInCustom = customTerms.some(line => byText.get(line.trim())?.locked);
  const orderSource = preferredOrder?.length ? preferredOrder : hasAutoInCustom ? customTerms : [];
  if (!orderSource.length) return [...byText.values()];
  const ordered: ScopeEntry[] = [];
  const used = new Set<string>();
  for (const line of orderSource) {
    const entry = byText.get(line.trim());
    if (entry && !used.has(entry.text)) {
      used.add(entry.text);
      ordered.push(entry);
    }
  }
  for (const entry of byText.values()) {
    if (!used.has(entry.text)) ordered.push(entry);
  }
  return ordered;
}

/** Moves an inclusion row and, when linked, aligns matching add-on terms to the new inclusion position. */
export function moveInclusionWithOptionalTerms(
  inclusionEntries: readonly ScopeEntry[],
  termEntries: readonly ScopeEntry[],
  fromIndex: number,
  toIndex: number,
  linkTerms: boolean,
): { inclusions: string[]; termsOrder: string[] } {
  const nextIncEntries = moveArrayItem(inclusionEntries, fromIndex, toIndex);
  const nextInclusions = nextIncEntries.map(entry => entry.text);
  const currentTerms = termEntries.map(entry => entry.text);
  const moved = inclusionEntries[fromIndex];
  if (!linkTerms || !moved?.featureId || fromIndex === toIndex) {
    return { inclusions: nextInclusions, termsOrder: currentTerms };
  }
  const movingTerms = termEntries.filter(entry => entry.featureId === moved.featureId);
  if (!movingTerms.length) return { inclusions: nextInclusions, termsOrder: currentTerms };
  const restTerms = termEntries.filter(entry => entry.featureId !== moved.featureId);

  let insertAt = 0;
  if (toIndex > 0) {
    const prevAddon = [...nextIncEntries.slice(0, toIndex)].reverse().find(entry => entry.featureId);
    if (prevAddon) {
      const lastPrev = restTerms.map(entry => entry.featureId).lastIndexOf(prevAddon.featureId);
      insertAt = lastPrev !== -1 ? lastPrev + 1 : restTerms.length;
    } else {
      const nextAddon = nextIncEntries.slice(toIndex + 1).find(entry => entry.featureId);
      const firstNext = nextAddon ? restTerms.findIndex(entry => entry.featureId === nextAddon.featureId) : -1;
      insertAt = firstNext !== -1 ? firstNext : 0;
    }
  }
  const nextTerms = [...restTerms.slice(0, insertAt), ...movingTerms, ...restTerms.slice(insertAt)];
  return { inclusions: nextInclusions, termsOrder: nextTerms.map(entry => entry.text) };
}

export function previewPrice({ category, basePrice, categoryTerms = [], choices, addOns, saved, refresh = false, refreshServiceIds = [] }: {
  category: string; basePrice: number | null | undefined; categoryTerms?: string[]; choices: ServiceChoice[]; addOns: AddOn[]; saved?: SavedPricing; refresh?: boolean; refreshServiceIds?: string[];
}): PricePreview {
  const problems: string[] = [];
  const reuse = !!saved?.pricing && saved.category === category && !refresh;
  const refreshIds = new Set(refreshServiceIds);
  let base: number | null;
  if (reuse) base = saved!.pricing!.categoryBasePrice;
  else if (basePrice === null || basePrice === undefined) { base = null; problems.push("This category has no base price yet. Set its base price first."); }
  else base = basePrice;
  const terms = new Set<string>(reuse ? (saved!.pricing!.categoryTerms ?? []) : categoryTerms);
  const frozen = new Map(reuse ? saved!.pricing!.services.filter(row => !refreshIds.has(row.featureId)).map(row => [row.featureId, row]) : []);
  const catalogue = new Map(addOns.map(row => [row.id, row]));
  const lines: PricedLine[] = [];
  for (const choice of choices) {
    const kept = frozen.get(choice.featureId);
    const live = catalogue.get(choice.featureId);
    const source = kept ?? (live && addOnOffered(live, category) ? live : undefined);
    if (!source) {
      const old = saved?.pricing?.services.find(row => row.featureId === choice.featureId);
      problems.push(old ? `${old.name} is no longer offered; remove it.` : "An add-on is not offered for this category. Remove it.");
      lines.push({ featureId: choice.featureId, name: old?.name ?? live?.name ?? "Unavailable add-on", unitPrice: 0, quantity: choice.quantity, price: 0, frozen: !!kept, isQuantityBased: !!old?.isQuantityBased, offered: false });
      continue;
    }
    const isQuantityBased = !!source.isQuantityBased;
    const quantity = isQuantityBased ? choice.quantity : 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 1000) problems.push(`Quantity for ${source.name} must be 1 to 1000.`);
    const unitPrice = kept ? kept.unitPrice : (live as AddOn).unitPrice;
    lines.push({ featureId: choice.featureId, name: source.name, unitPrice, quantity, price: money(unitPrice * quantity), frozen: !!kept, isQuantityBased, offered: kept ? !!(live && addOnOffered(live, category)) : true });
    // A saved add-on keeps the terms it was saved with; an add-on that had none when saved stays without (no backfill).
    for (const line of kept ? (kept.terms ?? []) : (live?.terms ?? [])) terms.add(line);
  }
  const total = base === null || problems.length ? null : money(base + lines.reduce((sum, row) => sum + row.price, 0));
  return { base, baseFrozen: reuse, lines, total, problems, terms: [...terms] };
}

/** The terms a package got automatically from its category and add-ons when it was saved (the backend freezes them in pricing). */
export const automaticTermsOf = (pricing?: PricingSnapshot): string[] =>
  pricing ? [...new Set([...(pricing.categoryTerms ?? []), ...pricing.services.flatMap(row => row.terms ?? [])])] : [];

/** The admin's own terms of a saved package: its terms without the automatic ones, which the form shows read-only. */
export const typedTermsOf = (terms: string[], pricing?: PricingSnapshot): string[] => {
  const automatic = new Set(automaticTermsOf(pricing));
  return terms.filter(line => !automatic.has(line));
};

/**
 * The package's Terms box shows the terms that come with its category and add-ons first (the same lines the backend adds on save),
 * then the admin's own. The form keeps only the admin's own lines (see typedTermsOf); these two turn that into the box's text and back.
 */
export const termsBoxText = (automatic: string[], typed: string[]): string => {
  const own = new Set(automatic);
  return [...automatic, ...typed.filter(line => !own.has(line))].join("\n");
};
/** The admin's own lines of the box's text: a line that is an automatic one is not the admin's (it comes back by itself). */
export const typedFromTermsBox = (text: string, automatic: string[]): string[] => {
  const own = new Set(automatic);
  return text.split("\n").filter(line => !own.has(line));
};

/** Choices that still make sense after the category changes: kept as saved when the category did not change, else only offered ones. */
export function choicesForCategory(choices: ServiceChoice[], category: string, addOns: AddOn[], saved?: SavedPricing): ServiceChoice[] {
  const keep = new Set(saved?.pricing && saved.category === category ? saved.pricing.services.map(row => row.featureId) : []);
  return choices.filter(choice => keep.has(choice.featureId) || addOns.some(row => row.id === choice.featureId && addOnOffered(row, category)));
}
