"use client";
import Link from "@/components/link";
import { formatIndiaDate } from "@/lib/date-time";
import { offerDiscountPercent } from "@/lib/offers";
import type { EndedOffer } from "@/lib/offers-page";
import { priceUnit, type QuotedPackage } from "@/lib/sales-packages";
import { packageOfferRunning, timeLeft } from "./package-card";
import s from "./campaign.module.css";

const money = (value: number) => `₹${value.toLocaleString("en-IN")}`;

/**
 * Simple, focused Offer Card used on /offers (and live offers on Homepage).
 * - Live card: package name, discount badge, offer title, struck regular prices -> offer price, countdown (clickable).
 * - Expired card: greyed out, non-clickable, "Expired" badge, ONLY struck-through expired offer price,
 *   plus a small clickable note if another live offer is currently running on the same package.
 */
export function OfferCardView({
  item,
  now,
  ended,
}: {
  item: QuotedPackage;
  now: number | null;
  ended?: EndedOffer | null;
}) {
  const offer = ended ? null : packageOfferRunning(item, now) ? item.quote.offer : null;
  const expired = offer ? null : ended ?? null;
  const href = `/package/${encodeURIComponent(item.id)}`;

  if (offer) {
    const discountedPrice = item.discountedPrice ?? item.regularPrice;
    const price = item.quote.finalPrice;
    const percent = offerDiscountPercent({ mainPrice: item.regularPrice, offerPrice: price });
    const saving = item.regularPrice - price;

    return (
      <Link className={`${s.offerCard} ${s.offerCardLive}`} href={href}>
        <div className={s.offerCardTop}>
          <span className={s.offerPkgName}>{item.name}</span>
          <span className={s.offerBadgeLive}>
            {percent > 0 ? `${percent}% OFF` : `Save ${money(saving)}`}
          </span>
        </div>
        <h3 className={s.offerCardTitle}>{offer.title}</h3>
        <div className={s.offerPrices}>
          <strong className={s.offerPriceNow}>
            {money(price)} <small>{priceUnit(item)}</small>
          </strong>
          <p className={s.offerPriceWas}>
            <del>{money(item.regularPrice)}</del>
            {discountedPrice < item.regularPrice ? (
              <> · <del>{money(discountedPrice)}</del></>
            ) : null}
            {saving > 0 ? <> · <b>Save {money(saving)}</b></> : null}
          </p>
        </div>
        <div className={s.offerCardFoot}>
          <span className={s.offerCountdown}>
            Ends in <b role="timer" aria-label="Time remaining">{timeLeft(offer.endsAt, now)}</b>
          </span>
          <span className={s.offerArrow}>View Offer →</span>
        </div>
      </Link>
    );
  }

  if (!expired) return null;

  const currentPrice = item.discountedPrice ?? item.regularPrice;
  const hasReplacement = typeof expired.activeOfferPrice === "number";

  return (
    <article className={`${s.offerCard} ${s.offerCardExpired}`} aria-label={`Expired offer: ${expired.title}`}>
      <div className={s.offerCardTop}>
        <span className={s.offerPkgName}>{item.name}</span>
        <span className={s.offerBadgeExpired}>Expired</span>
      </div>
      <h3 className={s.offerCardTitle}>{expired.title}</h3>
      <div className={s.offerPrices}>
        <p className={s.offerExpiredPrice}>
          Offer was <del>{money(expired.offerPrice)}</del> · Ended {formatIndiaDate(expired.endsAt)}
        </p>
        {!hasReplacement ? (
          <div className={s.offerExpiredNowBox}>
            <span className={s.offerExpiredNowLabel}>Now Available at</span>
            <strong className={s.offerExpiredNow}>
              {money(currentPrice)} <small>{priceUnit(item)}</small>
            </strong>
          </div>
        ) : null}
      </div>
      {hasReplacement ? (
        <div className={s.offerReplacement}>
          <div>
            <small className={s.offerReplacementLabel}>New Offer Live</small>
            <strong>
              {expired.activeOfferTitle ? `${expired.activeOfferTitle} · ` : ""}
              {money(expired.activeOfferPrice!)}
            </strong>
          </div>
          <Link href={href}>View Live Offer →</Link>
        </div>
      ) : (
        <div className={s.offerCardFoot}>
          <span className={s.offerExpiredNote}>Regular package pricing applies</span>
        </div>
      )}
    </article>
  );
}
