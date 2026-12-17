"use client";

/**
 * Deletes one of the author's own drafts. The API decides who may delete
 * (canDelete in blog-rules.ts); this only asks for confirmation first.
 */

import { useNavigate, useTask } from "@/components/loading/navigation";
import { invalidateAccountSection } from "@/lib/account-cache";
import { useState } from "react";

export function DeleteDraft({ id, onDeleted }: { id: string; onDeleted?: (id: string) => void }) {
  const router = useNavigate();
  const { busy, track } = useTask();
  const [error, setError] = useState("");

  async function remove() {
    if (!window.confirm("Delete this draft permanently?")) return;
    await track(async () => {
      setError("");
      const response = await fetch(`/api/blogs/${id}`, { method: "DELETE" });

      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        setError(data.error ?? "Could not delete this draft.");
        return;
      }
      invalidateAccountSection("posts");
      if (onDeleted) onDeleted(id);
      else router.refresh();
    });
  }

  return (
    <>
      <button className="my-post-delete" type="button" disabled={busy} onClick={remove}>
        {busy ? "Deleting…" : "Delete draft"}
      </button>
      {error ? <span className="form-error">{error}</span> : null}
    </>
  );
}
