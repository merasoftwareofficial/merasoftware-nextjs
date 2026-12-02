"use client";

import { useState } from "react";
import { AdminModal } from "@/components/admin-confirm-dialog";

/**
 * Shared modal to view and edit universal offer/package Terms & Conditions
 * without leaving Packages or Service Plans.
 */
export function UniversalTermsModal({
  open,
  terms,
  onClose,
  onSaved,
}: {
  open: boolean;
  terms: string[];
  onClose: () => void;
  onSaved: (next: string[]) => void;
}) {
  const [text, setText] = useState(terms.join("\n"));
  const [syncedTerms, setSyncedTerms] = useState(terms);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  if (syncedTerms !== terms) {
    setSyncedTerms(terms);
    setText(terms.join("\n"));
  }

  async function save() {
    const cleaned = text.split("\n").map(line => line.trim()).filter(Boolean);
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/offers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "terms", terms: cleaned }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save universal terms.");
      onSaved(result as string[]);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save universal terms.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AdminModal open={open} title="Universal Terms & Conditions" onClose={onClose}>
      <div style={{ display: "grid", gap: 12 }}>
        <p style={{ margin: 0, color: "var(--pn-muted)", fontSize: "var(--fs-meta)" }}>
          Applied automatically to packages and offers that have &ldquo;Include Universal Terms &amp; Conditions&rdquo; enabled. One term per line.
        </p>
        <label className="admin-field" style={{ marginBottom: 0 }}>
          <span>Universal terms (one per line)</span>
          <textarea
            aria-label="Universal terms (one per line)"
            rows={8}
            disabled={busy}
            value={text}
            onChange={e => setText(e.target.value)}
          />
        </label>
        {error && <p className="form-error" role="alert" style={{ margin: 0 }}>{error}</p>}
        <div className="form-actions" style={{ marginTop: 4 }}>
          <button type="button" className="admin-action" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="admin-button" disabled={busy} onClick={() => void save()}>
            {busy ? "Saving…" : "Save universal T&C"}
          </button>
        </div>
      </div>
    </AdminModal>
  );
}
