"use client";
import { useConfirmDialog } from "@/components/admin-confirm-dialog";
import { useCommunicationRefresh } from "@/lib/communication-live";
import { useCallback, useEffect, useState } from "react";
import { formatIndiaDateTime } from "@/lib/date-time";
import type { WhatsappStopped, WhatsappUpcoming, WhatsappUpcomingRow } from "@/lib/whatsapp-types";
import styles from "../email-control/email-control.module.css";
import { Loader } from "../email-control/loader";
import own from "./whatsapp.module.css";
import { message, phoneLabel, whatsappApi } from "./whatsapp-panel";
import { WhatsappText } from "./whatsapp-text";

// The WhatsApp queue: every message still waiting, in the order it will leave, with the time left.
// The times come from the backend (whatsapp/src/schedule.js), worked out from the same sending rules
// the sender uses; this page only counts down. A sent message leaves this list and shows in History.
const STOPPED: Record<WhatsappStopped, string> = {
  off: "WhatsApp sending is turned off on the server, so WhatsApp messages wait in the queue.",
  "not-running": "The message queue worker is not running right now. It restarts on its own within a minute.",
  paused: "Queue is paused. Both WhatsApp & Email sending are on hold until you click Resume queue.",
  offline: "WhatsApp number is not connected — WhatsApp messages wait here, while queued Emails still send unless you Pause queue.",
};

/** 9 h 5 min · 2 min 30 s · 45 s */
export function timeLeft(ms: number) {
  if (ms <= 1000) return "any moment now";
  const total = Math.round(ms / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours) return `${hours} h ${minutes} min`;
  if (minutes) return `${minutes} min ${seconds} s`;
  return `${seconds} s`;
}

/** First 2–3 non-empty lines for compact collapsed preview without stretching neighboring cards. */
function buildPreview(row: WhatsappUpcomingRow): { preview: string; hasMore: boolean } {
  const isEmail = row.channel === "email";
  const prefix = isEmail && row.subject
    ? row.subject
    : row.media
      ? `${row.media.kind === "video" ? "Video" : "Image"}${row.text ? ": " : ""}`
      : "";
  const lines = (row.text || "")
    .split("\n")
    .map(line => line.replace(/\*/g, "").trim())
    .filter(Boolean);
  if (prefix && (!lines.length || lines[0] !== prefix)) {
    if (isEmail && row.subject) lines.unshift(row.subject);
    else if (lines.length) lines[0] = `${prefix}${lines[0]}`;
    else lines.push(prefix.trim());
  }
  const previewLines = lines.slice(0, 3);
  const preview = previewLines.join("\n") || "Message";
  const hasMore = lines.length > 3 || Boolean(row.media) || preview.length > 180;
  return { preview, hasMore };
}

/** `active` = the Queue tab is on screen; while hidden it stops refreshing (Communication keeps it ready). */
export function WhatsappQueueView({ active = true }: { active?: boolean }) {
  const [data, setData] = useState<{ reply: WhatsappUpcoming; offset: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(() => Date.now());
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  // offset = the backend clock minus this computer's clock, so a wrong local clock never shifts the countdown.
  const load = useCallback((signal?: AbortSignal) => whatsappApi<WhatsappUpcoming>("queue/upcoming", "GET", signal)
    .then(reply => { if (!signal?.aborted) { setData({ reply, offset: new Date(reply.now).getTime() - Date.now() }); setError(null); } })
    .catch(failure => { if (!signal?.aborted) setError(message(failure, "Could not load the message queue.")); }), []);
  useCommunicationRefresh(signal => load(signal), active);
  useEffect(() => {
    if (!active) return;
    const clock = setInterval(() => setTick(Date.now()), 1000);
    return () => clearInterval(clock);
  }, [active]);

  // The summary and the section are drawn at once; only their values wait for the first reply.
  const reply = data?.reply;
  const now = tick + (data?.offset ?? 0);
  const next = reply?.rows.find(row => row.eta && row.status === "pending");
  const left = (row: WhatsappUpcomingRow) => {
    if (row.status === "sending") return "Sending now";
    if (row.status === "paused") return "Paused";
    if (row.willExpire) return "Will expire: it would wait too long";
    if (!row.eta) return "Waiting";
    return `~${timeLeft(new Date(row.eta).getTime() - now)}`;
  };
  const summary: [string, string | undefined][] = [["In the queue", reply?.total.toLocaleString("en-IN")], ["Sent today", reply?.sentToday.toLocaleString("en-IN")],
    ["Next message", !reply ? undefined : next?.eta ? `in ~${timeLeft(new Date(next.eta).getTime() - now)}` : reply.rows.some(row => row.status === "sending") ? "Sending now" : "—"]];

  const rows = reply?.rows || [];
  const selectedList = rows.map(r => r._id).filter(id => Boolean(selectedIds[id]));
  const allSelected = rows.length > 0 && selectedList.length === rows.length;
  const isPaused = Boolean(reply?.paused || reply?.stopped === "paused");

  async function runQueueAction(path: string, body?: unknown, confirmOpts?: { title: string; message: string; confirmLabel: string }) {
    if (confirmOpts && !(await confirm(confirmOpts))) return;
    setBusy(true);
    setError(null);
    try {
      await whatsappApi(path, "POST", undefined, body);
      setSelectedIds({});
      await load();
    } catch (failure) {
      setError(message(failure, "Could not update the queue."));
    } finally {
      setBusy(false);
    }
  }

  return <>
    {confirmDialog}
    {error && <p className={styles.error} role="alert">{error} {!data && <button onClick={() => void load()}>Retry</button>}</p>}
    {reply?.stopped && <div className={styles.banner} role="note"><strong>Queue stopped.</strong> {STOPPED[reply.stopped]}</div>}
    {reply && !reply.stopped && reply.quietUntil && <div className={styles.banner} role="note"><strong>Quiet hours now.</strong> Waiting messages go out from {formatIndiaDateTime(reply.quietUntil)} (IST), one by one.</div>}

    <dl className={styles.summary}>
      {summary.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value ?? <Loader inline />}</dd></div>)}
    </dl>

    <section className={styles.section} aria-labelledby="queue-title">
      <div className={styles.toolbar} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        <h2 id="queue-title">Waiting messages</h2>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <button
            type="button"
            className="admin-action"
            disabled={busy || !reply}
            onClick={() => void runQueueAction(isPaused ? "resume" : "pause")}
          >
            {isPaused ? "Resume queue" : "Pause queue"}
          </button>
          {selectedList.length > 0 && (
            <>
              <button type="button" className="admin-action" disabled={busy} onClick={() => void runQueueAction("queue/pause-item", { ids: selectedList })}>
                Pause selected ({selectedList.length})
              </button>
              <button type="button" className="admin-action" disabled={busy} onClick={() => void runQueueAction("queue/resume-item", { ids: selectedList })}>
                Resume selected ({selectedList.length})
              </button>
              <button
                type="button"
                className="admin-action"
                disabled={busy}
                onClick={() => void runQueueAction("queue/cancel", { ids: selectedList }, {
                  title: "Stop selected messages?",
                  message: `Permanently stop and delete ${selectedList.length} selected message(s) from the queue? They will not be sent.`,
                  confirmLabel: "Stop selected",
                })}
              >
                Stop selected ({selectedList.length})
              </button>
            </>
          )}
          {rows.length > 0 && (
            <button
              type="button"
              className="admin-action"
              disabled={busy}
              onClick={() => void runQueueAction("queue/cancel", { all: true }, {
                title: "Stop all waiting messages?",
                message: "Permanently stop and delete every waiting and paused message in the queue? None of them will be sent.",
                confirmLabel: "Stop all",
              })}
            >
              Stop all
            </button>
          )}
        </div>
      </div>
      <p className={styles.muted}>WhatsApp &amp; Email messages waiting to leave. Paused messages stay on hold while the rest continue in order. Stopping a message deletes it permanently.</p>
      {!reply ? !error && <Loader label="Loading the queue…" /> : !rows.length ? <p>The queue is empty. A new message leaves within about 10 seconds.</p> : <div className={own.queueList}>
        <label className={own.queueSelectAll}>
          <input
            type="checkbox"
            aria-label="Select all waiting messages"
            checked={allSelected}
            disabled={busy}
            onChange={e => {
              const next: Record<string, boolean> = {};
              if (e.target.checked) for (const r of rows) next[r._id] = true;
              setSelectedIds(next);
            }}
          />
          <span>Select all ({rows.length})</span>
        </label>
        {rows.map(row => {
          const isEmail = row.channel === "email";
          const isRowPaused = row.status === "paused";
          const isExpanded = Boolean(expandedIds[row._id]);
          const { preview, hasMore } = buildPreview(row);
          const statusLabel = row.status === "sending"
            ? "Sending now"
            : isRowPaused
              ? "Paused"
              : row.attempts
                ? `Trying again (try ${row.attempts + 1})`
                : "Waiting";
          const recipient = isEmail ? (row.email || "Email") : phoneLabel(row.to);
          const subLabel = row.event === "auto-reply" ? "Auto reply" : (isEmail ? "" : (row.email || ""));
          return (
            <article key={row._id} className={`${own.queueCard} ${isExpanded ? own.queueCardOpen : ""}`}>
              <div className={own.queueTop}>
                <div className={own.queueIdentity}>
                  <input
                    type="checkbox"
                    aria-label={`Select message ${row.position}`}
                    checked={Boolean(selectedIds[row._id])}
                    disabled={busy}
                    onChange={e => {
                      const checked = e.target.checked;
                      setSelectedIds(curr => ({ ...curr, [row._id]: checked }));
                    }}
                  />
                  <div className={own.queueMeta}>
                    <div className={own.queueWho}>
                      <span className={own.queueBadge}>#{row.position} · {isEmail ? "Email" : "WhatsApp"}</span>
                      <strong>{recipient}</strong>
                      <span className={own.queueBadge}>{statusLabel}</span>
                    </div>
                    {subLabel && <span className={own.queueSub}>{subLabel}</span>}
                    <div className={own.queueTiming}>
                      <span>Initiated: <strong>{row.createdAt ? formatIndiaDateTime(row.createdAt, { second: "2-digit" }) : "—"}</strong></span>
                      <span>Leaves: <strong>{row.eta && row.status === "pending" ? formatIndiaDateTime(row.eta, { second: "2-digit" }) : "—"}</strong></span>
                      <span className={own.left}>Time left: <strong>{left(row)}</strong></span>
                    </div>
                    {row.lastError && <p className={own.queueError}>{row.lastError}</p>}
                  </div>
                </div>
                <div className={own.queueControls}>
                  {row.status !== "sending" && (
                    <button
                      type="button"
                      className="admin-action"
                      disabled={busy}
                      onClick={() => void runQueueAction(isRowPaused ? "queue/resume-item" : "queue/pause-item", { id: row._id })}
                    >
                      {isRowPaused ? "Resume" : "Pause"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="admin-action"
                    disabled={busy}
                    onClick={() => void runQueueAction("queue/cancel", { id: row._id }, {
                      title: "Stop this message?",
                      message: "Stop and delete this message from the queue? It will not be sent.",
                      confirmLabel: "Stop message",
                    })}
                  >
                    Stop
                  </button>
                </div>
              </div>
              <div className={own.queueBody}>
                {isExpanded ? <WhatsappText text={row.text} media={row.media} /> : <p className={own.queuePreview}>{preview}</p>}
                {hasMore && (
                  <div className={own.queueToggleRow}>
                    <button
                      type="button"
                      className={own.queueToggle}
                      aria-expanded={isExpanded}
                      onClick={() => setExpandedIds(curr => ({ ...curr, [row._id]: !isExpanded }))}
                    >
                      {isExpanded ? "Collapse message" : "Expand message"}
                    </button>
                  </div>
                )}
              </div>
            </article>
          );
        })}
      </div>}
      {reply && reply.total > reply.rows.length && <p className={styles.muted}>Showing the first {reply.rows.length.toLocaleString("en-IN")} of {reply.total.toLocaleString("en-IN")} waiting messages.</p>}
    </section>
  </>;
}
