"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

type LinkPreview = { name: string; phone: string; email: string; alreadySubscribed: boolean };

function SubscribeOffersContent() {
  const params = useSearchParams();
  const token = params.get("token") || "";
  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<LinkPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!token) {
      setLoading(false);
      setError("Invalid or missing subscribe link.");
      return;
    }
    fetch(`/api/offer-subscribe-link?token=${encodeURIComponent(token)}`, { cache: "no-store" })
      .then(async res => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || "Invalid or expired subscribe link.");
        setInfo(data as LinkPreview);
      })
      .catch(err => setError(err instanceof Error ? err.message : "Invalid or expired subscribe link."))
      .finally(() => setLoading(false));
  }, [token]);

  async function confirmSubscribe() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/offer-subscribe-link", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not subscribe.");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not subscribe.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ maxWidth: 500, margin: "64px auto", padding: "32px 24px", borderRadius: 12, border: "1px solid #e2e8f0", background: "#fff" }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 10 }}>Subscribe to Offer Updates</h1>
      {loading ? (
        <p style={{ color: "#64748b" }}>Loading your details…</p>
      ) : done ? (
        <>
          <p style={{ color: "#15803d", fontWeight: 600, marginBottom: 12 }}>
            You&apos;re subscribed! We&apos;ve also sent a confirmation on WhatsApp.
          </p>
          <Link href="/offers" style={{ color: "#2563eb", textDecoration: "underline", fontSize: 14 }}>
            View Live Offers →
          </Link>
        </>
      ) : info ? (
        <>
          <div style={{ background: "#f8fafc", border: "1px solid #e2e8f0", borderRadius: 8, padding: 14, marginBottom: 18, fontSize: 14 }}>
            {info.name && <p style={{ margin: "0 0 4px" }}><strong>Name:</strong> {info.name}</p>}
            {info.phone && <p style={{ margin: "0 0 4px" }}><strong>WhatsApp:</strong> {info.phone}</p>}
            {info.email && <p style={{ margin: 0 }}><strong>Email:</strong> {info.email}</p>}
          </div>
          {error && <p role="alert" style={{ color: "#b91c1c", marginBottom: 12, fontSize: 14 }}>{error}</p>}
          <button
            type="button"
            disabled={busy}
            onClick={() => void confirmSubscribe()}
            style={{
              width: "100%",
              padding: "12px 20px",
              borderRadius: 8,
              border: "none",
              background: "#0f172a",
              color: "#fff",
              fontWeight: 600,
              fontSize: 15,
              cursor: busy ? "not-allowed" : "pointer",
              opacity: busy ? 0.65 : 1,
            }}
          >
            {busy ? "Subscribing…" : info.alreadySubscribed ? "Confirm Offer Subscription" : "Subscribe to Offers →"}
          </button>
        </>
      ) : (
        <p role="alert" style={{ color: "#b91c1c", fontSize: 14 }}>{error || "Invalid subscribe link."}</p>
      )}
    </main>
  );
}

export default function SubscribeOffersPage() {
  return (
    <Suspense fallback={<div style={{ maxWidth: 500, margin: "64px auto", padding: 24 }}>Loading…</div>}>
      <SubscribeOffersContent />
    </Suspense>
  );
}
