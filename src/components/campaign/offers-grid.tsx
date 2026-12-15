"use client";
import { useServerTime } from "@/components/use-server-time";
import type { PhoneCountry } from "@/components/phone-field";
import { endedFromQuote, sortEnded, type OfferCard } from "@/lib/offers-page";
import { OfferCardView } from "./offer-card";
import { OfferSubscribeModal, useOfferSubscribe } from "./offer-subscribe-modal";
import { packageOfferRunning } from "./package-card";
import s from "./campaign.module.css";

/**
 * The /offers page (app/offers/page.tsx): running offers first with their countdown, then expired offers
 * (lib/offers-page.ts). A countdown that reaches zero turns its card into the expired card at once.
 */
export function OffersGrid({ title, emptyMessage, cards, countries }: { title: string; emptyMessage: string; cards: OfferCard[]; countries?: PhoneCountry[] }) {
  const hasLiveOffer = cards.some(card => !card.ended && Boolean(card.item.quote.offer));
  const now = useServerTime(hasLiveOffer);
  const { modalOpen, autoSubscribed, checking, triggerSubscribe, closeModal } = useOfferSubscribe();
  const live = cards.map(card => ({
    item: card.item,
    ended: card.ended ?? (packageOfferRunning(card.item, now) ? null : endedFromQuote(card.item)),
  }));
  const shown = [...live.filter(card => !card.ended), ...sortEnded(live.filter(card => card.ended))];
  return <div className={s.staff}>
    <header className={s.pkgHero}>
      <p className={s.kicker}>OFFERS</p>
      <h1>{title}</h1>
      <div style={{ marginTop: 14 }}>
        <button
          type="button"
          className="button button-dark"
          disabled={checking}
          onClick={() => void triggerSubscribe()}
        >
          {checking ? "Subscribing…" : <>Subscribe for Offers <span>→</span></>}
        </button>
      </div>
    </header>
    {!shown.length && <p>{emptyMessage}</p>}
    <div className={s.pkgGrid}>{shown.map(({ item, ended }) => (
      <OfferCardView key={ended ? `${item.id}-ended-${ended.slug}` : item.id} item={item} ended={ended} now={now} />
    ))}</div>
    <OfferSubscribeModal open={modalOpen} onClose={closeModal} countries={countries} initialSubmitted={autoSubscribed} />
  </div>;
}
