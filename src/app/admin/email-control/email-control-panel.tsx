"use client";
import { CapsuleSelect } from "@/components/capsule-select";
import { AdminModal, ModalCloseButton, useConfirmDialog } from "@/components/admin-confirm-dialog";
import { setAdminCache } from "@/lib/admin-cache";
import { useCommunicationRefresh } from "@/lib/communication-live";

import { formatIndiaDateTime } from "@/lib/date-time";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTask } from "@/components/loading/navigation";
import { useServerTime } from "@/components/use-server-time";
import { emailControlApi as api } from "@/lib/email-control-client";
import { EmailOutbox } from "./email-outbox";
import { Loader } from "./loader";
import type { JSONContent } from "@tiptap/core";
import { chipDoc, docHasContent, EmailEditor, EmailPreview, plainDoc } from "./email-editor";
import type { Application, EmailChannel, EmailControlData, EmailDraft, EmailHistory, EmailPolicyMode, EmailTemplate, TemplateOption } from "@/lib/email-control-types";
import styles from "./email-control.module.css";
import { WhatsappText } from "../whatsapp/whatsapp-text";

type TemplateEditor = { _id?: string; event: string; name: string; system?: boolean; doc: JSONContent; subjectDoc: JSONContent };
const toEditor = (row: EmailTemplate): TemplateEditor => ({ _id: row._id, event: row.event, name: row.name, system: row.system, doc: row.doc ?? plainDoc(row.text), subjectDoc: row.subjectDoc ?? plainDoc(row.subject) });
const templateBody = (value: TemplateEditor) => ({ event: value.event, name: value.name, doc: value.doc, subjectDoc: value.subjectDoc });
const reason = (error: unknown) => error instanceof Error ? error.message : "Email request failed.";
const optionLabel = (option: { name: string; system?: boolean; id?: string; _id?: string }) => option.system && (option.id || option._id) ? `${option.name} (built-in)` : option.name;
const MODE_LABEL: Record<EmailPolicyMode, string> = { review: "Asks before sending", auto: "Sends automatically", off: "Off" };
const CHANNEL_LABEL: Record<EmailChannel, string> = { whatsapp: "WhatsApp only", email: "Email only", both: "Email + WhatsApp" };
type CatalogEvent = EmailControlData["events"][number];
// Customer-started and server-sent mail is On/Off; every other action asks the admin first.
const isAutomatic = (event: CatalogEvent) => event.trigger === "customer" || event.trigger === "system";
const groupOf = (event: CatalogEvent) => event.group || event.label;
const matches = (event: CatalogEvent, query: string) => !query || [event.label, groupOf(event), event.section].some(text => text.toLowerCase().includes(query));
/**
 * "actions" = rules and templates (Message Templates). "review" / "outbox" / "history" = the tabs of
 * Email Review; switching them keeps this panel's data. "activity" = all three together, "all" = everything.
 */
export type EmailView = "all" | "actions" | "activity" | "review" | "outbox" | "history";
/** `query` filters the actions by name; `onReviewCount` reports how many mails wait for review (Communication's status bar). */
export function EmailControlPanel({ initialApplication, canManagePortal, active = true, view = "all", showTabs = true, query = "", eventKey = null, onClearEvent, onReviewCount, onOpenReminders, workspace = false, mixedApps = false }: { initialApplication: Application; canManagePortal: boolean; active?: boolean; view?: EmailView; showTabs?: boolean; query?: string; eventKey?: string | null; onClearEvent?: () => void; onReviewCount?: (count: number) => void; onOpenReminders?: () => void; workspace?: boolean; mixedApps?: boolean }) {
  const [application, setApplication] = useState(initialApplication);
  const [appFilter, setAppFilter] = useState<"all" | Application>("all");
  const { track } = useTask();
  const requestFor = useCallback(<T,>(app: Application, path = "", method = "GET", body?: unknown, signal?: AbortSignal) => track(() => api<T>(app, path, method, body, signal)), [track]);
  const request = useCallback(<T,>(path = "", method = "GET", body?: unknown, signal?: AbortSignal) => requestFor<T>(application, path, method, body, signal), [application, requestFor]);
  const [data, setData] = useState<EmailControlData | null>(null);
  const [portalData, setPortalData] = useState<EmailControlData | null>(null);
  const [draftApp, setDraftApp] = useState<Application>(initialApplication);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [editor, setEditor] = useState<TemplateEditor | null>(null);
  const [newAction, setNewAction] = useState("");
  const [newActionSearch, setNewActionSearch] = useState("");
  const [setup, setSetup] = useState<{ mode: EmailPolicyMode; channel: EmailChannel; apply: boolean } | null>(null);
  const [sample, setSample] = useState<{ subject: string; html: string; whatsapp?: string } | null>(null);
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewOpen, setPreviewOpen] = useState(false);
  const [draft, setDraft] = useState<EmailDraft | null>(null);
  const [subject, setSubject] = useState("");
  const [reviewSubjectDoc, setReviewSubjectDoc] = useState<JSONContent | undefined>();
  const [channel, setChannel] = useState("");
  const [reviewTemplate, setReviewTemplate] = useState<{ id: string; name: string; revision?: string } | null>(null);
  const [reviewDoc, setReviewDoc] = useState<JSONContent | undefined>(undefined);
  const [templateId, setTemplateId] = useState("current");
  const [templateName, setTemplateName] = useState("");
  const [dialogError, setDialogError] = useState("");
  const [dialogNotice, setDialogNotice] = useState("");
  const [templateAction, setTemplateAction] = useState<"" | "menu" | "update" | "new" | "rename" | "delete">("");
  const [dirty, setDirty] = useState(false);
  const [pendingChoice, setPendingChoice] = useState<string | null>(null);
  const [replacementId, setReplacementId] = useState("");
  const [historyFilter, setHistoryFilter] = useState("all");
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null);
  const [sectionFilter, setSectionFilter] = useState(""); // "" = every section
  const [observedAt, setObservedAt] = useState(0);
  const serverNow = useServerTime();
  const [revision, setRevision] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const editorInitial = useRef("");
  const setupInitial = useRef("null");
  const generation = useRef(0);
  const lastLoadedAt = useRef(0);
  const hasDataRef = useRef(false);
  const load = useCallback(async (signal?: AbortSignal, opts?: { silent?: boolean; force?: boolean }) => {
    const silent = Boolean(opts?.silent && hasDataRef.current);
    if (silent && !opts?.force && Date.now() - lastLoadedAt.current < 15000) return;
    const current = ++generation.current;
    const useMixed = mixedApps && canManagePortal;
    try {
      const [websiteRes, portalRes] = await Promise.all([
        silent
          ? api<EmailControlData>(useMixed ? "website" : application, "", "GET", undefined, signal)
          : requestFor<EmailControlData>(useMixed ? "website" : application, "", "GET", undefined, signal),
        useMixed
          ? (silent
              ? api<EmailControlData>("portal", "", "GET", undefined, signal)
              : requestFor<EmailControlData>("portal", "", "GET", undefined, signal))
          : Promise.resolve(null),
      ]);
      if (current === generation.current) {
        hasDataRef.current = true;
        lastLoadedAt.current = Date.now();
        setAdminCache(`comm:email-control:${mixedApps ? "mixed" : application}`, { website: websiteRes, portal: portalRes }, { domain: "email-control" });
        setData(websiteRes);
        if (useMixed) setPortalData(portalRes);
        setObservedAt(websiteRes.serverNow);
        if (!silent) setRevision(value => value + 1);
        setError("");
      }
    }
    catch (err) { if (!signal?.aborted && current === generation.current) setError(reason(err)); }
    finally { if (current === generation.current) setLoading(false); }
  }, [application, canManagePortal, mixedApps, requestFor]);
  useCommunicationRefresh<{ website: EmailControlData; portal: EmailControlData | null }>(
    signal => load(signal, { silent: true }),
    active, 0, application, "",
    {
      cacheKey: `comm:email-control:${mixedApps ? "mixed" : application}`,
      domain: "email-control",
      listenDomains: ["communication"],
      onCached: cached => {
        hasDataRef.current = true;
        setData(cached.website);
        if (mixedApps) setPortalData(cached.portal);
        setObservedAt(cached.website.serverNow);
        setLoading(false);
        setError("");
      },
      onInvalidate: () => {
        hasDataRef.current = false;
        setData(null);
        setLoading(true);
      },
    },
  );
  function changeTab(next: Application) {
    // The open tab again: nothing to change (clearing the data here would never reload it).
    if (busy || next === application || (next === "portal" && !canManagePortal)) return;
    generation.current++; hasDataRef.current = false; lastLoadedAt.current = 0; setData(null); setLoading(true); setError(""); setApplication(next); setNotice(""); setHistoryFilter("all"); setSectionFilter(""); setNewAction(""); setNewActionSearch("");
    const url = new URL(window.location.href); url.searchParams.set("tab", next); window.history.replaceState(null, "", url);
  }
  async function policy(event: string, mode: EmailPolicyMode, defaultTemplate: string | null, channel?: EmailChannel) {
    setBusy(true); setNotice(""); setError("");
    try { await request( `/policies/${event}`, "PUT", { mode, defaultTemplate, ...(channel ? { channel } : {}) }); await load(); setNotice(channel ? "Send via saved. New messages of this action go this way." : "Email rule saved."); }
    catch (err) { setError(reason(err)); }
    finally { setBusy(false); }
  }
  const { confirm, dialog: confirmDialog } = useConfirmDialog();
  function editTemplate(value: TemplateEditor) { editorInitial.current = JSON.stringify(value); setupInitial.current = "null"; setSetup(null); setSample(null); setDialogError(""); setEditor(value); }
  async function cancelTemplate() { if (editor && (JSON.stringify(editor) !== editorInitial.current || JSON.stringify(setup) !== setupInitial.current) && !(await confirm({ title: "Discard unsaved changes?", message: "Discard unsaved template changes?", confirmLabel: "Discard changes" }))) return; setEditor(null); }
  // A new template starts from the action's built-in wording when it has one.
  function newTemplate(event: string) {
    const system = data?.templates.find(row => row.event === event && row.system);
    editTemplate(system ? { ...toEditor(system), _id: undefined, system: false, name: "" } : { event, name: "", subjectDoc: chipDoc("subject"), doc: chipDoc("message") });
  }
  function startActionTemplate() {
    const event = data?.events.find(row => row.key === newAction);
    if (!event) return;
    const current = policyFor(event);
    newTemplate(event.key);
    const initial = { mode: current.mode, channel: channelOf(event) || "email", apply: false };
    setupInitial.current = JSON.stringify(initial);
    setSetup(initial);
  }
  // Review choices for the table, matching the server's draft templateOptions.
  function templateChoices(event: string): TemplateOption[] {
    const options = (data?.templates || []).filter(row => row.event === event).map(row => ({ id: row._id, name: row.name, system: !!row.system }));
    return data?.catalog?.[event]?.system ? options : [{ id: "", name: "Built-in action template", system: true }, ...options];
  }
  async function saveTemplate(event: React.FormEvent) {
    event.preventDefault(); if (!editor || busy) return; setBusy(true); setDialogError("");
    try {
      const saved = await request<EmailTemplate>(editor._id ? `/templates/${editor._id}` : "/templates", editor._id ? "PUT" : "POST", templateBody(editor));
      setEditor(null);
      let result = "Template saved. Choose it as the default for its action when ready.";
      if (setup?.apply && !editor._id) {
        try {
          await request(`/policies/${editor.event}`, "PUT", { mode: setup.mode, channel: setup.channel, defaultTemplate: saved._id });
          result = "Template saved and applied to this action. Its sending rule and channel are updated.";
        } catch (failure) {
          result = `Template saved, but not applied to the action: ${reason(failure)} Select it as the default in the action settings.`;
        }
      }
      setSetup(null); await load(); setNotice(result);
    }
    catch (err) { setDialogError(reason(err)); }
    finally { setBusy(false); }
  }
  async function previewTemplate() {
    if (!editor) return; setBusy(true); setDialogError("");
    try { setSample(await request( "/templates/preview", "POST", templateBody(editor))); }
    catch (err) { setDialogError(reason(err)); }
    finally { setBusy(false); }
  }
  async function resetTemplate() {
    if (!editor?._id || busy || !(await confirm({
      title: "Reset built-in template?",
      message: "Replace this built-in template with its original wording?",
      confirmLabel: "Reset template",
      variant: "primary",
    }))) return;
    setBusy(true); setDialogError("");
    try { setEditor(toEditor(await request<EmailTemplate>(`/templates/${editor._id}/reset`, "POST", {}))); setSample(null); await load(); setNotice("Built-in template restored to its original wording."); }
    catch (err) { setDialogError(reason(err)); }
    finally { setBusy(false); }
  }
  async function review(id: string, rowApp: Application = application) {
    setPreviewOpen(false);
    setDialogNotice("");
    setDraftApp(rowApp);
    setBusy(true); setError("");
    try {
      let value = await requestFor<EmailDraft>(rowApp, `/drafts/${id}`);
      if (value.status === "pending" && !value.delivery?.lockedAt) {
        try {
          const preference = await requestFor<{ templateId?: string; templateUnavailable?: boolean }>(rowApp, `/preferences/${value.event}`);
          if (preference.templateId && value.templateOptions?.some(row => row.id === preference.templateId)) {
            const selected = await requestFor<EmailDraft>(rowApp, `/drafts/${id}/preview`, "POST", { templateId: preference.templateId });
            value = { ...value, ...selected, templatePreviewSubject: selected.subject, templatePreviewHtml: selected.html };
          }
          if (preference.templateUnavailable) setDialogNotice("Your last template is unavailable. The action's current template is shown.");
        } catch { setDialogNotice("Saved selections could not be loaded. Current draft settings are shown."); }
      }
      setDraft(value); setSubject(value.templatePreviewSubject || value.subject); setReviewSubjectDoc(value.templateSubjectDoc); setReviewDoc(value.templateDoc ?? value.doc ?? plainDoc(value.text));
      setTemplateName(`${value.templateLabel || "Message"} copy`);
      setTemplateId(value.selectedTemplateId || "current"); setReviewTemplate(value.selectedTemplateId ? { id: value.selectedTemplateId, name: value.templateLabel || "Message", revision: value.templateRevision } : null);
      // The review opens on the action's Send via (defaultChannel); a locked send keeps its own channels.
      setChannel(value.delivery?.channels?.length ? (value.delivery.channels.length === 2 ? "both" : value.delivery.channels[0]) : value.defaultChannel || ""); setPreviewHtml(value.templatePreviewHtml || value.html || ""); setDialogError("");
      setDirty(false); setPendingChoice(null); setTemplateAction("");
    } catch (err) { setError(reason(err)); }
    finally { setBusy(false); }
  }
  async function chooseTemplate(id: string) {
    if (!draft) return;
    if (dirty) { setPendingChoice(id); return; }
    await applyTemplate(id);
  }
  async function remember(fields: { templateId: string | null }) {
    if (!draft) return;
    try { await requestFor(draftApp, `/preferences/${draft.event}`, "PUT", fields); }
    catch { setDialogNotice("Selection applies now, but could not be remembered. Choose it again to retry."); }
  }
  async function applyTemplate(id: string) {
    if (!draft) return;
    setPendingChoice(null); setTemplateAction("");
    if (id === "current") { setSubject(draft.subject); setReviewSubjectDoc(undefined); setReviewTemplate(null); setReviewDoc(draft.doc ?? plainDoc(draft.text)); setTemplateId(id); setPreviewHtml(draft.html || ""); setDirty(false); await remember({ templateId: null }); return; }
    setBusy(true); setDialogError("");
    try {
      const value = await requestFor<EmailDraft>(draftApp, `/drafts/${draft._id}/preview`, "POST", { templateId: id });
      setSubject(value.subject); setReviewSubjectDoc(value.templateSubjectDoc); setReviewDoc(value.templateDoc ?? value.doc ?? plainDoc(value.text)); setTemplateId(id); setPreviewHtml(value.html || "");
      setTemplateName(`${value.templateLabel || "Message"} copy`);
      setReviewTemplate(value.selectedTemplateId ? { id: value.selectedTemplateId, name: value.templateLabel || "Message", revision: value.templateRevision } : null);
      setDirty(false); await remember({ templateId: id || null });
    } catch (err) { setDialogError(reason(err)); }
    finally { setBusy(false); }
  }
  async function previewEdits() {
    if (!draft || busy) return; setBusy(true); setDialogError("");
    try { setPreviewHtml((await requestFor<{ html: string }>(draftApp, `/drafts/${draft._id}/preview`, "POST", { subject, subjectDoc: reviewSubjectDoc, doc: reviewDoc })).html); setPreviewOpen(true); }
    catch (err) { setDialogError(reason(err)); }
    finally { setBusy(false); }
  }
  async function saveReviewTemplate(action = templateAction) {
    if (!draft || busy || draft.status !== "pending" || (action !== "new" && !reviewTemplate)) return;
    setBusy(true); setDialogError("");
    try {
      const trailFields = draft.trailId ? { trailId: draft.trailId, trailAudience: draft.trailAudience } : {};
      if (action === "delete") {
        await requestFor(draftApp, `/templates/${reviewTemplate!.id}`, "DELETE", { expectedUpdatedAt: reviewTemplate!.revision, replacementTemplateId: replacementId || undefined, ...trailFields });
        setDraft(current => current ? { ...current, templateOptions: current.templateOptions?.filter(row => row.id !== reviewTemplate!.id) } : current);
        setReviewTemplate(null); setTemplateId("current"); setTemplateAction("");
        await remember({ templateId: null }); await load();
        setDialogNotice("Template deleted. Your current message is kept."); return;
      }
      const saved = await requestFor<EmailTemplate>(draftApp, action === "new" ? "/templates" : `/templates/${reviewTemplate!.id}`, action === "new" ? "POST" : action === "rename" ? "PATCH" : "PUT", action === "rename" ? { name: templateName.trim(), expectedUpdatedAt: reviewTemplate!.revision, event: draft.event, ...trailFields } : { event: draft.event, ...(action === "new" && reviewTemplate ? { sourceTemplateId: reviewTemplate.id } : {}), expectedUpdatedAt: reviewTemplate?.revision, name: action === "new" ? templateName.trim() : reviewTemplate!.name, doc: reviewDoc, subjectDoc: reviewSubjectDoc, subject, ...trailFields });
      setReviewTemplate({ id: saved._id, name: saved.name, revision: saved.updatedAt });
      setTemplateId(saved._id);
      setDraft(current => current ? { ...current, templateOptions: [...(current.templateOptions || []).filter(row => row.id !== saved._id), { id: saved._id, name: saved.name, system: !!saved.system }] } : current);
      setDialogNotice(action === "new" ? "New template saved. Original unchanged." : action === "rename" ? "Template renamed. Message edits are kept separately." : "Template updated.");
      setTemplateAction(""); if (action !== "rename") setDirty(false);
      await remember({ templateId: saved._id });
      setPreviewHtml((await requestFor<{ html: string }>(draftApp, `/drafts/${draft._id}/preview`, "POST", { subject, subjectDoc: reviewSubjectDoc, doc: reviewDoc })).html);
      await load();
    } catch (error) { setDialogError(reason(error)); }
    finally { setBusy(false); }
  }
  async function decide(choice: "send" | "skip") {
    if (!draft || busy) return; setBusy(true); setDialogError("");
    try {
      const result = await requestFor<{ status: string; delivery?: { email: string; whatsapp: string; failure?: string } }>(draftApp, `/drafts/${draft._id}/decision`, "POST", { choice, subject, subjectDoc: reviewSubjectDoc, doc: reviewDoc, templateId, ...(channel ? { channels: channel } : {}) });
      if (result.status === "failed") {
        const current = await requestFor<EmailDraft>(draftApp, `/drafts/${draft._id}`);
        setDraft(current); setSubject(current.subject); setReviewDoc(current.doc ?? plainDoc(current.text)); setReviewSubjectDoc(undefined); setReviewTemplate(null);
        setDialogError(`Email: ${result.delivery?.email} · WhatsApp: ${result.delivery?.whatsapp}. ${result.delivery?.failure || ""}`);
      } else {
        setDraft(null); setNotice(choice !== "send" ? "Message skipped. The original request is saved." : result.delivery
          ? [result.delivery.email === "sent" ? "Email sent." : "", result.delivery.whatsapp === "queued" ? "WhatsApp queued." : ""].filter(Boolean).join(" ") : "Email sent.");
      }
      await load();
    } catch (err) {
      setDialogError(reason(err));
      try {
        const current = await requestFor<EmailDraft>(draftApp, `/drafts/${draft._id}`);
        setDraft(current);
        if (current.status !== "pending") { setSubject(current.subject); setReviewSubjectDoc(undefined); setReviewTemplate(null); setReviewDoc(current.doc ?? plainDoc(current.text)); setTemplateId("current"); }
      } catch { /* Keep the reviewed content visible when the service is unavailable. */ }
      await load();
    }
    finally { setBusy(false); }
  }
  async function quickDecide(row: EmailDraft & { _app?: Application }, choice: "send" | "skip") {
    if (busy) return;
    const rowApp = row._app ?? application;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const body = row.doc ? { choice, subject: row.subject, doc: row.doc } : { choice, subject: row.subject, text: row.text };
      const result = await requestFor<{ status: string; delivery?: { email: string; whatsapp: string; failure?: string } }>(rowApp, `/drafts/${row._id}/decision`, "POST", body);
      if (result.status === "failed") {
        setError(`Email: ${result.delivery?.email} · WhatsApp: ${result.delivery?.whatsapp}. ${result.delivery?.failure || ""}`);
      } else {
        setNotice(choice !== "send" ? "Message skipped. The original request is saved." : result.delivery
          ? [result.delivery.email === "sent" ? "Email sent." : "", result.delivery.whatsapp === "queued" ? "WhatsApp queued." : ""].filter(Boolean).join(" ") : "Email sent.");
      }
      await load();
    } catch (err) {
      setError(reason(err));
      await load();
    } finally {
      setBusy(false);
    }
  }
  const useMixed = mixedApps && canManagePortal;
  const allDrafts: (EmailDraft & { _app: Application; _events: EmailControlData["events"] })[] = [
    ...(data?.drafts.filter(row => ["pending", "failed", "sending"].includes(row.status)).map(row => ({ ...row, _app: (useMixed ? "website" : application) as Application, _events: data.events })) ?? []),
    ...(useMixed && portalData ? portalData.drafts.filter(row => ["pending", "failed", "sending"].includes(row.status)).map(row => ({ ...row, _app: "portal" as Application, _events: portalData.events })) : []),
  ].sort((a, b) => Date.parse(b.createdAt || b.expiresAt) - Date.parse(a.createdAt || a.expiresAt));
  const drafts = useMixed && appFilter !== "all" ? allDrafts.filter(row => row._app === appFilter) : allDrafts;
  const status = (row: { status: string; expiresAt: string }) => ["pending", "failed", "sending"].includes(row.status) && Date.parse(row.expiresAt) <= (serverNow ?? observedAt) ? "expired" : row.status;
  const allHistory: (EmailHistory & { _app: Application; _events: EmailControlData["events"] })[] = [
    ...(data?.history.map(row => ({ ...row, _app: (useMixed ? "website" : application) as Application, _events: data.events })) ?? []),
    ...(useMixed && portalData ? portalData.history.map(row => ({ ...row, _app: "portal" as Application, _events: portalData.events })) : []),
  ].sort((a, b) => Date.parse(b.sentAt || b.updatedAt || b.expiresAt) - Date.parse(a.sentAt || a.updatedAt || a.expiresAt));
  const history = allHistory.filter(row => (!useMixed || appFilter === "all" || row._app === appFilter) && (historyFilter === "all" || status(row) === historyFilter));
  const off = draft && !draft.trailId && (draftApp === "portal" ? portalData : data)?.policies.find(row => row.event === draft.event)?.mode === "off";
  const reviewCount = data ? allDrafts.length : null;
  useEffect(() => { if (reviewCount !== null) onReviewCount?.(reviewCount); }, [reviewCount, onReviewCount]);
  // No saved rule: server-sent mail is On, customer-started mail Off until an admin turns it on, admin actions ask.
  function policyFor(event: CatalogEvent) {
    return data?.policies.find(row => row.event === event.key) || { mode: event.trigger === "system" ? "auto" as const : isAutomatic(event) ? "off" as const : "review" as const, defaultTemplate: null };
  }
  // The action's Send via, the same rule as the backend's channelFor(): saved choice, else its default.
  function channelOf(event: CatalogEvent): EmailChannel | undefined {
    if (!event.channels?.length) return undefined;
    const saved = data?.policies.find(row => row.event === event.key)?.channel;
    return saved && event.channels.includes(saved) ? saved : event.defaultChannel;
  }
  function rulesTable(events: CatalogEvent[]) {
    if (!data) return null;
    const sendVia = events.some(event => event.channels?.length);
    return <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>Mail</th><th>Sending rule</th>{sendVia && <th>Send via</th>}<th>Default template</th><th>Templates</th></tr></thead><tbody>
      {events.map(event => {
        const customer = isAutomatic(event);
        const current = policyFor(event);
        const route = channelOf(event);
        const templates = data.templates.filter(row => row.event === event.key);
        const system = templates.find(row => row.system);
        return <tr key={event.key}><td data-label="Action"><small>{customer ? "Automatic" : "After an admin action"}{event.audience === "team" ? " · to the team" : ""}</small><strong>{event.label}</strong></td>
          <td data-label="Sending rule">{customer
            ? <CapsuleSelect ariaLabel={`${event.label} mail`} disabled={busy || loading} value={current.mode === "auto" ? "auto" : "off"} onChange={value => void policy(event.key, value as EmailPolicyMode, current.defaultTemplate)} options={[{ value: "auto", label: "On — send automatically" }, { value: "off", label: "Off" }]} />
            : <CapsuleSelect ariaLabel={`${event.label} sending rule`} disabled={busy || loading} value={current.mode} onChange={value => void policy(event.key, value as EmailPolicyMode, current.defaultTemplate)} options={[{ value: "review", label: "Ask before sending" }, { value: "off", label: "Off" }]} />}</td>
          {sendVia && <td data-label="Send via">{route && <CapsuleSelect ariaLabel={`${event.label} route`} disabled={busy || loading || (event.channels?.length ?? 0) < 2} value={route} onChange={value => void policy(event.key, current.mode, current.defaultTemplate, value as EmailChannel)} options={(event.channels ?? []).map(value => ({ value, label: CHANNEL_LABEL[value] }))} />}
            {(event.channels?.length ?? 0) === 1 && <small>Needs the email link</small>}</td>}
          <td data-label="Default template"><CapsuleSelect ariaLabel={`${event.label} default template`} disabled={busy || loading} value={current.defaultTemplate || system?._id || ""} onChange={value => void policy(event.key, current.mode, value || null)} options={templateChoices(event.key).map(row => ({ value: row.id, label: optionLabel(row) }))} /></td>
          <td data-label="Templates"><div className={styles.actions}><button disabled={busy} onClick={() => newTemplate(event.key)}>Add template</button>{templates.map(row => <button disabled={busy} key={row._id} onClick={() => editTemplate(toEditor(row))}>Edit {optionLabel(row)}</button>)}</div></td>
        </tr>;
      })}
    </tbody></table></div>;
  }
  // One box per job (its customer and admin mails together), under the job's section.
  const search = query.trim().toLowerCase();
  const allSections = [...new Set(data?.events.map(event => event.section) ?? [])];
  const sections = new Map<string, Map<string, CatalogEvent[]>>();
  for (const event of data?.events.filter(row => eventKey ? row.key === eventKey : matches(row, search) && (!sectionFilter || row.section === sectionFilter)) || []) {
    const groups = sections.get(event.section) ?? new Map<string, CatalogEvent[]>();
    sections.set(event.section, groups.set(groupOf(event), [...(groups.get(groupOf(event)) ?? []), event]));
  }
  function groupSummary(events: CatalogEvent[]) {
    const modes = [...new Set(events.map(event => policyFor(event).mode))];
    // The routes of the actions that send; an older backend without Send via keeps its old label.
    const routes = [...new Set(events.filter(event => policyFor(event).mode !== "off").map(channelOf))];
    const route = routes.length === 1 && routes[0] ? CHANNEL_LABEL[routes[0]] : routes.length > 1 ? "Mixed routes" : "Email + WhatsApp";
    return { rule: modes.length === 1 ? MODE_LABEL[modes[0]] : "Mixed rules", sends: modes.some(mode => mode !== "off"), route };
  }
  const editorCatalog = editor ? data?.catalog?.[editor.event] : undefined;
  const actions = view === "all" || view === "actions";
  const showReview = ["all", "activity", "review"].includes(view), showOutbox = ["all", "activity", "outbox"].includes(view), showHistory = ["all", "activity", "history"].includes(view);
  const appName = application === "website" ? "Website" : "Portal";
  const editorContent = <>
      {editor && <form onSubmit={saveTemplate}>
        <h2 id="email-dialog-title">{editor._id ? "Edit" : "New"} email template</h2><p>{data?.events.find(event => event.key === editor.event)?.label}{editor.system ? " · built-in template" : ""}</p>
        <p className={styles.muted}>{editor.system ? "Changes apply to every new email of this action. Reset to original restores the wording it shipped with." : "Every email uses the Mera Software layout. Required links, such as subscription confirmation, are always preserved."}</p>
        {setup && <>
          <label htmlFor="setup-channel">Send via</label><CapsuleSelect id="setup-channel" ariaLabel="Send via" value={setup.channel} disabled={busy} onChange={value => setSetup({ ...setup, channel: value as EmailChannel })} options={(data?.events.find(event => event.key === editor.event)?.channels || ["email"]).map(value => ({ value, label: CHANNEL_LABEL[value] }))} />
          <label htmlFor="setup-mode">Sending rule</label><CapsuleSelect id="setup-mode" ariaLabel="Sending rule" value={setup.mode} disabled={busy} onChange={value => setSetup({ ...setup, mode: value as EmailPolicyMode })} options={[isAutomatic(data!.events.find(event => event.key === editor.event)!) ? { value: "auto", label: "On — send automatically" } : { value: "review", label: "Ask before sending" }, { value: "off", label: "Off" }]} />
          <label><input type="checkbox" checked={setup.apply} disabled={busy} onChange={event => setSetup({ ...setup, apply: event.target.checked })} style={{ width: "auto" }} /> Apply this template, channel and sending rule to the action</label>
          <p className={styles.muted}>The channel and rule apply to future messages of this action, not only this template. Without applying, this saves a template without changing the action.</p>
        </>}
        <label htmlFor="template-name">Template name</label><input id="template-name" required maxLength={100} disabled={busy} value={editor.name} onChange={e => setEditor({ ...editor, name: e.target.value })} />
        <EmailEditor id="template-subject" label="Subject" singleLine disabled={busy} value={editor.subjectDoc} onChange={value => setEditor(current => current && { ...current, subjectDoc: value })} variables={editorCatalog?.variables} />
        <EmailEditor id="template-message" label="Message" disabled={busy} value={editor.doc} onChange={value => setEditor(current => current && { ...current, doc: value })} variables={editorCatalog?.variables} blocks={editorCatalog?.blocks} />
        {sample && <div className={styles.sample} role="region" aria-label="Sample email"><strong>{sample.subject}</strong><EmailPreview html={sample.html} /></div>}
        {sample?.whatsapp && <div className={styles.sample} role="region" aria-label="Sample WhatsApp message"><strong>WhatsApp message</strong><p className={styles.muted}>WhatsApp sends this same text; files go by email only.</p><WhatsappText text={sample.whatsapp} /></div>}
        {dialogError && <p className={styles.error} role="alert">{dialogError}</p>}
        <div className={styles.actions}><button type="button" disabled={busy} onClick={() => void previewTemplate()}>Preview sample</button>{editor.system && editor._id && <button type="button" disabled={busy} onClick={() => void resetTemplate()}>Reset to original</button>}<button type="button" disabled={busy} onClick={cancelTemplate}>Cancel</button><button className="admin-button" disabled={busy} type="submit">{busy ? "Working…" : "Save template"}</button></div>
      </form>}
      {draft && <div className={styles.reviewLayout}>
        <header className={styles.reviewHeader}><div><h2 id="email-dialog-title">Review &amp; send</h2><small>{data?.events.find(row => row.key === draft.event)?.label || draft.event}</small></div>{workspace && <ModalCloseButton ariaLabel="Close review" disabled={busy} onClick={() => setPendingChoice("close")} />}</header>
        <div className={styles.reviewBody}>
        <details><summary>To: {draft.to.join(", ") || "WhatsApp recipient"} · Details</summary><p>The request is saved. Choose whether to send this message.</p>
        {!!draft.attachments?.length && <p>Attachments: {draft.attachments.map(row => row.filename).join(", ")}</p>}</details>
        {!!draft.attachments?.length && ["whatsapp", "both"].includes(channel) && <small>Files are attached to email. WhatsApp sends the message and its links.</small>}
        {draft.status === "failed" && <p className={styles.banner}>A retry uses the originally reviewed content and the same delivery key to prevent duplicates.</p>}
        <div className={styles.reviewSelectors}>
        {!!draft.channelOptions?.length && <div><label htmlFor="review-channel">Send via</label><CapsuleSelect id="review-channel" ariaLabel="Send via" value={channel} disabled={busy || draft.status !== "pending" || !!draft.delivery?.lockedAt} onChange={setChannel} options={draft.channelOptions.map(row => ({ value: row.id, disabled: !row.enabled, label: `${row.label}${!row.enabled ? ` — ${row.reason}` : ""}` }))} /></div>}
        <div><label htmlFor="review-template">Template</label><div className={styles.templateSelect}><CapsuleSelect id="review-template" ariaLabel="Template" value={templateId} disabled={busy || draft.status !== "pending"} onChange={value => void chooseTemplate(value)} options={[{ value: "current", label: "Current draft" }, ...(draft.templateOptions || []).map(row => ({ value: row.id, label: optionLabel(row) }))]} /><button type="button" aria-label="Manage template" aria-expanded={!!templateAction} disabled={busy || draft.status !== "pending"} onClick={() => setTemplateAction(templateAction ? "" : "menu")}>⋯</button></div></div>
        </div>
        {draft.channelOptions?.find(row => row.id === channel)?.enabled === false && <p role="status" className={styles.error}>{draft.channelOptions.find(row => row.id === channel)?.reason.replace(/\.$/, "")}. Choose an available channel.</p>}
        {templateAction === "menu" && <div className={styles.templateTools} aria-label="Template actions">{([['update', 'Update this template'], ['new', 'Save as new template'], ['rename', 'Rename'], ['delete', 'Delete']] as const).map(([action, label]) => <button key={action} disabled={busy || (action !== "new" && !reviewTemplate) || ((action === "rename" || action === "delete") && !!draft.templateOptions?.find(row => row.id === templateId)?.system)} onClick={() => { setTemplateName(action === "rename" ? reviewTemplate?.name || "" : `${reviewTemplate?.name || "Message"} copy`); setReplacementId(""); setTemplateAction(action); }}>{label}</button>)}</div>}
        {templateAction && templateAction !== "menu" && <div className={styles.templateTools}>
          {(templateAction === "new" || templateAction === "rename") ? <><label htmlFor="review-template-name">{templateAction === "new" ? "New template name" : "Template name"}</label><input autoFocus id="review-template-name" maxLength={100} disabled={busy} value={templateName} onChange={event => setTemplateName(event.target.value)} /></> : <span>{templateAction === "delete" ? `Delete “${reviewTemplate?.name}”? Your current message and history are kept.` : `Update “${reviewTemplate?.name}” for future messages?`}</span>}
          {templateAction === "delete" && <><label htmlFor="replacement-template">If default, replace with</label><CapsuleSelect id="replacement-template" ariaLabel="If default, replace with" value={replacementId} onChange={setReplacementId} disabled={busy} options={[{ value: "", label: "Choose replacement" }, ...(draft.templateOptions?.filter(row => row.id && row.id !== templateId).map(row => ({ value: row.id, label: optionLabel(row) })) ?? [])]} /></>}
          <button disabled={busy} onClick={() => setTemplateAction("")}>Cancel</button><button disabled={busy || ((templateAction === "new" || templateAction === "rename") && !templateName.trim()) || ((templateAction === "new" || templateAction === "update") && !docHasContent(reviewDoc))} onClick={() => void saveReviewTemplate()}>{templateAction === "new" ? "Save template" : templateAction === "rename" ? "Save name" : templateAction === "delete" ? "Delete template" : "Update template"}</button>
        </div>}
        {pendingChoice !== null && <div className={styles.templateTools} role="alert"><span>{pendingChoice === "close" ? "Don't send this message and close the review?" : "Discard message edits and switch templates?"}</span><button disabled={busy} onClick={() => setPendingChoice(null)}>Keep editing</button><button disabled={busy} onClick={() => { if (pendingChoice === "close") { setPendingChoice(null); void decide("skip"); } else void applyTemplate(pendingChoice); }}>{pendingChoice === "close" ? "Don't send and close" : "Discard edits"}</button></div>}
        {(() => {
          const subjectOptional = Boolean(draft.trailId) && channel === "whatsapp";
          const needsEmailSubject = Boolean(draft.trailId) && (channel === "email" || channel === "both") && !subject.trim();
          return <>
            {reviewSubjectDoc ? <EmailEditor id="review-subject" label={subjectOptional ? "Email subject (optional for WhatsApp)" : "Subject"} singleLine compact value={reviewSubjectDoc} onChange={value => { setReviewSubjectDoc(value); setDirty(true); }} disabled={busy || draft.status !== "pending"} variables={draft.editorFields?.variables} /> : <>
              <label htmlFor="review-subject">{subjectOptional ? "Email subject (optional for WhatsApp)" : "Subject"}</label>
              <input id="review-subject" maxLength={300} placeholder={subjectOptional ? "Optional for WhatsApp only" : "Write Email subject…"} value={subject} disabled={busy || draft.status !== "pending"} onChange={e => { setSubject(e.target.value); setDirty(true); }} />
            </>}
            {needsEmailSubject && <p role="status" className={styles.error}>Add an Email subject before sending via Email.</p>}
          </>;
        })()}
        <EmailEditor id="review-message" label="Message" compact value={reviewDoc} disabled={busy || draft.status !== "pending"} onChange={value => { setReviewDoc(value); setDirty(true); }} variables={draft.editorFields?.variables} blocks={draft.editorFields?.blocks} />
        {draft.status === "pending" && <div className={styles.actions}><button type="button" disabled={busy} onClick={() => void previewEdits()}>Update preview</button></div>}
        {previewHtml && <details open={previewOpen} onToggle={event => setPreviewOpen(event.currentTarget.open)}><summary>Preview</summary><EmailPreview html={previewHtml} /></details>}
        {!!draft.requiredLinks?.length && <details><summary>Required links (preserved when sending)</summary>{draft.requiredLinks.map(link => <p className={styles.link} key={link}>{link}</p>)}</details>}
        <p className={styles.muted}>{dirty ? "Edited for this message. " : ""}Send does not save template changes. The template choice is remembered for this action; Send via starts from the action&apos;s setting in Message Templates and a change here applies to this message only.</p>
        {dialogNotice && <p role="status">{dialogNotice}</p>}
        {dialogError && reviewTemplate && draft.status === "pending" && <button disabled={busy} onClick={() => void chooseTemplate(reviewTemplate.id)}>Reload saved message</button>}
        {off && <p className={styles.error}>Email for this action is Off. You can skip this draft or change its rule.</p>}
        {dialogError && <p className={styles.error} role="alert">{dialogError}</p>}
        </div><footer className={`${styles.actions} ${styles.reviewFooter}`}>
          <button disabled={busy} onClick={() => void decide("skip")}>Don’t Send Mail</button><button className="admin-button" disabled={busy || draft.status === "sending" || !!off || (!(Boolean(draft.trailId) && channel === "whatsapp") && !subject.trim()) || !docHasContent(reviewDoc) || (!!draft.channelOptions && !draft.delivery?.lockedAt && !draft.channelOptions.find(row => row.id === channel)?.enabled)} onClick={() => void decide("send")}>{busy ? "Working…" : channel === "both" ? "Send" : channel === "whatsapp" ? "Send WhatsApp" : "Send Mail"}</button>
        </footer>
      </div>}
  </>;
  const editing = !!(editor || draft);
  return <div className={styles.panel}>
    <div className={styles.panel} hidden={workspace && editing}>
    {showTabs && <div className={styles.tabs} role="tablist" aria-label="Email application">
      <button role="tab" aria-selected={application === "website"} disabled={busy} onClick={() => changeTab("website")}>Website</button>
      <button role="tab" aria-selected={application === "portal"} disabled={busy || !canManagePortal} onClick={() => changeTab("portal")}>Portal</button>
    </div>}
    {showTabs && !canManagePortal && <p className={styles.muted}>Portal email management requires portal admin access.</p>}
    <div className={styles.toolbar}>
      <h2>{useMixed ? "Message review and delivery" : `${appName} ${actions ? "message rules" : "message review and history"}`}</h2>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
        {useMixed && !actions && (
          <CapsuleSelect
            prefix="App:"
            ariaLabel="Filter by application"
            value={appFilter}
            onChange={value => setAppFilter(value as "all" | Application)}
            options={[
              { value: "all", label: "All (Website + Portal)" },
              { value: "website", label: "Website" },
              { value: "portal", label: "Portal" },
            ]}
          />
        )}
        <button className="admin-action" disabled={busy || loading} onClick={() => { setLoading(true); void load(undefined, { force: true }); }}>Refresh</button>
      </div>
    </div>
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {error && <p className={styles.error} role="alert">{error} <button onClick={() => void load()} disabled={busy}>Retry</button></p>}
    {actions && !data && !error && <Loader label="Loading messages…" />}
    {data && actions && <>
      <p className={styles.muted}>Find an action below to see its sending rule, channel and available templates together. Choose Website or Portal above to switch applications.</p>
      {eventKey && <div className={styles.banner}>Showing one action: {data.events.find(event => event.key === eventKey)?.label || "Action unavailable in this application."} <button type="button" onClick={onClearEvent}>Show all actions</button></div>}
      {application === 'portal' && onOpenReminders && <p className={styles.muted}>Monthly package renewal reminders use their own timing and message. <button type="button" onClick={onOpenReminders}>Open reminder rules</button></p>}
      <details className={styles.createTemplate}>
        <summary><span className={styles.createIcon} aria-hidden="true">+</span><span className={styles.createHeading}><strong>Create template for an action</strong><span>Choose when this message should be used, then write your template.</span></span><span className={styles.createExpand} aria-hidden="true">⌄</span></summary>
        <div className={styles.createBody}>
          <div className={styles.createIntro}><span className={styles.createStep}>1</span><div><strong>Choose an action</strong><p>Search by name or category, then select an action from the list.</p></div></div>
          <div className={styles.createFields}>
            <div className={styles.createField}><label htmlFor={`find-new-action-${application}`}>Find action</label>
              <input id={`find-new-action-${application}`} value={newActionSearch} onChange={event => { setNewActionSearch(event.target.value); setNewAction(""); }} placeholder="Search name or category" /></div>
            <div className={styles.createField}><label htmlFor={`new-action-${application}`}>Action</label>
              <CapsuleSelect
                id={`new-action-${application}`}
                ariaLabel="Action"
                value={newAction}
                onChange={setNewAction}
                options={[
                  { value: "", label: "Choose an action" },
                  ...allSections.flatMap(section => data.events.filter(event => event.section === section && matches(event, newActionSearch.trim().toLowerCase())).map(event => ({ value: event.key, label: `${section} · ${event.label}` }))),
                ]}
              /></div>
            <button className={styles.createContinue} type="button" disabled={!newAction || busy} onClick={startActionTemplate}>Continue <span aria-hidden="true">→</span></button>
          </div>
          <p className={styles.createHint}>Next, write your message and decide whether to apply it. Existing settings change only when you choose to apply them.</p>
        </div>
      </details>
      {allSections.length > 1 && <div className={styles.chips} role="group" aria-label={`${appName} sections`}>
        {["", ...allSections].map(value => <button key={value || "all"} type="button" aria-pressed={sectionFilter === value} onClick={() => setSectionFilter(value)}>{value || "All"}</button>)}
      </div>}
      {!sections.size && <p className={styles.muted}>{search ? `No ${appName.toLowerCase()} mail matches “${query.trim()}”.` : "No actions."}</p>}
      {workspace && selectedGroup && <button className="admin-action" type="button" onClick={() => setSelectedGroup(null)}>← All actions</button>}
      {[...sections].map(([section, groups]) => <section className={styles.mailSection} key={section} aria-label={`${appName} · ${section}`}>
        {sections.size > 1 && <h3>{section}</h3>}
        {[...groups].filter(([group]) => !workspace || !selectedGroup || !!eventKey || selectedGroup === group).map(([group, events]) => {
          const summary = groupSummary(events);
          return <details className={styles.group} key={group} open={search || eventKey || (workspace && selectedGroup === group) ? true : undefined}>
            <summary><strong>{group}</strong><span className={styles.groupMeta}>{events.length} {events.length === 1 ? "mail" : "mails"} · {summary.rule}</span>
              <span className={summary.sends ? styles.channelOn : styles.channelOff}>{summary.sends ? summary.route : "Nothing sent"}</span></summary>
            {workspace && !selectedGroup && <button type="button" className={styles.openAction} onClick={() => setSelectedGroup(group)}>Open action details →</button>}
            {rulesTable(events)}
          </details>;
        })}
      </section>)}
      {application === "website" && !search && <p className={styles.muted}>Contact and callback mails are ready for when those forms start sending.</p>}
      {application === "portal" && !search && <p className={styles.muted}>Offer payment reminders run only for saved agreements with reminder days set; their switch here can turn them off for everyone.</p>}
    </>}
    {showReview && <section className={styles.section}><h2>Pending message review</h2><p className={styles.muted}>Drafts expire after 23 hours. Delivery failures can be retried without repeating the original action.</p>
      {!data ? !error && <Loader label="Loading messages to review…" /> : !drafts.length ? (
        <div className="admin-panel"><p>No messages awaiting review.</p></div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                {useMixed && <th>App</th>}
                <th>Channel</th>
                <th>Message / Subject</th>
                <th>Recipient</th>
                <th>Status</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {drafts.map(row => {
                const snippet = String(row.text || "").replace(/\s+/g, " ").trim().slice(0, 100);
                const ch: EmailChannel | null = row.plannedChannel
                  || (row.delivery?.channels?.length ? (row.delivery.channels.length === 2 ? "both" : row.delivery.channels[0] as EmailChannel) : null)
                  || (row.defaultChannel === "whatsapp" || row.defaultChannel === "email" || row.defaultChannel === "both" ? row.defaultChannel : null);
                const rawPhone = row.whatsappTo || row.delivery?.recipients?.find(r => r.phone)?.phone || "";
                const phoneLabel = rawPhone ? (rawPhone.startsWith("+") ? rawPhone : `+${rawPhone}`) : "";
                const emailLabel = row.to.length ? row.to.join(", ") : "";
                const recipient = ch === "whatsapp"
                  ? (phoneLabel || emailLabel || "—")
                  : ch === "email"
                    ? (emailLabel || "—")
                    : ([phoneLabel, emailLabel].filter(Boolean).join(" · ") || "—");
                const badge = ch === "whatsapp"
                  ? { label: "WhatsApp", bg: "#e8f8ee", color: "#146c38", border: "#b7e4c7" }
                  : ch === "email"
                    ? { label: "Email", bg: "#eef4ff", color: "#1d4ed8", border: "#bfdbfe" }
                    : ch === "both"
                      ? { label: "WhatsApp + Email", bg: "#f3e8ff", color: "#6b21a8", border: "#d8b4fe" }
                      : null;
                const workLabel = row.triggerLabel || row._events.find(event => event.key === row.event)?.label || (row.event === "reminder.automated" ? "Automated message" : row.event);
                const locked = busy || row.status === "sending";
                return (
                  <tr key={`${row._app}-${row._id}`}>
                    {useMixed && <td style={{ whiteSpace: "nowrap" }}><span className="status status-draft">{row._app === "portal" ? "Portal" : "Website"}</span></td>}
                    <td style={{ whiteSpace: "nowrap" }}>{badge ? <span style={{ fontSize: "11px", fontWeight: 600, padding: "2px 8px", borderRadius: 999, background: badge.bg, color: badge.color, border: `1px solid ${badge.border}` }}>{badge.label}</span> : "—"}</td>
                    <td>
                      <strong style={{ color: "var(--pn-text)" }}>{ch === "whatsapp" ? workLabel : row.subject}</strong>
                      <div style={{ fontSize: "var(--fs-meta)", color: "var(--pn-muted)" }}>{workLabel}{snippet ? ` — ${snippet}${row.text && row.text.length > 100 ? "…" : ""}` : ""}</div>
                      {row.failure && <p className={styles.error}>{row.failure}</p>}
                    </td>
                    <td>{recipient}</td>
                    <td style={{ whiteSpace: "nowrap" }}><span className={`status ${row.status === "pending" ? "status-draft" : "status-live"}`}>{row.status}</span></td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
                        {row.status === "pending" && (
                          <>
                            <button type="button" className="admin-button" disabled={locked} onClick={() => void quickDecide(row, "send")}>Send</button>
                            <button type="button" className="admin-action" disabled={locked} onClick={() => void quickDecide(row, "skip")}>Don’t send</button>
                          </>
                        )}
                        <button type="button" className="admin-action" disabled={locked} onClick={() => void review(row._id, row._app)}>
                          {row.status === "failed" ? "Review / retry" : row.status === "sending" ? "Sending…" : "Edit / Preview"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>}
    {showOutbox && <EmailOutbox key={useMixed ? "mixed" : application} application={application} mixedApps={useMixed} appFilter={appFilter} revision={revision} active={active} />}
    {showHistory && <section className={styles.section}><div className={styles.toolbar}><h2>Message history</h2><CapsuleSelect prefix="Status:" ariaLabel="Status" align="right" value={historyFilter} onChange={setHistoryFilter} options={["all", "pending", "sent", "skipped", "failed", "expired"].map(value => ({ value, label: value }))} /></div><p className={styles.muted}>Decision records remain available after draft content expires. Showing the latest records.</p>
      {!data ? !error && <Loader label="Loading history…" /> : !history.length ? (
        <div className="admin-panel"><p>No matching message records.</p></div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                {useMixed && <th>App</th>}
                <th>Channel</th>
                <th>Message / Subject</th>
                <th>Recipient</th>
                <th>Status</th>
                <th>Date &amp; Time</th>
              </tr>
            </thead>
            <tbody>
              {history.map(row => {
                const ch: EmailChannel | null = row.plannedChannel
                  || (row.delivery?.channels?.length ? (row.delivery.channels.length === 2 ? "both" : row.delivery.channels[0] as EmailChannel) : null);
                const rawPhone = row.whatsappTo || row.delivery?.recipients?.find(r => r.phone)?.phone || "";
                const phoneLabel = rawPhone ? (rawPhone.startsWith("+") ? rawPhone : `+${rawPhone}`) : "";
                const emailLabel = row.to.length ? row.to.join(", ") : "";
                const recipient = ch === "whatsapp"
                  ? (phoneLabel || emailLabel || "—")
                  : ch === "email"
                    ? (emailLabel || "—")
                    : ([phoneLabel, emailLabel].filter(Boolean).join(" · ") || "—");
                const badge = ch === "whatsapp"
                  ? { label: "WhatsApp", bg: "#e8f8ee", color: "#146c38", border: "#b7e4c7" }
                  : ch === "email"
                    ? { label: "Email", bg: "#eef4ff", color: "#1d4ed8", border: "#bfdbfe" }
                    : ch === "both"
                      ? { label: "WhatsApp + Email", bg: "#f3e8ff", color: "#6b21a8", border: "#d8b4fe" }
                      : null;
                const workLabel = row.triggerLabel || row._events.find(event => event.key === row.event)?.label || (row.event === "reminder.automated" ? "Automated message" : row.event);
                const rowStatus = status(row);
                return (
                  <tr key={`${row._app}-${row._id}`}>
                    {useMixed && <td style={{ whiteSpace: "nowrap" }}><span className="status status-draft">{row._app === "portal" ? "Portal" : "Website"}</span></td>}
                    <td style={{ whiteSpace: "nowrap" }}>{badge ? <span style={{ fontSize: "11px", fontWeight: 600, padding: "2px 8px", borderRadius: 999, background: badge.bg, color: badge.color, border: `1px solid ${badge.border}` }}>{badge.label}</span> : "—"}</td>
                    <td>
                      <strong style={{ color: "var(--pn-text)" }}>{ch === "whatsapp" ? workLabel : row.subject}</strong>
                      <div style={{ fontSize: "var(--fs-meta)", color: "var(--pn-muted)" }}>{workLabel}</div>
                      {row.status === "skipped" && row.failure && <p className={styles.muted}>{row.failure}</p>}
                    </td>
                    <td>{recipient}</td>
                    <td style={{ whiteSpace: "nowrap" }}><span className={`status ${rowStatus === "sent" ? "status-live" : "status-draft"}`}>{rowStatus}</span></td>
                    <td style={{ whiteSpace: "nowrap" }}>{row.status === "sent" ? (row.sentAt ? formatIndiaDateTime(row.sentAt) : "Time unavailable") : formatIndiaDateTime(row.updatedAt)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>}
    </div>
    {workspace ? (editing && <section className={styles.workspaceEditor} aria-labelledby="email-dialog-title">{editorContent}</section>) : (
      <AdminModal
        open={Boolean(editor || draft)}
        title={draft ? "Review & send" : (editor?._id ? "Edit template" : "New template")}
        size={draft ? "md" : "xl"}
        busy={busy}
        onClose={() => { if (!busy) { if (draft) setPendingChoice("close"); else void cancelTemplate(); } }}
      >
        <div className={styles.dialog} style={{ border: 0, padding: 0, width: "100%", maxHeight: "none", overflow: "visible" }}>
          {editorContent}
        </div>
      </AdminModal>
    )}
    {confirmDialog}
  </div>;
}
