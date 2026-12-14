"use client";

import { useEffect } from "react";
import { OfferTargetsPanel } from "./[slug]/offer-targets-panel";
import s from "./[slug]/offer-targets.module.css";

export type OfferTargetsModalOffer = {
  slug: string;
  title: string;
  running: boolean;
  ended: boolean;
};

export function OfferTargetsModal({
  offer,
  portalUrl = "",
  onClose,
  onChanged,
}: {
  offer: OfferTargetsModalOffer | null;
  portalUrl?: string;
  onClose: () => void;
  onChanged?: () => void;
}) {
  useEffect(() => {
    if (!offer) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [offer, onClose]);

  if (!offer) return null;

  return (
    <div
      className={s.modalBackdrop}
      role="presentation"
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className={s.modalDialog} role="dialog" aria-modal="true" aria-label={`Target Audience — ${offer.title}`}>
        <div className={s.modalHeader}>
          <div>
            <h2 className={s.modalTitle}>Target Audience — {offer.title}</h2>
            <p className={s.modalSubtitle}>
              People who reserved this offer or were added manually. Removing or marking as bought clears them from this offer&apos;s audience.
            </p>
          </div>
          <button type="button" className={s.modalClose} aria-label="Close" onClick={onClose}>
            ×
          </button>
        </div>
        <div className={s.modalBody}>
          <OfferTargetsPanel
            key={offer.slug}
            slug={offer.slug}
            running={offer.running}
            ended={offer.ended}
            portalUrl={portalUrl}
            onChanged={onChanged}
          />
        </div>
      </div>
    </div>
  );
}
