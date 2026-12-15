"use client";

import { useState } from "react";

export function RefreshCacheButton() {
  const [status, setStatus] = useState<"idle" | "busy" | "done" | "error">("idle");

  async function refresh() {
    if (status === "busy") return;
    setStatus("busy");
    try {
      const response = await fetch("/api/admin/revalidate", { method: "POST" });
      if (!response.ok) throw new Error("Refresh failed");
      setStatus("done");
      window.setTimeout(() => setStatus("idle"), 3000);
    } catch {
      setStatus("error");
      window.setTimeout(() => setStatus("idle"), 4000);
    }
  }

  const label =
    status === "busy"
      ? "Refreshing…"
      : status === "done"
        ? "Cache refreshed ✓"
        : status === "error"
          ? "Refresh failed"
          : "Refresh website cache";

  return (
    <button
      type="button"
      className="admin-button secondary"
      onClick={() => void refresh()}
      disabled={status === "busy"}
      title="Clear cached public pages so latest portal/offer changes appear immediately"
    >
      {label}
    </button>
  );
}
