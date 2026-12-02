"use client";
import { useEffect, useRef, useState } from "react";

/**
 * Offer Subscribe Popup Form.
 * Submits to /api/offer-subscribe -> backend creates a new Lead or updates an existing Lead
 * with the Offer Subscribed badge (reviving Negative/Dead leads via takeRequest).
 */
export function OfferSubscribeModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [notifyOffers, setNotifyOffers] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) {
      el.showModal();
    } else if (!open && el.open) {
      el.close();
    }
  }, [open]);

  function handleClose() {
    setError("");
    setSubmitted(false);
    onClose();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!notifyOffers) {
      setError("Please tick the offer alerts checkbox to subscribe.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/offer-subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, phone }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError(data?.error || "Could not subscribe right now. Please try again.");
        return;
      }
      setSubmitted(true);
      setName("");
      setEmail("");
      setPhone("");
    } catch {
      setError("Network error. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="offer-sub-dialog"
      aria-labelledby="offer-sub-title"
      onCancel={e => {
        e.preventDefault();
        handleClose();
      }}
      onClick={e => {
        if (e.target === dialogRef.current) handleClose();
      }}
    >
      <div className="offer-sub-panel">
        <div className="offer-sub-head">
          <div>
            <p className="offer-sub-eyebrow">OFFERS &amp; DEALS</p>
            <h3 id="offer-sub-title">Get notified for new offers</h3>
          </div>
          <button
            type="button"
            className="offer-sub-close"
            aria-label="Close popup"
            onClick={handleClose}
          >
            ✕
          </button>
        </div>

        {submitted ? (
          <div className="offer-sub-done">
            <p className="offer-sub-done-title">You&apos;re on the list!</p>
            <p className="offer-sub-done-copy">
              We&apos;ll notify you as soon as our next special offer goes live.
            </p>
            <button type="button" className="button button-dark" onClick={handleClose}>
              Done
            </button>
          </div>
        ) : (
          <form className="offer-sub-form" onSubmit={handleSubmit}>
            <label className="offer-sub-field">
              <span>Full Name *</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={100}
                placeholder="Your name"
                value={name}
                disabled={busy}
                onChange={e => setName(e.target.value)}
              />
            </label>
            <label className="offer-sub-field">
              <span>Email Address *</span>
              <input
                type="email"
                required
                maxLength={160}
                placeholder="you@example.com"
                value={email}
                disabled={busy}
                onChange={e => setEmail(e.target.value)}
              />
            </label>
            <label className="offer-sub-field">
              <span>Phone / WhatsApp Number *</span>
              <input
                type="tel"
                required
                minLength={5}
                maxLength={20}
                placeholder="+91 98765 43210"
                value={phone}
                disabled={busy}
                onChange={e => setPhone(e.target.value)}
              />
            </label>
            <label className="admin-check">
              <input
                type="checkbox"
                checked={notifyOffers}
                disabled={busy}
                onChange={e => setNotifyOffers(e.target.checked)}
              />
              <span>Notify me about upcoming offers &amp; deals</span>
            </label>
            {error ? <p className="form-error" role="alert">{error}</p> : null}
            <div className="offer-sub-actions">
              <button type="submit" className="button button-dark" disabled={busy}>
                {busy ? "Subscribing…" : <>Subscribe for Offers <span>→</span></>}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
