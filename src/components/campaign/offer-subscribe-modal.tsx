"use client";
import { useEffect, useRef, useState } from "react";
import type { PhoneCountry } from "@/components/phone-field";

const DEFAULT_COUNTRIES: PhoneCountry[] = [
  { code: "+91", label: "India", digits: 10 },
  { code: "+1", label: "USA / Canada", digits: 10 },
  { code: "+44", label: "United Kingdom", digits: 10 },
  { code: "+971", label: "UAE", digits: 9 },
  { code: "+966", label: "Saudi Arabia", digits: 9 },
  { code: "+974", label: "Qatar", digits: 8 },
  { code: "+65", label: "Singapore", digits: 8 },
  { code: "+61", label: "Australia", digits: 9 },
  { code: "+977", label: "Nepal", digits: 10 },
];

export function useOfferSubscribe() {
  const [modalOpen, setModalOpen] = useState(false);
  const [autoSubscribed, setAutoSubscribed] = useState(false);
  const [checking, setChecking] = useState(false);

  async function triggerSubscribe() {
    if (checking) return;
    setChecking(true);
    try {
      const authRes = await fetch("/api/auth", { cache: "no-store" });
      const authData = authRes.ok ? await authRes.json().catch(() => null) : null;
      if (authData?.user) {
        const subRes = await fetch("/api/offer-subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "account" }),
        });
        const subData = await subRes.json().catch(() => null);
        if (subRes.ok && subData?.subscribed) {
          setAutoSubscribed(true);
          setModalOpen(true);
          return;
        }
      }
    } catch {
      // Fallback to guest modal below
    } finally {
      setChecking(false);
    }
    setAutoSubscribed(false);
    setModalOpen(true);
  }

  function closeModal() {
    setModalOpen(false);
    setAutoSubscribed(false);
  }

  return { modalOpen, autoSubscribed, checking, triggerSubscribe, closeModal };
}

/**
 * Fast WhatsApp-First Offer Subscribe Popup.
 * Full Name + Country + WhatsApp Number (mandatory) + Email (optional).
 */
export function OfferSubscribeModal({
  open,
  onClose,
  countries = DEFAULT_COUNTRIES,
  initialSubmitted = false,
}: {
  open: boolean;
  onClose: () => void;
  countries?: PhoneCountry[];
  initialSubmitted?: boolean;
}) {
  const countryList = countries.length ? countries : DEFAULT_COUNTRIES;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState("");
  const [countryCode, setCountryCode] = useState("+91");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(initialSubmitted);

  useEffect(() => {
    setSubmitted(initialSubmitted);
  }, [initialSubmitted, open]);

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
        body: JSON.stringify({ name, countryCode, phone, email }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        setError(data?.error || "Could not subscribe right now. Please try again.");
        return;
      }
      setSubmitted(true);
      setName("");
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
              <span>Full Name *</span>
              <input
                type="text"
                required
                minLength={2}
                maxLength={100}
                placeholder="Your full name"
                value={name}
                disabled={busy}
                onChange={e => setName(e.target.value)}
              />
            </label>
            <label className="offer-sub-field">
              <span>Country *</span>
              <select
                value={countryCode}
                disabled={busy}
                onChange={e => setCountryCode(e.target.value)}
              >
                {countryList.map(c => (
                  <option key={c.code} value={c.code}>{c.label} ({c.code})</option>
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
