"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";

function UnsubscribeContent() {
  const params = useSearchParams();
  const token = params.get("token") || "";
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState("");

  async function confirmUnsubscribe() {
    if (!token) {
      setError("Invalid or missing unsubscribe link.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/offer-unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Could not process your request.");
      setDone(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process your request.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main style={{ maxWidth: 520, margin: "64px auto", padding: "32px 24px", borderRadius: 12, border: "1px solid #e2e8f0", background: "#fff" }}>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 10 }}>Unsubscribe from Offer Updates</h1>
      {done ? (
        <>
          <p style={{ color: "#15803d", fontWeight: 500, marginBottom: 18 }}>
            You have been unsubscribed from future offer updates. Important project &amp; service messages will continue as normal.
          </p>
          <Link href="/" style={{ color: "#2563eb", textDecoration: "underline", fontSize: 14 }}>
            Back to MeraSoftware
          </Link>
        </>
      ) : (
        <>
          <p style={{ color: "#475569", marginBottom: 20, lineHeight: 1.5 }}>
            Click the button below to stop receiving promotional offer emails and WhatsApp offer updates from us.
          </p>
          {error && <p role="alert" style={{ color: "#b91c1c", marginBottom: 14, fontSize: 14 }}>{error}</p>}
          <button
            type="button"
            disabled={busy || !token}
            onClick={() => void confirmUnsubscribe()}
            style={{
              padding: "10px 20px",
              borderRadius: 8,
              border: "none",
              background: "#0f172a",
              color: "#fff",
              fontWeight: 600,
              cursor: busy || !token ? "not-allowed" : "pointer",
              opacity: busy || !token ? 0.6 : 1,
            }}
          >
            {busy ? "Unsubscribing…" : "Confirm Unsubscribe"}
          </button>
          {!token && <p style={{ color: "#b91c1c", marginTop: 12, fontSize: 13 }}>Missing unsubscribe token in URL.</p>}
        </>
      )}
    </main>
  );
}

export default function UnsubscribePage() {
  return (
    <Suspense fallback={<div style={{ maxWidth: 520, margin: "64px auto", padding: 24 }}>Loading…</div>}>
      <UnsubscribeContent />
    </Suspense>
  );
}
