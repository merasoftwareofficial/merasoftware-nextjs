"use client";
import { setAdminCache } from "@/lib/admin-cache";
import { useCommunicationRefresh } from "@/lib/communication-live";

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { EmailControlPanel, type EmailView } from "@/app/admin/email-control/email-control-panel";
import { Loader } from "@/app/admin/email-control/loader";
import { connectionLabel, type HistoryGroup, WhatsappPanel } from "@/app/admin/whatsapp/whatsapp-panel";
import { useWhatsappStatus } from "@/app/admin/whatsapp/whatsapp-client";
import { formatIndiaDateTime } from "@/lib/date-time";
import { emailControlApi } from "@/lib/email-control-client";
import type { Application, EmailSummary } from "@/lib/email-control-types";
import s from "./communication.module.css";
import { AutoReplyPanel } from "./auto-reply-panel";
import { FinalMessagePanel } from "./final-message-panel";
import { ReservationPanel } from "./reservation-panel";
import { ReminderHistory } from "./reminder-history";
import { AutomatedMessagesPanel } from "./automated-message-panel";
import { OfferCampaignsPanel, type OfferPreviewItem } from "./offer-campaigns-panel";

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
type PanelId = "whatsapp-connection" | "whatsapp-queue" | "offer-campaigns" | "auto-reply" | "final-message" | "reservation" | "reminder-history" | "email-review" | "automated-messages";
type Tab = { id: string; label: string };
type Panel = { group: "WhatsApp" | "Email"; title: string; description: string; tabs: Tab[]; whatsapp: boolean };
const APPS: Tab[] = [{ id: "website", label: "Website" }, { id: "portal", label: "Portal" }];
const PANELS: Record<PanelId, Panel> = {
  "automated-messages": { group: "Email", title: "Automated message system", whatsapp: false, tabs: [], description: "One form for each work: the instant message, the reminders after it and where they stop." },
  "offer-campaigns": { group: "Email", title: "Campaigns", whatsapp: false, tabs: [], description: "Send offer and announcement campaigns to Leads and Clients via WhatsApp or Email." },
  "auto-reply": { group: "WhatsApp", title: "Auto Reply", whatsapp: true, tabs: [], description: "Recognise the ad message, reply through the queue and add the number to Leads." },
  "final-message": { group: "WhatsApp", title: "Final Message", whatsapp: true, tabs: [], description: "The time limit for a Negative lead's last message, and the replies that came back." },
  "reservation": { group: "WhatsApp", title: "Reservation", whatsapp: true, tabs: [], description: "Offer reservations running now with their time left, and the expiry messages sent." },
  "reminder-history": { group: "WhatsApp", title: "Reminder Activity", whatsapp: true, tabs: [], description: "Scheduled, sent and failed reminder steps from the Automated message system." },
  "whatsapp-connection": { group: "WhatsApp", title: "Settings", whatsapp: true, tabs: [],
    description: "WhatsApp connection (linked number, QR code, pause, unlink) and sending rules." },
  "whatsapp-queue": { group: "WhatsApp", title: "Message Queue (WhatsApp & Email)", whatsapp: true,
    tabs: [{ id: "queue", label: "Queue" }, { id: "history", label: "History" }],
    description: "WhatsApp and Email messages waiting to leave, and finished history." },
  "email-review": { group: "Email", title: "Message Review & Delivery", whatsapp: false,
    tabs: [{ id: "review", label: "Review" }, { id: "outbox", label: "Outbox" }, { id: "history", label: "History" }],
    description: "Messages waiting for Send / Don’t send, the Outbox and delivery history." },
};
const IDS = Object.keys(PANELS) as PanelId[];
type View = { panel: PanelId | null; tab: string; app: Application; show: HistoryGroup | null; event: string | null };

function normalize(state: HubState, portalAdmin: boolean): View {
  if (state.panel === "whatsapp-rules" || (state.panel === "whatsapp-queue" && state.tab === "rules")) {
    return { panel: "whatsapp-connection", tab: "", app: state.app === "portal" && portalAdmin ? "portal" : "website", show: null, event: null };
  }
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
// Which mounted part a view shows: one per tab, or unified email-review.
function partOf(view: View) {
  if (!view.panel) return "";
  if (view.panel === "email-review") return "email-review";
  return view.tab ? `${view.panel}:${view.tab}` : view.panel;
}

type StatusTone = "ok" | "warn" | "bad" | "muted";
type TodayTriggerGroup = {
  triggerKey: string;
  triggerLabel: string;
  trailName: string;
  users: {
    id: string;
    userName: string;
    phone: string;
    projectOrPackage: string;
    isDaily: boolean;
    scheduleLabel: string;
    nextSendAt: string;
  }[];
};

export function CommunicationHub({ portalAdmin, initial, portalUrl = "", initialOffers = [] }: { portalAdmin: boolean; initial: HubState; portalUrl?: string; initialOffers?: OfferPreviewItem[] }) {
  const [view, setView] = useState(() => normalize(initial, portalAdmin));
  const [mounted, setMounted] = useState(() => new Set(view.panel ? [partOf(view)] : []));
  const [historyShow, setHistoryShow] = useState<HistoryGroup>(view.show ?? "sent");
  const [autoReplyFromQueue, setAutoReplyFromQueue] = useState(false);
  const { status, statusError, refreshing, refresh } = useWhatsappStatus({
    active: portalAdmin && !view.panel,
    allowQrFastPoll: false,
    errorFallback: "Unavailable",
  });
  const [summary, setSummary] = useState<Partial<Record<Application, EmailSummary>>>({});
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [todayGroups, setTodayGroups] = useState<TodayTriggerGroup[] | null>(null);
  const apps: Application[] = portalAdmin ? ["website", "portal"] : ["website"];

  const go = useCallback((next: HubState, push = true) => {
    const value = normalize(next, portalAdmin);
    if (value.panel !== "auto-reply") setAutoReplyFromQueue(false);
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

  // Email counts & Today's upcoming trigger summary use SSOT zero-blink cache + SSE soft invalidation.
  useCommunicationRefresh<Partial<Record<Application, EmailSummary>>>(
    signal => Promise.all((portalAdmin ? ["website", "portal"] as const : ["website"] as const).map(app => emailControlApi<EmailSummary>(app, "/summary", "GET", undefined, signal)))
      .then(rows => {
        if (!signal.aborted) {
          const next = Object.fromEntries(rows.map(row => [row.application, row])) as Partial<Record<Application, EmailSummary>>;
          setAdminCache("comm:hub:email-summary", next, { domain: "communication" });
          setSummary(next);
          setSummaryFailed(false);
        }
      })
      .catch(() => { if (!signal.aborted) setSummaryFailed(true); }),
    !view.panel, 0, "", "",
    {
      cacheKey: "comm:hub:email-summary",
      domain: "communication",
      listenDomains: ["communication"],
      onCached: cached => { setSummary(cached); setSummaryFailed(false); },
    },
  );
  useCommunicationRefresh<TodayTriggerGroup[]>(
    signal => fetch("/api/auto-reply/reminder-schedule?window=1d", { signal, cache: "no-store" })
      .then(res => res.json())
      .then(json => {
        if (!signal.aborted && json?.data?.groups) {
          const groups = json.data.groups as TodayTriggerGroup[];
          let earliestMs: number | null = null;
          for (const g of groups) {
            for (const u of g.users) {
              const ms = Date.parse(u.nextSendAt);
              if (Number.isFinite(ms) && (earliestMs === null || ms < earliestMs)) earliestMs = ms;
            }
          }
          setAdminCache("comm:hub:today", groups, { domain: "schedule", validUntil: earliestMs });
          setTodayGroups(groups);
        }
      })
      .catch(() => { if (!signal.aborted) setTodayGroups([]); }),
    !view.panel, 0, "overview-today", "",
    {
      cacheKey: "comm:hub:today",
      domain: "schedule",
      listenDomains: ["schedule", "trails"],
      onCached: cached => setTodayGroups(cached),
      onInvalidate: () => setTodayGroups(null),
    },
  );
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

  const waState: { label: string; tone: StatusTone } = !portalAdmin
    ? { label: "Portal admin only", tone: "muted" }
    : statusError ? { label: "Unavailable", tone: "bad" }
    : !status ? { label: "Checking…", tone: "muted" }
    : !status.enabled ? { label: "Turned off", tone: "warn" }
    : !status.workerRunning ? { label: "Service stopped", tone: "bad" }
    : status.connection !== "connected" ? { label: connectionLabel(status), tone: "warn" }
    : status.paused ? { label: "Paused", tone: "warn" }
    : { label: "Connected", tone: "ok" };

  const todayRows = (todayGroups ?? [])
    .flatMap(group => group.users.map(u => ({ ...u, triggerLabel: group.triggerLabel, trailName: group.trailName })))
    .sort((a, b) => Date.parse(a.nextSendAt) - Date.parse(b.nextSendAt));

  const emailListReady = emailReady || summaryFailed;
  const open = view.panel ? PANELS[view.panel] : null;
  const current = partOf(view);
  const part = (key: string) => ({ mount: mounted.has(key), shown: !!view.panel && current === key });

  function body() {
    const whatsappParts: [string, React.ReactNode][] = [
      ["auto-reply", <AutoReplyPanel key="a" active={part("auto-reply").shown} onOpenActions={() => go({ panel: "automated-messages", tab: null, app: null })} onBackToQueue={autoReplyFromQueue ? () => { setAutoReplyFromQueue(false); go({ panel: "whatsapp-queue", tab: "queue", app: null }); } : undefined} />],
      ["final-message", <FinalMessagePanel key="f" active={part("final-message").shown} />],
      ["reservation", <ReservationPanel key="v" active={part("reservation").shown} portalUrl={portalUrl} openAction={() => go({ panel: "automated-messages", tab: null, app: null })} />],
      ["reminder-history", <ReminderHistory key="rh" active={part("reminder-history").shown} />],
      ["whatsapp-connection", <div key="c" style={{ display: "grid", gap: 28 }}>
        <WhatsappPanel view="connection" active={part("whatsapp-connection").shown} />
        <WhatsappPanel view="rules" />
      </div>],
      ["whatsapp-queue:queue", <WhatsappPanel key="q" view="queue" active={part("whatsapp-queue:queue").shown} onOpenAutoReply={() => { setAutoReplyFromQueue(true); go({ panel: "auto-reply", tab: null, app: null }); }} />],
      ["whatsapp-queue:history", <WhatsappPanel key="h" view="messages" show={historyShow} active={part("whatsapp-queue:history").shown} />],
    ];
    const emailParts: [string, React.ReactNode][] = [[
      "email-review",
      <EmailControlPanel workspace key="r-mixed" initialApplication="website" mixedApps={portalAdmin} active={part("email-review").shown} canManagePortal={portalAdmin} view={(view.panel === "email-review" ? view.tab : "review") as EmailView} showTabs={false} onReviewCount={websiteReview} />,
    ]];
    return <>
      {open?.whatsapp && !portalAdmin && <div className={s.locked}><span>Portal admin only</span><p>WhatsApp can be managed only by an admin who is also a portal admin.</p></div>}
      {[...(portalAdmin ? [...whatsappParts, ...emailParts] : emailParts), ["automated-messages", <AutomatedMessagesPanel key="automated-messages" active={part("automated-messages").shown} />] as [string, React.ReactNode], ["offer-campaigns", <OfferCampaignsPanel key="offer-campaigns" active={part("offer-campaigns").shown} portalAdmin={portalAdmin} portalUrl={portalUrl} offers={initialOffers} />] as [string, React.ReactNode]].map(([key, node]) => part(key).mount && <div key={key} hidden={!part(key).shown}>{node}</div>)}
    </>;
  }

  type WorkCard = { title: string; desc: string; badge?: string; tone?: StatusTone; open: HubState; disabled?: boolean };
  const groups: { title: string; subtitle: string; cards: WorkCard[] }[] = [
    {
      title: "Quick Access",
      subtitle: "Jump directly to automation, campaigns, sending rules, and auto-replies",
      cards: [
        { title: "Automated message system", desc: "Trails, templates, reminders, full schedule, and active follow-ups.", open: { panel: "automated-messages", tab: null, app: null } },
        { title: "Campaigns", desc: "Send and schedule offer or group campaigns with repeat & stop rules.", open: { panel: "offer-campaigns", tab: null, app: null } },
        { title: "Sending rules", desc: "Control gap between messages, expiry window, and quiet hours.", open: { panel: "whatsapp-queue", tab: "rules", app: null }, disabled: !portalAdmin },
        { title: "Auto reply", desc: "Recognise incoming ad messages, send an auto-reply, and save new leads.", open: { panel: "auto-reply", tab: null, app: null }, disabled: !portalAdmin },
      ],
    },
  ];

  return <div className={s.hub}>
    <header className="admin-page-header">
      <div>
        <p className="eyebrow"><i /> COMMUNICATION</p>
        <h1>{open ? open.title : "Communication"}</h1>
        <p className="admin-subtitle">{open ? open.description : "Every email and WhatsApp the site sends, in one place."}</p>
      </div>
    </header>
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
            <span className={s.kpiLabel}>Message Queue</span>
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

      <section className={s.tableSection} aria-labelledby="today-schedule-title">
        <header className={s.tableSectionHead}>
          <h2 id="today-schedule-title">Today&apos;s Upcoming Schedule</h2>
          <button type="button" className={s.link} onClick={() => go({ panel: "automated-messages", tab: null, app: null })}>Open full schedule →</button>
        </header>
        {todayGroups === null ? (
          <Loader label="Loading today's upcoming schedule…" />
        ) : !todayRows.length ? (
          <div className="admin-panel"><p className={s.allGood}>No upcoming follow-ups remaining for today.</p></div>
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>User</th>
                  <th>Trigger Point</th>
                  <th>Project / Package</th>
                  <th>Schedule</th>
                  <th>Send Time (IST)</th>
                  <th style={{ textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {todayRows.map(row => (
                  <tr key={row.id}>
                    <td>
                      <strong>{row.userName}</strong>
                      <div style={{ fontSize: "var(--fs-label)", color: "var(--pn-muted)" }}>{row.phone}</div>
                    </td>
                    <td>
                      <strong>{row.triggerLabel}</strong>
                      <div style={{ fontSize: "var(--fs-label)", color: "var(--pn-muted)" }}>{row.trailName}</div>
                    </td>
                    <td>{row.projectOrPackage}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <span className={s.status} data-tone={row.isDaily ? "ok" : "muted"}>
                        {row.isDaily ? "Daily" : "One-time"}
                      </span>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{formatIndiaDateTime(row.nextSendAt)}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <button type="button" className={s.link} onClick={() => go({ panel: "automated-messages", tab: null, app: null })}>View →</button>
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
      {open && view.panel && open.tabs.length > 0 && (
        <div className={s.tabBar}>
          <div className={s.tabs} role="tablist" aria-label={`${open.title} sections`}>{open.tabs.map(tab => <button key={tab.id} type="button" role="tab" aria-selected={view.tab === tab.id} onClick={() => go({ ...view, tab: tab.id, show: null, event: null })}>{tab.label}</button>)}</div>
        </div>
      )}
      <div className={s.workspaceBody}>{body()}</div>
    </section>}
  </div>;
}
