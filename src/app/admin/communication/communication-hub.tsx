"use client";
import { useCommunicationRefresh } from "@/lib/communication-live";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { EmailControlPanel, type EmailView } from "@/app/admin/email-control/email-control-panel";
import { Loader } from "@/app/admin/email-control/loader";
import { connectionLabel, type HistoryGroup, phoneLabel, WhatsappPanel } from "@/app/admin/whatsapp/whatsapp-panel";
import { useWhatsappStatus, whatsappApi } from "@/app/admin/whatsapp/whatsapp-client";
import { formatIndiaDate } from "@/lib/date-time";
import { emailControlApi } from "@/lib/email-control-client";
import type { Application, EmailSummary } from "@/lib/email-control-types";
import type { WhatsappQueuePage, WhatsappQueueStatus } from "@/lib/whatsapp-types";
import s from "./communication.module.css";
import { AutoReplyPanel } from "./auto-reply-panel";
import { FinalMessagePanel } from "./final-message-panel";
import { ReservationPanel } from "./reservation-panel";
import { BroadcastPanel } from "./broadcast-panel";
import { ReminderHistory } from "./reminder-history";
import { AutomatedMessagesPanel } from "./automated-message-panel";

/**
 * Communication: navigation boxes, then what needs attention and the recent emails and
 * WhatsApp messages; every line opens the panel that holds it. A panel opens in the browser at once (no
 * server render): its tabs, headings and fields are drawn immediately and only live data loads, with a
 * small loader in its place. A panel once opened stays ready (hidden, not refreshing), so opening it again
 * is instant. The URL follows (?panel=…&tab=…&app=…&show=…) for links and Back.
 * Live data on this page: WhatsApp /status (every 5 s, only while no panel is open), the WhatsApp history's
 * first page (when those counts change), and the email /summary (counts + last 5, when the page opens and
 * whenever a panel closes). Activity is Communication's own: emails and WhatsApp messages only.
 */
export type HubState = { panel: string | null; tab: string | null; app: string | null; show?: string | null; event?: string | null };
type PanelId = "whatsapp-connection" | "whatsapp-queue" | "broadcast" | "auto-reply" | "final-message" | "reservation" | "reminder-history" | "email-review" | "automated-messages";
type Tab = { id: string; label: string };
type Panel = { group: "WhatsApp" | "Email"; title: string; description: string; tabs: Tab[]; whatsapp: boolean };
const APPS: Tab[] = [{ id: "website", label: "Website" }, { id: "portal", label: "Portal" }];
const PANELS: Record<PanelId, Panel> = {
  "automated-messages": { group: "Email", title: "Automated message system", whatsapp: false, tabs: [], description: "One form for each work: the instant message, the reminders after it and where they stop." },
  "broadcast": { group: "WhatsApp", title: "Broadcast", whatsapp: true, tabs: [], description: "Choose leads or clients, compose text and media, and send via WhatsApp, Email or Both." },
  "auto-reply": { group: "WhatsApp", title: "Auto Reply", whatsapp: true, tabs: [], description: "Recognise the ad message, reply through the queue and add the number to Leads." },
  "final-message": { group: "WhatsApp", title: "Final Message", whatsapp: true, tabs: [], description: "The time limit for a Negative lead's last message, and the replies that came back." },
  "reservation": { group: "WhatsApp", title: "Reservation", whatsapp: true, tabs: [], description: "Offer reservations running now with their time left, and the expiry messages sent." },
  "reminder-history": { group: "WhatsApp", title: "Reminder Activity", whatsapp: true, tabs: [], description: "Scheduled, sent and failed reminder steps from the Automated message system." },
  "whatsapp-connection": { group: "WhatsApp", title: "WhatsApp Connection", whatsapp: true, tabs: [],
    description: "The linked number: connection, QR code, pause and unlink." },
  "whatsapp-queue": { group: "WhatsApp", title: "WhatsApp Queue", whatsapp: true,
    tabs: [{ id: "queue", label: "Queue" }, { id: "rules", label: "Sending rules" }, { id: "history", label: "History" }],
    description: "Messages waiting to go, the rules that pace them, and every finished message." },
  "email-review": { group: "Email", title: "Message Review", whatsapp: false,
    tabs: [{ id: "review", label: "Review" }, { id: "outbox", label: "Outbox" }, { id: "history", label: "History" }],
    description: "Messages waiting for Send / Don’t send, the Outbox and every decision." },
};
const IDS = Object.keys(PANELS) as PanelId[];
type View = { panel: PanelId | null; tab: string; app: Application; show: HistoryGroup | null; event: string | null };

function normalize(state: HubState, portalAdmin: boolean): View {
  const panel = IDS.find(id => id === state.panel) ?? null;
  const tabs = panel ? PANELS[panel].tabs : [];
  const tab = tabs.find(item => item.id === state.tab)?.id ?? tabs[0]?.id ?? "";
  const show = panel === "whatsapp-queue" && tab === "history" && state.show === "not-sent" ? "not-sent" : null;
  return { panel, tab, app: state.app === "portal" && portalAdmin ? "portal" : "website", show, event: null };
}
function href(view: View) {
  if (!view.panel) return "/admin/communication";
  const params = new URLSearchParams({ panel: view.panel });
  if (view.tab && view.tab !== PANELS[view.panel].tabs[0]?.id) params.set("tab", view.tab);
  if (view.panel === "email-review" && view.app === "portal") params.set("app", "portal");
  if (view.show) params.set("show", view.show);
  return `/admin/communication?${params}`;
}
// Which mounted part a view shows: one per tab, or one per application for the email panels.
function partOf(view: View) {
  if (!view.panel) return "";
  if (view.panel === "email-review") return `email-review:${view.app}`;
  return view.tab ? `${view.panel}:${view.tab}` : view.panel;
}

// Recent activity lists: separate email and WhatsApp lists, newest first.
type Activity = { id: string; status: string; reason?: string; actionLabel?: string; tone: "ok" | "warn" | "bad" | "muted"; subject: string; to: string; app?: string; at: string; open: HubState };
const LIST_ROWS = 5;
const EMAIL_STATUS: Record<string, { label: string; reason: string; action: string; tone: Activity["tone"]; tab: "review" | "outbox" | "history" }> = {
  sent: { label: "Sent", reason: "Delivered", action: "View history →", tone: "ok", tab: "history" },
  pending: { label: "Waiting for review", reason: "Held for admin approval", action: "Review →", tone: "warn", tab: "review" },
  queued: { label: "Queued", reason: "Waiting in Outbox to send", action: "Open Outbox →", tone: "warn", tab: "outbox" },
  sending: { label: "Sending", reason: "Currently being sent", action: "Open Outbox →", tone: "muted", tab: "outbox" },
  failed: { label: "Failed", reason: "Delivery failed", action: "Retry / Review →", tone: "bad", tab: "review" },
  skipped: { label: "Not sent", reason: "Skipped by admin or rule", action: "View history →", tone: "muted", tab: "history" },
  expired: { label: "Expired", reason: "Expired before sending", action: "View history →", tone: "muted", tab: "history" },
};
const WHATSAPP_STATUS: Record<WhatsappQueueStatus, [string, Activity["tone"]]> = {
  sent: ["Sent", "ok"], pending: ["Waiting", "muted"], sending: ["Sending", "muted"], failed: ["Failed", "bad"], skipped: ["Skipped", "muted"], expired: ["Expired", "muted"], cancelled: ["Cancelled", "muted"],
};
/** Always show date + time: "1 Dec, 4:38 pm" (IST). */
function when(at: string) {
  return formatIndiaDate(at, { year: undefined, hour: "numeric", minute: "2-digit", hour12: true });
}

export function CommunicationHub({ portalAdmin, initial, portalUrl = "" }: { portalAdmin: boolean; initial: HubState; portalUrl?: string }) {
  const [view, setView] = useState(() => normalize(initial, portalAdmin));
  const [mounted, setMounted] = useState(() => new Set(view.panel ? [partOf(view)] : []));
  const [historyShow, setHistoryShow] = useState<HistoryGroup>(view.show ?? "sent");
  const { status, statusError, refreshing, refresh } = useWhatsappStatus({
    active: portalAdmin && !view.panel,
    allowQrFastPoll: false,
    errorFallback: "Unavailable",
  });
  const [summary, setSummary] = useState<Partial<Record<Application, EmailSummary>>>({});
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [whatsappRecent, setWhatsappRecent] = useState<WhatsappQueuePage | null>(null);
  const apps: Application[] = portalAdmin ? ["website", "portal"] : ["website"];

  const go = useCallback((next: HubState, push = true) => {
    const value = normalize(next, portalAdmin);
    setView(value);
    if (value.panel) setMounted(current => current.has(partOf(value)) ? current : new Set(current).add(partOf(value)));
    if (value.panel === "whatsapp-queue" && value.tab === "history") setHistoryShow(value.show ?? "sent");
    if (push) window.history.pushState(null, "", href(value));
  }, [portalAdmin]);

  // Back / Forward move between panels like pages.
  useEffect(() => {
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      go({ panel: params.get("panel"), tab: params.get("tab"), app: params.get("app"), show: params.get("show"), event: params.get("event") }, false);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [go]);

  // The sidebar's sub-tabs change the URL on this same page, which does not remount the hub, so the hub follows the URL too.
  const search = useSearchParams()?.toString() ?? null;
  const [syncedSearch, setSyncedSearch] = useState(search);
  if (search !== syncedSearch) {
    setSyncedSearch(search);
    if (search !== null) {
      const params = new URLSearchParams(search);
      const next = normalize({ panel: params.get("panel"), tab: params.get("tab"), app: params.get("app"), show: params.get("show"), event: params.get("event") }, portalAdmin);
      if (href(next) !== href(view)) go(next, false);
    }
  }

  // WhatsApp status for the boxes and warnings is managed by useWhatsappStatus above.

  // Recent WhatsApp messages: the history's first page, again only when the status counts change.
  const countsKey = JSON.stringify(status?.counts ?? null);
  useEffect(() => {
    if (!portalAdmin || view.panel || countsKey === "null") return;
    const controller = new AbortController();
    whatsappApi<WhatsappQueuePage>("queue?status=all&page=1", "GET", controller.signal)
      .then(data => { if (!controller.signal.aborted) setWhatsappRecent(data); })
      .catch(() => { /* the list keeps its last rows; the status line already reports trouble */ });
    return () => controller.abort();
  }, [portalAdmin, view.panel, countsKey]);

  // Email counts refresh on authorized events or when returning to the hub.
  useCommunicationRefresh(signal => Promise.all((portalAdmin ? ["website", "portal"] as const : ["website"] as const).map(app => emailControlApi<EmailSummary>(app, "/summary", "GET", undefined, signal)))
    .then(rows => { if (!signal.aborted) { setSummary(Object.fromEntries(rows.map(row => [row.application, row]))); setSummaryFailed(false); } })
    .catch(() => { if (!signal.aborted) setSummaryFailed(true); }), !view.panel, 0);
  // A review list that loads keeps the Email Review count current.
  const reviewCount = useCallback((app: Application, count: number) => setSummary(current => {
    const row = current[app];
    return row && row.review !== count ? { ...current, [app]: { ...row, review: count } } : current;
  }), []);
  const websiteReview = useCallback((count: number) => reviewCount("website", count), [reviewCount]);
  const portalReview = useCallback((count: number) => reviewCount("portal", count), [reviewCount]);

  const emailReady = apps.every(app => summary[app]);
  const emailReviewCount = apps.reduce((sum, app) => sum + (summary[app]?.review ?? 0), 0);
  const whatsappWaitingCount = portalAdmin && status ? status.counts.pending + status.counts.sending : 0;
  const whatsappFailedCount = portalAdmin && status ? status.counts.failed : 0;

  const waState: { label: string; tone: Activity["tone"] } = !portalAdmin
    ? { label: "Portal admin only", tone: "muted" }
    : statusError ? { label: "Unavailable", tone: "bad" }
    : !status ? { label: "Checking…", tone: "muted" }
    : !status.enabled ? { label: "Turned off", tone: "warn" }
    : !status.workerRunning ? { label: "Service stopped", tone: "bad" }
    : status.connection !== "connected" ? { label: connectionLabel(status), tone: "warn" }
    : status.paused ? { label: "Paused", tone: "warn" }
    : { label: "Connected", tone: "ok" };

  const emailActivity: Activity[] = apps.flatMap(app => (summary[app]?.recent ?? []).map(row => {
    const info = EMAIL_STATUS[row.status] ?? { label: row.status, reason: "Check status", action: "Open →", tone: "muted" as const, tab: "history" as const };
    return {
      id: `e-${row._id}`, status: info.label, reason: info.reason, actionLabel: info.action, tone: info.tone, subject: row.subject || row.label, to: row.to.join(", "), app: row.application === "portal" ? "Portal" : "Website", at: row.at,
      open: { panel: "email-review", tab: info.tab, app: row.application },
    };
  })).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, LIST_ROWS);

  const whatsappActivity: Activity[] = (portalAdmin ? whatsappRecent?.rows ?? [] : []).map(row => {
    const [label, tone] = WHATSAPP_STATUS[row.status];
    const waitingRow = row.status === "pending" || row.status === "sending";
    return {
      id: `w-${row._id}`, status: label, tone, subject: row.text.split("\n")[0].replace(/\*/g, "") || "Message", to: phoneLabel(row.to), at: row.sentAt || row.createdAt,
      open: waitingRow ? { panel: "whatsapp-queue", tab: "queue", app: null } : { panel: "whatsapp-queue", tab: "history", app: null, show: row.status === "sent" ? null : "not-sent" },
    };
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, LIST_ROWS);

  const emailListReady = emailReady || summaryFailed;
  const whatsappListReady = !portalAdmin || !!whatsappRecent || !!statusError;

  const open = view.panel ? PANELS[view.panel] : null;
  const current = partOf(view);
  const part = (key: string) => ({ mount: mounted.has(key), shown: !!view.panel && current === key });

  function body() {
    const whatsappParts: [string, React.ReactNode][] = [
      ["broadcast", <BroadcastPanel key="b" active={part("broadcast").shown} />],
      ["auto-reply", <AutoReplyPanel key="a" active={part("auto-reply").shown} onOpenActions={() => go({ panel: "automated-messages", tab: null, app: null })} />],
      ["final-message", <FinalMessagePanel key="f" active={part("final-message").shown} />],
      ["reservation", <ReservationPanel key="v" active={part("reservation").shown} portalUrl={portalUrl} openAction={() => go({ panel: "automated-messages", tab: null, app: null })} />],
      ["reminder-history", <ReminderHistory key="rh" active={part("reminder-history").shown} />],
      ["whatsapp-connection", <WhatsappPanel key="c" view="connection" active={part("whatsapp-connection").shown} />],
      ["whatsapp-queue:queue", <WhatsappPanel key="q" view="queue" active={part("whatsapp-queue:queue").shown} />],
      ["whatsapp-queue:rules", <WhatsappPanel key="r" view="rules" />],
      ["whatsapp-queue:history", <WhatsappPanel key="h" view="messages" show={historyShow} active={part("whatsapp-queue:history").shown} />],
    ];
    const emailParts: [string, React.ReactNode][] = apps.map(app => [
      `email-review:${app}`,
      <EmailControlPanel workspace key={`r-${app}`} initialApplication={app} active={part(`email-review:${app}`).shown} canManagePortal={portalAdmin} view={(view.panel === "email-review" ? view.tab : "review") as EmailView} showTabs={false} onReviewCount={app === "website" ? websiteReview : portalReview} />,
    ]);
    return <>
      {open?.whatsapp && !portalAdmin && <div className={s.locked}><span>Portal admin only</span><p>WhatsApp can be managed only by an admin who is also a portal admin.</p></div>}
      {[...(portalAdmin ? [...whatsappParts, ...emailParts] : emailParts), ["automated-messages", <AutomatedMessagesPanel key="automated-messages" active={part("automated-messages").shown} />] as [string, React.ReactNode]].map(([key, node]) => part(key).mount && <div key={key} hidden={!part(key).shown}>{node}</div>)}
    </>;
  }

  type WorkCard = { title: string; desc: string; badge?: string; tone?: Activity["tone"]; open: HubState; disabled?: boolean };
  const groups: { title: string; subtitle: string; cards: WorkCard[] }[] = [
    {
      title: "WhatsApp & Rules",
      subtitle: "Control message pacing and automatic lead replies",
      cards: [
        { title: "Sending rules", desc: "Control gap between messages, expiry window, and quiet hours.", open: { panel: "whatsapp-queue", tab: "rules", app: null }, disabled: !portalAdmin },
        { title: "Auto reply", desc: "Recognise incoming ad messages, send an auto-reply, and save new leads.", open: { panel: "auto-reply", tab: null, app: null }, disabled: !portalAdmin },
      ],
    },
  ];

  return <div className={s.hub}>
    {!open && <>
      <div className={s.crmTop}>
        <p className={s.crmTopTitle}>Live communication summary</p>
        <div className={s.crmTopActions}>
          {portalAdmin && <button type="button" className="admin-action" disabled={refreshing} onClick={refresh}>{refreshing ? "Refreshing…" : "Refresh status"}</button>}
        </div>
      </div>

      <div className={s.kpiGrid} aria-label="Communication live summary">
        {portalAdmin && (
          <button type="button" className={s.kpiCard} onClick={() => go({ panel: "whatsapp-connection", tab: null, app: null })}>
            <span className={s.kpiLabel}>WhatsApp Status</span>
            <strong className={s.kpiValue} data-tone={waState.tone}>{waState.label}</strong>
            <span className={s.kpiHint}>Open connection settings →</span>
          </button>
        )}
        <button type="button" className={s.kpiCard} onClick={() => go({ panel: "email-review", tab: "review", app: null })}>
          <span className={s.kpiLabel}>Pending Review</span>
          <strong className={s.kpiValue} data-tone={emailReviewCount > 0 ? "warn" : "ok"}>{emailListReady ? emailReviewCount.toLocaleString("en-IN") : "—"}</strong>
          <span className={s.kpiHint}>Messages waiting for approval →</span>
        </button>
        {portalAdmin && <>
          <button type="button" className={s.kpiCard} onClick={() => go({ panel: "whatsapp-queue", tab: "queue", app: null })}>
            <span className={s.kpiLabel}>WhatsApp Queue</span>
            <strong className={s.kpiValue} data-tone={whatsappWaitingCount > 0 ? "warn" : "muted"}>{status ? whatsappWaitingCount.toLocaleString("en-IN") : "—"}</strong>
            <span className={s.kpiHint}>Messages waiting to send →</span>
          </button>
          <button type="button" className={s.kpiCard} onClick={() => go({ panel: "whatsapp-queue", tab: "history", app: null, show: whatsappFailedCount > 0 ? "not-sent" : null })}>
            <span className={s.kpiLabel}>Failed Messages</span>
            <strong className={s.kpiValue} data-tone={whatsappFailedCount > 0 ? "bad" : "ok"}>{status ? whatsappFailedCount.toLocaleString("en-IN") : "—"}</strong>
            <span className={s.kpiHint}>View failed &amp; delivery log →</span>
          </button>
        </>}
      </div>

      <div className={s.crmSections}>
        {groups.map(group => (
          <section key={group.title} className={s.crmSection} aria-label={group.title}>
            <header className={s.crmSectionHead}>
              <h2>{group.title}</h2>
              <span className={s.crmSectionSub}>{group.subtitle}</span>
            </header>
            <div className={s.crmGrid}>
              {group.cards.map(card => (
                <button key={card.title} type="button" className={s.crmCard} disabled={card.disabled} onClick={() => go(card.open)}>
                  <div className={s.crmDetail}>
                    <div className={s.crmTitleRow}>
                      <strong>{card.title}</strong>
                      {card.badge && <span className={s.status} data-tone={card.tone}>{card.badge}</span>}
                    </div>
                    <span className={s.crmDesc}>{card.desc}</span>
                  </div>
                  <span className={s.crmArrow} aria-hidden="true">→</span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>

      {portalAdmin && (
        <section className={s.tableSection} aria-labelledby="recent-whatsapp-title">
          <header className={s.tableSectionHead}>
            <h2 id="recent-whatsapp-title">Recent WhatsApp Messages</h2>
            <button type="button" className={s.link} onClick={() => go({ panel: "whatsapp-queue", tab: "history", app: null })}>View all →</button>
          </header>
          {!whatsappListReady ? <Loader label="Loading recent WhatsApp messages…" /> : !whatsappActivity.length ? (
            <div className="admin-panel"><p className={s.allGood}>No WhatsApp messages yet.</p></div>
          ) : (
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Message</th>
                    <th>Phone</th>
                    <th>Date &amp; Time</th>
                    <th style={{ textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {whatsappActivity.map(row => (
                    <tr key={row.id}>
                      <td style={{ whiteSpace: "nowrap" }}><span className={s.status} data-tone={row.tone}>{row.status}</span></td>
                      <td><strong>{row.subject}</strong></td>
                      <td style={{ whiteSpace: "nowrap" }}>{row.to || "—"}</td>
                      <td style={{ whiteSpace: "nowrap" }}>{when(row.at)}</td>
                      <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                        <button type="button" className={s.link} onClick={() => go(row.open)}>Open →</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className={s.tableSection} aria-labelledby="recent-emails-title">
        <header className={s.tableSectionHead}>
          <h2 id="recent-emails-title">Recent Emails</h2>
          <button type="button" className={s.link} onClick={() => go({ panel: "email-review", tab: "history", app: null })}>View all →</button>
        </header>
        {!emailListReady ? <Loader label="Loading recent emails…" /> : !emailActivity.length ? (
          <div className="admin-panel"><p className={s.allGood}>No emails yet.</p></div>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Status</th>
                  <th>Subject / Message</th>
                  <th>Recipient</th>
                  <th>App</th>
                  <th>Reason</th>
                  <th>Date &amp; Time</th>
                  <th style={{ textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {emailActivity.map(row => (
                  <tr key={row.id}>
                    <td style={{ whiteSpace: "nowrap" }}><span className={s.status} data-tone={row.tone}>{row.status}</span></td>
                    <td><strong>{row.subject}</strong></td>
                    <td>{row.to || "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{row.app || "—"}</td>
                    <td>{row.reason || "—"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{when(row.at)}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <button type="button" className={s.link} onClick={() => go(row.open)}>{row.actionLabel || "Open →"}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>}
    {mounted.size > 0 && <section className={s.workspace} hidden={!open} aria-label={open?.title}>
      {open && view.panel && <>
        <header className={s.workspaceHeader}><div><h2>{open.title}</h2><p>{open.description}</p></div></header>
        {(["email-review", "whatsapp-queue", "reminder-history"].includes(view.panel) && !(view.panel === "whatsapp-queue" && view.tab === "rules")) && <div className={s.subNav} aria-label="Review and delivery sections">
          <button type="button" aria-pressed={view.panel === "email-review"} onClick={() => go({ panel: "email-review", tab: null, app: null })}>Message review & history</button>
          {portalAdmin && <><button type="button" aria-pressed={view.panel === "whatsapp-queue"} onClick={() => go({ panel: "whatsapp-queue", tab: null, app: null })}>WhatsApp queue & history</button><button type="button" aria-pressed={view.panel === "reminder-history"} onClick={() => go({ panel: "reminder-history", tab: null, app: null })}>Reminder activity</button></>}
        </div>}
        {(["whatsapp-connection", "auto-reply", "final-message", "reservation"].includes(view.panel) || (view.panel === "whatsapp-queue" && view.tab === "rules")) && <div className={s.subNav} aria-label="Workflows and settings sections">
          {([ ["whatsapp-connection", "Connection"], ["whatsapp-queue", "Sending rules"], ["auto-reply", "Auto Reply"], ["final-message", "Final Message"], ["reservation", "Reservations"] ] as const).map(([id, label]) => <button key={id} type="button" aria-pressed={view.panel === id} disabled={!portalAdmin} onClick={() => go({ panel: id, tab: id === "whatsapp-queue" ? "rules" : null, app: null })}>{label}</button>)}
        </div>}
        {(open.tabs.length > 0 || view.panel === "email-review") && <div className={s.tabBar}>
          {view.panel === "email-review" && portalAdmin && <div className={s.switch} role="group" aria-label="Application">{APPS.map(app => <button key={app.id} type="button" aria-pressed={view.app === app.id} onClick={() => go({ ...view, app: app.id })}>{app.label}</button>)}</div>}
          <div className={s.tabs} role="tablist" aria-label={`${open.title} sections`}>{open.tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={view.tab === tab.id} onClick={() => go({ ...view, tab: tab.id, show: null, event: null })}>{tab.label}</button>)}</div>
        </div>}
      </>}
      <div className={s.workspaceBody}>{body()}</div>
    </section>}
  </div>;
}
