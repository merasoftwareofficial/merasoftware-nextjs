"use client";
import { useEffect, useRef, useState } from "react";

const COUNTRY_CODES = [
  { code: "+91", label: "India (+91)" },
  { code: "+1", label: "US / Canada (+1)" },
  { code: "+44", label: "UK (+44)" },
  { code: "+61", label: "Australia (+61)" },
  { code: "+971", label: "UAE (+971)" },
  { code: "+65", label: "Singapore (+65)" },
  { code: "+60", label: "Malaysia (+60)" },
  { code: "+49", label: "Germany (+49)" },
  { code: "+33", label: "France (+33)" },
  { code: "+81", label: "Japan (+81)" },
];

/**
 * Fast WhatsApp-First Offer Subscribe Popup.
 * Country + WhatsApp Number (mandatory) + Email (optional).
 */
export function OfferSubscribeModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [countryCode, setCountryCode] = useState("+91");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(false);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    else if (!open && el.open) el.close();
  }, [open]);

  function handleClose() {
    setError("");
    setSubmitted(false);
    onClose();
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/offer-subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ countryCode, phone, email }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError(data?.error || "Could not subscribe right now. Please try again.");
        return;
      }
      setSubmitted(true);
      setPhone("");
      setEmail("");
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
            <p className="offer-sub-done-title">You&apos;re subscribed!</p>
            <p className="offer-sub-done-copy">
              We&apos;ve sent a confirmation on WhatsApp and will notify you as soon as our next offer goes live.
            </p>
            <button type="button" className="button button-dark" onClick={handleClose}>
              Done
            </button>
          </div>
        ) : (
          <form className="offer-sub-form" onSubmit={handleSubmit}>
            <label className="offer-sub-field">
              <span>Country *</span>
              <select
                value={countryCode}
                disabled={busy}
                onChange={e => setCountryCode(e.target.value)}
              >
                {COUNTRY_CODES.map(c => (
                  <option key={c.code} value={c.code}>{c.label}</option>
                ))}
              </select>
            </label>
            <label className="offer-sub-field">
              <span>WhatsApp Number *</span>
              <input
                type="tel"
                required
                minLength={5}
                maxLength={20}
                placeholder="98765 43210"
                value={phone}
                disabled={busy}
                onChange={e => setPhone(e.target.value)}
              />
            </label>
            <label className="offer-sub-field">
              <span>Email Address (Optional)</span>
              <input
                type="email"
                maxLength={160}
                placeholder="you@example.com"
                value={email}
                disabled={busy}
                onChange={e => setEmail(e.target.value)}
              />
            </label>
            {error ? <p className="form-error" role="alert">{error}</p> : null}
            <div className="offer-sub-actions">
              <button type="submit" className="button button-dark" disabled={busy}>
                {busy ? "Checking WhatsApp…" : <>Subscribe for Offers <span>→</span></>}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
