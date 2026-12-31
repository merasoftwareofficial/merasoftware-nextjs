"use client";

import type { JSONContent } from "@tiptap/core";
import type { TemplateVariable } from "@/lib/email-control-types";

export type ExcludedCounts = {
  invalidPhone: number;
  duplicatePhone: number;
  noName: number;
  doNotDisturb?: number;
  invalidEmail?: number;
  duplicateEmail?: number;
};

export type AudienceSummary = {
  count: number;
  total: number;
  whatsappCount?: number;
  emailCount?: number;
  excluded: ExcludedCounts;
};

export type BroadcastGroup = AudienceSummary & {
  kind?: "leads" | "clients";
  blocked?: boolean;
  id: string;
  label: string;
};

export type BroadcastCatalog = {
  channel?: string;
  defaultChannel?: string;
  selected?: AudienceSummary | null;
  groups: BroadcastGroup[];
  fields: TemplateVariable[];
  jobsEnabled: boolean;
  stopped: string | null;
};

export type BroadcastMedia = {
  id: string;
  url: string;
  kind: "image" | "video";
  bytes: number;
  format: string;
  publicId: string;
  assetId: string;
};

export type BroadcastTemplate = {
  _id: string;
  name: string;
  purpose?: "legacy" | "broadcast" | "offer_campaign";
  offerSlug?: string;
  isUniversalDefault?: boolean;
  updatedAt?: string;
  doc: JSONContent;
  media?: BroadcastMedia | null;
  caption?: JSONContent | null;
  subject?: string;
  position?: "before" | "after";
};

export type AutoPublishSettings = {
  enabled: boolean;
  rule: "offer_or_universal" | "force_universal";
  channel: "whatsapp" | "email" | "both";
};

export type OptOutSettings = {
  trigger: string;
  whatsappText: string;
  emailText: string;
  confirmText: string;
};

export type OptInSettings = {
  trigger: string;
  welcomeText: string;
  inviteText: string;
};

export type FrequencySettings = {
  enabled: boolean;
  maxPerOffer: number;
  minGapDays: number;
};

export type EligibilityPreview = {
  totalInAudience: number;
  eligibleBeforeRules: number;
  eligibleCount: number;
  skippedAlreadySent: number;
  skippedGap: number;
  activeCycle: number;
  effectiveCycle: number;
  isExtendedOffer: boolean;
  priorCycleSentCount: number;
};

export type BroadcastRun = {
  id: string;
  audience: string;
  channel?: string;
  title: string;
  state: string;
  scheduledAt?: string | null;
  total: number;
  createdAt: string;
  counts: Record<string, number>;
  excluded?: Record<string, number>;
};

export type BroadcastPreviewResult = {
  html: string;
  subject?: string;
  parts?: { text: string; html: string; media?: BroadcastMedia }[];
};

export type BroadcastRecipientRow = {
  _id: string;
  phone?: string;
  email?: string;
  channel?: string;
  part?: number;
  parts?: number;
  state: string;
  reason?: string;
  sentAt?: string;
};

export type BroadcastRecipientResults = {
  rows: BroadcastRecipientRow[];
  page: number;
  pages: number;
  total: number;
};

export type SubscriberItem = {
  leadId: string;
  name: string;
  nameConfirmed: boolean;
  kind: "Lead" | "Client";
  status: string;
  phone: string;
  altPhone: string;
  email: string;
  offerSubscribedAt: string | null;
  eligible: boolean;
  eligibility: string;
};

export type SubscribersResult = {
  items: SubscriberItem[];
  total: number;
  page: number;
  totalPages: number;
  limit: number;
  group: string;
  channel: string;
};

export type TestSendResult = {
  whatsappQueued: number;
  emailSent: boolean;
  testPhone: string | null;
  testEmail: string | null;
};

export async function broadcastApi<T>(
  path: string,
  method = "GET",
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(`/api/broadcast/${path}`, {
    method,
    signal,
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Broadcast request failed.");
  return result.data;
}

export function broadcastErrorText(error: unknown): string {
  return error instanceof Error ? error.message : "Request failed.";
}
