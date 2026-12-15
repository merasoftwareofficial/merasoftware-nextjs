"use client";
import Link from "@/components/link";
import { useServerTime } from "@/components/use-server-time";
import { endedFromQuote, type OfferCard } from "@/lib/offers-page";
import { packageOfferRunning, timeLeft } from "./package-card";

/**
 * Top announcement strip across public pages (Approach 1: Smart Urgency).
 * Shows only while a live offer is running and automatically hides when the timer hits zero.
 */
export function OfferAnnouncement({
  cards,
  showBar,
  customText,
}: {
  cards: OfferCard[];
  showBar: boolean;
  customText?: string;
}) {
  const hasLiveOffer = showBar && cards.some(card => !card.ended && Boolean(card.item.quote.offer));
  const now = useServerTime(hasLiveOffer);
  if (!hasLiveOffer) return null;

  const live = cards.map(card => ({
    item: card.item,
    ended: packageOfferRunning(card.item, now) ? null : card.ended ?? endedFromQuote(card.item),
  }));
  const firstLive = live.find(card => !card.ended);

  if (!firstLive?.item.quote.offer) return null;

  const offer = firstLive.item.quote.offer;
  const headline = customText?.trim() || `Live Offer: ${offer.title}`;
  return (
    <Link className="offer-announcement is-live" href="/offers">
      <span className="offer-announcement-badge">LIVE</span>
      <span className="offer-announcement-text">{headline}</span>
      <span className="offer-announcement-timer">Ends in {timeLeft(offer.endsAt, now)}</span>
      <span className="offer-announcement-cta">View Offer →</span>
    </Link>
  );
}
