"use client";
/* eslint @next/next/no-img-element: off -- previews use existing media library URLs. */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSONContent } from "@tiptap/core";
import { EmailPreview, emptyDoc } from "@/app/admin/email-control/email-editor";
import { CapsuleSelect, type CapsuleOption } from "@/components/capsule-select";
import { OfferTargetsModal } from "@/app/admin/offers/targets/offer-targets-modal";
import { ModalCloseButton, useConfirmDialog } from "@/components/admin-confirm-dialog";
import { ImageChooser } from "@/components/image-chooser";
import { VisualText, VisualTextEditor, type VisualTextEditorHandle } from "@/components/visual-text-editor";
import { setAdminCache } from "@/lib/admin-cache";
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
  type EligibilityPreview,
  type FrequencySettings,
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
  packageId?: string;
  packageIds?: string[];
};

type SubView = "overview" | "subscribers" | "history";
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

  const parseInline = (line: string, activeMarks: { type: "bold" | "italic" }[] = []): JSONContent[] => {
    const parts = line.split(/(https?:\/\/[^\s]+|\{\{\s*name\s*\}\}|\*\*[^*\n]+\*\*|\*[^*\n]+\*|_[^_\n]+_)/g).filter(Boolean);
    const nodes: JSONContent[] = [];
    const withMark = (markType: "bold" | "italic") =>
      activeMarks.some(m => m.type === markType) ? activeMarks : [...activeMarks, { type: markType }];
    const marksObj = activeMarks.length ? { marks: activeMarks } : {};

    for (const part of parts) {
      if (/^https?:\/\//.test(part)) {
        nodes.push({ type: "text", text: part, ...marksObj });
      } else if (/^\{\{\s*name\s*\}\}$/.test(part)) {
        nodes.push({ type: "emailVariable", attrs: { key: "name" }, ...marksObj });
      } else if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        nodes.push(...parseInline(part.slice(2, -2), withMark("bold")));
      } else if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        nodes.push(...parseInline(part.slice(1, -1), withMark("bold")));
      } else if (part.startsWith("_") && part.endsWith("_") && part.length > 2) {
        nodes.push(...parseInline(part.slice(1, -1), withMark("italic")));
      } else {
        nodes.push({ type: "text", text: part, ...marksObj });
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
        if (item.type === "emailVariable") {
          let t = `{{${item.attrs?.key || "name"}}}`;
          for (const mark of item.marks || []) {
            if (mark.type === "bold") t = `**${t}**`;
            if (mark.type === "italic") t = `_${t}_`;
          }
          return t;
        }
        if (item.type === "text") {
          let t = item.text || "";
          for (const mark of item.marks || []) {
            if (mark.type === "bold" && t.trim()) t = `**${t}**`;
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
  portalUrl = "",
  offers,
}: {
  active: boolean;
  portalAdmin?: boolean;
  portalUrl?: string;
  offers: OfferPreviewItem[];
}) {
  const [subView, setSubView] = useState<SubView>("overview");
  const [createOpen, setCreateOpen] = useState(false);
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
  const [offerTargetCount, setOfferTargetCount] = useState<number | null>(null);
  const [targetModalOpen, setTargetModalOpen] = useState(false);
  const [templateId, setTemplateId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [isUniversalDefault, setIsUniversalDefault] = useState(false);
  const [savedSnap, setSavedSnap] = useState<{ subject: string; messageText: string; mediaId: string } | null>(null);
  const [promptMode, setPromptMode] = useState<"" | "new" | "save_as" | "rename">("");
  const [nameInput, setNameInput] = useState("");
  const [promptError, setPromptError] = useState("");
  const [tplSavedNotice, setTplSavedNotice] = useState("");

  // Auto-publish on offer publish settings
  const [autoPublish, setAutoPublish] = useState<AutoPublishSettings>({
    enabled: true,
    rule: "offer_or_universal",
    channel: "both",
  });
  const [autoPublishBusy, setAutoPublishBusy] = useState(false);
  const [autoPublishEditing, setAutoPublishEditing] = useState(false);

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

  // Frequency & repeat limit controls
  const [frequencyEnabled, setFrequencyEnabled] = useState(true);
  const [maxPerOffer, setMaxPerOffer] = useState(1);
  const [minGapDays, setMinGapDays] = useState(7);
  const [frequencyBusy, setFrequencyBusy] = useState(false);
  const [frequencyEditing, setFrequencyEditing] = useState(false);
  const [frequencyInfoKey, setFrequencyInfoKey] = useState<"offer" | "gap" | null>(null);
  const [deliveryFilterMode, setDeliveryFilterMode] = useState<"only_new" | "ignore_limits">("only_new");
  const [rebootCycle, setRebootCycle] = useState(false);
  const [eligibility, setEligibility] = useState<EligibilityPreview | null>(null);
  const [eligibilityBusy, setEligibilityBusy] = useState(false);

  // Automated-Message-System style composer
  const [subject, setSubject] = useState("");
  const [messageText, setMessageText] = useState("");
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
  const subSearchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Test send state
  const [testPhone, setTestPhone] = useState("");
  const [testEmail, setTestEmail] = useState("");
  const [testBusy, setTestBusy] = useState(false);

  // Schedule & Repeat state
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleAt, setScheduleAt] = useState("");
  const [includeStopFooter, setIncludeStopFooter] = useState(false);
  const [repeatEnabled, setRepeatEnabled] = useState(false);
  const [repeatEveryDays, setRepeatEveryDays] = useState(2);
  const [repeatLimitMode, setRepeatLimitMode] = useState<"until_stopped" | "limited">("limited");
  const [repeatMaxTimes, setRepeatMaxTimes] = useState(3);
  const [repeatStopOn, setRepeatStopOn] = useState<string[]>(["payment.received", "order.upi_pending", "whatsapp.reply"]);

  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const selectedKey = groups.join(",");
  const liveActive = active && portalAdmin;

  const loadAudiences = useCallback(
    async (signal?: AbortSignal) => {
      const query = `audiences?channel=${channel}`;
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
      setAdminCache(`comm:campaigns:audiences:${channel}`, next, { domain: "campaigns" });
    },
    [channel]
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
    const [nextTemplates, nextRuns, nextAutoPublish, nextOptOut, nextOptIn, nextFreq] = await Promise.all([
      broadcastApi<BroadcastTemplate[]>("templates?purpose=offer_campaign", "GET", undefined, signal),
      broadcastApi<BroadcastRun[]>("history", "GET", undefined, signal),
      broadcastApi<AutoPublishSettings>("auto-publish-settings", "GET", undefined, signal),
      broadcastApi<OptOutSettings>("opt-out-settings", "GET", undefined, signal),
      broadcastApi<OptInSettings>("opt-in-settings", "GET", undefined, signal),
      broadcastApi<FrequencySettings>("frequency-settings", "GET", undefined, signal),
    ]);
    if (signal?.aborted) return;
    // Filter out legacy/old Broadcast templates: only Offer Campaign templates belong here.
    setTemplates(nextTemplates.filter(t => t.purpose === "offer_campaign"));
    setRuns(nextRuns);
    setAutoPublish(nextAutoPublish);
    setOptOut(nextOptOut);
    setOptIn(nextOptIn);
    setFrequencyEnabled(nextFreq.enabled);
    setMaxPerOffer(nextFreq.maxPerOffer);
    setMinGapDays(nextFreq.minGapDays);
    setSelectedRunId(current => current || nextRuns[0]?.id || "");
    setAdminCache("comm:campaigns:saved", {
      templates: nextTemplates.filter(t => t.purpose === "offer_campaign"),
      runs: nextRuns,
      autoPublish: nextAutoPublish,
      optOut: nextOptOut,
      optIn: nextOptIn,
      frequency: nextFreq,
    }, { domain: "campaigns" });
  }, []);

  useCommunicationRefresh<BroadcastCatalog>(
    signal =>
      loadAudiences(signal).catch(err => {
        if (!signal.aborted) setError(broadcastErrorText(err));
      }),
    liveActive,
    0,
    channel,
    "",
    {
      cacheKey: `comm:campaigns:audiences:${channel}`,
      domain: "campaigns",
      listenDomains: ["communication", "leads"],
      onCached: cached => setCatalog(cached),
      onInvalidate: () => setCatalog(null),
    }
  );

  useCommunicationRefresh<{
    templates: BroadcastTemplate[];
    runs: BroadcastRun[];
    autoPublish: AutoPublishSettings;
    optOut: OptOutSettings;
    optIn: OptInSettings;
    frequency?: FrequencySettings;
  }>(
    signal =>
      loadSaved(signal).catch(err => {
        if (!signal.aborted) setError(broadcastErrorText(err));
      }),
    liveActive,
    0,
    "",
    "",
    {
      cacheKey: "comm:campaigns:saved",
      domain: "campaigns",
      listenDomains: ["communication"],
      onCached: cached => {
        setTemplates(cached.templates);
        setRuns(cached.runs);
        setAutoPublish(cached.autoPublish);
        setOptOut(cached.optOut);
        setOptIn(cached.optIn);
        if (cached.frequency) {
          setFrequencyEnabled(cached.frequency.enabled);
          setMaxPerOffer(cached.frequency.maxPerOffer);
          setMinGapDays(cached.frequency.minGapDays);
        }
        setSelectedRunId(current => current || cached.runs[0]?.id || "");
      },
    }
  );

  const loadRecipients = useCallback(async (runId: string, page = 1) => {
    if (!runId) return;
    setRecipientsLoading(true);
    setRecipientsError("");
    try {
      const data = await broadcastApi<BroadcastRecipientResults>(`history/${runId}/recipients?page=${page}`);
      setRecipientResults(data);
      setAdminCache(`comm:campaigns:recipients:${runId}:${page}`, data, { domain: "campaigns" });
    } catch (err) {
      setRecipientsError(broadcastErrorText(err));
    } finally {
      setRecipientsLoading(false);
    }
  }, []);

  useCommunicationRefresh<BroadcastRecipientResults>(
    async () => {
      if (subView === "history" && selectedRunId) {
        await loadRecipients(selectedRunId, recipientResults?.page || 1);
      }
    },
    liveActive && subView === "history" && Boolean(selectedRunId),
    0,
    `${selectedRunId}:${recipientResults?.page || 1}`,
    "",
    {
      cacheKey: `comm:campaigns:recipients:${selectedRunId}:${recipientResults?.page || 1}`,
      domain: "campaigns",
      listenDomains: ["communication"],
      onCached: cached => setRecipientResults(cached),
      onInvalidate: () => setRecipientResults(null),
    }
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
  const selectedTotalEstimate = useMemo(
    () => selectedGroupRows.reduce((sum, row) => sum + (row.total || 0), 0),
    [selectedGroupRows]
  );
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
  const isDirty = templateId
    ? Boolean(
        !savedSnap ||
          subject !== savedSnap.subject ||
          messageText !== savedSnap.messageText ||
          (media?.id || "") !== savedSnap.mediaId
      )
    : hasContent;
  const canSaveTemplate = templateId ? isDirty : hasContent;
  const canSend =
    !busy &&
    !eligibilityBusy &&
    !captionTooLong &&
    !usesOfferTokenWithoutOffer &&
    Boolean(catalog?.jobsEnabled) &&
    catalog?.channel === channel &&
    groups.length > 0 &&
    !hasBlockedGroup &&
    (channel === "whatsapp" || Boolean(subject.trim())) &&
    hasContent;

  function buildComposition({ resolveOffers = true }: { resolveOffers?: boolean } = {}) {
    const activeOffer = resolveOffers ? (selectedOffer ?? undefined) : undefined;
    const contentDoc = markupToBroadcastDoc(messageText, activeOffer);
    // When media is attached, all message text goes into the media's caption (1 combined WhatsApp/Email message).
    return {
      version: 2 as const,
      doc: media ? emptyDoc : contentDoc,
      media,
      caption: media && messageText.trim() ? contentDoc : emptyDoc,
      position: "after" as const,
      subject: resolveOfferTokens(subject, activeOffer),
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
      setSavedSnap(null);
      return;
    }
    const nextSubject = saved.subject || "";
    const nextText = (saved.media ? broadcastDocToMarkup(saved.caption) : "") || broadcastDocToMarkup(saved.doc);
    setTemplateId(saved._id);
    setTemplateName(saved.name);
    setIsUniversalDefault(Boolean(saved.isUniversalDefault));
    setSubject(nextSubject);
    setMessageText(nextText);
    setMedia(saved.media || null);
    setSavedSnap({ subject: nextSubject, messageText: nextText, mediaId: saved.media?.id || "" });
    setPreview(null);
    setError("");
    setNotice("");
  }

  const loadOfferTargetCount = useCallback(async (slug: string, signal?: AbortSignal) => {
    if (!slug || !portalAdmin) {
      setOfferTargetCount(null);
      return;
    }
    try {
      const response = await fetch(`/api/offer-targets/offers/${encodeURIComponent(slug)}`, { cache: "no-store", signal });
      if (!response.ok || signal?.aborted) return;
      const result = await response.json();
      if (!signal?.aborted) setOfferTargetCount(typeof result?.data?.counts?.total === "number" ? result.data.counts.total : 0);
    } catch {
      if (!signal?.aborted) setOfferTargetCount(null);
    }
  }, [portalAdmin]);

  useEffect(() => {
    if (!liveActive || !selectedOfferSlug) {
      setOfferTargetCount(null);
      return;
    }
    const controller = new AbortController();
    void loadOfferTargetCount(selectedOfferSlug, controller.signal);
    return () => controller.abort();
  }, [liveActive, selectedOfferSlug, loadOfferTargetCount]);

  function handleSelectOffer(slug: string) {
    setSelectedOfferSlug(slug);
    setPreview(null);
    setGroups(prev => {
      const base = prev.filter(id => !id.startsWith("offer_targets:"));
      if (slug) return [...base, `offer_targets:${slug}`];
      return base.length ? base : ["leads:OfferSubscription"];
    });
    if (!slug) return;
    const offer = offers.find(item => item.slug === slug);
    const matching = templates
      .filter(t => t.offerSlug === slug)
      .sort((a, b) => Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || ""));
    if (matching.length > 0) {
      // Auto-select latest linked template for this offer
      loadTemplateIntoEditor(matching[0]);
    } else {
      const universal = templates.find(t => t.isUniversalDefault);
      if (universal) {
        loadTemplateIntoEditor(universal);
      } else if (offer) {
        setTemplateId("");
        setTemplateName("");
        setIsUniversalDefault(false);
        setSavedSnap(null);
        setMedia(null);
        setSubject(`Special Offer: ${offer.title}`);
        setMessageText(offerStarterText(offer));
      }
    }
  }

  function toggleGroup(id: string) {
    if (!id) return;
    const found = catalog?.groups.find(row => row.id === id);
    if (found?.blocked) return;
    setGroups(prev => (prev.includes(id) ? prev.filter(item => item !== id) : [...prev, id]));
  }

  function selectAllInKind(kind: "leads" | "clients") {
    const ids = (kind === "leads" ? leadGroups : clientGroups).filter(row => !row.blocked).map(row => row.id);
    setGroups(prev => [...new Set([...prev, ...ids])]);
  }

  function clearKind(kind: "leads" | "clients") {
    const ids = new Set((kind === "leads" ? leadGroups : clientGroups).map(row => row.id));
    setGroups(prev => prev.filter(id => !ids.has(id)));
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

  async function saveTemplateWith(
    opts: { mode: "update" | "create" | "rename"; name?: string; universal?: boolean }
  ) {
    const comp = buildComposition({ resolveOffers: false });
    const targetId = opts.mode === "create" ? "" : templateId;
    const saved = await broadcastApi<{ _id: string; name: string }>(
      targetId ? `templates/${targetId}` : "templates",
      targetId ? "PUT" : "POST",
      {
        ...comp,
        purpose: "offer_campaign",
        offerSlug: selectedOfferSlug || "",
        isUniversalDefault: opts.universal ?? isUniversalDefault,
        ...(opts.name?.trim() ? { name: opts.name.trim() } : templateName.trim() ? { name: templateName.trim() } : {}),
      }
    );
    setTemplateId(saved._id);
    setTemplateName(saved.name);
    if (opts.universal !== undefined) setIsUniversalDefault(opts.universal);
    setSavedSnap({ subject, messageText, mediaId: media?.id || "" });
    setPromptMode("");
    setPromptError("");
    setTplSavedNotice("Saved ✓");
    setTimeout(() => setTplSavedNotice(""), 2500);
    await loadSaved();
  }

  function openTemplatePrompt(mode: "new" | "save_as" | "rename") {
    setPromptMode(mode);
    setPromptError("");
    if (mode === "rename") setNameInput(templateName || "");
    else if (mode === "save_as") setNameInput(templateId && templateName ? `${templateName} copy` : "");
    else setNameInput("");
  }

  async function confirmTemplatePrompt() {
    const trimmed = nameInput.trim();
    if (!trimmed) {
      setPromptError("Enter a template name.");
      return;
    }
    const duplicate = templates.some(
      t => (promptMode === "rename" ? t._id !== templateId : true) && t.name.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) {
      setPromptError("A saved template with this name already exists.");
      return;
    }
    if (promptMode === "new") {
      setTemplateId("");
      setTemplateName(trimmed);
      setIsUniversalDefault(false);
      setSavedSnap(null);
      setSubject("");
      setMessageText("");
      setMedia(null);
      setPreview(null);
      setPromptMode("");
      setPromptError("");
      return;
    }
    await runAction(async () => {
      await saveTemplateWith({
        mode: promptMode === "rename" && templateId ? "rename" : "create",
        name: trimmed,
      });
    });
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

  useEffect(() => {
    setEligibility(null);
  }, [createOpen, selectedKey, channel, selectedOfferSlug, templateId, deliveryFilterMode, rebootCycle, messageText]);

  async function checkEligibilityFinal() {
    if (!selectedKey || eligibilityBusy) return;
    setEligibilityBusy(true);
    setError("");
    try {
      const res = await broadcastApi<EligibilityPreview>(
        "eligibility",
        "POST",
        {
          audience: selectedKey,
          channel,
          offerSlug: selectedOfferSlug || "",
          packageId: selectedOffer?.packageId || "",
          packageIds: selectedOffer?.packageIds || [],
          offerEndsAt: selectedOffer?.endsAt || "",
          templateId: templateId || undefined,
          deliveryMode: deliveryFilterMode,
          rebootCycle,
          requireName: /\{\{\s*name\s*\}\}/.test(messageText),
        }
      );
      setEligibility(res);
    } catch (err) {
      setEligibility(null);
      setError(broadcastErrorText(err));
    } finally {
      setEligibilityBusy(false);
    }
  }

  useEffect(() => {
    setRebootCycle(false);
  }, [selectedOfferSlug]);

  async function saveFrequencyRules(next: FrequencySettings, closeModal = false) {
    setFrequencyBusy(true);
    setError("");
    try {
      const updated = await broadcastApi<FrequencySettings>("frequency-settings", "PUT", next);
      setFrequencyEnabled(updated.enabled);
      setMaxPerOffer(updated.maxPerOffer);
      setMinGapDays(updated.minGapDays);
      if (closeModal) setFrequencyEditing(false);
      setNotice("Frequency & repeat limit rules saved.");
    } catch (err) {
      setError(broadcastErrorText(err));
    } finally {
      setFrequencyBusy(false);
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
      packageId: selectedOffer?.packageId || "",
      packageIds: selectedOffer?.packageIds || [],
      offerEndsAt: selectedOffer?.endsAt || "",
      deliveryMode: deliveryFilterMode,
      rebootCycle,
      includeStopFooter,
      ...(repeatEnabled ? {
        repeat: {
          enabled: true,
          everyDays: repeatEveryDays,
          limitMode: repeatLimitMode,
          maxTimes: repeatMaxTimes,
          stopOn: repeatStopOn,
        },
      } : {}),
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
    setRepeatEnabled(false);
    setIncludeStopFooter(false);
    await loadSaved();
    if (created?.id) {
      setSelectedRunId(created.id);
      void loadRecipients(created.id, 1);
    }
    setCreateOpen(false);
    setSubView("history");
  }

  const audienceLabel = (raw: string) =>
    raw
      .split(",")
      .map(part => {
        const id = part.trim();
        if (id.startsWith("offer_targets:")) {
          const slug = id.slice("offer_targets:".length);
          const offer = offers.find(row => row.slug === slug);
          return `Target Audience: ${offer?.title || slug}`;
        }
        return catalog?.groups.find(row => row.id === id)?.label || id;
      })
      .join(", ");

  const selectedRun = runs.find(r => r.id === selectedRunId) || runs[0] || null;
  const samplePreviewText = resolveOfferTokens(messageText, selectedOffer ?? undefined).replaceAll("{{name}}", "Rahul Sharma");
  const samplePreviewSubject = resolveOfferTokens(subject, selectedOffer ?? undefined);
  const sampleStopFooter = optOut.whatsappText.split("{{trigger}}").join(optOut.trigger);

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
          ["history", `3. History & Logs (${runs.length})`],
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
        <button
          type="button"
          className={s.btnPrimary}
          style={{ marginLeft: "auto" }}
          onClick={() => setCreateOpen(true)}
        >
          + Create Campaign
        </button>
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
              <button type="button" className={s.btnPrimary} onClick={() => setCreateOpen(true)}>
                + Create Offer Campaign
              </button>
              <button type="button" className={s.btnSecondary} onClick={() => setSubView("subscribers")}>
                View Audience Groups →
              </button>
              <button
                type="button"
                className={s.btnSecondary}
                onClick={() => {
                  setCreateOpen(false);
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
              <div className={s.btnRow}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={autoPublish.enabled}
                    disabled={autoPublishBusy}
                    onChange={e => void saveAutoPublish({ ...autoPublish, enabled: e.target.checked })}
                  />
                  {autoPublish.enabled ? "Enabled" : "Disabled"}
                </label>
                <button
                  type="button"
                  className={s.btnSecondary}
                  onClick={() => setAutoPublishEditing(true)}
                >
                  Edit Auto-Send
                </button>
              </div>
            </div>
            <p className={s.muted} style={{ margin: 0 }}>
              Rule:{" "}
              <strong>
                {autoPublish.rule === "force_universal"
                  ? "Force Universal Default for all offers"
                  : "Offer's recent template (fallback: Universal Default)"}
              </strong>
              {" · "}Channel:{" "}
              <strong>
                {autoPublish.channel === "both"
                  ? "Both (Email + WhatsApp)"
                  : autoPublish.channel === "whatsapp"
                    ? "WhatsApp only"
                    : "Email only"}
              </strong>
            </p>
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
                onClick={() => setOptOutEditing(true)}
              >
                Edit Opt-Out Footer
              </button>
            </div>
            <p className={s.muted} style={{ margin: 0 }}>
              WhatsApp footer: &ldquo;{optOut.whatsappText.split("{{trigger}}").join(optOut.trigger)}&rdquo;
            </p>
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
                onClick={() => setOptInEditing(true)}
              >
                Edit Subscribe Invite
              </button>
            </div>
            <p className={s.muted} style={{ margin: 0 }}>
              Invite: &ldquo;{optIn.inviteText.split("{{trigger}}").join(optIn.trigger)}&rdquo;
            </p>
          </div>

          <div className={s.card} style={{ marginTop: 14 }}>
            <div className={s.cardHead}>
              <div>
                <h3 className={s.cardTitle}>Frequency &amp; Repeat Limit Rules</h3>
                <p className={s.muted}>
                  Control how many times an offer and monthly campaign messages can reach the same client or lead.
                </p>
              </div>
              <div className={s.btnRow}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                  <input
                    type="checkbox"
                    checked={frequencyEnabled}
                    disabled={frequencyBusy}
                    onChange={e => void saveFrequencyRules({ enabled: e.target.checked, maxPerOffer, minGapDays })}
                  />
                  {frequencyEnabled ? "Enabled" : "Disabled"}
                </label>
                <button
                  type="button"
                  className={s.btnSecondary}
                  onClick={() => setFrequencyEditing(true)}
                >
                  Edit Limits
                </button>
              </div>
            </div>
            <p className={s.muted} style={{ margin: 0 }}>
              {frequencyEnabled
                ? `Active limits: Max ${maxPerOffer} send${maxPerOffer === 1 ? "" : "s"} per offer · ${minGapDays} day${minGapDays === 1 ? "" : "s"} minimum gap.`
                : "Frequency limits are currently turned off (UI preview)."}
            </p>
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
              <CapsuleSelect
                ariaLabel="Filter audience kind"
                value={groupFilter}
                onChange={value => setGroupFilter(value as "all" | "leads" | "clients")}
                options={[
                  { value: "all", label: "All Kinds" },
                  { value: "leads", label: "Leads" },
                  { value: "clients", label: "Clients" },
                ]}
              />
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
                      <td>{g.whatsappCount || 0} WhatsApp / {g.emailCount || 0} Email</td>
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
              <CapsuleSelect
                ariaLabel="Select subscriber group"
                value={subGroup}
                onChange={nextGroup => {
                  setSubGroup(nextGroup);
                  setSubPage(1);
                  void loadSubscribers(nextGroup, subSearch, 1);
                }}
                options={(catalog?.groups || [{ id: "leads:OfferSubscription", label: "Subscribed" }]).map(g => ({
                  value: g.id,
                  label: g.label,
                }))}
              />
              <input
                type="search"
                className={s.input}
                placeholder="Search name, phone, email…"
                value={subSearch}
                onChange={e => {
                  const val = e.target.value;
                  setSubSearch(val);
                  setSubPage(1);
                  if (subSearchTimer.current) clearTimeout(subSearchTimer.current);
                  subSearchTimer.current = setTimeout(() => {
                    void loadSubscribers(subGroup, val, 1);
                  }, 250);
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
        </>
      )}

      {createOpen && (
        <div
          className={`${s.modalBackdrop} ${s.modalBackdropCreate}`}
          role="dialog"
          aria-modal="true"
          aria-label="Create Offer Campaign"
          onClick={() => !busy && setCreateOpen(false)}
        >
          <div className={`${s.modalDialog} ${s.modalDialogWide}`} onClick={e => e.stopPropagation()}>
            <div className={s.modalHead}>
              <div>
                <h3 className={s.cardTitle}>Create Offer Campaign</h3>
                <p className={s.muted} style={{ margin: 0 }}>
                  Select offer, target audience, message template, and delivery schedule.
                </p>
              </div>
              <ModalCloseButton disabled={busy} onClick={() => setCreateOpen(false)} />
            </div>
            <div className={s.builderGrid}>
          <div className={s.card}>
            <h3 className={s.cardTitle}>Compose Offer Campaign</h3>

            <div className={s.field}>
              <span className={s.fieldLabel}>1. Select Offer (optional — prioritizes linked templates)</span>
              <div className={`${s.offerSelectRow} ${selectedOffer ? s.offerSelectRowSplit : ""}`}>
                <CapsuleSelect
                  ariaLabel="Select Offer"
                  className={s.fullCapsule}
                  value={selectedOfferSlug}
                  disabled={busy}
                  onChange={value => handleSelectOffer(value)}
                  options={[
                    { value: "", label: "No specific offer (show all offer templates)" },
                    ...offers.map(offer => ({
                      value: offer.slug,
                      label: `${offer.title} — ₹${offer.offerPrice.toLocaleString("en-IN")} (${offer.status})`,
                    })),
                  ]}
                />
                {selectedOffer && (
                  <button
                    type="button"
                    className={s.offerTargetBtn}
                    disabled={busy}
                    onClick={() => setTargetModalOpen(true)}
                  >
                    Target Audience{offerTargetCount !== null ? ` (${offerTargetCount})` : ""}
                  </button>
                )}
              </div>
            </div>

            <div className={s.field}>
              <div className={s.cardHead}>
                <span className={s.fieldLabel}>2. Target Audience (Select multiple stages)</span>
                <span className={s.muted} style={{ fontSize: 12 }}>
                  {groups.length} {groups.length === 1 ? "stage" : "stages"} selected
                  {selectedTotalEstimate > 0 ? ` · about ${selectedTotalEstimate} records` : ""}
                  {groups.length > 0 && (
                    <>
                      {" · "}
                      <button type="button" className={s.inlineLinkBtn} disabled={busy} onClick={() => setGroups([])}>
                        Clear all
                      </button>
                    </>
                  )}
                </span>
              </div>

              {!catalog ? (
                <p className={s.muted}>Loading stages…</p>
              ) : (
                <div className={s.stagePickerWrap}>
                  {selectedOffer && (() => {
                    const targetGroupId = `offer_targets:${selectedOffer.slug}`;
                    const checked = groups.includes(targetGroupId);
                    return (
                      <div className={s.stageSection}>
                        <div className={s.stageSectionHead}>
                          <span className={s.stageSectionTitle}>Selected Offer</span>
                        </div>
                        <div className={s.stageCheckGrid}>
                          <label className={`${s.stageCheckItem} ${checked ? s.stageCheckItemActive : ""}`}>
                            <input
                              type="checkbox"
                              checked={checked}
                              disabled={busy}
                              onChange={() => toggleGroup(targetGroupId)}
                            />
                            <span>Target Audience: {selectedOffer.title}</span>
                            {offerTargetCount !== null && <span className={s.stageCheckCount}>{offerTargetCount}</span>}
                          </label>
                        </div>
                      </div>
                    );
                  })()}

                  {leadGroups.length > 0 && (
                    <div className={s.stageSection}>
                      <div className={s.stageSectionHead}>
                        <span className={s.stageSectionTitle}>Leads</span>
                        <div className={s.stageSectionActions}>
                          <button type="button" className={s.inlineLinkBtn} disabled={busy} onClick={() => selectAllInKind("leads")}>
                            Select all
                          </button>
                          <button type="button" className={s.inlineLinkBtn} disabled={busy} onClick={() => clearKind("leads")}>
                            Clear
                          </button>
                        </div>
                      </div>
                      <div className={s.stageCheckGrid}>
                        {leadGroups.map(row => {
                          const checked = groups.includes(row.id);
                          return (
                            <label
                              key={row.id}
                              className={`${s.stageCheckItem} ${checked ? s.stageCheckItemActive : ""} ${row.blocked ? s.stageCheckItemBlocked : ""}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy || row.blocked}
                                onChange={() => toggleGroup(row.id)}
                              />
                              <span>{row.label}{row.blocked ? " (Blocked)" : ""}</span>
                              <span className={s.stageCheckCount}>{row.total}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {clientGroups.length > 0 && (
                    <div className={s.stageSection}>
                      <div className={s.stageSectionHead}>
                        <span className={s.stageSectionTitle}>Clients</span>
                        <div className={s.stageSectionActions}>
                          <button type="button" className={s.inlineLinkBtn} disabled={busy} onClick={() => selectAllInKind("clients")}>
                            Select all
                          </button>
                          <button type="button" className={s.inlineLinkBtn} disabled={busy} onClick={() => clearKind("clients")}>
                            Clear
                          </button>
                        </div>
                      </div>
                      <div className={s.stageCheckGrid}>
                        {clientGroups.map(row => {
                          const checked = groups.includes(row.id);
                          return (
                            <label
                              key={row.id}
                              className={`${s.stageCheckItem} ${checked ? s.stageCheckItemActive : ""} ${row.blocked ? s.stageCheckItemBlocked : ""}`}
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={busy || row.blocked}
                                onChange={() => toggleGroup(row.id)}
                              />
                              <span>{row.label}{row.blocked ? " (Blocked)" : ""}</span>
                              <span className={s.stageCheckCount}>{row.total}</span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <p className={s.muted} style={{ margin: 0, fontSize: 12 }}>
                Only Unsubscribed contacts are blocked. All other selected stages will be processed together at the final step.
              </p>
            </div>

            <div className={s.tplEditorBody}>
            <div className={s.tplBar}>
              <div className={s.gridTemplateChannel}>
                <div className={s.stackField}>
                  <span className={s.fieldLabel}>3. Saved template</span>
                  <CapsuleSelect
                    ariaLabel="Offer Templates"
                    className={s.fullCapsule}
                    value={templateId}
                    disabled={busy || !catalog}
                    onChange={id => {
                      setPromptMode("");
                      setPromptError("");
                      if (!id) loadTemplateIntoEditor(undefined);
                      else loadTemplateIntoEditor(templates.find(t => t._id === id));
                    }}
                    options={((): CapsuleOption<string>[] => {
                      const base: CapsuleOption<string>[] = [{
                        value: "",
                        label: templateName && !templateId ? `New: ${templateName} (unsaved)` : "New message (not saved as template)",
                      }];
                      for (const t of templates) {
                        base.push({
                          value: t._id,
                          label: `${t.name}${t.isUniversalDefault ? " ★ Default" : ""}`,
                        });
                      }
                      return base;
                    })()}
                  />
                  <span className={s.stackHint}>Auto-publish uses ★ Default</span>
                </div>

                <div className={s.stackField}>
                  <span className={s.fieldLabel}>Channel</span>
                  <CapsuleSelect
                    ariaLabel="Delivery Channel"
                    className={s.fullCapsule}
                    value={channel}
                    disabled={busy}
                    onChange={val => {
                      channelChosen.current = true;
                      setChannel(val as ChannelOption);
                      setPreview(null);
                    }}
                    options={[
                      { value: "whatsapp", label: "WhatsApp only" },
                      { value: "email", label: "Email only" },
                      { value: "both", label: "Both (WhatsApp + Email)" },
                    ]}
                  />
                </div>
              </div>

              <div className={s.tplActions}>
                <button
                  type="button"
                  className={canSaveTemplate ? s.miniPrimaryBtn : s.miniBtn}
                  disabled={busy || !canSaveTemplate}
                  onClick={() => {
                    if (templateId) void runAction(() => saveTemplateWith({ mode: "update" }));
                    else if (templateName.trim()) void runAction(() => saveTemplateWith({ mode: "create", name: templateName.trim() }));
                    else openTemplatePrompt("save_as");
                  }}
                >
                  {busy ? "Saving…" : "Save"}
                </button>
                <button
                  type="button"
                  className={s.miniBtn}
                  disabled={busy || !hasContent}
                  onClick={() => openTemplatePrompt("save_as")}
                >
                  Save as new
                </button>
                <button
                  type="button"
                  className={s.miniBtn}
                  disabled={busy}
                  onClick={() => openTemplatePrompt("new")}
                >
                  + New
                </button>
                {templateId && !isUniversalDefault && (
                  <button
                    type="button"
                    className={s.miniBtn}
                    disabled={busy}
                    onClick={() => void runAction(() => saveTemplateWith({ mode: "update", universal: true }))}
                  >
                    Set Default
                  </button>
                )}
                <button
                  type="button"
                  className={s.miniBtn}
                  disabled={busy || !templateId}
                  onClick={() => openTemplatePrompt("rename")}
                >
                  Rename
                </button>
                {templateId && (
                  <button
                    type="button"
                    className={s.miniDangerBtn}
                    disabled={busy}
                    onClick={() => {
                      const row = templates.find(t => t._id === templateId);
                      if (row) void deleteTemplate(row);
                    }}
                  >
                    Delete
                  </button>
                )}
                {isUniversalDefault && <span className={s.badge + " " + s.badgeOk}>★ Default</span>}
                {tplSavedNotice && <span className={s.tplSavedTag}>{tplSavedNotice}</span>}
              </div>

              {promptMode && (
                <div className={s.tplPromptRow}>
                  <span className={s.muted} style={{ fontWeight: 600 }}>
                    {promptMode === "new" ? "New template name:" : promptMode === "save_as" ? "Save copy as:" : "Rename to:"}
                  </span>
                  <input
                    type="text"
                    className={s.tplPromptInput}
                    maxLength={100}
                    autoFocus
                    value={nameInput}
                    onChange={e => { setNameInput(e.target.value); if (promptError) setPromptError(""); }}
                    onKeyDown={e => {
                      if (e.key === "Enter") { e.preventDefault(); void confirmTemplatePrompt(); }
                      if (e.key === "Escape") { e.preventDefault(); setPromptMode(""); setPromptError(""); }
                    }}
                  />
                  <button type="button" className={s.miniPrimaryBtn} disabled={!nameInput.trim() || busy} onClick={() => void confirmTemplatePrompt()}>
                    Save
                  </button>
                  <button type="button" className={s.miniBtn} onClick={() => { setPromptMode(""); setPromptError(""); }}>
                    Cancel
                  </button>
                </div>
              )}
              {promptError && <span className={s.tplErrText}>{promptError}</span>}
            </div>

            <div className={s.field}>
              <span className={s.fieldLabel}>4. Email subject</span>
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
              <span className={s.fieldLabel}>5. Message text</span>
              {media && (
                <div className={s.inlineMediaStrip}>
                  {media.kind === "video" ? (
                    <video src={media.url} preload="metadata" className={s.inlineMediaThumb} />
                  ) : (
                    <img src={media.url} alt="Attached media" className={s.inlineMediaThumb} />
                  )}
                  <div className={s.inlineMediaMeta}>
                    <strong style={{ fontSize: "0.82rem" }}>
                      {media.kind === "video" ? "Video attached" : "Image attached"} — message below sends as caption
                    </strong>
                    <span className={captionTooLong ? s.subjectWarn : s.muted}>
                      Caption length: {resolvedTextLength} / 1024 chars
                    </span>
                  </div>
                  <div className={s.inlineMediaActions}>
                    <button type="button" className={s.miniBtn} disabled={busy} onClick={() => setMediaOpen(true)}>
                      Change
                    </button>
                    <button
                      type="button"
                      className={s.miniBtn}
                      disabled={busy}
                      onClick={() => {
                        setMedia(null);
                        setPreview(null);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                </div>
              )}
              <VisualTextEditor
                ariaLabel="Offer campaign message text"
                mode="message"
                value={messageText}
                onChange={next => {
                  setMessageText(next);
                  setPreview(null);
                }}
                placeholder={media ? "Write the caption for your attached media…" : "Write your offer message here…"}
                minHeight={110}
                showUnderline={false}
                showOrderedList={false}
                disabled={busy}
                handleRef={editorRef}
                extraToolbar={
                  <div className={s.toolbarBtnGroup}>
                    <button
                      type="button"
                      className={s.miniBtn}
                      disabled={busy}
                      onClick={() => setMediaOpen(true)}
                    >
                      {media ? "Change media" : "+ Add media"}
                    </button>
                    <button
                      type="button"
                      className={s.miniBtn}
                      disabled={busy || !hasContent}
                      onClick={() => void runAction(previewMessage)}
                    >
                      Preview
                    </button>
                  </div>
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

            <div style={{ marginTop: 12, paddingTop: 12, borderTop: "1px solid #e2e8f0" }}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600, cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={repeatEnabled}
                  disabled={busy}
                  onChange={e => setRepeatEnabled(e.target.checked)}
                />
                Repeat campaign (auto-stop per recipient)
              </label>
              {repeatEnabled && (
                <div style={{ marginTop: 10, display: "grid", gap: 10, padding: 10, borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0" }}>
                  <div className={s.controls} style={{ gap: 10, flexWrap: "wrap" }}>
                    <label style={{ fontSize: 12, fontWeight: 600, display: "grid", gap: 4 }}>
                      Repeat every (days)
                      <input
                        type="number"
                        min={1}
                        max={90}
                        className={s.input}
                        style={{ width: 90 }}
                        value={repeatEveryDays}
                        disabled={busy}
                        onChange={e => setRepeatEveryDays(Math.max(1, Number(e.target.value) || 1))}
                      />
                    </label>
                    <label style={{ fontSize: 12, fontWeight: 600, display: "grid", gap: 4 }}>
                      Repeat limit
                      <select
                        className={s.input}
                        value={repeatLimitMode}
                        disabled={busy}
                        onChange={e => setRepeatLimitMode(e.target.value as "until_stopped" | "limited")}
                      >
                        <option value="limited">Limited sends</option>
                        <option value="until_stopped">Until stopped</option>
                      </select>
                    </label>
                    {repeatLimitMode === "limited" && (
                      <label style={{ fontSize: 12, fontWeight: 600, display: "grid", gap: 4 }}>
                        Max sends
                        <input
                          type="number"
                          min={1}
                          max={30}
                          className={s.input}
                          style={{ width: 90 }}
                          value={repeatMaxTimes}
                          disabled={busy}
                          onChange={e => setRepeatMaxTimes(Math.max(1, Number(e.target.value) || 1))}
                        />
                      </label>
                    )}
                  </div>
                  <div>
                    <span className={s.fieldLabel} style={{ fontSize: 12 }}>Auto-stop for recipient when:</span>
                    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 6 }}>
                      {[
                        ["payment.received", "Purchase / Payment"],
                        ["order.upi_pending", "UPI submitted"],
                        ["project.completed", "Project completed / cancelled"],
                        ["whatsapp.reply", "WhatsApp reply / Stop keyword"],
                      ].map(([key, label]) => (
                        <label key={key} style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, padding: "4px 8px", borderRadius: 8, border: "1px solid #cbd5e1", background: "#fff", cursor: "pointer" }}>
                          <input
                            type="checkbox"
                            checked={repeatStopOn.includes(key)}
                            disabled={busy}
                            onChange={e => setRepeatStopOn(curr => e.target.checked ? [...new Set([...curr, key])] : curr.filter(x => x !== key))}
                          />
                          <span>{label}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className={s.stopFooterBox}>
              <div className={s.cardHead}>
                <div>
                  <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 700, cursor: "pointer" }}>
                    <input
                      type="checkbox"
                      checked={includeStopFooter}
                      disabled={busy}
                      onChange={e => setIncludeStopFooter(e.target.checked)}
                    />
                    Include stop / unsubscribe instruction footer
                  </label>
                  <p className={s.muted} style={{ margin: "4px 0 0" }}>
                    {includeStopFooter
                      ? <>Will append: &ldquo;{optOut.whatsappText.split("{{trigger}}").join(optOut.trigger)}&rdquo;</>
                      : "Unchecked — stop instruction footer will NOT be added to this campaign."}
                  </p>
                </div>
                <button
                  type="button"
                  className={s.miniBtn}
                  onClick={() => setOptOutEditing(true)}
                >
                  Edit STOP footer
                </button>
              </div>
            </div>

            <div style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, background: "#f8fafc", border: "1px solid #e2e8f0", display: "grid", gap: 8 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
                <span style={{ fontSize: 12.5, fontWeight: 700, color: "#0f172a" }}>
                  6. Final Audience Check &amp; Frequency Protection
                </span>
                <button
                  type="button"
                  className={s.btnSecondary}
                  disabled={busy || eligibilityBusy || !groups.length}
                  onClick={() => void checkEligibilityFinal()}
                >
                  {eligibilityBusy ? "Processing…" : "Check Final Recipients"}
                </button>
              </div>
              {eligibility && (
                <span style={{ fontSize: 12.5, color: "#334155" }}>
                  Total in selected stages: <strong>{eligibility.totalInAudience}</strong>
                  {" · "}Will send: <strong>{eligibility.eligibleCount}</strong>
                  {" · "}Skipped: <strong>{eligibility.skippedAlreadySent + eligibility.skippedGap}</strong>
                  {(eligibility.skippedAlreadySent > 0 || eligibility.skippedGap > 0) && (
                    <> ({eligibility.skippedAlreadySent} already sent · {eligibility.skippedGap} within minimum gap)</>
                  )}
                </span>
              )}
              {eligibility?.isExtendedOffer && eligibility.priorCycleSentCount > 0 && deliveryFilterMode === "only_new" && (
                <div style={{ padding: "8px 10px", borderRadius: 8, background: "#eff6ff", border: "1px solid #bfdbfe", display: "grid", gap: 6 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: "#1e3a8a" }}>
                    Offer Extended — {eligibility.priorCycleSentCount} {eligibility.priorCycleSentCount === 1 ? "recipient" : "recipients"} already received this offer in the previous round
                  </span>
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: "#1e3a8a", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="offerRebootChoice"
                        checked={!rebootCycle}
                        disabled={busy}
                        onChange={() => setRebootCycle(false)}
                      />
                      Keep previous excluded (send only to new leads)
                    </label>
                    <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, fontWeight: 600, color: "#1e3a8a", cursor: "pointer" }}>
                      <input
                        type="radio"
                        name="offerRebootChoice"
                        checked={rebootCycle}
                        disabled={busy}
                        onChange={() => setRebootCycle(true)}
                      />
                      Fresh reboot for extended offer (treat as new for everyone)
                    </label>
                  </div>
                </div>
              )}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 600, cursor: "pointer" }}>
                  <input
                    type="radio"
                    name="deliveryFilterMode"
                    checked={deliveryFilterMode === "only_new"}
                    disabled={busy}
                    onChange={() => setDeliveryFilterMode("only_new")}
                  />
                  Exclude old clients (send to new or eligible only)
                </label>
                <label style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12.5, fontWeight: 500, cursor: "pointer", color: "#475569" }}>
                  <input
                    type="radio"
                    name="deliveryFilterMode"
                    checked={deliveryFilterMode === "ignore_limits"}
                    disabled={busy}
                    onChange={() => setDeliveryFilterMode("ignore_limits")}
                  />
                  Include old clients (send to everyone in selected stages)
                </label>
              </div>
              <p className={s.muted} style={{ margin: 0, fontSize: 11.5 }}>
                {deliveryFilterMode === "only_new"
                  ? frequencyEnabled
                    ? `Active rules: Maximum ${maxPerOffer} ${maxPerOffer === 1 ? "time" : "times"} per Offer and Package · ${minGapDays} ${minGapDays === 1 ? "day" : "days"} minimum gap between messages.`
                    : "Duplicate and gap protection is turned off; all eligible contacts in selected stages will receive this."
                  : "Override active: All eligible recipients in the selected stages will receive this campaign."}
              </p>
            </div>

            <div className={s.btnRow} style={{ alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 10 }}>
              <button
                type="button"
                className={s.btnPrimary}
                disabled={!canSend || (scheduleEnabled && !scheduleAt)}
                onClick={() => void runAction(sendCampaign)}
              >
                {busy ? "Working…" : scheduleEnabled ? "Schedule Campaign" : "Send Now"}
              </button>
              <span className={s.muted} style={{ margin: 0, fontSize: 12 }}>
                {deliveryFilterMode === "only_new"
                  ? frequencyEnabled
                    ? `Protection ON (Maximum ${maxPerOffer} per offer · ${minGapDays} ${minGapDays === 1 ? "day" : "days"} gap)`
                    : "Duplicate skip ON (gap limit off)"
                  : "Override ON: Sending to everyone in selected stages"}
              </span>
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
                  <div className={s.waBubble}>
                    {media && (
                      <div className={s.waBubbleMedia}>
                        {media.kind === "video" ? (
                          <video src={media.url} controls preload="metadata" />
                        ) : (
                          <img src={media.url} alt="WhatsApp media preview" />
                        )}
                      </div>
                    )}
                    {samplePreviewText ? (
                      <div>
                        <VisualText value={samplePreviewText} />
                        {sampleStopFooter ? (
                          <p style={{ marginTop: 10, marginBottom: 0, opacity: 0.8 }}>{sampleStopFooter}</p>
                        ) : null}
                      </div>
                    ) : media ? (
                      sampleStopFooter ? (
                        <p style={{ margin: 0, opacity: 0.8 }}>{sampleStopFooter}</p>
                      ) : null
                    ) : (
                      "Write a message to preview…"
                    )}
                  </div>
                )}
              </div>
            )}

            {channel !== "whatsapp" && (
              <div className={s.field}>
                <span className={s.fieldLabel}>Email</span>
                {preview ? (
                  <>
                    <span className={s.muted}>Subject: {preview.subject || samplePreviewSubject || "(no subject)"}</span>
                    <EmailPreview html={preview.html} />
                  </>
                ) : (
                  <div className={s.emailMock}>
                    <div className={s.emailHeader}>
                      <strong>Subject:</strong> {samplePreviewSubject || "(Email subject required)"}
                    </div>
                    <div className={s.emailBody}>
                      {media && (
                        <div className={s.emailPreviewMedia}>
                          {media.kind === "video" ? (
                            <video src={media.url} controls preload="metadata" />
                          ) : (
                            <img src={media.url} alt="Email media preview" />
                          )}
                        </div>
                      )}
                      {samplePreviewText ? <VisualText value={samplePreviewText} /> : media ? null : "Write a message to preview…"}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
            </div>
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
                          {["scheduled", "preparing", "ready"].includes(run.state) ? (
                            <button
                              type="button"
                              className={s.btnSecondary}
                              disabled={busy}
                              onClick={async () => {
                                const isActive = run.state !== "scheduled";
                                const ok = await confirm({
                                  title: isActive ? "Stop active campaign?" : "Cancel scheduled campaign?",
                                  message: isActive
                                    ? <>Stop <strong>&ldquo;{run.title}&rdquo;</strong> and cancel all remaining unsent messages?</>
                                    : <>Cancel scheduled campaign <strong>&ldquo;{run.title}&rdquo;</strong>?</>,
                                  confirmLabel: isActive ? "Stop campaign" : "Cancel campaign",
                                });
                                if (!ok) return;
                                void runAction(async () => {
                                  const res = await broadcastApi<{ message: string }>(`history/${run.id}/cancel`, "POST", {});
                                  setNotice(res.message);
                                  await loadSaved();
                                  if (selectedRunId === run.id) void loadRecipients(run.id, 1);
                                });
                              }}
                            >
                              {run.state === "scheduled" ? "Cancel" : "Stop"}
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
      {autoPublishEditing && (
        <div className={s.modalBackdrop} role="dialog" aria-modal="true" aria-label="Edit Auto-Send Settings" onClick={() => setAutoPublishEditing(false)}>
          <div className={s.modalDialog} onClick={e => e.stopPropagation()}>
            <div className={s.modalHead}>
              <div>
                <h3 className={s.cardTitle}>Auto-Send on Offer Publish</h3>
                <p className={s.muted} style={{ margin: 0 }}>
                  Automatically notify Offer Subscribers when a new offer is published.
                </p>
              </div>
              <ModalCloseButton onClick={() => setAutoPublishEditing(false)} />
            </div>
            <div className={s.modalBody}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={autoPublish.enabled}
                  disabled={autoPublishBusy}
                  onChange={e => void saveAutoPublish({ ...autoPublish, enabled: e.target.checked })}
                />
                {autoPublish.enabled ? "Enabled" : "Disabled"}
              </label>
              <div className={s.field} style={{ margin: 0 }}>
                <span className={s.fieldLabel}>Template Rule</span>
                <CapsuleSelect
                  ariaLabel="Auto-publish template rule"
                  value={autoPublish.rule}
                  disabled={autoPublishBusy || !autoPublish.enabled}
                  onChange={value => void saveAutoPublish({ ...autoPublish, rule: value as AutoPublishSettings["rule"] })}
                  options={[
                    { value: "offer_or_universal", label: "Offer's recent template (fallback: Universal Default)" },
                    { value: "force_universal", label: "Force Universal Default for all offers" },
                  ]}
                />
              </div>
              <div className={s.field} style={{ margin: 0 }}>
                <span className={s.fieldLabel}>Delivery Channel</span>
                <CapsuleSelect
                  ariaLabel="Auto-publish delivery channel"
                  value={autoPublish.channel}
                  disabled={autoPublishBusy || !autoPublish.enabled}
                  onChange={value => void saveAutoPublish({ ...autoPublish, channel: value as AutoPublishSettings["channel"] })}
                  options={[
                    { value: "both", label: "Both (Email + WhatsApp)" },
                    { value: "whatsapp", label: "WhatsApp only" },
                    { value: "email", label: "Email only" },
                  ]}
                />
              </div>
            </div>
            <div className={s.btnRow} style={{ justifyContent: "flex-end" }}>
              <button type="button" className={s.btnSecondary} onClick={() => setAutoPublishEditing(false)}>
                Done
              </button>
            </div>
          </div>
        </div>
      )}
      {optOutEditing && (
        <div className={s.modalBackdrop} role="dialog" aria-modal="true" aria-label="Edit Opt-Out Footer" onClick={() => !optOutBusy && setOptOutEditing(false)}>
          <div className={s.modalDialog} onClick={e => e.stopPropagation()}>
            <div className={s.modalHead}>
              <div>
                <h3 className={s.cardTitle}>Opt-Out &amp; Unsubscribe Footer</h3>
                <p className={s.muted} style={{ margin: 0 }}>
                  Automatically appended to every Offer Campaign (WhatsApp &amp; Email).
                </p>
              </div>
              <ModalCloseButton disabled={optOutBusy} onClick={() => setOptOutEditing(false)} />
            </div>
            <div className={s.modalBody}>
              <label className={s.field} style={{ margin: 0 }}>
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
              <label className={s.field} style={{ margin: 0 }}>
                <span className={s.fieldLabel}>WhatsApp Footer (use {"{{trigger}}"})</span>
                <input
                  className={s.input}
                  value={optOut.whatsappText}
                  disabled={optOutBusy}
                  maxLength={300}
                  onChange={e => setOptOut(prev => ({ ...prev, whatsappText: e.target.value }))}
                />
              </label>
              <label className={s.field} style={{ margin: 0 }}>
                <span className={s.fieldLabel}>WhatsApp Confirmation Reply</span>
                <input
                  className={s.input}
                  value={optOut.confirmText}
                  disabled={optOutBusy}
                  maxLength={300}
                  onChange={e => setOptOut(prev => ({ ...prev, confirmText: e.target.value }))}
                />
              </label>
              <label className={s.field} style={{ margin: 0 }}>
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
            <div className={s.btnRow} style={{ justifyContent: "flex-end" }}>
              <button type="button" className={s.btnSecondary} disabled={optOutBusy} onClick={() => setOptOutEditing(false)}>
                Cancel
              </button>
              <button type="button" className={s.btnPrimary} disabled={optOutBusy} onClick={() => void saveOptOut()}>
                {optOutBusy ? "Saving…" : "Save Opt-Out Footer"}
              </button>
            </div>
          </div>
        </div>
      )}
      {optInEditing && (
        <div className={s.modalBackdrop} role="dialog" aria-modal="true" aria-label="Edit Subscribe Invite" onClick={() => !optInBusy && setOptInEditing(false)}>
          <div className={s.modalDialog} onClick={e => e.stopPropagation()}>
            <div className={s.modalHead}>
              <div>
                <h3 className={s.cardTitle}>Opt-In &amp; Subscribe Invite</h3>
                <p className={s.muted} style={{ margin: 0 }}>
                  WhatsApp keyword reply + 1-tap link invite settings.
                </p>
              </div>
              <ModalCloseButton disabled={optInBusy} onClick={() => setOptInEditing(false)} />
            </div>
            <div className={s.modalBody}>
              <label className={s.field} style={{ margin: 0 }}>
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
              <label className={s.field} style={{ margin: 0 }}>
                <span className={s.fieldLabel}>Invite Text (use {"{{trigger}}"} &amp; {"{{url}}"})</span>
                <input
                  className={s.input}
                  value={optIn.inviteText}
                  disabled={optInBusy}
                  maxLength={400}
                  onChange={e => setOptIn(prev => ({ ...prev, inviteText: e.target.value }))}
                />
              </label>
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
            </div>
            <div className={s.btnRow} style={{ justifyContent: "flex-end" }}>
              <button type="button" className={s.btnSecondary} disabled={optInBusy} onClick={() => setOptInEditing(false)}>
                Cancel
              </button>
              <button type="button" className={s.btnPrimary} disabled={optInBusy} onClick={() => void saveOptIn()}>
                {optInBusy ? "Saving…" : "Save Subscribe Invite"}
              </button>
            </div>
          </div>
        </div>
      )}
      {frequencyEditing && (
        <div className={s.modalBackdrop} role="dialog" aria-modal="true" aria-label="Edit Frequency & Repeat Limits" onClick={() => setFrequencyEditing(false)}>
          <div className={s.modalDialog} onClick={e => e.stopPropagation()}>
            <div className={s.modalHead}>
              <div>
                <h3 className={s.cardTitle}>Frequency &amp; Repeat Limit Rules</h3>
                <p className={s.muted} style={{ margin: 0 }}>
                  Prevent duplicate sends to old recipients and control minimum gap between messages.
                </p>
              </div>
              <ModalCloseButton onClick={() => setFrequencyEditing(false)} />
            </div>
            <div className={s.modalBody}>
              <label style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 13, fontWeight: 600 }}>
                <input
                  type="checkbox"
                  checked={frequencyEnabled}
                  onChange={e => setFrequencyEnabled(e.target.checked)}
                />
                {frequencyEnabled ? "Protection Enabled" : "Protection Disabled"}
              </label>

              <div className={s.field} style={{ margin: 0 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className={s.fieldLabel}>1. Same offer limit per person</span>
                  <button
                    type="button"
                    aria-label="Info about same offer limit"
                    title="How many times the same offer can go to one person"
                    onClick={() => setFrequencyInfoKey(curr => curr === "offer" ? null : "offer")}
                    style={{ width: 20, height: 20, borderRadius: "50%", border: "1px solid #cbd5e1", background: frequencyInfoKey === "offer" ? "#0f172a" : "#f8fafc", color: frequencyInfoKey === "offer" ? "#fff" : "#475569", fontSize: 11, fontWeight: 700, cursor: "pointer", lineHeight: "18px", textAlign: "center", padding: 0 }}
                  >
                    i
                  </button>
                </div>
                <p className={s.muted} style={{ margin: "2px 0 6px", fontSize: 12 }}>
                  Stops the same offer from going twice to old clients when you re-run a stage.
                </p>
                {frequencyInfoKey === "offer" && (
                  <p style={{ margin: "0 0 6px", padding: "6px 10px", borderRadius: 8, background: "#eff6ff", border: "1px solid #bfdbfe", fontSize: 12, color: "#1e3a8a" }}>
                    Example: If set to <strong>1</strong> and 50 people already received Diwali Offer, adding 10 new people and re-running will send only to the 10 new people.
                  </p>
                )}
                <input
                  type="number"
                  min={1}
                  max={10}
                  className={s.input}
                  disabled={!frequencyEnabled}
                  value={maxPerOffer}
                  onChange={e => setMaxPerOffer(Math.max(1, Math.min(10, Number(e.target.value) || 1)))}
                />
              </div>

              <div className={s.field} style={{ margin: 0 }}>
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <span className={s.fieldLabel}>2. Minimum gap between messages (days)</span>
                  <button
                    type="button"
                    aria-label="Info about minimum gap between messages"
                    title="Minimum wait days before sending another campaign to the same person"
                    onClick={() => setFrequencyInfoKey(curr => curr === "gap" ? null : "gap")}
                    style={{ width: 20, height: 20, borderRadius: "50%", border: "1px solid #cbd5e1", background: frequencyInfoKey === "gap" ? "#0f172a" : "#f8fafc", color: frequencyInfoKey === "gap" ? "#fff" : "#475569", fontSize: 11, fontWeight: 700, cursor: "pointer", lineHeight: "18px", textAlign: "center", padding: 0 }}
                  >
                    i
                  </button>
                </div>
                <p className={s.muted} style={{ margin: "2px 0 6px", fontSize: 12 }}>
                  Wait days before the same person can receive another campaign message.
                </p>
                {frequencyInfoKey === "gap" && (
                  <p style={{ margin: "0 0 6px", padding: "6px 10px", borderRadius: 8, background: "#eff6ff", border: "1px solid #bfdbfe", fontSize: 12, color: "#1e3a8a" }}>
                    Example: If set to <strong>7</strong> and someone received a campaign today, no other campaign will go to them for the next 7 days.
                  </p>
                )}
                <input
                  type="number"
                  min={0}
                  max={90}
                  className={s.input}
                  disabled={!frequencyEnabled}
                  value={minGapDays}
                  onChange={e => setMinGapDays(Math.max(0, Math.min(90, Number(e.target.value) || 0)))}
                />
              </div>
            </div>
            <div className={s.btnRow} style={{ justifyContent: "flex-end" }}>
              <button type="button" className={s.btnSecondary} disabled={frequencyBusy} onClick={() => setFrequencyEditing(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={s.btnPrimary}
                disabled={frequencyBusy}
                onClick={() => void saveFrequencyRules({ enabled: frequencyEnabled, maxPerOffer, minGapDays }, true)}
              >
                {frequencyBusy ? "Saving…" : "Save Limit Rules"}
              </button>
            </div>
          </div>
        </div>
      )}
      <OfferTargetsModal
        offer={
          targetModalOpen && selectedOffer
            ? (() => {
                const end = selectedOffer.endsAt ? Date.parse(selectedOffer.endsAt) : NaN;
                const running = selectedOffer.status === "published" && (!selectedOffer.endsAt || (Number.isFinite(end) && end > Date.now()));
                return {
                  slug: selectedOffer.slug,
                  title: selectedOffer.title,
                  running,
                  ended: selectedOffer.status === "published" && !running,
                };
              })()
            : null
        }
        portalUrl={portalUrl}
        onClose={() => setTargetModalOpen(false)}
        onChanged={() => {
          if (selectedOfferSlug) void loadOfferTargetCount(selectedOfferSlug);
          void loadAudiences();
        }}
      />
    </div>
  );
}
