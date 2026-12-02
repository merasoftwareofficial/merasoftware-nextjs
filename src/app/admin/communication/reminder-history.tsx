"use client";

import { CapsuleSelect } from "@/components/capsule-select";
import { useCallback, useMemo, useState } from "react";
import { useConfirmDialog } from "@/components/admin-confirm-dialog";
import { useCommunicationRefresh } from "@/lib/communication-live";
import { formatIndiaDateTime } from "@/lib/date-time";
import { Loader } from "@/app/admin/email-control/loader";
import styles from "../email-control/email-control.module.css";
import c from "./actions-panel.module.css";
import s from "./communication.module.css";
import { InfoTip } from "./reminder-info";

type Row = { _id: string; customer: string; audience?: "customer" | "admin"; ruleName: string; source: string; dueAt: string; status: string; reason?: string; channel: string; channelOutcomes?: { email?: string; whatsapp?: string } };
type View = "all" | "upcoming" | "today" | "sent" | "sent_today" | "attention" | "cancelled";
type Reply = { page: number; pageSize: number; view: View; total: number; rows: Row[] };

function sourceLabel(source: string) {
  if (source === "action") return "Automated message";
  if (source === "monthly_package") return "Monthly package";
  if (source === "broadcast") return "Broadcast";
  return source;
}

export function ReminderHistory({ active, source, compact = false }: { active: boolean; source?: "monthly_package" | "broadcast" | "action"; compact?: boolean }) {
  const [page, setPage] = useState(1), [data, setData] = useState<Reply | null>(null), [error, setError] = useState("");
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");
  const [retrying, setRetrying] = useState("");
  const [cancelling, setCancelling] = useState("");
  const [queuePaused, setQueuePaused] = useState<boolean | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});

  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const [response, queueRes] = await Promise.all([
        fetch(`/api/auto-reply/reminder-runs?page=${page}&view=${view}${source ? `&source=${source}` : ""}`, { signal, cache: "no-store" }),
        fetch("/api/auto-reply/action-rules/queue-status", { signal, cache: "no-store" }).catch(() => null),
      ]);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load reminder activity.");
      if (queueRes?.ok) {
        const qJson = await queueRes.json().catch(() => null);
        if (!signal.aborted && typeof qJson?.data?.paused === "boolean") setQueuePaused(qJson.data.paused);
      }
      if (!signal.aborted) { setData(result.data); setSelectedIds({}); setError(""); }
    } catch (failure) { if (!signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load reminder activity."); }
  }, [page, view, source]);
  useCommunicationRefresh(load, active, 0, `${page}:${view}`);

  async function toggleQueuePause() {
    if (queuePaused === null) return;
    setPauseBusy(true); setError("");
    try {
      const response = await fetch("/api/auto-reply/action-rules/queue-pause", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paused: !queuePaused }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not update queue state.");
      setQueuePaused(Boolean(result.data?.paused));
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not update queue state."); }
    finally { setPauseBusy(false); }
  }

  async function retry(id: string) {
    setRetrying(id); setError("");
    try {
      const response = await fetch(`/api/auto-reply/reminder-runs/${id}/retry`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not retry this reminder.");
      await load(new AbortController().signal);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not retry this reminder."); }
    finally { setRetrying(""); }
  }

  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  async function cancelRun(id: string) {
    if (!(await confirm({
      title: "Cancel reminder step?",
      message: "Cancel this scheduled reminder step?",
      confirmLabel: "Cancel step",
    }))) return;
    setCancelling(id); setError("");
    try {
      const response = await fetch(`/api/auto-reply/action-rules/runs/${id}/cancel`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not cancel this reminder.");
      await load(new AbortController().signal);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not cancel this reminder."); }
    finally { setCancelling(""); }
  }

  const ready = data?.page === page && data.view === view;
  const rows = useMemo(() => {
    const list = data?.rows || [];
    const needle = query.trim().toLowerCase();
    return needle ? list.filter(row => `${row.customer} ${row.ruleName} ${row.audience || ""} ${row.status} ${row.reason || ""}`.toLowerCase().includes(needle)) : list;
  }, [data, query]);

  const isCancellable = (row: Row) => row.source === "action" && (row.status === "scheduled" || row.status === "queued");
  const cancellableRows = rows.filter(isCancellable);
  const selectedCancellableIds = cancellableRows.map(r => r._id).filter(id => Boolean(selectedIds[id]));
  const allPageSelected = cancellableRows.length > 0 && selectedCancellableIds.length === cancellableRows.length;

  async function cancelBulk(mode: "selected" | "all") {
    if (mode === "selected" && !selectedCancellableIds.length) return;
    if (!(await confirm({
      title: mode === "all" ? "Stop all queued reminders?" : "Cancel selected reminders?",
      message: mode === "all"
        ? "This will cancel all scheduled and queued automated reminders across the entire queue. Cancelled messages will not be sent."
        : `Cancel ${selectedCancellableIds.length} selected scheduled/queued reminder(s)?`,
      confirmLabel: mode === "all" ? "Stop all queued" : "Cancel selected",
    }))) return;
    setBulkBusy(true); setError("");
    try {
      const response = await fetch("/api/auto-reply/action-rules/runs/cancel-bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(mode === "all" ? { all: true } : { ids: selectedCancellableIds }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || "Could not cancel queued reminders.");
      await load(new AbortController().signal);
    } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not cancel queued reminders."); }
    finally { setBulkBusy(false); }
  }

  return <section className={styles.section} aria-label="Reminder activity">
    {compact ? <div className={s.workToolbar}><h3>Activity</h3><InfoTip label="Activity"><p>Scheduled and finished steps from the Automated message system. Queued means waiting for WhatsApp, not delivered.</p></InfoTip></div> : <h3>Reminder activity</h3>}
    {!compact && <p className={styles.muted}>Scheduled and finished steps from the Automated message system. Queued means waiting for WhatsApp, not delivered.</p>}
    {queuePaused && (
      <p className={styles.error} style={{ background: "#fef3c7", color: "#92400e", borderColor: "#f59e0b" }} role="status">
        Automated message queue is paused — no scheduled reminders will be sent until you resume it.
      </p>
    )}
    <div className={c.toolbar}>
      <div className={styles.filters}><span>Show</span> <CapsuleSelect ariaLabel="Show" value={view} onChange={value => { setPage(1); setView(value as View); }} options={[{ value: "all", label: "All active & sent" }, { value: "upcoming", label: "Upcoming scheduled" }, { value: "today", label: "Due today (India time)" }, { value: "sent_today", label: "Fully sent today (India time)" }, { value: "sent", label: "Sent" }, { value: "attention", label: "Needs attention" }, { value: "cancelled", label: "Cancelled" }]} /></div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        {queuePaused !== null && (
          <button type="button" className={c.smallBtn} disabled={pauseBusy || bulkBusy} onClick={() => void toggleQueuePause()}>
            {pauseBusy ? "Updating…" : queuePaused ? "Resume queue" : "Pause queue"}
          </button>
        )}
        {selectedCancellableIds.length > 0 && (
          <button type="button" className={c.smallBtn} disabled={bulkBusy} onClick={() => void cancelBulk("selected")}>
            {bulkBusy ? "Cancelling…" : `Cancel selected (${selectedCancellableIds.length})`}
          </button>
        )}
        <button type="button" className={c.smallBtn} disabled={bulkBusy} onClick={() => void cancelBulk("all")}>
          {bulkBusy ? "Stopping…" : "Stop all queued"}
        </button>
        <input className={c.search} type="search" aria-label="Search reminder activity" placeholder="Search customer or rule…" value={query} onChange={event => setQuery(event.target.value)} />
      </div>
    </div>
    {view === "sent_today" && <p className={styles.muted}>Shows deliveries with a recorded completion time for all selected channels. Older records without a completion time are not counted.</p>}
    {error && <p className={styles.error} role="alert">{error}</p>}
    {!ready ? !error && <Loader label="Loading reminder activity…" /> : <>
      {!rows.length ? <p>{compact ? "No steps yet." : query.trim() ? "No matching reminder steps." : "No reminder steps yet. Steps appear after a trail is active and the server scheduler has run."}</p> : (
        <div className={c.tableWrap}>
          <table className={c.table}>
            <thead><tr>
              <th style={{ width: 32, textAlign: "center" }}>
                <input
                  type="checkbox"
                  aria-label="Select all cancellable rows"
                  checked={allPageSelected}
                  disabled={!cancellableRows.length || bulkBusy}
                  onChange={e => {
                    const next: Record<string, boolean> = {};
                    if (e.target.checked) {
                      for (const r of cancellableRows) next[r._id] = true;
                    }
                    setSelectedIds(next);
                  }}
                />
              </th>
              <th>Customer</th><th>Rule &amp; source</th><th>Due (IST)</th><th>Status &amp; delivery</th><th>Action</th>
            </tr></thead>
            <tbody>
              {rows.map(row => (
                <tr key={row._id}>
                  <td style={{ textAlign: "center" }}>
                    {isCancellable(row) ? (
                      <input
                        type="checkbox"
                        aria-label={`Select ${row.customer}`}
                        checked={Boolean(selectedIds[row._id])}
                        disabled={bulkBusy}
                        onChange={e => {
                          const checked = e.target.checked;
                          setSelectedIds(curr => ({ ...curr, [row._id]: checked }));
                        }}
                      />
                    ) : null}
                  </td>
                  <td><strong>{row.customer}</strong></td>
                  <td>
                    <div>{row.ruleName}</div>
                    <div className={styles.muted}>{sourceLabel(row.source)} · {row.audience === "admin" ? "For Admin" : "For Client"}</div>
                  </td>
                  <td>{formatIndiaDateTime(row.dueAt)}</td>
                  <td>
                    <div>{row.status.replaceAll("_", " ")} · {row.channel}</div>
                    {row.channelOutcomes && <div className={styles.muted}>Email: {row.channelOutcomes.email || "unknown"} · WhatsApp: {row.channelOutcomes.whatsapp || "unknown"}</div>}
                    {row.reason && <div className={styles.muted}>{row.reason}</div>}
                  </td>
                  <td>
                    {row.status === "partial" && row.channelOutcomes?.email === "sent" && row.channelOutcomes?.whatsapp === "failed"
                      ? <button type="button" className={c.smallBtn} disabled={!!retrying} onClick={() => retry(row._id)}>{retrying === row._id ? "Retrying…" : "Retry WhatsApp queue"}</button>
                      : isCancellable(row)
                        ? <button type="button" className={c.smallBtn} disabled={!!cancelling || bulkBusy} onClick={() => cancelRun(row._id)}>{cancelling === row._id ? "Cancelling…" : "Cancel"}</button>
                        : <span className={styles.muted}>—</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className={styles.actions}><button type="button" disabled={page <= 1} onClick={() => setPage(value => value - 1)}>Previous</button><span>Page {page} · {data.total} steps</span><button type="button" disabled={page * data.pageSize >= data.total} onClick={() => setPage(value => value + 1)}>Next</button></div>
    </>}
    {confirmDialog}
  </section>;
}
