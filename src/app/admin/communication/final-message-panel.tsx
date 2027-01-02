"use client";
import { setAdminCache } from "@/lib/admin-cache";
import { useCommunicationRefresh } from "@/lib/communication-live";

import { useCallback, useState } from "react";
import { Loader } from "@/app/admin/email-control/loader";
import { phoneLabel } from "@/app/admin/whatsapp/whatsapp-panel";
import { formatIndiaDate } from "@/lib/date-time";
import s from "./broadcast.module.css";
import c from "./actions-panel.module.css";
import a from "./auto-reply.module.css";

type Reply = { _id: string; phone: string | null; name: string; subjectKind?: "lead" | "client"; lastReplyAt?: string; lastReplyText?: string };
type Status = { hours: number; minHours: number; maxHours: number; ignoredReplies: string[]; counts: Record<string, number>; needsDecision: Reply[] };
type Choice = "interested" | "dead" | "keep";
async function api<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/auto-reply/${path}`, { method, signal, cache: "no-store", headers: { "Content-Type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Final Message request failed.");
  return result.data;
}
const errorText = (error: unknown) => error instanceof Error ? error.message : "Request failed.";
const COUNTS: [string[], string][] = [[["review", "queued"], "being sent"], [["waiting"], "waiting for a reply"], [["replied"], "replied"], [["dead"], "moved to Not Interested"], [["came-back"], "came back after closure"], [["not-sent"], "not sent"], [["email-only"], "by email only"]];
const CHOICES: { id: Choice; label: string; done: string }[] = [
  { id: "interested", label: "Interested", done: "Moved to Ongoing." },
  { id: "dead", label: "Mark Not Interested", done: "Moved to Not Interested." },
  { id: "keep", label: "Keep Negative", done: "Kept in Negative." },
];

// The wait, what doesn't count as a reply, and the replies waiting for the admin. The message is the "Final message" action in Actions / Automatic messages, and goes from the portal's review popup.
export function FinalMessagePanel({ active = true }: { active?: boolean }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState<string | null>(null); // null = not being edited
  const [ignoredDraft, setIgnoredDraft] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const refresh = useCallback(async (signal?: AbortSignal) => {
    const next = await api<Status>("final-message", "GET", undefined, signal);
    if (!signal?.aborted) {
      setAdminCache("comm:final-message", next, { domain: "final-message" });
      setStatus(next);
      setLoadError("");
    }
  }, []);
  useCommunicationRefresh<Status>(
    signal => refresh(signal).catch(failure => { if (!signal.aborted) setLoadError(errorText(failure)); }),
    active, 0, "", "",
    {
      cacheKey: "comm:final-message",
      domain: "final-message",
      listenDomains: ["leads", "communication"],
      onCached: cached => { setStatus(cached); setLoadError(""); },
      onInvalidate: () => setStatus(null),
    },
  );
  async function action(work: () => Promise<string>) {
    setBusy(true); setError(""); setNotice("");
    try { const done = await work(); await refresh(); setNotice(done); } catch (failure) { setError(errorText(failure)); }
    finally { setBusy(false); }
  }
  const saveTime = () => action(async () => {
    const { hours } = await api<{ hours: number }>("final-message/time", "POST", { hours: Number(draft) });
    setDraft(null);
    return `Saved. New final messages say ${hours} hours and wait ${hours} hours. Messages already sent keep their own time.`;
  });
  const saveIgnored = () => action(async () => {
    await api("final-message/ignored", "POST", { ignoredReplies: (ignoredDraft ?? "").split("\n") });
    setIgnoredDraft(null);
    return "List saved. It applies from the next message.";
  });
  const decide = (row: Reply, choice: (typeof CHOICES)[number]) => action(async () => {
    await api("final-message/decision", "POST", { id: row._id, choice: choice.id });
    return `${row.name || (row.phone ? phoneLabel(row.phone) : "This lead")}: ${choice.done}`;
  });
  const hours = draft ?? (status ? String(status.hours) : "");
  const savedIgnored = status ? status.ignoredReplies.join("\n") : "";
  const ignored = ignoredDraft ?? savedIgnored;
  const lines = status ? COUNTS.map(([keys, label]) => [keys.reduce((total, key) => total + (status.counts[key] || 0), 0), label] as const).filter(([count]) => count > 0) : [];
  return <section className={s.panel} aria-label="Final Message">
    {(error || loadError) && <p role="alert" className={s.error}>{error || loadError}</p>}
    {notice && <p role="status" className={s.notice}>{notice}</p>}

    <div className={a.detected}>
      <h3>Needs decision{status ? ` (${status.needsDecision.length.toLocaleString("en-IN")})` : ""}</h3>
      {lines.length > 0 && <p className={s.note}>{lines.map(([count, label]) => `${count.toLocaleString("en-IN")} ${label}`).join(" · ")}</p>}
      {!status ? <Loader label="Loading…" /> : !status.needsDecision.length ? <p className={s.note}>No replies waiting for you.</p>
        : <div className="admin-table-wrap">
            <table className="admin-table">
              <thead><tr><th>Person</th><th>Reply</th><th>Time</th><th style={{ textAlign: "right" }}>Decision</th></tr></thead>
              <tbody>
                {status.needsDecision.map(row => (
                  <tr key={row._id}>
                    <td>
                      <strong style={{ color: "var(--pn-text)" }}>{row.name || (row.phone ? phoneLabel(row.phone) : "No name")}</strong>
                      <div className={s.subMeta}>{row.subjectKind === "client" ? "Matured client" : "Lead"}{row.name && row.phone ? ` · ${phoneLabel(row.phone)}` : ""}</div>
                    </td>
                    <td>{row.lastReplyText || "Message"}</td>
                    <td style={{ whiteSpace: "nowrap" }} className={s.subMeta}>{row.lastReplyAt ? formatIndiaDate(row.lastReplyAt, { year: undefined, hour: "numeric", minute: "2-digit", hour12: true }) : "—"}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                        {CHOICES.map(choice => (
                          <button
                            key={choice.id}
                            type="button"
                            className={choice.id === "interested" ? "admin-button" : "admin-action"}
                            disabled={busy}
                            onClick={() => void decide(row, choice)}
                          >
                            {choice.label}
                          </button>
                        ))}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>}
    </div>

    <label className={s.field}>Time limit, in hours
      <input className={a.message} aria-label="Time limit, in hours" type="number" min={status?.minHours ?? 1} max={status?.maxHours ?? 720} step={1} value={hours} disabled={busy || !status} onChange={event => setDraft(event.target.value)} />
    </label>
    <p className={s.note}>This setting fills the time limit in the message and sets how long the system waits. With no reply, a lead moves to Not Interested or a client&apos;s category becomes Not Interested.</p>
    <div className={s.actions}>
      <button type="button" disabled={busy || !status || draft === null || draft.trim() === String(status.hours)} onClick={() => void saveTime()}>{busy ? "Working…" : "Save time limit"}</button>
    </div>

    <label className={s.field}>Messages that don&apos;t count as a reply
      <textarea className={a.message} aria-label="Messages that don't count as a reply" rows={8} value={ignored} disabled={busy || !status} onChange={event => setIgnoredDraft(event.target.value)} />
    </label>
    <p className={s.note}>One on each line. The whole message must match; capital letters, punctuation and emojis don&apos;t matter, so &quot;OK 👍&quot; matches ok, but &quot;ok details bhejo&quot; is a real reply. Spelling must match. A message of only emojis and an emoji reaction never count. The wait goes on, and the message shows on the lead&apos;s timeline. Any other message, voice note or photo goes to Needs decision.</p>
    <div className={s.actions}>
      <button type="button" disabled={busy || !status || ignoredDraft === null || ignoredDraft === savedIgnored} onClick={() => void saveIgnored()}>{busy ? "Working…" : "Save list"}</button>
    </div>

    <p className={s.note}>Choose Send or Don&apos;t Send in the portal when a lead or client is marked Negative. For those already Negative, use Final message on the Leads page. Edit the words in Actions / Automatic messages → Final message. Only WhatsApp and Both are followed; replies to email can&apos;t be read here. Every message goes through the WhatsApp queue.</p>
  </section>;
}
