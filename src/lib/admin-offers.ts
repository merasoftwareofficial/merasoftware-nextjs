import type { Offer } from "./offers";

export const OFFER_SECTIONS = [
  { id: "details", label: "All Offers", description: "Overview of all active, expired, draft and archived offers across Packages and Plans." },
  { id: "terms", label: "Universal T&C", description: "Manage common terms. Packages and Plans choose whether to include them." },
  { id: "listing", label: "Public Listing", description: "Manage the public /offers page heading and empty-state message." },
] as const;
export type OfferSection = typeof OFFER_SECTIONS[number]["id"];
export function offerSection(value?: string): OfferSection {
  return OFFER_SECTIONS.find(section => section.id === value)?.id ?? "details";
}
export function legacyOfferDestination(section?: string) {
  return `/admin/packages?section=offers&offerSection=${offerSection(section)}`;
}
export type OfferState = Offer["status"] | "active" | "expired";
export const offerIsRunning = (offer: Offer) => offerState(offer, Date.now()) === "active";
export function offerState(offer: Offer, now: number | null): OfferState {
  if (offer.status !== "published") return offer.status;
  if (now === null) return "published";
  const end = Date.parse(offer.endsAt);
  return !Number.isFinite(end) || end <= now ? "expired" : "active";
}
