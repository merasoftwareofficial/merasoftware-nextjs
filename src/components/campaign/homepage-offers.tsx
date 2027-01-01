"use client";
import Link from "@/components/link";
import { useServerTime } from "@/components/use-server-time";
import type { OfferCard } from "@/lib/offers-page";
import type { PhoneCountry } from "@/components/phone-field";
import { OfferCardView } from "./offer-card";
import { OfferSubscribeModal, useOfferSubscribe } from "./offer-subscribe-modal";
import { packageOfferRunning } from "./package-card";
import s from "./campaign.module.css";

const HOMEPAGE_CARD_LIMIT = 3;

/**
 * Homepage Offers section (Smart Approach 1):
 * - When live offers exist: shows live OfferCardView cards + a compact 1-line Subscribe strip below.
 * - When NO live offers exist: hides offer cards completely and shows ONLY the 1-line Subscribe strip
 *   which opens the OfferSubscribeModal popup.
 */
export function HomepageOffers({
  cards,
  title,
  showOnHomepage,
  countries,
}: {
  cards: OfferCard[];
  title: string;
  showOnHomepage: boolean;
  notifyEnabled?: boolean;
  countries?: PhoneCountry[];
}) {
  const hasLiveOffer = showOnHomepage && cards.some(card => !card.ended && Boolean(card.item.quote.offer));
  const now = useServerTime(hasLiveOffer);
  const { modalOpen, autoSubscribed, checking, triggerSubscribe, closeModal } = useOfferSubscribe();

  if (!showOnHomepage) return null;

  const running = cards
    .filter(card => !card.ended && packageOfferRunning(card.item, now))
    .slice(0, HOMEPAGE_CARD_LIMIT);

  return (
    <section className="section section-white home-offers" id="offers" data-visit-section="offers">
      <div className="container">
        {running.length > 0 ? (
          <>
            <div className="section-top">
              <p className="eyebrow"><i /> OFFERS &amp; DEALS</p>
              <Link className="text-link" href="/offers">View all offers <span>↗</span></Link>
            </div>
            <h2 className="section-heading">
              {title || "Offers"} — <em>live now.</em>
            </h2>
            <div className={s.pkgGrid}>
              {running.map(({ item }) => (
                <OfferCardView key={item.id} item={item} now={now} />
              ))}
            </div>
          </>
        ) : null}

        <div className={`home-offers-subscribe-line${running.length > 0 ? " has-cards" : ""}`}>
          <p>
            {running.length > 0
              ? "Want early access to upcoming offers & deals?"
              : "Subscribe for latest offers & special deals — get notified first when a new offer goes live."}
          </p>
          <div className="home-offers-actions">
            <button
              type="button"
              className="button button-dark home-offers-sub-btn"
              disabled={checking}
              onClick={() => void triggerSubscribe()}
            >
              {checking ? "Subscribing…" : <>Subscribe for Offers <span>→</span></>}
            </button>
            <Link className="text-link" href="/offers">
              Past offers <span>→</span>
            </Link>
          </div>
        </div>
      </div>

      <OfferSubscribeModal open={modalOpen} onClose={closeModal} countries={countries} initialSubmitted={autoSubscribed} />
    </section>
  );
}
