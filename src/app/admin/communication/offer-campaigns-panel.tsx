"use client";
/* eslint @next/next/no-img-element: off -- previews use existing media library URLs. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { EmailPreview, emptyDoc } from "@/app/admin/email-control/email-editor";
import { useConfirmDialog } from "@/components/admin-confirm-dialog";
import { ImageChooser } from "@/components/image-chooser";
import { VisualTextEditor, type VisualTextEditorHandle } from "@/components/visual-text-editor";
import { useCommunicationRefresh } from "@/lib/communication-live";
import { formatIndiaDate } from "@/lib/date-time";
import type { MediaAsset } from "@/lib/repo/types";
import {
  broadcastApi,
  broadcastErrorText,
  type AudienceSummary,
  type AutoPublishSettings,
  type BroadcastCatalog,
  type BroadcastGroup,
  type BroadcastMedia,
  type BroadcastPreviewResult,
  type BroadcastRecipientResults,
  type BroadcastRun,
  type BroadcastTemplate,
  type OptInSettings,
  type OptOutSettings,
  type SubscribersResult,
  type TestSendResult,
} from "./broadcast-client";
import s from "./offer-campaigns.module.css";

export type OfferPreviewItem = {
  slug: string;
  title: string;
  status: string;
  mainPrice: number;
  offerPrice: number;
  badge?: string;
  endsAt?: string;
};

type SubView = "overview" | "subscribers" | "create" | "history";
type ChannelOption = "whatsapp" | "email" | "both";
type OfferPlaceholder = { token: string; label: string; description: string; example: string };

const OFFER_PLACEHOLDERS: OfferPlaceholder[] = [
  { token: "{{name}}", label: "Recipient name", description: "Inserts the lead or client's name.", example: "Rahul Sharma" },
  { token: "{{offer_title}}", label: "Offer title", description: "Inserts the selected offer's title.", example: "Festive Website Offer" },
  { token: "{{offer_price}}", label: "Offer price", description: "Inserts the selected offer's discounted price.", example: "₹9,999" },
  { token: "{{offer_url}}", label: "Offer link", description: "Inserts the public link to the selected offer.", example: "https://merasoftware.com/offers/festive-deal" },
];

function offerStarterText(offer?: OfferPreviewItem): string {
  if (!offer) {
    return "Hi {{name}},\n\nWe have a special update for you. Reply anytime if you would like details.";
  }
  return `Hi {{name}},\n\nOur offer *{{offer_title}}* is now live at *{{offer_price}}*.\n\nView details: {{offer_url}}`;
}

function resolveOfferTokens(raw: string, offer?: OfferPreviewItem): string {
  if (!offer) return raw;
  return raw
    .replaceAll("{{offer_title}}", offer.title)
    .replaceAll("{{offer_price}}", `₹${offer.offerPrice.toLocaleString("en-IN")}`)
    .replaceAll("{{offer_url}}", `https://merasoftware.com/offers/${offer.slug}`);
}

/** Converts VisualTextEditor markup into Broadcast backend Tiptap JSONContent (`broadcastContent.js`). */
function markupToBroadcastDoc(raw: string, offer?: OfferPreviewItem): JSONContent {
  const text = resolveOfferTokens(raw, offer).trim();
  if (!text) return emptyDoc;

  const blocks = text.split(/\n{2,}/);
  const content: JSONContent[] = [];

  const parseInline = (line: string): JSONContent[] => {
    const parts = line.split(/(\{\{\s*name\s*\}\}|\*[^*\n]+\*|_[^_\n]+_)/g).filter(Boolean);
    const nodes: JSONContent[] = [];
    for (const part of parts) {
      if (/^\{\{\s*name\s*\}\}$/.test(part)) {
        nodes.push({ type: "emailVariable", attrs: { key: "name" } });
      } else if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        nodes.push({ type: "text", text: part.slice(1, -1), marks: [{ type: "bold" }] });
      } else if (part.startsWith("_") && part.endsWith("_") && part.length > 2) {
        nodes.push({ type: "text", text: part.slice(1, -1), marks: [{ type: "italic" }] });
      } else {
        nodes.push({ type: "text", text: part });
      }
    }
    return nodes.length ? nodes : [{ type: "text", text: "" }];
  };

  for (const block of blocks) {
    const lines = block.split("\n");
    const isBullet = lines.every(l => /^[-•]\s+/.test(l.trim()));
    if (isBullet) {
      content.push({
        type: "bulletList",
        content: lines.map(l => ({
          type: "listItem",
          content: [{ type: "paragraph", content: parseInline(l.trim().replace(/^[-•]\s+/, "")) }],
        })),
      });
    } else {
      content.push({
        type: "paragraph",
        content: lines.flatMap((line, idx) => [...(idx ? [{ type: "hardBreak" }] : []), ...parseInline(line)]),
      });
    }
  }
  return { type: "doc", content: content.length ? content : emptyDoc.content };
}

/** Converts saved Broadcast Tiptap JSONContent back into VisualTextEditor markup. */
function broadcastDocToMarkup(node?: JSONContent | null): string {
  if (!node?.content?.length) return "";
  const visitInline = (items: JSONContent[] = []): string =>
    items
      .map(item => {
        if (item.type === "hardBreak") return "\n";
        if (item.type === "emailVariable") return `{{${item.attrs?.key || "name"}}}`;
        if (item.type === "text") {
          let t = item.text || "";
          for (const mark of item.marks || []) {
            if (mark.type === "bold" && t.trim()) t = `*${t}*`;
            if (mark.type === "italic" && t.trim()) t = `_${t}_`;
            if (mark.type === "link" && mark.attrs?.href && mark.attrs.href !== t) t += ` (${mark.attrs.href})`;
          }
          return t;
        }
        return "";
      })
      .join("");

  return node.content
    .map(block => {
      if (block.type === "bulletList") {
        return (block.content || [])
          .map(li => `- ${(li.content || []).map(p => visitInline(p.content)).join(" ")}`)
          .join("\n");
      }
      return visitInline(block.content);
    })
    .join("\n\n")
    .trim();
}

function runStateBadge(state: string) {
  if (state === "finished" || state === "sent") return `${s.badge} ${s.badgeOk}`;
  if (state === "failed" || state === "expired" || state === "cancelled") return `${s.badge} ${s.badgeBad}`;
  return `${s.badge} ${s.badgeWarn}`;
}

export function OfferCampaignsPanel({
  active,
  portalAdmin = false,
  offers,
}: {
  active: boolean;
  portalAdmin?: boolean;
  offers: OfferPreviewItem[];
}) {
  const [subView, setSubView] = useState<SubView>("overview");
  const [catalog, setCatalog] = useState<BroadcastCatalog | null>(null);
  const [templates, setTemplates] = useState<BroadcastTemplate[]>([]);
  const [runs, setRuns] = useState<BroadcastRun[]>([]);
  const [channel, setChannel] = useState<ChannelOption>("email");
  const channelChosen = useRef(false);

  // Target audience multi-select (Leads + Clients headings)
  const [groups, setGroups] = useState<string[]>([]);
  const defaultGroupSeeded = useRef(false);
  const [groupFilter, setGroupFilter] = useState<"all" | "leads" | "clients">("all");
  const [groupQuery, setGroupQuery] = useState("");

  // Offer & Template linking
  const [selectedOfferSlug, setSelectedOfferSlug] = useState("");
  const [templateId, setTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [isUniversalDefault, setIsUniversalDefault] = useState(false);

  // Auto-publish on offer publish settings
  const [autoPublish, setAutoPublish] = useState<AutoPublishSettings>({
    enabled: true,
    rule: "offer_or_universal",
    channel: "both",
  });
  const [autoPublishBusy, setAutoPublishBusy] = useState(false);

  // Opt-out & Unsubscribe footer settings
  const [optOut, setOptOut] = useState<OptOutSettings>({
    trigger: "STOP",
    whatsappText: "Reply {{trigger}} to unsubscribe from future offers.",
    emailText: "No longer want to receive offer updates?",
    confirmText: "You have been unsubscribed from future offer updates.",
  });
  const [optOutEditing, setOptOutEditing] = useState(false);
  const [optOutBusy, setOptOutBusy] = useState(false);

  // Opt-in & Subscribe invite settings
  const [optIn, setOptIn] = useState<OptInSettings>({
    trigger: "OFFERS",
    welcomeText: "You are now subscribed to MeraSoftware offer updates! Reply {{stopTrigger}} anytime to unsubscribe.",
    inviteText: "Want exclusive offers? Reply {{trigger}} or tap here to subscribe: {{url}}",
  });
  const [optInEditing, setOptInEditing] = useState(false);
  const [optInBusy, setOptInBusy] = useState(false);

  // Automated-Message-System style composer
  const [subject, setSubject] = useState("");
  const [messageText, setMessageText] = useState(() => offerStarterText(offers[0]));
  const [media, setMedia] = useState<BroadcastMedia | null>(null);
  const [mediaOpen, setMediaOpen] = useState(false);

  const editorRef = useRef<VisualTextEditorHandle | null>(null);
  const [hoveredVar, setHoveredVar] = useState<{ ph: OfferPlaceholder; left: number; top: number } | null>(null);

  // Preview, send, & feedback state
  const [preview, setPreview] = useState<BroadcastPreviewResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestBusy = useRef(false);
  const pendingSend = useRef<{ signature: string; key: string } | null>(null);

  // History & recipient logs state
  const [selectedRunId, setSelectedRunId] = useState<string>("");
  const [recipientResults, setRecipientResults] = useState<BroadcastRecipientResults | null>(null);
  const [recipientsLoading, setRecipientsLoading] = useState(false);
  const [recipientsError, setRecipientsError] = useState("");

  // Individual subscribers list state
  const [subGroup, setSubGroup] = useState("leads:OfferSubscription");
  const [subSearch, setSubSearch] = useState("");
  const [subPage, setSubPage] = useState(1);
  const [subResult, setSubResult] = useState<SubscribersResult | null>(null);
  const [subLoading, setSubLoading] = useState(false);

  // Test send state
  const [testPhone, setTestPhone] = useState("");
  const [testEmail, setTestEmail] = useState("");
  const [testBusy, setTestBusy] = useState(false);

  // Schedule state
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleAt, setScheduleAt] = useState("");

  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const selectedKey = groups.join(",");
  const liveActive = active && portalAdmin;

  const loadAudiences = useCallback(
    async (signal?: AbortSignal) => {
      const query = `audiences?channel=${channel}${selectedKey ? `&selected=${encodeURIComponent(selectedKey)}` : ""}`;
      const next = await broadcastApi<BroadcastCatalog>(query, "GET", undefined, signal);
      if (signal?.aborted) return;
      if (!channelChosen.current && next.defaultChannel && ["whatsapp", "email", "both"].includes(next.defaultChannel)) {
        channelChosen.current = true;
        setChannel(next.defaultChannel as ChannelOption);
      }
      if (!defaultGroupSeeded.current) {
        defaultGroupSeeded.current = true;
        const offerSub = next.groups.find(g => g.id === "leads:OfferSubscription" && !g.blocked);
        if (offerSub) setGroups([offerSub.id]);
      }
      setCatalog(next);
    },
    [channel, selectedKey]
  );

  const loadSubscribers = useCallback(
    async (group = subGroup, q = subSearch, page = subPage) => {
      setSubLoading(true);
      try {
        const params = new URLSearchParams({ group, channel, page: String(page) });
        if (q.trim()) params.set("q", q.trim());
        const res = await broadcastApi<SubscribersResult>(`subscribers?${params.toString()}`);
        setSubResult(res);
      } catch (err) {
        setError(broadcastErrorText(err));
      } finally {
        setSubLoading(false);
      }
    },
    [channel, subGroup, subPage, subSearch]
  );

  useEffect(() => {
    if (liveActive && subView === "subscribers") {
      void loadSubscribers(subGroup, subSearch, subPage);
    }
  }, [liveActive, subView, channel]);

  async function sendTestCampaign() {
    if (testBusy || !hasContent || captionTooLong) return;
    setError("");
    setNotice("");
    setTestBusy(true);
    try {
      const res = await broadcastApi<TestSendResult>("test-send", "POST", {
        ...buildComposition(),
        channel,
        testPhone: testPhone.trim(),
        testEmail: testEmail.trim(),
      });
      const parts: string[] = [];
      if (res.whatsappQueued > 0 && res.testPhone) parts.push(`WhatsApp queued for ${res.testPhone}`);
      if (res.emailSent && res.testEmail) parts.push(`Email sent to ${res.testEmail}`);
      setNotice(parts.length ? `Test send: ${parts.join(" · ")}.` : "Test send completed.");
    } catch (err) {
      setError(broadcastErrorText(err));
    } finally {
      setTestBusy(false);
    }
  }

  const loadSaved = useCallback(async (signal?: AbortSignal) => {
    const [nextTemplates, nextRuns, nextAutoPublish, nextOptOut, nextOptIn] = await Promise.all([
      broadcastApi<BroadcastTemplate[]>("templates?purpose=offer_campaign", "GET", undefined, signal),
      broadcastApi<BroadcastRun[]>("history", "GET", undefined, signal),
      broadcastApi<AutoPublishSettings>("auto-publish-settings", "GET", undefined, signal),
      broadcastApi<OptOutSettings>("opt-out-settings", "GET", undefined, signal),
      broadcastApi<OptInSettings>("opt-in-settings", "GET", undefined, signal),
    ]);
    if (signal?.aborted) return;
    // Filter out legacy/old Broadcast templates: only Offer Campaign templates belong here.
    setTemplates(nextTemplates.filter(t => t.purpose === "offer_campaign"));
    setRuns(nextRuns);
    setAutoPublish(nextAutoPublish);
    setOptOut(nextOptOut);
    setOptIn(nextOptIn);
    setSelectedRunId(current => current || nextRuns[0]?.id || "");
  }, []);

  useCommunicationRefresh(
    signal =>
      loadAudiences(signal).catch(err => {
        if (!signal.aborted) setError(broadcastErrorText(err));
      }),
    liveActive,
    0,
    `${channel}:${selectedKey}`,
    "communication,leads,clients,users"
  );

  useCommunicationRefresh(
    signal =>
      loadSaved(signal).catch(err => {
        if (!signal.aborted) setError(broadcastErrorText(err));
      }),
    liveActive,
    0,
    "",
    "communication"
  );

  const loadRecipients = useCallback(async (runId: string, page = 1) => {
    if (!runId) return;
    setRecipientsLoading(true);
    setRecipientsError("");
    try {
      const data = await broadcastApi<BroadcastRecipientResults>(`history/${runId}/recipients?page=${page}`);
      setRecipientResults(data);
    } catch (err) {
      setRecipientsError(broadcastErrorText(err));
    } finally {
      setRecipientsLoading(false);
    }
  }, []);

  useCommunicationRefresh(
    async () => {
      if (subView === "history" && selectedRunId) {
        await loadRecipients(selectedRunId, recipientResults?.page || 1);
      }
    },
    liveActive && subView === "history" && Boolean(selectedRunId)
  );

  const selectedOffer = useMemo(
    () => offers.find(o => o.slug === selectedOfferSlug) ?? null,
    [offers, selectedOfferSlug]
  );

  // Priority-sorted templates for selected offer + remaining offer templates below divider
  const { priorityTemplates, otherTemplates } = useMemo(() => {
    const byLatest = (a: BroadcastTemplate, b: BroadcastTemplate) =>
      Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || "");
    if (!selectedOfferSlug) {
      return { priorityTemplates: [] as BroadcastTemplate[], otherTemplates: [...templates].sort(byLatest) };
    }
    const matching = templates.filter(t => t.offerSlug === selectedOfferSlug).sort(byLatest);
    const rest = templates.filter(t => t.offerSlug !== selectedOfferSlug).sort(byLatest);
    return { priorityTemplates: matching, otherTemplates: rest };
  }, [templates, selectedOfferSlug]);

  const leadGroups = useMemo(
    () => (catalog?.groups ?? []).filter(g => g.kind === "leads"),
    [catalog]
  );
  const clientGroups = useMemo(
    () => (catalog?.groups ?? []).filter(g => g.kind === "clients"),
    [catalog]
  );

  const selectedGroupRows = useMemo(
    () => groups.map(id => catalog?.groups.find(row => row.id === id)).filter((row): row is BroadcastGroup => Boolean(row)),
    [groups, catalog]
  );
  const summary: AudienceSummary | null =
    groups.length === 1 ? selectedGroupRows[0] || catalog?.selected || null : catalog?.selected || null;
  const hasBlockedGroup = selectedGroupRows.some(row => row.blocked);

  const offerSubGroup = useMemo(
    () => catalog?.groups.find(g => g.id === "leads:OfferSubscription") ?? null,
    [catalog]
  );

  const filteredGroups = useMemo(() => {
    const q = groupQuery.trim().toLowerCase();
    return (catalog?.groups ?? []).filter(g => {
      if (groupFilter !== "all" && g.kind !== groupFilter) return false;
      if (q && !g.label.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catalog, groupFilter, groupQuery]);

  const totalSentCount = useMemo(() => runs.reduce((sum, run) => sum + (run.counts?.sent || 0), 0), [runs]);
  const totalFailedCount = useMemo(() => runs.reduce((sum, run) => sum + (run.counts?.failed || 0), 0), [runs]);

  const resolvedTextLength = resolveOfferTokens(messageText, selectedOffer ?? undefined).replaceAll("{{name}}", "Recipient Name").trim().length;
  const captionTooLong = Boolean(media) && resolvedTextLength > 1024;
  const usesOfferTokenWithoutOffer =
    !selectedOffer && /\{\{\s*offer_(?:title|price|url)\s*\}\}/.test(messageText);
  const hasContent = Boolean(messageText.trim()) || Boolean(media);
  const canSend =
    !busy &&
    !captionTooLong &&
    Boolean(catalog?.jobsEnabled) &&
    catalog?.channel === channel &&
    groups.length > 0 &&
    Boolean(summary?.count) &&
    !hasBlockedGroup &&
    (channel === "whatsapp" || Boolean(subject.trim())) &&
    hasContent;

  function buildComposition() {
    const contentDoc = markupToBroadcastDoc(messageText, selectedOffer ?? undefined);
    // When media is attached, all message text goes into the media's caption (1 combined WhatsApp/Email message).
    return {
      version: 2 as const,
      doc: media ? emptyDoc : contentDoc,
      media,
      caption: media && messageText.trim() ? contentDoc : emptyDoc,
      position: "after" as const,
      subject,
    };
  }

  async function runAction(work: () => Promise<void>) {
    if (requestBusy.current) return;
    requestBusy.current = true;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await work();
    } catch (err) {
      setError(broadcastErrorText(err));
    } finally {
      requestBusy.current = false;
      setBusy(false);
    }
  }

  function loadTemplateIntoEditor(saved: BroadcastTemplate | undefined) {
    if (!saved) {
      setTemplateId("");
      setTemplateName("");
      setIsUniversalDefault(false);
      return;
    }
    setTemplateId(saved._id);
    setTemplateName(saved.name);
    setIsUniversalDefault(Boolean(saved.isUniversalDefault));
    setSubject(saved.subject || "");
    setMessageText(
      (saved.media ? broadcastDocToMarkup(saved.caption) : "") || broadcastDocToMarkup(saved.doc)
    );
    setMedia(saved.media || null);
    setPreview(null);
    setError("");
    setNotice("");
  }

  function handleSelectOffer(slug: string) {
    setSelectedOfferSlug(slug);
    setPreview(null);
    if (!slug) return;
    const offer = offers.find(item => item.slug === slug);
    const matching = templates
      .filter(t => t.offerSlug === slug)
      .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""));
    if (matching.length > 0) {
      // Auto-select latest linked template for this offer
      loadTemplateIntoEditor(matching[0]);
    } else if (offer) {
      setTemplateId("");
      setTemplateName("");
      setSubject(`Special Offer: ${offer.title}`);
      setMessageText(offerStarterText(offer));
    }
  }

  function addGroup(id: string) {
    if (!id || groups.includes(id)) return;
    const found = catalog?.groups.find(row => row.id === id);
    if (found?.blocked) return;
    setGroups(prev => [...prev, id]);
  }

  function removeGroup(id: string) {
    setGroups(prev => prev.filter(item => item !== id));
  }

  function showVarTip(el: HTMLElement, ph: OfferPlaceholder) {
    const rect = el.getBoundingClientRect();
    setHoveredVar({
      ph,
      left: Math.min(rect.left, Math.max(12, window.innerWidth - 296)),
      top: Math.max(12, rect.top - 92),
    });
  }

  function insertPlaceholder(token: string) {
    if (editorRef.current) {
      editorRef.current.insertText(token);
      editorRef.current.focus();
    } else {
      setMessageText(prev => `${prev}${prev.endsWith(" ") || !prev ? "" : " "}${token}`);
    }
    setPreview(null);
  }

  async function saveTemplate() {
    const comp = buildComposition();
    const saved = await broadcastApi<{ _id: string; name: string }>(
      templateId ? `templates/${templateId}` : "templates",
      templateId ? "PUT" : "POST",
      {
        ...comp,
        purpose: "offer_campaign",
        offerSlug: selectedOfferSlug || "",
        isUniversalDefault,
        ...(templateName.trim() ? { name: templateName.trim() } : {}),
      }
    );
    setTemplateId(saved._id);
    setTemplateName(saved.name);
    setNotice("Offer template saved.");
    await loadSaved();
  }

  async function saveAutoPublish(next: AutoPublishSettings) {
    setAutoPublishBusy(true);
    setError("");
    try {
      const updated = await broadcastApi<AutoPublishSettings>("auto-publish-settings", "PUT", next);
      setAutoPublish(updated);
      setNotice("Auto-publish settings saved.");
    } catch (err) {
      setError(broadcastErrorText(err));
    } finally {
      setAutoPublishBusy(false);
    }
  }

  async function saveOptOut() {
    setOptOutBusy(true);
    setError("");
    try {
      const updated = await broadcastApi<OptOutSettings>("opt-out-settings", "PUT", optOut);
      setOptOut(updated);
      setOptOutEditing(false);
      setNotice("Opt-out footer settings saved.");
    } catch (err) {
      setError(broadcastErrorText(err));
    } finally {
      setOptOutBusy(false);
    }
  }

  async function saveOptIn() {
    setOptInBusy(true);
    setError("");
    try {
      const updated = await broadcastApi<OptInSettings>("opt-in-settings", "PUT", optIn);
      setOptIn(updated);
      setOptInEditing(false);
      setNotice("Subscribe invite settings saved.");
    } catch (err) {
      setError(broadcastErrorText(err));
    } finally {
      setOptInBusy(false);
    }
  }

  async function deleteTemplate(row: BroadcastTemplate) {
    const ok = await confirm({
      title: "Delete offer template?",
      message: <>Delete <strong>&ldquo;{row.name}&rdquo;</strong>? Sent history will remain.</>,
      confirmLabel: "Delete permanently",
    });
    if (!ok) return;
    await runAction(async () => {
      await broadcastApi(`templates/${row._id}?purpose=offer_campaign`, "DELETE");
      if (templateId === row._id) loadTemplateIntoEditor(undefined);
      await loadSaved();
      setNotice("Offer template deleted.");
    });
  }

  async function previewMessage() {
    const result = await broadcastApi<BroadcastPreviewResult>("preview", "POST", buildComposition());
    setPreview(result);
  }

  async function sendCampaign() {
    const audience = groups.join(",");
    const comp = buildComposition();
    let scheduledAtIso: string | undefined;
    if (scheduleEnabled) {
      if (!scheduleAt) throw new Error("Choose a date and time to schedule.");
      const parsed = new Date(scheduleAt);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
        throw new Error("Choose a future date and time to schedule.");
      }
      scheduledAtIso = parsed.toISOString();
    }
    const values = {
      audience,
      channel,
      ...comp,
      templatePurpose: "offer_campaign",
      offerSlug: selectedOfferSlug || "",
      origin: templateId ? ("template" as const) : ("new" as const),
      ...(templateId ? { templateId } : {}),
      ...(scheduledAtIso ? { scheduledAt: scheduledAtIso } : {}),
    };
    const signature = JSON.stringify(values);
    if (pendingSend.current?.signature !== signature) {
      pendingSend.current = { signature, key: crypto.randomUUID() };
    }
    const created = await broadcastApi<{ id: string }>("send", "POST", {
      ...values,
      requestKey: pendingSend.current.key,
    });
    pendingSend.current = null;
    setNotice(scheduledAtIso ? `Campaign scheduled for ${formatIndiaDate(scheduledAtIso)}.` : "Campaign accepted and queued through delivery.");
    setPreview(null);
    setScheduleEnabled(false);
    setScheduleAt("");
    await loadSaved();
    if (created?.id) {
      setSelectedRunId(created.id);
      void loadRecipients(created.id, 1);
    }
    setSubView("history");
  }

  const audienceLabel = (raw: string) =>
    raw
      .split(",")
      .map(id => catalog?.groups.find(row => row.id === id.trim())?.label || id.trim())
      .join(", ");

  const selectedRun = runs.find(r => r.id === selectedRunId) || runs[0] || null;
  const samplePreviewText = resolveOfferTokens(messageText, selectedOffer ?? undefined).replaceAll("{{name}}", "Rahul Sharma");

  if (!portalAdmin) {
    return (
      <div className={s.card}>
        <h3 className={s.cardTitle}>Portal admin only</h3>
        <p className={s.muted}>
          Offer Campaigns requires Portal Admin access.
        </p>
      </div>
    );
  }

  return (
    <div className={s.wrap}>
      <div className={s.notice}>
        <div>
          <strong>Campaigns</strong> — Create and send offer messages to your subscribers, leads, and clients.
        </div>
      </div>

      {catalog && !catalog.jobsEnabled && (
        <div className={s.warn}>
          Campaign sending is turned off on the server (`CAMPAIGN_SYSTEM` is not enabled). Previews work; Send is disabled.
        </div>
      )}
      {channel !== "email" && catalog?.stopped && (
        <div className={s.warn}>
          WhatsApp: {catalog.stopped.replaceAll("-", " ")}. WhatsApp messages wait in queue until sending is available.
        </div>
      )}
      {error && <div className={s.error} role="alert">{error}</div>}
      {notice && <div className={s.toast} role="status">{notice}</div>}

      <div className={s.subTabs} role="tablist" aria-label="Offer campaign sections">
        {([
          ["overview", "1. Overview"],
          ["subscribers", `2. Audience Groups (${catalog?.groups.length ?? "…"})`],
          ["create", "3. Create Campaign"],
          ["history", `4. History & Logs (${runs.length})`],
        ] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={subView === id}
            className={`${s.subTab} ${subView === id ? s.subTabActive : ""}`}
            onClick={() => {
              setSubView(id);
              if (id === "history" && selectedRunId && !recipientResults) {
                void loadRecipients(selectedRunId, 1);
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {subView === "overview" && (
        <>
          <div className={s.kpiGrid}>
            <div className={s.kpiCard}>
              <span className={s.kpiLabel}>Offer Subscribers</span>
              <strong className={s.kpiValue}>{offerSubGroup ? offerSubGroup.count : "—"}</strong>
              <span className={s.kpiHint}>
                {offerSubGroup
                  ? `${offerSubGroup.whatsappCount || 0} WhatsApp · ${offerSubGroup.emailCount || 0} Email`
                  : "Loading…"}
              </span>
            </div>
            <div className={s.kpiCard}>
              <span className={s.kpiLabel}>Live DB Offers</span>
              <strong className={s.kpiValue}>{offers.length}</strong>
              <span className={s.kpiHint}>Available for Offer Templates</span>
            </div>
            <div className={s.kpiCard}>
              <span className={s.kpiLabel}>Offer Templates</span>
              <strong className={s.kpiValue}>{templates.length}</strong>
              <span className={s.kpiHint}>Isolated to Offer Campaigns</span>
            </div>
            <div className={s.kpiCard}>
              <span className={s.kpiLabel}>Broadcast Runs</span>
              <strong className={s.kpiValue}>{runs.length}</strong>
              <span className={s.kpiHint}>{totalSentCount} sent · {totalFailedCount} failed</span>
            </div>
          </div>

          <div className={s.card}>
            <div className={s.cardHead}>
              <h3 className={s.cardTitle}>Quick Actions</h3>
              <span className={s.muted}>WhatsApp STOP &amp; Email Unsubscribe active</span>
            </div>
            <div className={s.btnRow}>
              <button type="button" className={s.btnPrimary} onClick={() => setSubView("create")}>
                + Create Offer Campaign
              </button>
              <button type="button" className={s.btnSecondary} onClick={() => setSubView("subscribers")}>
                View Audience Groups →
              </button>
              <button
                type="button"
                className={s.btnSecondary}
                onClick={() => {
                  setSubView("history");
                  if (selectedRunId) void loadRecipients(selectedRunId, 1);
                }}
              >
                View History &amp; Logs →
              </button>
            </div>
          </div>

          <div className={s.card} style={{ marginTop: 14 }}>
            <div className={s.cardHead}>
              <div>
                <h3 className={s.cardTitle}>Auto-Send on Offer Publish</h3>
                <p className={s.muted}>
                  Automatically notify Offer Subscribers when a new offer is published.
                </p>
              </div>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={autoPublish.enabled}
                  disabled={autoPublishBusy}
                  onChange={e => void saveAutoPublish({ ...autoPublish, enabled: e.target.checked })}
                />
                {autoPublish.enabled ? "Enabled" : "Disabled"}
              </label>
            </div>
            <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
              <label className={s.field} style={{ flex: "1 1 260px", margin: 0 }}>
                <span className={s.fieldLabel}>Template Rule</span>
                <select
                  className={s.select}
                  value={autoPublish.rule}
                  disabled={autoPublishBusy || !autoPublish.enabled}
                  onChange={e => void saveAutoPublish({ ...autoPublish, rule: e.target.value as AutoPublishSettings["rule"] })}
                >
                  <option value="offer_or_universal">Offer&apos;s recent template (fallback: Universal Default)</option>
                  <option value="force_universal">Force Universal Default for all offers</option>
                </select>
              </label>
              <label className={s.field} style={{ flex: "0 1 220px", margin: 0 }}>
                <span className={s.fieldLabel}>Delivery Channel</span>
                <select
                  className={s.select}
                  value={autoPublish.channel}
                  disabled={autoPublishBusy || !autoPublish.enabled}
                  onChange={e => void saveAutoPublish({ ...autoPublish, channel: e.target.value as AutoPublishSettings["channel"] })}
                >
                  <option value="both">Both (Email + WhatsApp)</option>
                  <option value="whatsapp">WhatsApp only</option>
                  <option value="email">Email only</option>
                </select>
              </label>
            </div>
          </div>
          <div className={s.card} style={{ marginTop: 14 }}>
            <div className={s.cardHead}>
              <div>
                <h3 className={s.cardTitle}>Opt-Out &amp; Unsubscribe Footer</h3>
                <p className={s.muted}>
                  Automatically appended to every Offer Campaign (WhatsApp &amp; Email). Trigger: <strong>{optOut.trigger}</strong>
                </p>
              </div>
              <button
                type="button"
                className={s.btnSecondary}
                onClick={() => setOptOutEditing(v => !v)}
              >
                {optOutEditing ? "Close" : "Edit Opt-Out Footer"}
              </button>
            </div>
            {!optOutEditing ? (
              <p className={s.muted} style={{ margin: 0 }}>
                WhatsApp footer: &ldquo;{optOut.whatsappText.split("{{trigger}}").join(optOut.trigger)}&rdquo;
              </p>
            ) : (
              <div style={{ display: "grid", gap: 12, marginTop: 8 }}>
                <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
                  <label className={s.field} style={{ flex: "0 1 200px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Stop Trigger</span>
                    <input
                      className={s.input}
                      value={optOut.trigger}
                      disabled={optOutBusy}
                      maxLength={40}
                      placeholder="STOP"
                      onChange={e => setOptOut(prev => ({ ...prev, trigger: e.target.value }))}
                    />
                  </label>
                  <label className={s.field} style={{ flex: "1 1 300px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Footer (use {"{{trigger}}"})</span>
                    <input
                      className={s.input}
                      value={optOut.whatsappText}
                      disabled={optOutBusy}
                      maxLength={300}
                      onChange={e => setOptOut(prev => ({ ...prev, whatsappText: e.target.value }))}
                    />
                  </label>
                </div>
                <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
                  <label className={s.field} style={{ flex: "1 1 260px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Confirmation Reply</span>
                    <input
                      className={s.input}
                      value={optOut.confirmText}
                      disabled={optOutBusy}
                      maxLength={300}
                      onChange={e => setOptOut(prev => ({ ...prev, confirmText: e.target.value }))}
                    />
                  </label>
                  <label className={s.field} style={{ flex: "1 1 260px", margin: 0 }}>
                    <span className={s.fieldLabel}>Email Footer Text (before Unsubscribe link)</span>
                    <input
                      className={s.input}
                      value={optOut.emailText}
                      disabled={optOutBusy}
                      maxLength={300}
                      onChange={e => setOptOut(prev => ({ ...prev, emailText: e.target.value }))}
                    />
                  </label>
                </div>
                <div className={s.btnRow}>
                  <button
                    type="button"
                    className={s.btnPrimary}
                    disabled={optOutBusy}
                    onClick={() => void saveOptOut()}
                  >
                    {optOutBusy ? "Saving…" : "Save Opt-Out Footer"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className={s.card} style={{ marginTop: 14 }}>
            <div className={s.cardHead}>
              <div>
                <h3 className={s.cardTitle}>Opt-In &amp; Subscribe Invite</h3>
                <p className={s.muted}>
                  WhatsApp keyword reply + 1-tap link invite. Trigger: <strong>{optIn.trigger}</strong>
                </p>
              </div>
              <button
                type="button"
                className={s.btnSecondary}
                onClick={() => setOptInEditing(v => !v)}
              >
                {optInEditing ? "Close" : "Edit Subscribe Invite"}
              </button>
            </div>
            {!optInEditing ? (
              <p className={s.muted} style={{ margin: 0 }}>
                Invite: &ldquo;{optIn.inviteText.split("{{trigger}}").join(optIn.trigger)}&rdquo;
              </p>
            ) : (
              <div style={{ display: "grid", gap: 12, marginTop: 8 }}>
                <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
                  <label className={s.field} style={{ flex: "0 1 200px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Subscribe Trigger</span>
                    <input
                      className={s.input}
                      value={optIn.trigger}
                      disabled={optInBusy}
                      maxLength={40}
                      placeholder="OFFERS"
                      onChange={e => setOptIn(prev => ({ ...prev, trigger: e.target.value }))}
                    />
                  </label>
                  <label className={s.field} style={{ flex: "1 1 300px", margin: 0 }}>
                    <span className={s.fieldLabel}>Invite Text (use {"{{trigger}}"} &amp; {"{{url}}"})</span>
                    <input
                      className={s.input}
                      value={optIn.inviteText}
                      disabled={optInBusy}
                      maxLength={400}
                      onChange={e => setOptIn(prev => ({ ...prev, inviteText: e.target.value }))}
                    />
                  </label>
                </div>
                <label className={s.field} style={{ margin: 0 }}>
                  <span className={s.fieldLabel}>WhatsApp Welcome Reply (use {"{{stopTrigger}}"})</span>
                  <input
                    className={s.input}
                    value={optIn.welcomeText}
                    disabled={optInBusy}
                    maxLength={400}
                    onChange={e => setOptIn(prev => ({ ...prev, welcomeText: e.target.value }))}
                  />
                </label>
                <div className={s.btnRow}>
                  <button
                    type="button"
                    className={s.btnPrimary}
                    disabled={optInBusy}
                    onClick={() => void saveOptIn()}
                  >
                    {optInBusy ? "Saving…" : "Save Subscribe Invite"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {subView === "subscribers" && (
        <>
        <div className={s.card}>
          <div className={s.cardHead}>
            <div>
              <h3 className={s.cardTitle}>Target Audience Groups ({channel})</h3>
              <p className={s.muted}>Live eligible &amp; blocked counts across Leads and Clients.</p>
            </div>
            <div className={s.controls}>
              <input
                type="search"
                className={s.input}
                placeholder="Search group…"
                value={groupQuery}
                onChange={e => setGroupQuery(e.target.value)}
              />
              <select
                className={s.select}
                value={groupFilter}
                onChange={e => setGroupFilter(e.target.value as "all" | "leads" | "clients")}
              >
                <option value="all">All Kinds</option>
                <option value="leads">Leads</option>
                <option value="clients">Clients</option>
              </select>
            </div>
          </div>

          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Type</th>
                  <th>Total</th>
                  <th>Eligible ({channel})</th>
                  <th>WhatsApp / Email</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {!catalog ? (
                  <tr><td colSpan={6} className={s.muted}>Loading audience groups…</td></tr>
                ) : filteredGroups.length === 0 ? (
                  <tr><td colSpan={6} className={s.muted}>No matching groups.</td></tr>
                ) : (
                  filteredGroups.map(g => (
                    <tr key={g.id}>
                      <td><strong>{g.label}</strong></td>
                      <td>{g.kind === "clients" ? "Clients" : "Leads"}</td>
                      <td>{g.total}</td>
                      <td><strong>{g.count}</strong></td>
                      <td>{g.whatsappCount || 0} WA / {g.emailCount || 0} Email</td>
                      <td>
                        <span className={`${s.badge} ${g.blocked ? s.badgeBad : s.badgeOk}`}>
                          {g.blocked ? "Blocked" : "Eligible"}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className={s.card} style={{ marginTop: 16 }}>
          <div className={s.cardHead}>
            <div>
              <h3 className={s.cardTitle}>Individual Subscribers ({subResult?.total ?? "…"})</h3>
              <p className={s.muted}>View individual people in any audience group.</p>
            </div>
            <div className={s.controls}>
              <select
                className={s.select}
                value={subGroup}
                onChange={e => {
                  const nextGroup = e.target.value;
                  setSubGroup(nextGroup);
                  setSubPage(1);
                  void loadSubscribers(nextGroup, subSearch, 1);
                }}
              >
                {(catalog?.groups || [{ id: "leads:OfferSubscription", label: "Offer Subscription" }]).map(g => (
                  <option key={g.id} value={g.id}>{g.label}</option>
                ))}
              </select>
              <input
                type="search"
                className={s.input}
                placeholder="Search name, phone, email…"
                value={subSearch}
                onChange={e => {
                  const val = e.target.value;
                  setSubSearch(val);
                  setSubPage(1);
                  void loadSubscribers(subGroup, val, 1);
                }}
              />
              <button
                type="button"
                className={s.btnSecondary}
                disabled={subLoading}
                onClick={() => void loadSubscribers(subGroup, subSearch, subPage)}
              >
                {subLoading ? "Loading…" : "Refresh"}
              </button>
            </div>
          </div>

          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Type</th>
                  <th>Phone</th>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Eligibility</th>
                </tr>
              </thead>
              <tbody>
                {!subResult && subLoading ? (
                  <tr><td colSpan={6} className={s.muted}>Loading subscribers…</td></tr>
                ) : !subResult || subResult.items.length === 0 ? (
                  <tr><td colSpan={6} className={s.muted}>No matching subscribers found.</td></tr>
                ) : (
                  subResult.items.map(item => (
                    <tr key={item.leadId}>
                      <td>
                        <strong>{item.name || "Unnamed"}</strong>
                        {!item.nameConfirmed && item.name ? <span className={s.muted}> (WhatsApp)</span> : null}
                        {item.offerSubscribedAt ? (
                          <div className={s.muted} style={{ fontSize: 12 }}>
                            Subscribed {formatIndiaDate(item.offerSubscribedAt)}
                          </div>
                        ) : null}
                      </td>
                      <td>{item.kind}</td>
                      <td>{item.phone || "—"}</td>
                      <td>{item.email || "—"}</td>
                      <td>{item.status}</td>
                      <td>
                        <span className={`${s.badge} ${item.eligible ? s.badgeOk : s.badgeBad}`}>
                          {item.eligibility}
                        </span>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {subResult && subResult.totalPages > 1 && (
            <div className={s.btnRow} style={{ marginTop: 12, justifyContent: "space-between", alignItems: "center" }}>
              <span className={s.muted}>Page {subResult.page} of {subResult.totalPages}</span>
              <div className={s.btnRow}>
                <button
                  type="button"
                  className={s.btnSecondary}
                  disabled={subLoading || subResult.page <= 1}
                  onClick={() => {
                    const p = subResult.page - 1;
                    setSubPage(p);
                    void loadSubscribers(subGroup, subSearch, p);
                  }}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className={s.btnSecondary}
                  disabled={subLoading || subResult.page >= subResult.totalPages}
                  onClick={() => {
                    const p = subResult.page + 1;
                    setSubPage(p);
                    void loadSubscribers(subGroup, subSearch, p);
                  }}
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
          <div className={s.card} style={{ marginTop: 14 }}>
            <div className={s.cardHead}>
              <div>
                <h3 className={s.cardTitle}>Opt-Out &amp; Unsubscribe Footer</h3>
                <p className={s.muted}>
                  Automatically appended to every Offer Campaign (WhatsApp &amp; Email). Trigger: <strong>{optOut.trigger}</strong>
                </p>
              </div>
              <button
                type="button"
                className={s.btnSecondary}
                onClick={() => setOptOutEditing(v => !v)}
              >
                {optOutEditing ? "Close" : "Edit Opt-Out Footer"}
              </button>
            </div>
            {!optOutEditing ? (
              <p className={s.muted} style={{ margin: 0 }}>
                WhatsApp footer: &ldquo;{optOut.whatsappText.split("{{trigger}}").join(optOut.trigger)}&rdquo;
              </p>
            ) : (
              <div style={{ display: "grid", gap: 12, marginTop: 8 }}>
                <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
                  <label className={s.field} style={{ flex: "0 1 200px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Stop Trigger</span>
                    <input
                      className={s.input}
                      value={optOut.trigger}
                      disabled={optOutBusy}
                      maxLength={40}
                      placeholder="STOP"
                      onChange={e => setOptOut(prev => ({ ...prev, trigger: e.target.value }))}
                    />
                  </label>
                  <label className={s.field} style={{ flex: "1 1 300px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Footer (use {"{{trigger}}"})</span>
                    <input
                      className={s.input}
                      value={optOut.whatsappText}
                      disabled={optOutBusy}
                      maxLength={300}
                      onChange={e => setOptOut(prev => ({ ...prev, whatsappText: e.target.value }))}
                    />
                  </label>
                </div>
                <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
                  <label className={s.field} style={{ flex: "1 1 260px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Confirmation Reply</span>
                    <input
                      className={s.input}
                      value={optOut.confirmText}
                      disabled={optOutBusy}
                      maxLength={300}
                      onChange={e => setOptOut(prev => ({ ...prev, confirmText: e.target.value }))}
                    />
                  </label>
                  <label className={s.field} style={{ flex: "1 1 260px", margin: 0 }}>
                    <span className={s.fieldLabel}>Email Footer Text (before Unsubscribe link)</span>
                    <input
                      className={s.input}
                      value={optOut.emailText}
                      disabled={optOutBusy}
                      maxLength={300}
                      onChange={e => setOptOut(prev => ({ ...prev, emailText: e.target.value }))}
                    />
                  </label>
                </div>
                <div className={s.btnRow}>
                  <button
                    type="button"
                    className={s.btnPrimary}
                    disabled={optOutBusy}
                    onClick={() => void saveOptOut()}
                  >
                    {optOutBusy ? "Saving…" : "Save Opt-Out Footer"}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className={s.card} style={{ marginTop: 14 }}>
            <div className={s.cardHead}>
              <div>
                <h3 className={s.cardTitle}>Opt-In &amp; Subscribe Invite</h3>
                <p className={s.muted}>
                  WhatsApp keyword reply + 1-tap link invite. Trigger: <strong>{optIn.trigger}</strong>
                </p>
              </div>
              <button
                type="button"
                className={s.btnSecondary}
                onClick={() => setOptInEditing(v => !v)}
              >
                {optInEditing ? "Close" : "Edit Subscribe Invite"}
              </button>
            </div>
            {!optInEditing ? (
              <p className={s.muted} style={{ margin: 0 }}>
                Invite: &ldquo;{optIn.inviteText.split("{{trigger}}").join(optIn.trigger)}&rdquo;
              </p>
            ) : (
              <div style={{ display: "grid", gap: 12, marginTop: 8 }}>
                <div className={s.controls} style={{ gap: 12, flexWrap: "wrap" }}>
                  <label className={s.field} style={{ flex: "0 1 200px", margin: 0 }}>
                    <span className={s.fieldLabel}>WhatsApp Subscribe Trigger</span>
                    <input
                      className={s.input}
                      value={optIn.trigger}
                      disabled={optInBusy}
                      maxLength={40}
                      placeholder="OFFERS"
                      onChange={e => setOptIn(prev => ({ ...prev, trigger: e.target.value }))}
                    />
                  </label>
                  <label className={s.field} style={{ flex: "1 1 300px", margin: 0 }}>
                    <span className={s.fieldLabel}>Invite Text (use {"{{trigger}}"} &amp; {"{{url}}"})</span>
                    <input
                      className={s.input}
                      value={optIn.inviteText}
                      disabled={optInBusy}
                      maxLength={400}
                      onChange={e => setOptIn(prev => ({ ...prev, inviteText: e.target.value }))}
                    />
                  </label>
                </div>
                <label className={s.field} style={{ margin: 0 }}>
                  <span className={s.fieldLabel}>WhatsApp Welcome Reply (use {"{{stopTrigger}}"})</span>
                  <input
                    className={s.input}
                    value={optIn.welcomeText}
                    disabled={optInBusy}
                    maxLength={400}
                    onChange={e => setOptIn(prev => ({ ...prev, welcomeText: e.target.value }))}
                  />
                </label>
                <div className={s.btnRow}>
                  <button
                    type="button"
                    className={s.btnPrimary}
                    disabled={optInBusy}
                    onClick={() => void saveOptIn()}
                  >
                    {optInBusy ? "Saving…" : "Save Subscribe Invite"}
                  </button>
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {subView === "create" && (
        <div className={s.builderGrid}>
          <div className={s.card}>
            <h3 className={s.cardTitle}>Compose Offer Campaign</h3>

            <label className={s.field}>
              <span className={s.fieldLabel}>1. Select Offer (optional — prioritizes linked templates)</span>
              <select className={s.select} value={selectedOfferSlug} disabled={busy} onChange={e => handleSelectOffer(e.target.value)}>
                <option value="">No specific offer (show all offer templates)</option>
                {offers.map(offer => (
                  <option key={offer.slug} value={offer.slug}>
                    {offer.title} — ₹{offer.offerPrice.toLocaleString("en-IN")} ({offer.status})
                  </option>
                ))}
              </select>
            </label>

            <div className={s.field}>
              <span className={s.fieldLabel}>2. Offer Templates</span>
              <div className={s.controls}>
                <select
                  className={s.select}
                  value={templateId}
                  disabled={busy || !catalog}
                  onChange={e => {
                    const id = e.target.value;
                    if (!id) loadTemplateIntoEditor(undefined);
                    else loadTemplateIntoEditor(templates.find(t => t._id === id));
                  }}
                >
                  <option value="">New message (not saved as template)</option>
                  {selectedOfferSlug ? (
                    <>
                      <optgroup label="For this offer">
                        {priorityTemplates.length === 0 ? (
                          <option value="" disabled>No templates linked to this offer yet</option>
                        ) : (
                          priorityTemplates.map(t => (
                            <option key={t._id} value={t._id}>
                              {t.name}{t.isUniversalDefault ? " ★ Universal" : ""}
                            </option>
                          ))
                        )}
                      </optgroup>
                      {otherTemplates.length > 0 && (
                        <optgroup label="────────────── Other Offer Templates">
                          {otherTemplates.map(t => (
                            <option key={t._id} value={t._id}>
                              {t.name}{t.offerSlug ? ` (${t.offerSlug})` : ""}{t.isUniversalDefault ? " ★ Universal" : ""}
                            </option>
                          ))}
                        </optgroup>
                      )}
                    </>
                  ) : (
                    otherTemplates.map(t => (
                      <option key={t._id} value={t._id}>
                        {t.name}{t.offerSlug ? ` (${t.offerSlug})` : ""}{t.isUniversalDefault ? " ★ Universal" : ""}
                      </option>
                    ))
                  )}
                </select>
                {templateId && (
                  <button
                    type="button"
                    className={`${s.btnSecondary} ${s.btnDanger}`}
                    disabled={busy}
                    onClick={() => {
                      const row = templates.find(t => t._id === templateId);
                      if (row) void deleteTemplate(row);
                    }}
                  >
                    Delete
                  </button>
                )}
              </div>
              <input
                type="text"
                className={s.input}
                maxLength={100}
                placeholder="Template name (optional when saving)"
                value={templateName}
                disabled={busy}
                onChange={e => setTemplateName(e.target.value)}
              />
            </div>

            <div className={s.field}>
              <span className={s.fieldLabel}>3. Target Audience (Multi-select)</span>
              <select
                className={s.select}
                value=""
                disabled={busy || !catalog}
                onChange={e => addGroup(e.target.value)}
              >
                <option value="">
                  {!catalog ? "Loading groups…" : groups.length ? "Add another Lead or Client group…" : "Choose Target Audience…"}
                </option>
                {leadGroups.length > 0 && (
                  <optgroup label="Leads">
                    {leadGroups.map(row => (
                      <option key={row.id} value={row.id} disabled={row.blocked || groups.includes(row.id)}>
                        {row.label} ({row.total}){row.blocked ? " · blocked" : groups.includes(row.id) ? " · selected" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
                {clientGroups.length > 0 && (
                  <optgroup label="Clients">
                    {clientGroups.map(row => (
                      <option key={row.id} value={row.id} disabled={row.blocked || groups.includes(row.id)}>
                        {row.label} ({row.total}){row.blocked ? " · blocked" : groups.includes(row.id) ? " · selected" : ""}
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>
              {groups.length > 0 && (
                <div className={s.chips}>
                  {groups.map(id => {
                    const item = catalog?.groups.find(row => row.id === id);
                    return (
                      <span key={id} className={s.chip}>
                        {item ? `${item.kind === "clients" ? "Clients" : "Leads"}: ${item.label}` : id}
                        <button type="button" className={s.chipRemove} disabled={busy} onClick={() => removeGroup(id)}>
                          ×
                        </button>
                      </span>
                    );
                  })}
                  {groups.length > 1 && (
                    <button type="button" className={s.btnSecondary} disabled={busy} onClick={() => setGroups([])}>
                      Clear all
                    </button>
                  )}
                </div>
              )}
              {summary && (
                <p className={s.muted}>
                  {summary.total} people · {summary.whatsappCount || 0} WhatsApp · {summary.emailCount || 0} Email
                  {" · "}Excluded: {summary.excluded.invalidPhone} invalid phone, {summary.excluded.doNotDisturb || 0} blocked, {summary.excluded.noName} no name
                  {channel !== "whatsapp" ? `, ${summary.excluded.invalidEmail || 0} invalid email` : ""}.
                </p>
              )}
            </div>

            <div className={s.field}>
              <span className={s.fieldLabel}>4. Delivery Channel</span>
              <div className={s.checkRow}>
                {([
                  ["whatsapp", "WhatsApp only"],
                  ["email", "Email only"],
                  ["both", "Both (WhatsApp + Email)"],
                ] as const).map(([val, label]) => (
                  <label key={val} className={s.checkItem}>
                    <input
                      type="radio"
                      name="offer-campaign-channel"
                      checked={channel === val}
                      disabled={busy}
                      onChange={() => {
                        channelChosen.current = true;
                        setChannel(val);
                        setPreview(null);
                      }}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>
            </div>

            <div className={s.field}>
              <span className={s.fieldLabel}>5. Email subject</span>
              <input
                type="text"
                className={s.input}
                maxLength={300}
                placeholder={
                  channel === "whatsapp"
                    ? "Email subject (optional for WhatsApp — ready if switched to Email/Both later)"
                    : "Email subject (required for Email)…"
                }
                value={subject}
                disabled={busy}
                onChange={e => {
                  setSubject(e.target.value);
                  setPreview(null);
                }}
              />
              {channel !== "whatsapp" && !subject.trim() && (
                <span className={s.subjectWarn}>Add an Email subject to send via Email.</span>
              )}
            </div>

            <div className={s.field}>
              <span className={s.fieldLabel}>6. Message text</span>
              <VisualTextEditor
                ariaLabel="Offer campaign message text"
                mode="message"
                value={messageText}
                onChange={next => {
                  setMessageText(next);
                  setPreview(null);
                }}
                placeholder="Write your offer message here…"
                minHeight={110}
                showUnderline={false}
                showOrderedList={false}
                disabled={busy}
                handleRef={editorRef}
                extraToolbar={
                  <button
                    type="button"
                    className={s.miniBtn}
                    disabled={busy || !hasContent}
                    onClick={() => void runAction(previewMessage)}
                  >
                    Preview
                  </button>
                }
              />

              <div className={s.varPillRow}>
                <div className={s.varPillList}>
                  <span className={s.muted}>Insert variable:</span>
                  {OFFER_PLACEHOLDERS.map(ph => (
                    <button
                      key={ph.token}
                      type="button"
                      className={s.varPill}
                      aria-label={`${ph.label}: ${ph.description}`}
                      onMouseEnter={e => showVarTip(e.currentTarget, ph)}
                      onMouseLeave={() => setHoveredVar(null)}
                      onFocus={e => showVarTip(e.currentTarget, ph)}
                      onBlur={() => setHoveredVar(null)}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => insertPlaceholder(ph.token)}
                    >
                      {ph.token}
                    </button>
                  ))}
                </div>
              </div>
              {usesOfferTokenWithoutOffer && (
                <span className={s.subjectWarn}>
                  Select an Offer above so {"{{offer_title}}"} / {"{{offer_price}}"} / {"{{offer_url}}"} can be filled automatically.
                </span>
              )}
              {media && (
                <span className={captionTooLong ? s.subjectWarn : s.muted}>
                  Media attached: your message text above goes directly as the media caption ({resolvedTextLength} / 1024 chars).
                </span>
              )}
              {hoveredVar && (
                <div
                  className={s.varHoverTip}
                  role="tooltip"
                  style={{ left: hoveredVar.left, top: hoveredVar.top }}
                >
                  <div className={s.varHoverTipHead}>
                    <span>{hoveredVar.ph.label}</span>
                    <code>{hoveredVar.ph.token}</code>
                  </div>
                  <div className={s.varHoverTipDesc}>{hoveredVar.ph.description}</div>
                  <div className={s.varHoverTipEx}>Example: {hoveredVar.ph.example}</div>
                </div>
              )}
            </div>

            <div className={s.field}>
              <div className={s.btnRow}>
                <button type="button" className={s.btnSecondary} disabled={busy} onClick={() => setMediaOpen(true)}>
                  {media ? "Change media" : "Add media (optional)"}
                </button>
                {media && (
                  <button
                    type="button"
                    className={s.btnSecondary}
                    disabled={busy}
                    onClick={() => {
                      setMedia(null);
                      setPreview(null);
                    }}
                  >
                    Remove media
                  </button>
                )}
              </div>
              {media && (
                <div className={s.mediaBox}>
                  {media.kind === "video" ? (
                    <video src={media.url} controls preload="metadata" style={{ maxWidth: "100%", maxHeight: 200 }} />
                  ) : (
                    <img src={media.url} alt="Selected media" style={{ maxWidth: "100%", maxHeight: 200 }} />
                  )}
                </div>
              )}
              {mediaOpen && (
                <ImageChooser
                  allowVideo
                  sources={{ upload: true, library: true, url: false }}
                  onClose={() => setMediaOpen(false)}
                  onChoose={choice => {
                    if (choice.kind !== "library") return;
                    const asset: MediaAsset = choice.asset;
                    setMedia({
                      id: asset._id,
                      url: asset.url,
                      kind: asset.kind || "image",
                      bytes: asset.bytes,
                      format: asset.format,
                      publicId: asset.publicId,
                      assetId: asset.assetId,
                    });
                    setMediaOpen(false);
                    setPreview(null);
                  }}
                />
              )}
            </div>

            <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid #e2e8f0" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={scheduleEnabled}
                  disabled={busy}
                  onChange={e => setScheduleEnabled(e.target.checked)}
                />
                Schedule for later
              </label>
              {scheduleEnabled && (
                <div className={s.controls} style={{ marginTop: 8 }}>
                  <input
                    type="datetime-local"
                    className={s.input}
                    value={scheduleAt}
                    disabled={busy}
                    onChange={e => setScheduleAt(e.target.value)}
                  />
                </div>
              )}
            </div>

            <div className={s.btnRow}>
              <button
                type="button"
                className={s.btnPrimary}
                disabled={!canSend || (scheduleEnabled && !scheduleAt)}
                onClick={() => void runAction(sendCampaign)}
              >
                {busy ? "Working…" : scheduleEnabled ? "Schedule Campaign" : "Send Now"}
              </button>
              <button
                type="button"
                className={s.btnSecondary}
                disabled={busy || !hasContent}
                onClick={() => void runAction(saveTemplate)}
              >
                {templateId ? "Update Offer Template" : "Save as Offer Template"}
              </button>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={isUniversalDefault}
                  disabled={busy}
                  onChange={e => setIsUniversalDefault(e.target.checked)}
                />
                Universal Default
              </label>
            </div>

            <div style={{ marginTop: 14, paddingTop: 12, borderTop: "1px solid #e2e8f0" }}>
              <span className={s.fieldLabel}>Test Send (only to your own test number / email)</span>
              <div className={s.controls} style={{ marginTop: 6 }}>
                {channel !== "email" && (
                  <input
                    type="tel"
                    className={s.input}
                    placeholder="Test WhatsApp phone (e.g. 9876543210)"
                    value={testPhone}
                    disabled={testBusy}
                    onChange={e => setTestPhone(e.target.value)}
                  />
                )}
                {channel !== "whatsapp" && (
                  <input
                    type="email"
                    className={s.input}
                    placeholder="Test email address"
                    value={testEmail}
                    disabled={testBusy}
                    onChange={e => setTestEmail(e.target.value)}
                  />
                )}
                <button
                  type="button"
                  className={s.btnSecondary}
                  disabled={
                    testBusy ||
                    !hasContent ||
                    captionTooLong ||
                    (channel !== "email" && !testPhone.trim()) ||
                    (channel !== "whatsapp" && (!testEmail.trim() || !subject.trim()))
                  }
                  onClick={() => void sendTestCampaign()}
                >
                  {testBusy ? "Sending Test…" : "Send Test"}
                </button>
              </div>
            </div>
          </div>

          <div className={s.previewBox}>
            <div className={s.cardHead}>
              <h3 className={s.cardTitle}>Live Preview</h3>
              <span className={s.muted}>{preview ? "Server rendered" : "Instant sample"}</span>
            </div>

            {channel !== "email" && (
              <div className={s.field}>
                <span className={s.fieldLabel}>WhatsApp (no Email subject heading)</span>
                {preview?.parts?.length ? (
                  preview.parts.map((part, idx) => (
                    <div key={idx} className={s.waBubble}>
                      {part.media && (
                        part.media.kind === "video" ? (
                          <video src={part.media.url} controls preload="metadata" style={{ maxWidth: "100%", maxHeight: 180 }} />
                        ) : (
                          <img src={part.media.url} alt="WhatsApp preview" style={{ maxWidth: "100%", maxHeight: 180 }} />
                        )
                      )}
                      <div dangerouslySetInnerHTML={{ __html: part.html }} />
                    </div>
                  ))
                ) : (
                  <div className={s.waBubble}>{samplePreviewText || "Write a message to preview…"}</div>
                )}
              </div>
            )}

            {channel !== "whatsapp" && (
              <div className={s.field}>
                <span className={s.fieldLabel}>Email</span>
                {preview ? (
                  <>
                    <span className={s.muted}>Subject: {preview.subject || subject || "(no subject)"}</span>
                    <EmailPreview html={preview.html} />
                  </>
                ) : (
                  <div className={s.emailMock}>
                    <div className={s.emailHeader}>
                      <strong>Subject:</strong> {subject || "(Email subject required)"}
                    </div>
                    <div className={s.emailBody}>{samplePreviewText || "Write a message to preview…"}</div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {subView === "history" && (
        <div className={s.wrap}>
          <div className={s.card}>
            <div className={s.cardHead}>
              <h3 className={s.cardTitle}>Campaign History (Latest 30)</h3>
              <button type="button" className={s.btnSecondary} disabled={busy} onClick={() => void runAction(loadSaved)}>
                Refresh
              </button>
            </div>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th>Campaign</th>
                    <th>Audience</th>
                    <th>Channel</th>
                    <th>Counts</th>
                    <th>Status</th>
                    <th style={{ textAlign: "right" }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.length === 0 ? (
                    <tr><td colSpan={6} className={s.muted}>No broadcast runs yet.</td></tr>
                  ) : (
                    runs.map(run => (
                      <tr
                        key={run.id}
                        onClick={() => {
                          setSelectedRunId(run.id);
                          void loadRecipients(run.id, 1);
                        }}
                        style={{ cursor: "pointer", background: run.id === selectedRun?.id ? "#f8fafc" : undefined }}
                      >
                        <td>
                          <strong>{run.title}</strong>
                          <br />
                          <span className={s.muted}>
                            {run.state === "scheduled" && run.scheduledAt
                              ? `Scheduled for ${formatIndiaDate(run.scheduledAt)}`
                              : formatIndiaDate(run.createdAt)}
                          </span>
                        </td>
                        <td>{audienceLabel(run.audience)}</td>
                        <td>{run.channel || "whatsapp"}</td>
                        <td>
                          {run.state === "scheduled"
                            ? "Waiting for scheduled time"
                            : `${run.total} total · ${
                                Object.entries(run.counts)
                                  .map(([st, cnt]) => `${cnt} ${st}`)
                                  .join(" · ") || "Preparing"
                              }`}
                        </td>
                        <td><span className={runStateBadge(run.state)}>{run.state}</span></td>
                        <td style={{ textAlign: "right" }} onClick={e => e.stopPropagation()}>
                          {run.state === "scheduled" ? (
                            <button
                              type="button"
                              className={s.btnSecondary}
                              disabled={busy}
                              onClick={() =>
                                void runAction(async () => {
                                  const res = await broadcastApi<{ message: string }>(`history/${run.id}/cancel`, "POST", {});
                                  setNotice(res.message);
                                  await loadSaved();
                                })
                              }
                            >
                              Cancel
                            </button>
                          ) : run.channel !== "whatsapp" && (run.counts?.failed || 0) > 0 ? (
                            <button
                              type="button"
                              className={s.btnSecondary}
                              disabled={busy}
                              onClick={() =>
                                void runAction(async () => {
                                  const res = await broadcastApi<{ message: string }>(`history/${run.id}/retry-email`, "POST", {});
                                  setNotice(res.message);
                                  await loadSaved();
                                })
                              }
                            >
                              Retry failed email
                            </button>
                          ) : (
                            <span className={s.muted}>—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {selectedRun && (
            <div className={s.card}>
              <div className={s.cardHead}>
                <h3 className={s.cardTitle}>Delivery Logs — {selectedRun.title}</h3>
                <div className={s.controls}>
                  {recipientResults && <span className={s.muted}>{recipientResults.total} entries</span>}
                  <button
                    type="button"
                    className={s.btnSecondary}
                    disabled={recipientsLoading}
                    onClick={() => void loadRecipients(selectedRun.id, recipientResults?.page || 1)}
                  >
                    {recipientsLoading ? "Loading…" : "Refresh Logs"}
                  </button>
                </div>
              </div>
              {recipientsError && <div className={s.error} role="alert">{recipientsError}</div>}
              {recipientResults && recipientResults.rows.length > 0 ? (
                <>
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Destination</th>
                          <th>Channel</th>
                          <th>Status</th>
                          <th>Reason</th>
                          <th>Sent At</th>
                        </tr>
                      </thead>
                      <tbody>
                        {recipientResults.rows.map(row => (
                          <tr key={row._id}>
                            <td><strong>{row.phone ? `+${row.phone}` : row.email || "—"}</strong></td>
                            <td>{row.channel || "whatsapp"}</td>
                            <td><span className={runStateBadge(row.state)}>{row.state}</span></td>
                            <td className={s.muted}>{row.reason || "—"}</td>
                            <td className={s.muted}>{row.sentAt ? formatIndiaDate(row.sentAt) : "—"}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {recipientResults.pages > 1 && (
                    <div className={s.btnRow}>
                      <button
                        type="button"
                        className={s.btnSecondary}
                        disabled={recipientsLoading || recipientResults.page <= 1}
                        onClick={() => void loadRecipients(selectedRun.id, recipientResults.page - 1)}
                      >
                        Previous
                      </button>
                      <span className={s.muted}>
                        Page {recipientResults.page} / {recipientResults.pages}
                      </span>
                      <button
                        type="button"
                        className={s.btnSecondary}
                        disabled={recipientsLoading || recipientResults.page >= recipientResults.pages}
                        onClick={() => void loadRecipients(selectedRun.id, recipientResults.page + 1)}
                      >
                        Next
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <p className={s.muted}>
                  {recipientsLoading ? "Loading recipient logs…" : "Click Refresh Logs or select a campaign above."}
                </p>
              )}
            </div>
          )}
        </div>
      )}

      {confirmDialog}
    </div>
  );
}
