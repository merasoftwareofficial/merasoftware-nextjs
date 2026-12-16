"use client";

import { CapsuleSelect } from "@/components/capsule-select";
import { ConfirmDialog, DeleteIconButton, ModalCloseButton, useConfirmDialog } from "@/components/admin-confirm-dialog";
import { VisualText, VisualTextEditor, type VisualTextEditorHandle } from "@/components/visual-text-editor";
import { useUnsavedGuard } from "@/components/unsaved-guard";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCommunicationRefresh } from "@/lib/communication-live";
import { Loader } from "@/app/admin/email-control/loader";
import { NumberInput } from "@/components/number-input";
import type {
  ActionPackageOption,
  ActionsData,
  ConditionCatalogItem,
  SystemActionCatalogItem,
  SystemActionControlDef,
} from "./action-rule-helpers";
import s from "./automated-message.module.css";
import {
  buildWorkCatalog, CONDITIONS, defaultReminderTiming,
  formatPlaceholdersReference,
  getApplicableBaseDates, getApplicableConditions, getApplicableSystemActions,
  MAX_CHAIN_DEPTH, PACKAGE_SCOPES, PLACEHOLDERS,
  timingPositionLabel,
  type BaseDate, type Channel, type InstantAudience, type MessageMode,
  type PackageScopeMode, type PackageStage, type PackageTimingKind, type ReminderAudience, type RepeatMode,
  type TimingMode, type TimingPos, type Unit, type WorkFolder, type WorkItem,
} from "./automated-message-options";

/**
 * Automated message system — Single-Form End-to-End Trail (SSOT).
 * Compact, zero-blink UI with searchable multi-select comboboxes & segmented controls.
 */

type TimingSlot = { amount: number; unit: Unit; pos: TimingPos; packageStage?: PackageStage };
type MessageStep = TimingSlot & { libraryId?: string; libraryName?: string; channel: Channel; subject: string; text: string };
type TemplateItem = { id: string; name: string; channel: Channel; subject: string; text: string; isDefault: boolean };
type SingleMsg = { channel: Channel; subject: string; text: string; templates: TemplateItem[] };

type LibraryKind = "template" | "reminder";
type LibraryAudience = "client" | "admin" | "both";
type LibraryItem = {
  id: string;
  kind: LibraryKind;
  audience: LibraryAudience;
  name: string;
  channel: Channel;
  subject: string;
  text: string;
};

type LibraryOpResult = { ok: boolean; error?: string };
type MessageLibraryCtxValue = {
  items: LibraryItem[];
  upsertItem: (item: LibraryItem) => Promise<LibraryOpResult>;
  renameItem: (id: string, name: string, audience?: LibraryAudience) => Promise<LibraryOpResult>;
  deleteItem: (id: string) => Promise<LibraryOpResult>;
};

const MessageLibraryContext = createContext<MessageLibraryCtxValue>({
  items: [],
  upsertItem: async () => ({ ok: true }),
  renameItem: async () => ({ ok: true }),
  deleteItem: async () => ({ ok: true }),
});

function useMessageLibrary() {
  return useContext(MessageLibraryContext);
}

function filterLibraryItems(items: LibraryItem[], kind: LibraryKind, filter: LibraryAudience): LibraryItem[] {
  return items.filter(item => {
    if (item.kind !== kind) return false;
    if (filter === "both") return true;
    return item.audience === filter || item.audience === "both";
  });
}
type InstantBlockState = {
  audience: InstantAudience;
  client: SingleMsg;
  admin: SingleMsg;
  systemActions?: SystemActionItem[];
  conditionPolicy?: "package_default" | "force_trail";
  condition?: string;
  conditionValue?: number;
  conditions?: string[];
  conditionValues?: Record<string, number>;
};

type StopChain = {
  instant: InstantBlockState;
  reminders: Reminder[];
};

type SystemActionItem = {
  key: string;
  config: Record<string, string | number | boolean>;
};

type TimeoutConfig = {
  enabled: boolean;
  conditionPolicy?: "package_default" | "force_trail";
  afterDays: number;
  condition: string;
  conditionValue: number;
  actions: SystemActionItem[];
  nextStageId: number | null;
};

type RepeatTimezoneMode = "ist" | "client_local";

type Reminder = {
  id: number;
  startTrigger: string;
  audience: ReminderAudience;
  clientMode: MessageMode;
  adminMode: MessageMode;
  clientSteps: MessageStep[];
  adminSteps: MessageStep[];
  repeatMode: RepeatMode;
  repeatForDays: number;
  repeatEveryDays: number;
  repeatEveryHours?: number;
  repeatPerDay: number;
  repeatWindowStart?: string;
  repeatWindowEnd?: string;
  repeatTimezone?: RepeatTimezoneMode;
  timingMode?: TimingMode;
  countDaysFrom: BaseDate;
  conditionPolicy?: "package_default" | "force_trail";
  condition: string;
  conditionValue: number;
  conditions?: string[];
  conditionValues?: Record<string, number>;
  stopOn: string[];
  onTimeout?: TimeoutConfig;
  stopChains: Record<string, StopChain>;
};

type TrailStage = {
  id: number;
  source?: "trigger" | "previous_timeout";
  parentStageId?: number;
  triggers: string[];
  onStartActions?: SystemActionItem[];
  onStartConditionPolicy?: "package_default" | "force_trail";
  instant: InstantBlockState;
  reminders?: Reminder[];
  reminder: Reminder | null;
  migratedLegacy?: MigratedLegacyMeta;
};

function stageRemindersOf(stage: Pick<TrailStage, "reminders" | "reminder"> | null | undefined): Reminder[] {
  if (!stage) return [];
  if (Array.isArray(stage.reminders)) return stage.reminders;
  return stage.reminder ? [stage.reminder] : [];
}

type SubStageEntry = {
  stage: TrailStage;
  code: string;
  label: string;
  siblingIndex: number;
  siblingCount: number;
};

/**
 * SSOT Stage Hierarchy Builder:
 * - Main stages = Stage 1 (rootId 0) + independent trigger stages (`source !== "previous_timeout"`).
 * - Sub-stages = `previous_timeout` stages grouped recursively under their owning main stage (`1.1`, `1.2`, `2.1`...).
 * Used consistently by the form cards, left Outline sidebar, and "Target stage" dropdown.
 */
function buildStageHierarchy(stages: TrailStage[] = []): {
  triggerStages: TrailStage[];
  subStagesByRoot: Map<number, SubStageEntry[]>;
  labelById: Map<number, string>;
} {
  const triggerStages = stages.filter(st => st.source !== "previous_timeout");
  const timeoutStages = stages.filter(st => st.source === "previous_timeout");
  const rootIdSet = new Set<number>([0, ...triggerStages.map(st => st.id)]);
  const stageById = new Map<number, TrailStage>(stages.map(st => [st.id, st]));

  const resolveRootId = (st: TrailStage): number => {
    const visited = new Set<number>([st.id]);
    let currParent = st.parentStageId ?? 0;
    while (!rootIdSet.has(currParent)) {
      if (visited.has(currParent)) return 0;
      visited.add(currParent);
      const parentObj = stageById.get(currParent);
      if (!parentObj) return 0;
      currParent = parentObj.parentStageId ?? 0;
    }
    return currParent;
  };

  const mainNumberByRoot = new Map<number, number>([[0, 1]]);
  triggerStages.forEach((st, idx) => mainNumberByRoot.set(st.id, idx + 2));

  const siblingsByParent = new Map<number, TrailStage[]>();
  for (const st of timeoutStages) {
    const pid = st.parentStageId ?? 0;
    const list = siblingsByParent.get(pid) || [];
    list.push(st);
    siblingsByParent.set(pid, list);
  }

  const subStagesByRoot = new Map<number, SubStageEntry[]>();
  const labelById = new Map<number, string>();
  const buckets = new Map<number, TrailStage[]>();
  for (const st of timeoutStages) {
    const rId = resolveRootId(st);
    const list = buckets.get(rId) || [];
    list.push(st);
    buckets.set(rId, list);
  }

  for (const [rId, list] of buckets.entries()) {
    const mainNum = mainNumberByRoot.get(rId) ?? 1;
    const entries: SubStageEntry[] = list.map((st, idx) => {
      const code = `${mainNum}.${idx + 1}`;
      const label = `Sub-stage ${code}`;
      labelById.set(st.id, label);
      const sibs = siblingsByParent.get(st.parentStageId ?? 0) || [st];
      return {
        stage: st,
        code,
        label,
        siblingIndex: sibs.findIndex(item => item.id === st.id),
        siblingCount: sibs.length,
      };
    });
    subStagesByRoot.set(rId, entries);
  }

  return { triggerStages, subStagesByRoot, labelById };
}

type QuickSaveResult = { ok: boolean; message?: string };

type TriggerBadgeInfo = { hasTemplate: boolean; hasReminder: boolean; hasLegacy: boolean };
type MigratedLegacyMeta = { events: string[]; templateIds: string[]; ruleIds: string[] };
type LegacyPullPayload = {
  clientTemplates: TemplateItem[];
  adminTemplates: TemplateItem[];
  reminders: Partial<Reminder>[];
  control?: "auto" | "review";
  adminActionControl?: "auto" | "review" | "off";
  userActionControl?: "auto" | "review" | "off";
  events: string[];
  templateIds: string[];
  ruleIds: string[];
};

type TrailForm = {
  _id?: string;
  triggers: string[];
  scope: PackageScopeMode | "";
  selectedPackages: string[];
  overrideUniversal: boolean;
  conditionPolicy?: "package_default" | "force_trail";
  instant: InstantBlockState;
  reminders: Reminder[];
  stages: TrailStage[];
  enabled?: boolean;
  control?: "auto" | "review" | "off";
  adminActionControl?: "auto" | "review" | "off";
  userActionControl?: "auto" | "review" | "off";
  migratedLegacy?: MigratedLegacyMeta;
};

type ComboOption = { key: string; label: string; group: string; sub?: string; badges?: ("T" | "R" | "L")[] };

function newObjectIdHex(): string {
  const bytes = new Uint8Array(12);
  const nowSec = Math.floor(Date.now() / 1000);
  bytes[0] = (nowSec >>> 24) & 0xff;
  bytes[1] = (nowSec >>> 16) & 0xff;
  bytes[2] = (nowSec >>> 8) & 0xff;
  bytes[3] = nowSec & 0xff;
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes.subarray(4));
  } else {
    for (let i = 4; i < 12; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

const isHexObjectId = (id: unknown): id is string => typeof id === "string" && /^[a-f\d]{24}$/i.test(id);

const blankTemplate = (name = "Default", isDefault = true, base?: Partial<Pick<TemplateItem, "channel" | "subject" | "text">>): TemplateItem => ({
  id: newObjectIdHex(),
  name,
  channel: base?.channel === "email" || base?.channel === "both" ? base.channel : "whatsapp",
  subject: typeof base?.subject === "string" ? base.subject : "",
  text: typeof base?.text === "string" ? base.text : "",
  isDefault,
});

function syncSingleMsg(templates: TemplateItem[]): SingleMsg {
  const list = templates.length ? templates : [blankTemplate("Default", true)];
  const defIdx = list.findIndex(t => t.isDefault);
  const effectiveIdx = defIdx >= 0 ? defIdx : 0;
  const normalized = list.map((t, i) => ({ ...t, isDefault: i === effectiveIdx }));
  const def = normalized[effectiveIdx];
  return {
    channel: def.channel,
    subject: def.subject,
    text: def.text,
    templates: normalized,
  };
}

const blankMsg = (): SingleMsg => syncSingleMsg([blankTemplate("Default", true)]);
const blankStep = (pos: TimingPos = "before", amount = 3, unit: Unit = "days"): MessageStep => ({
  amount, unit, pos, channel: "whatsapp", subject: "", text: "",
});
const blankInstant = (audience: InstantAudience = "off"): InstantBlockState => ({
  audience, client: blankMsg(), admin: blankMsg(),
});

const CONFLICTING_PAID_CONDS = new Set(["unpaid", "pending_approval", "installment_due"]);

function normalizeConditionsList(rawConditions: unknown, fallbackCondition = "any"): string[] {
  const arr = Array.isArray(rawConditions)
    ? rawConditions.filter((k): k is string => typeof k === "string" && Boolean(k.trim())).map(k => k.trim())
    : [];
  const base = arr.length ? arr : [typeof fallbackCondition === "string" && fallbackCondition.trim() ? fallbackCondition.trim() : "any"];
  const specific = [...new Set(base.filter(k => k !== "any" && k !== "anytime"))];
  return specific.length ? specific : ["any"];
}

function normalizeConditionValues(
  rawValues: unknown,
  primaryCondition: string,
  primaryValue: number,
): Record<string, number> {
  const out: Record<string, number> = {};
  if (rawValues && typeof rawValues === "object") {
    for (const [k, v] of Object.entries(rawValues as Record<string, unknown>)) {
      if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(0, v);
    }
  }
  if (primaryCondition && primaryCondition !== "any" && out[primaryCondition] === undefined) {
    out[primaryCondition] = Math.max(0, primaryValue);
  }
  return out;
}

function mergeMultiConditions(prev: string[], nextRaw: string[]): string[] {
  const cleaned = [...new Set(nextRaw.map(k => k.trim()).filter(Boolean))];
  if (!cleaned.length) return ["any"];
  const added = cleaned.filter(k => !prev.includes(k));
  if (added.includes("any")) return ["any"];
  let specific = cleaned.filter(k => k !== "any");
  if (!specific.length) return ["any"];
  if (added.includes("paid")) {
    specific = specific.filter(k => !CONFLICTING_PAID_CONDS.has(k));
  } else if (added.some(k => CONFLICTING_PAID_CONDS.has(k))) {
    specific = specific.filter(k => k !== "paid");
  }
  return specific.length ? specific : ["any"];
}

const InfoTip = ({ text }: { text: string }) => (
  <span title={text} aria-label={text} style={{ opacity: 0.72, cursor: "help", marginLeft: 4 }}>
    ⓘ
  </span>
);

let nextId = 1;
const newReminder = (defaultStops: string[] = [], triggerKey?: string): Reminder => {
  const timing = defaultReminderTiming(triggerKey);
  const isPaymentDue = triggerKey === "invoice.created";
  const isDueAnchored = timing.countDaysFrom !== "trigger_date";
  return {
    id: nextId++,
    startTrigger: "__main__",
    audience: "client",
    clientMode: "separate",
    adminMode: "separate",
    clientSteps: [blankStep(timing.pos, timing.amount, timing.unit)],
    adminSteps: [blankStep(timing.pos, timing.amount, timing.unit)],
    repeatMode: "off",
    repeatForDays: 7,
    repeatEveryDays: 2,
    repeatEveryHours: 1,
    repeatPerDay: 1,
    repeatWindowStart: "",
    repeatWindowEnd: "",
    repeatTimezone: "ist",
    countDaysFrom: timing.countDaysFrom,
    condition: isPaymentDue ? "unpaid" : "any",
    conditionValue: 50,
    conditions: [isPaymentDue ? "unpaid" : "any"],
    conditionValues: {},
    stopOn: [...defaultStops],
    onTimeout: {
      enabled: false,
      afterDays: 0,
      condition: isPaymentDue ? "unpaid" : "not_stopped",
      conditionValue: 50,
      actions: [],
      nextStageId: null,
    },
    stopChains: {},
  };
};

const newTrailStage = (mode: "template" | "reminder", prefillTriggers: string[], defaultStops: string[] = []): TrailStage => {
  const firstRem = mode === "reminder" ? newReminder(defaultStops, prefillTriggers[0]) : null;
  return {
    id: nextId++,
    triggers: [...prefillTriggers],
    instant: blankInstant(mode === "template" ? "client" : "off"),
    reminders: firstRem ? [firstRem] : [],
    reminder: firstRem,
  };
};

const emptyForm = (): TrailForm => ({
  triggers: [],
  scope: "",
  selectedPackages: [],
  overrideUniversal: true,
  conditionPolicy: "package_default",
  instant: blankInstant("client"),
  reminders: [],
  stages: [],
});

function normalizeMsg(raw: Partial<SingleMsg> | null | undefined): SingleMsg {
  if (Array.isArray(raw?.templates) && raw.templates.length > 0) {
    const items: TemplateItem[] = raw.templates.map((item, idx) => {
      const t = (item && typeof item === "object" ? item : {}) as Partial<TemplateItem>;
      return {
        id: isHexObjectId(t.id) ? t.id : newObjectIdHex(),
        name: typeof t.name === "string" && t.name.trim() ? t.name.trim() : (idx === 0 ? "Default" : `Template ${idx + 1}`),
        channel: t.channel === "email" || t.channel === "both" ? t.channel : "whatsapp",
        subject: typeof t.subject === "string" ? t.subject : "",
        text: typeof t.text === "string" ? t.text : "",
        isDefault: Boolean(t.isDefault),
      };
    });
    return syncSingleMsg(items);
  }
  return syncSingleMsg([blankTemplate("Default", true, {
    channel: raw?.channel === "email" || raw?.channel === "both" ? raw.channel : "whatsapp",
    subject: typeof raw?.subject === "string" ? raw.subject : "",
    text: typeof raw?.text === "string" ? raw.text : "",
  })]);
}

function normalizeInstant(raw: Partial<InstantBlockState> | null | undefined): InstantBlockState {
  const aud = raw?.audience;
  const condStr = typeof raw?.condition === "string" && raw.condition ? raw.condition : "any";
  const condVal = typeof raw?.conditionValue === "number" && Number.isFinite(raw.conditionValue) ? Math.max(0, raw.conditionValue) : 50;
  const conditions = normalizeConditionsList(raw?.conditions, condStr);
  const conditionValues = normalizeConditionValues(raw?.conditionValues, condStr, condVal);
  return {
    audience: aud === "client" || aud === "admin" || aud === "both" ? aud : "off",
    conditionPolicy: raw?.conditionPolicy === "force_trail" ? "force_trail" : "package_default",
    client: normalizeMsg(raw?.client),
    admin: normalizeMsg(raw?.admin),
    systemActions: normalizeSystemActions(raw?.systemActions).filter(a => a.key !== "stage.continue"),
    condition: conditions[0] || "any",
    conditionValue: conditionValues[conditions[0]] ?? condVal,
    conditions,
    conditionValues,
  };
}

function normalizeSteps(raw: unknown): MessageStep[] {
  if (!Array.isArray(raw) || raw.length === 0) return [blankStep("before", 3)];
  return raw.map(item => {
    const st = (item && typeof item === "object" ? item : {}) as Partial<MessageStep>;
    return {
      ...(typeof st.libraryId === "string" && st.libraryId.trim() ? { libraryId: st.libraryId.trim() } : {}),
      ...(typeof st.libraryName === "string" && st.libraryName.trim() ? { libraryName: st.libraryName.trim() } : {}),
      amount: typeof st.amount === "number" && Number.isFinite(st.amount) ? Math.max(0, st.amount) : 3,
      unit: st.unit === "hours" ? "hours" : "days",
      pos: st.pos === "on" || st.pos === "after" ? st.pos : "before",
      packageStage: st.packageStage === "pre_due" || st.packageStage === "on_due" || st.packageStage === "grace" || st.packageStage === "pre_deactivation" || st.packageStage === "on_deactivation" ? st.packageStage : "on_due",
      channel: st.channel === "email" || st.channel === "both" ? st.channel : "whatsapp",
      subject: typeof st.subject === "string" ? st.subject : "",
      text: typeof st.text === "string" ? st.text : "",
    };
  });
}

const defaultTimeoutConfig = (fallbackDays = 5): TimeoutConfig => ({
  enabled: false,
  conditionPolicy: "package_default",
  afterDays: fallbackDays,
  condition: "not_stopped",
  conditionValue: 50,
  actions: [],
  nextStageId: null,
});

function normalizeSystemActions(raw: unknown): SystemActionItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SystemActionItem[] = [];
  for (const item of raw.slice(0, 5)) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { key?: unknown; config?: unknown };
    const key = typeof obj.key === "string" ? obj.key.trim() : "";
    if (!key) continue;
    const rawCfg = obj.config && typeof obj.config === "object" ? (obj.config as Record<string, unknown>) : {};
    const config: Record<string, string | number | boolean> = {};
    for (const [k, v] of Object.entries(rawCfg)) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") config[k] = v;
    }
    out.push({ key, config });
  }
  return out;
}

function normalizeTimeoutConfig(raw: unknown, fallbackDays = 5): TimeoutConfig {
  const t = (raw && typeof raw === "object" ? raw : {}) as Partial<TimeoutConfig>;
  const afterDays = typeof t.afterDays === "number" && Number.isFinite(t.afterDays)
    ? Math.max(0, Math.min(365, Math.round(t.afterDays)))
    : Math.max(0, fallbackDays);
  const condVal = typeof t.conditionValue === "number" && Number.isFinite(t.conditionValue)
    ? Math.max(0, t.conditionValue)
    : 50;
  const nextStageId = typeof t.nextStageId === "number" && Number.isFinite(t.nextStageId) && t.nextStageId > 0
    ? Math.round(t.nextStageId)
    : null;
  return {
    enabled: Boolean(t.enabled),
    conditionPolicy: t.conditionPolicy === "force_trail" ? "force_trail" : "package_default",
    afterDays,
    condition: typeof t.condition === "string" && t.condition.trim() ? t.condition.trim() : "not_stopped",
    conditionValue: condVal,
    actions: normalizeSystemActions(t.actions),
    nextStageId,
  };
}

function defaultConfigForAction(def: SystemActionCatalogItem): Record<string, string | number | boolean> {
  const cfg: Record<string, string | number | boolean> = {};
  for (const ctrl of def.controls || []) {
    cfg[ctrl.key] = ctrl.defaultVal;
  }
  return cfg;
}

function parseTimeMinutes(hhmm?: string): number | null {
  if (typeof hhmm !== "string") return null;
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) return null;
  return h * 60 + min;
}

function formatMinutes12h(totalMin: number): string {
  const h24 = Math.floor(totalMin / 60) % 24;
  const m = totalMin % 60;
  const ampm = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 || 12;
  return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

function isHourlyReminder(rem: Pick<Reminder, "audience" | "clientSteps" | "adminSteps" | "timingMode">): boolean {
  if (rem.timingMode === "package") return false;
  const active: MessageStep[] = [
    ...(rem.audience === "client" || rem.audience === "both" ? rem.clientSteps : []),
    ...(rem.audience === "admin" || rem.audience === "both" ? rem.adminSteps : []),
  ];
  return active.length > 0 && active.every(st => st.pos !== "on" && st.unit === "hours");
}

function describeRepeatWindowSlots(
  start?: string,
  end?: string,
  perDay = 1,
  hourly = false,
): { slots: string[]; error?: string } {
  const sMin = parseTimeMinutes(start);
  const eMin = parseTimeMinutes(end);
  if (hourly) {
    if (!start && !end) return { slots: [] };
    if (sMin === null || eMin === null) return { slots: [], error: "Set both Start time and End time." };
    if (eMin <= sMin) return { slots: [], error: "End time must be after Start time." };
    return { slots: [formatMinutes12h(sMin), formatMinutes12h(eMin)] };
  }
  if (perDay <= 1) {
    if (!start) return { slots: [] };
    if (sMin === null) return { slots: [], error: "Choose a valid Start time." };
    return { slots: [formatMinutes12h(sMin)] };
  }
  if (!start && !end) return { slots: [] };
  if (sMin === null || eMin === null) return { slots: [], error: "Set both Start time and End time." };
  if (eMin <= sMin) return { slots: [], error: "End time must be after Start time." };
  const slots: string[] = [];
  for (let i = 0; i < perDay; i++) {
    const mins = Math.round(sMin + (i * (eMin - sMin)) / (perDay - 1));
    slots.push(formatMinutes12h(mins));
  }
  return { slots };
}

function normalizeTimeString(raw: unknown): string {
  return typeof raw === "string" && parseTimeMinutes(raw) !== null ? raw.trim() : "";
}

function normalizeReminder(raw: unknown, depth = 0): Reminder {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Reminder>;
  const id = typeof r.id === "number" && Number.isFinite(r.id) ? r.id : nextId++;
  if (id >= nextId) nextId = id + 1;
  const rawChains = depth < MAX_CHAIN_DEPTH && r.stopChains && typeof r.stopChains === "object" ? r.stopChains : {};
  const stopChains: Record<string, StopChain> = {};
  for (const [stopKey, ch] of Object.entries(rawChains)) {
    if (!ch || typeof ch !== "object") continue;
    const rawCh = ch as Partial<StopChain>;
    stopChains[stopKey] = {
      instant: normalizeInstant(rawCh.instant),
      reminders: Array.isArray(rawCh.reminders) ? rawCh.reminders.map(sub => normalizeReminder(sub, depth + 1)) : [],
    };
  }
  const safeForDays = typeof r.repeatForDays === "number" && Number.isFinite(r.repeatForDays) ? Math.max(1, r.repeatForDays) : 7;
  const countDaysFrom: BaseDate = r.countDaysFrom === "trigger_date" || r.countDaysFrom === "grace_end_date" || r.countDaysFrom === "expiry_date" || r.countDaysFrom === "deadline_date" || r.countDaysFrom === "deactivation_date" ? r.countDaysFrom : "due_date";
  const timingMode: TimingMode = r.timingMode === "package" ? "package" : "manual";
  const repeatMode: RepeatMode = r.repeatMode === "permanent" || r.repeatMode === "limited"
    ? r.repeatMode
    : (r.repeatMode === "until_due" && countDaysFrom !== "trigger_date" ? "until_due" : "off");
  const timeoutFallback = countDaysFrom === "trigger_date" ? safeForDays : 0;
  const condStr = typeof r.condition === "string" && r.condition ? r.condition : "any";
  const condVal = typeof r.conditionValue === "number" && Number.isFinite(r.conditionValue) ? Math.max(0, r.conditionValue) : 50;
  const conditions = normalizeConditionsList(r.conditions, condStr);
  const conditionValues = normalizeConditionValues(r.conditionValues, condStr, condVal);
  return {
    id,
    startTrigger: typeof r.startTrigger === "string" && r.startTrigger ? r.startTrigger : "__main__",
    audience: r.audience === "admin" || r.audience === "both" ? r.audience : "client",
    clientMode: r.clientMode === "universal" ? "universal" : "separate",
    adminMode: r.adminMode === "universal" ? "universal" : "separate",
    clientSteps: normalizeSteps(r.clientSteps),
    adminSteps: normalizeSteps(r.adminSteps),
    repeatMode,
    repeatForDays: safeForDays,
    repeatEveryDays: typeof r.repeatEveryDays === "number" && Number.isFinite(r.repeatEveryDays) ? Math.max(1, r.repeatEveryDays) : 2,
    repeatEveryHours: typeof r.repeatEveryHours === "number" && Number.isFinite(r.repeatEveryHours) ? Math.min(24, Math.max(1, Math.round(r.repeatEveryHours))) : 1,
    repeatPerDay: typeof r.repeatPerDay === "number" && Number.isFinite(r.repeatPerDay) ? Math.min(4, Math.max(1, r.repeatPerDay)) : 1,
    repeatWindowStart: normalizeTimeString(r.repeatWindowStart),
    repeatWindowEnd: normalizeTimeString(r.repeatWindowEnd),
    repeatTimezone: r.repeatTimezone === "client_local" ? "client_local" : "ist",
    timingMode,
    countDaysFrom,
    conditionPolicy: r.conditionPolicy === "force_trail" ? "force_trail" : "package_default",
    condition: conditions[0] || "any",
    conditionValue: conditionValues[conditions[0]] ?? condVal,
    conditions,
    conditionValues,
    stopOn: Array.isArray(r.stopOn) ? r.stopOn.filter((k): k is string => typeof k === "string" && Boolean(k)) : [],
    onTimeout: normalizeTimeoutConfig(r.onTimeout, timeoutFallback),
    stopChains,
  };
}

function flattenLegacyChains(reminders: Reminder[], outStages: TrailStage[]) {
  for (const rem of reminders) {
    for (const stopKey of rem.stopOn) {
      const ch = rem.stopChains?.[stopKey];
      if (!ch) continue;
      const firstSub = ch.reminders[0] || null;
      outStages.push({
        id: nextId++,
        triggers: [stopKey],
        instant: ch.instant,
        reminder: firstSub ? { ...firstSub, stopChains: {} } : null,
      });
      if (ch.reminders.length > 0) flattenLegacyChains(ch.reminders, outStages);
    }
    rem.stopChains = {};
  }
}

function normalizeTrail(raw: unknown): TrailForm {
  const t = (raw && typeof raw === "object" ? raw : {}) as Partial<TrailForm>;
  const reminders = Array.isArray(t.reminders) ? t.reminders.map(rem => normalizeReminder(rem, 0)) : [];
  const rawStages: unknown[] = Array.isArray(t.stages) ? t.stages : [];
  let stages: TrailStage[] = rawStages
    .filter((st): st is Partial<TrailStage> & { trigger?: unknown } => Boolean(st && typeof st === "object"))
    .slice(0, MAX_CHAIN_DEPTH)
    .map(st => {
      const id = typeof st.id === "number" && Number.isFinite(st.id) ? st.id : nextId++;
      if (id >= nextId) nextId = id + 1;
      const stageTriggers = Array.isArray(st.triggers) && st.triggers.length
        ? st.triggers.filter((k): k is string => typeof k === "string" && Boolean(k))
        : (typeof st.trigger === "string" && st.trigger ? [st.trigger] : []);
      const stageRems = Array.isArray(st.reminders)
        ? st.reminders.map(r => normalizeReminder(r, 0))
        : (st.reminder ? [normalizeReminder(st.reminder, 0)] : []);
      return {
        id,
        source: st.source === "previous_timeout" ? "previous_timeout" : "trigger",
        parentStageId: typeof st.parentStageId === "number" && Number.isFinite(st.parentStageId) ? st.parentStageId : 0,
        triggers: [...new Set(stageTriggers)],
        onStartActions: normalizeSystemActions(st.onStartActions),
        onStartConditionPolicy: st.onStartConditionPolicy === "force_trail" ? "force_trail" : "package_default",
        instant: normalizeInstant(st.instant),
        reminders: stageRems,
        reminder: stageRems[0] || null,
      };
    });
  if (stages.length === 0) {
    const flattened: TrailStage[] = [];
    flattenLegacyChains(reminders, flattened);
    stages = flattened.slice(0, MAX_CHAIN_DEPTH);
  }
  return {
    ...(t._id ? { _id: String(t._id) } : {}),
    triggers: Array.isArray(t.triggers) ? t.triggers.filter((k): k is string => typeof k === "string" && Boolean(k)) : [],
    scope: t.scope === "monthly" || t.scope === "onetime" || t.scope === "include" || t.scope === "exclude" ? t.scope : "all",
    selectedPackages: Array.isArray(t.selectedPackages) ? t.selectedPackages.filter((s): s is string => typeof s === "string" && Boolean(s)) : [],
    overrideUniversal: t.overrideUniversal !== false,
    conditionPolicy: t.conditionPolicy === "force_trail" ? "force_trail" : "package_default",
    instant: normalizeInstant(t.instant),
    reminders,
    stages,
    ...(t.enabled !== undefined ? { enabled: Boolean(t.enabled) } : {}),
    ...(t.control === "auto" || t.control === "review" || t.control === "off" ? { control: t.control } : {}),
    ...(t.adminActionControl === "auto" || t.adminActionControl === "review" || t.adminActionControl === "off" ? { adminActionControl: t.adminActionControl } : {}),
    ...(t.userActionControl === "auto" || t.userActionControl === "review" || t.userActionControl === "off" ? { userActionControl: t.userActionControl } : {}),
  };
}

function workLabel(key: string, byKey: Map<string, WorkItem>) {
  return byKey.get(key)?.label || key;
}

function audienceShort(aud: InstantAudience | ReminderAudience) {
  if (aud === "client") return "Client";
  if (aud === "admin") return "Admin";
  if (aud === "both") return "Client + Admin";
  return "Off";
}

function hasMsgContent(msg: SingleMsg): boolean {
  if (msg.text.trim()) return true;
  return (msg.templates || []).some(t => Boolean(t.text.trim()));
}

function hasInstantContent(inst: InstantBlockState): boolean {
  if (inst.audience === "off") return false;
  if (inst.audience === "client") return hasMsgContent(inst.client);
  if (inst.audience === "admin") return hasMsgContent(inst.admin);
  return hasMsgContent(inst.client) || hasMsgContent(inst.admin);
}

function cleanInstantForSave(
  inst: InstantBlockState,
  effTriggers: string[] = [],
  byKey?: Map<string, WorkItem>,
  catalogConditions: ConditionCatalogItem[] = [],
): InstantBlockState {
  const allowedConds = byKey
    ? getApplicableConditions(effTriggers.map(k => byKey.get(k)), catalogConditions, "reminder").map(c => c.key)
    : null;
  const rawConds = normalizeConditionsList(inst.conditions, inst.condition || "any");
  const filteredConds = allowedConds ? rawConds.filter(k => allowedConds.includes(k)) : rawConds;
  const conditions = filteredConds.length ? filteredConds : ["any"];
  const condition = conditions[0] || "any";
  const conditionValues = normalizeConditionValues(inst.conditionValues, inst.condition || "any", inst.conditionValue ?? 50);
  const conditionValue = conditionValues[condition] ?? inst.conditionValue ?? 50;
  const systemActions = normalizeSystemActions(inst.systemActions).filter(a => a.key !== "stage.continue");
  const base: InstantBlockState = { ...inst, systemActions, conditions, condition, conditionValues, conditionValue };

  if (base.audience === "off") return base;
  const hasClient = hasMsgContent(base.client);
  const hasAdmin = hasMsgContent(base.admin);
  if (base.audience === "client") return hasClient ? base : { ...base, audience: "off" };
  if (base.audience === "admin") return hasAdmin ? base : { ...base, audience: "off" };
  if (hasClient && hasAdmin) return base;
  if (hasClient) return { ...base, audience: "client" };
  if (hasAdmin) return { ...base, audience: "admin" };
  return { ...base, audience: "off" };
}

function countMsgTemplates(msg: SingleMsg): number {
  const filled = (msg.templates || []).filter(t => Boolean(t.text.trim())).length;
  return filled || (msg.text.trim() ? 1 : 0);
}

function countInstantTemplates(inst: InstantBlockState): number {
  if (inst.audience === "off") return 0;
  let total = 0;
  if (inst.audience === "client" || inst.audience === "both") total += countMsgTemplates(inst.client);
  if (inst.audience === "admin" || inst.audience === "both") total += countMsgTemplates(inst.admin);
  return total;
}

function sameSorted(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((val, i) => val === sb[i]);
}

type EditFocus =
  | { mode: "full" }
  | { mode: "template"; stageIndex: number; audience?: "client" | "admin"; templateId?: string }
  | { mode: "reminder"; stageIndex: number };

type RelatedTrailMatch = {
  trail: TrailForm;
  isExactMatch: boolean;
  whereLabels: string[];
  scopeLabel: string;
  templateSummaries: string[];
  reminderCount: number;
  isOn: boolean;
};

type TriggerCoverageInfo = {
  triggerKey: string;
  triggerLabel: string;
  activeCount: number;
  pausedCount: number;
  activeTemplates: number;
  activeReminders: number;
  inCurrentTrailStage: number | null;
  scopeLabels: string[];
};

function summarizeInstantNames(inst: InstantBlockState): string[] {
  if (inst.audience === "off") return [];
  const out: string[] = [];
  const push = (who: "Client" | "Admin", msg: SingleMsg) => {
    for (const tpl of msg.templates || []) {
      if (!tpl.text.trim()) continue;
      out.push(`${tpl.name}${tpl.isDefault ? " ★" : ""} (${who})`);
    }
  };
  if (inst.audience === "client" || inst.audience === "both") push("Client", inst.client);
  if (inst.audience === "admin" || inst.audience === "both") push("Admin", inst.admin);
  return out;
}

function findRelatedTrails(form: TrailForm, trails: TrailForm[], byKey: Map<string, WorkItem>): RelatedTrailMatch[] {
  if (form._id || !form.triggers.length) return [];
  const selected = new Set(form.triggers);
  const formHasScope = allTrailTriggerKeys(form).some(k => byKey.get(k)?.supportsScope);
  const matches: RelatedTrailMatch[] = [];

  for (const t of trails) {
    if (!t._id) continue;
    const whereLabels: string[] = [];
    const templateSummaries: string[] = [];
    let reminderCount = 0;

    const rootMatches = t.triggers.some(k => selected.has(k));
    const rootCustomRemMatches = t.reminders.filter(
      rem => rem.startTrigger && rem.startTrigger !== "__main__" && selected.has(rem.startTrigger),
    );
    if (rootMatches || rootCustomRemMatches.length > 0) {
      whereLabels.push("Stage 1");
      if (rootMatches) {
        templateSummaries.push(...summarizeInstantNames(t.instant));
        reminderCount += t.reminders.filter(rem => !rem.startTrigger || rem.startTrigger === "__main__").length;
      }
      reminderCount += rootCustomRemMatches.length;
    }

    t.stages.forEach((st, idx) => {
      const stRems = stageRemindersOf(st);
      const stMatches = st.triggers.some(k => selected.has(k));
      const stCustomRems = stRems.filter(rem => rem.startTrigger && rem.startTrigger !== "__main__" && selected.has(rem.startTrigger));
      if (stMatches || stCustomRems.length > 0) {
        whereLabels.push(`Stage ${idx + 2}`);
        if (stMatches) {
          templateSummaries.push(...summarizeInstantNames(st.instant));
          reminderCount += stRems.filter(rem => !rem.startTrigger || rem.startTrigger === "__main__").length;
        }
        reminderCount += stCustomRems.length;
      }
    });

    if (whereLabels.length === 0) continue;

    const exactScope = !formHasScope
      || (t.scope === form.scope && (
        (form.scope !== "include" && form.scope !== "exclude")
        || sameSorted(t.selectedPackages, form.selectedPackages)
      ));
    const isExactMatch = sameSorted(t.triggers, form.triggers) && exactScope;
    const trailHasScope = allTrailTriggerKeys(t).some(k => byKey.get(k)?.supportsScope);
    const scopeLabel = trailHasScope
      ? (t.scope === "include" || t.scope === "exclude"
        ? `${t.scope === "include" ? "Include" : "Exclude"} ${t.selectedPackages.length} pkg${t.selectedPackages.length === 1 ? "" : "s"}`
        : (PACKAGE_SCOPES.find(p => p.id === t.scope)?.label || ""))
      : "";

    matches.push({
      trail: t,
      isExactMatch,
      whereLabels,
      scopeLabel,
      templateSummaries,
      reminderCount,
      isOn: t.enabled !== false,
    });
  }

  return matches.sort((a, b) => {
    if (a.isExactMatch !== b.isExactMatch) return a.isExactMatch ? -1 : 1;
    if (a.isOn !== b.isOn) return a.isOn ? -1 : 1;
    return 0;
  });
}

function describeTriggerCoverage(
  triggerKeys: string[],
  trails: TrailForm[],
  currentTrailId: string | undefined,
  currentStages: TrailStage[],
  byKey: Map<string, WorkItem>,
): TriggerCoverageInfo[] {
  const uniqueKeys = [...new Set(triggerKeys.filter(Boolean))];
  const out: TriggerCoverageInfo[] = [];

  for (const key of uniqueKeys) {
    let activeCount = 0;
    let pausedCount = 0;
    let activeTemplates = 0;
    let activeReminders = 0;
    const scopeSet = new Set<string>();

    for (const t of trails) {
      if (!t._id || (currentTrailId && t._id === currentTrailId)) continue;
      let tTpl = 0;
      let tRem = 0;
      if (t.triggers.includes(key)) {
        tTpl += countInstantTemplates(t.instant);
        tRem += t.reminders.filter(rem => !rem.startTrigger || rem.startTrigger === "__main__").length;
      }
      tRem += t.reminders.filter(rem => rem.startTrigger === key).length;
      for (const st of t.stages) {
        const stRems = stageRemindersOf(st);
        if (st.triggers.includes(key)) {
          tTpl += countInstantTemplates(st.instant);
          tRem += stRems.filter(rem => !rem.startTrigger || rem.startTrigger === "__main__").length;
        }
        tRem += stRems.filter(rem => rem.startTrigger === key).length;
      }
      if (tTpl === 0 && tRem === 0) continue;

      if (t.enabled !== false) {
        activeCount += 1;
        activeTemplates += tTpl;
        activeReminders += tRem;
        const hasScope = allTrailTriggerKeys(t).some(k => byKey.get(k)?.supportsScope);
        if (hasScope) {
          const lbl = PACKAGE_SCOPES.find(p => p.id === t.scope)?.label;
          if (lbl) scopeSet.add(lbl);
        }
      } else {
        pausedCount += 1;
      }
    }

    const stageIdx = currentStages.findIndex(st => st.triggers.includes(key));
    const inCurrentTrailStage = stageIdx >= 0 ? stageIdx + 2 : null;

    if (activeCount > 0 || pausedCount > 0 || inCurrentTrailStage !== null) {
      out.push({
        triggerKey: key,
        triggerLabel: workLabel(key, byKey),
        activeCount,
        pausedCount,
        activeTemplates,
        activeReminders,
        inCurrentTrailStage,
        scopeLabels: [...scopeSet],
      });
    }
  }

  return out;
}

function triggersLabel(keys: string[], byKey: Map<string, WorkItem>) {
  if (!keys.length) return "";
  const first = workLabel(keys[0], byKey);
  return keys.length > 1 ? `${first} +${keys.length - 1}` : first;
}

function allTrailTriggerKeys(form: Pick<TrailForm, "triggers" | "reminders" | "stages">): string[] {
  const keys: string[] = [...form.triggers];
  for (const rem of form.reminders) {
    if (rem.startTrigger && rem.startTrigger !== "__main__") keys.push(rem.startTrigger);
  }
  for (const st of form.stages) {
    keys.push(...st.triggers);
    for (const rem of stageRemindersOf(st)) {
      if (rem.startTrigger && rem.startTrigger !== "__main__") keys.push(rem.startTrigger);
    }
  }
  return keys;
}

function countReminders(reminders: Reminder[], stages: TrailStage[] = []): number {
  const rootCount = reminders.length;
  const stageCount = stages.reduce((sum, st) => sum + stageRemindersOf(st).length, 0);
  return rootCount + stageCount;
}

function countTemplates(instant: InstantBlockState, stages: TrailStage[] = []): number {
  const rootCount = countInstantTemplates(instant);
  const stageCount = stages.reduce((sum, st) => sum + countInstantTemplates(st.instant), 0);
  return rootCount + stageCount;
}

type PreviewRequest = {
  title: string;
  channel: Channel;
  subject: string;
  text: string;
  triggerLabel?: string;
};

const SAMPLE_PREVIEW_VALUES: Record<string, string> = {
  name: "Rahul Sharma",
  package: "Monthly Growth Plan",
  planName: "Monthly Growth Plan",
  project: "Website Redesign",
  amount: "₹4,999",
  invoiceAmount: "₹200",
  packageTotal: "₹4,999",
  paidAmount: "₹0",
  remainingAmount: "₹4,799",
  paymentType: "Advance (1st Installment)",
  dueDate: "15 Dec 2026",
  graceDays: "7",
  graceEndDate: "22 Dec 2026",
  progress: "60%",
  nodeTitle: "Homepage & Navigation Ready",
  developerComment: "Desktop and mobile hero section is ready for your review.",
  remainingLimit: "2",
  workStatus: "60% (2 updates left)",
  rejectionReason: "UTR number did not match bank statement",
  reason: "UTR number did not match bank statement",
  deactivationDays: "3",
  deactivationDate: "25 Dec 2026",
  invoiceLink: "https://merasoftware.com/invoice/sample",
  portalLink: "https://merasoftware.com/portal",
  planLink: "https://merasoftware.com/plan/sample",
  projectLink: "https://merasoftware.com/project/sample",
  packageLink: "https://merasoftware.com/package/monthly-growth",
  email: "rahul@example.com",
  phone: "+91 98765 43210",
  duration: "1 month",
  clientCredentials:
    "1. *Mera Software Website*\n   Username: rahul@example.com\n   Password: Portal@2026\n   Login URL: https://merasoftware.com/login\n   Note: Sign in on merasoftware.com\n\n2. *Instagram*\n   Username: @rahul_brand\n   Password: Insta@2026",
};

function fillSampleVariables(raw: string): string {
  const withConditionals = String(raw || "").replace(
    /(^|\r?\n)?\{\{#if\s+(\w+)\s*\}\}\r?\n?([\s\S]*?)\r?\n?\{\{\/if\}\}(\r?\n)?/g,
    (_, leadNl = "", key: string, body: string, trailNl = "") => {
      const hasVal = Object.prototype.hasOwnProperty.call(SAMPLE_PREVIEW_VALUES, key) && String(SAMPLE_PREVIEW_VALUES[key] || "").trim().length > 0;
      if (!hasVal) return leadNl && trailNl ? leadNl : "";
      return `${leadNl}${body.replace(/^\r?\n+|\r?\n+$/g, "")}${trailNl}`;
    },
  );
  return withConditionals.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key: string) => (
    Object.prototype.hasOwnProperty.call(SAMPLE_PREVIEW_VALUES, key) ? SAMPLE_PREVIEW_VALUES[key] : match
  ));
}

function smartPreviewSubject(subject: string, text: string, fallback = "Automated Message"): { value: string; isFallback: boolean } {
  const cleanSub = fillSampleVariables(subject).replace(/[\r\n]+/g, " ").trim();
  if (cleanSub) return { value: cleanSub, isFallback: false };
  const firstLine = fillSampleVariables(text)
    .split(/\r?\n/)
    .map(l => l.replace(/^[\s#*•\-_]+/, "").replace(/[*_]+/g, "").trim())
    .find(Boolean);
  if (firstLine) return { value: firstLine.slice(0, 80), isFallback: true };
  return { value: fallback, isFallback: true };
}

function MessagePreviewModal({
  item,
  onClose,
}: {
  item: PreviewRequest;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"whatsapp" | "email">(item.channel === "email" ? "email" : "whatsapp");
  const filledText = fillSampleVariables(item.text);
  const sub = smartPreviewSubject(item.subject, item.text, item.triggerLabel || "Mera Software Notification");

  return (
    <div className={s.previewOverlay}>
      <div className={s.previewBackdrop} onClick={onClose} />
      <div className={s.previewDialog} role="dialog" aria-modal="true" aria-label="Message preview">
        <header className={s.previewHead}>
          <div>
            <h3>Message preview — {item.title}</h3>
            <p>Sample values filled (Rahul Sharma · ₹4,999 · 15 Dec 2026 · Monthly Growth Plan)</p>
          </div>
          <ModalCloseButton ariaLabel="Close preview" onClick={onClose} />
        </header>

        {item.channel === "both" && (
          <div className={s.previewTabs} role="tablist" aria-label="Preview channel">
            <button
              type="button"
              role="tab"
              aria-selected={tab === "whatsapp"}
              className={s.viewTab}
              data-active={tab === "whatsapp"}
              onClick={() => setTab("whatsapp")}
            >
              WhatsApp Preview
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === "email"}
              className={s.viewTab}
              data-active={tab === "email"}
              onClick={() => setTab("email")}
            >
              Email HTML Preview
            </button>
          </div>
        )}

        <div className={s.previewBody}>
          {(item.channel === "whatsapp" || (item.channel === "both" && tab === "whatsapp")) ? (
            <>
              <div className={s.waCanvas}>
                <div className={s.waBubble}>
                  {filledText.trim() ? <VisualText value={filledText} /> : <em>(Message box is empty)</em>}
                </div>
              </div>
              <p className={s.waMetaNote}>
                WhatsApp sends your exact Message box as-is (Email subject is never added as a heading on WhatsApp).
              </p>
            </>
          ) : (
            <div className={s.emailPreviewCard}>
              <div className={s.emailSubjectBar}>
                <strong>Subject:</strong>{" "}
                {sub.value}
                {sub.isFallback && <span className={s.labelMuted}> (auto fallback — add an Email subject before saving)</span>}
              </div>
              <div className={s.emailShell}>
                <div className={s.emailBrandHead}>Mera Software</div>
                <div className={s.emailBrandBody}>
                  {filledText.trim() ? <VisualText value={filledText} /> : <em>(Message box is empty)</em>}
                </div>
                <div className={s.emailBrandFoot}>© {new Date().getFullYear()} Mera Software. All rights reserved.</div>
              </div>
            </div>
          )}
        </div>

        <footer className={s.previewFoot}>
          <small>Press Esc or Close to return to editing.</small>
          <button type="button" className={s.primaryBtn} onClick={onClose}>Close preview</button>
        </footer>
      </div>
    </div>
  );
}

type AccordionCtrl = {
  isOpen: (id: string) => boolean;
  toggle: (id: string, multi: boolean) => void;
  openOnly: (id: string) => void;
  openPreview: (req: PreviewRequest) => void;
};

/**
 * Shared modal shell for Instant & Follow-up Settings popups.
 * Captures Escape so the underlying Trail FormDialog stays open.
 */
function RulesDialogShell({
  open,
  title,
  subtitle,
  onClose,
  onApply,
  applyLabel = "Apply",
  children,
}: {
  open: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  onApply: () => void;
  applyLabel?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (document.querySelector(`.${s.comboMenu}`)) return;
      e.preventDefault();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className={s.rulesModalOverlay}>
      <div className={s.previewBackdrop} onClick={onClose} />
      <div className={s.rulesModalDialog} role="dialog" aria-modal="true" aria-label={title}>
        <header className={s.previewHead}>
          <div>
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <ModalCloseButton ariaLabel={`Close ${title}`} onClick={onClose} />
        </header>
        <div className={s.rulesModalBody}>
          {children}
        </div>
        <footer className={`${s.previewFoot} ${s.rulesModalFoot}`}>
          <button type="button" className={s.ghostBtn} onClick={onClose}>Cancel</button>
          <button type="button" className={s.primaryBtn} onClick={onApply}>{applyLabel}</button>
        </footer>
      </div>
    </div>
  );
}

function collectVisibleBoxIds(form: TrailForm, focus: EditFocus): string[] {
  const ids: string[] = [];
  const pushInstant = (prefix: string, inst: InstantBlockState) => {
    if (inst.audience === "client" || inst.audience === "both") ids.push(`${prefix}-tpl-client`);
    if (inst.audience === "admin" || inst.audience === "both") ids.push(`${prefix}-tpl-admin`);
  };
  const pushReminder = (prefix: string, rem: Reminder) => {
    if (rem.audience === "client" || rem.audience === "both") {
      if (rem.clientMode === "universal") ids.push(`${prefix}-r${rem.id}-client-u`);
      else rem.clientSteps.forEach((_, i) => ids.push(`${prefix}-r${rem.id}-client-${i}`));
    }
    if (rem.audience === "admin" || rem.audience === "both") {
      if (rem.adminMode === "universal") ids.push(`${prefix}-r${rem.id}-admin-u`);
      else rem.adminSteps.forEach((_, i) => ids.push(`${prefix}-r${rem.id}-admin-${i}`));
    }
  };

  if (focus.mode === "template") {
    if (focus.stageIndex === 0) pushInstant("s0", form.instant);
    else {
      const st = form.stages[focus.stageIndex - 1];
      if (st) pushInstant(`st${st.id}`, st.instant);
    }
    return ids;
  }
  if (focus.mode === "reminder") {
    if (focus.stageIndex === 0) form.reminders.forEach(rem => pushReminder("s0", rem));
    else {
      const st = form.stages[focus.stageIndex - 1];
      if (st) stageRemindersOf(st).forEach(rem => pushReminder(`st${st.id}`, rem));
    }
    return ids;
  }

  pushInstant("s0", form.instant);
  form.reminders.forEach(rem => pushReminder("s0", rem));
  for (const st of form.stages) {
    pushInstant(`st${st.id}`, st.instant);
    stageRemindersOf(st).forEach(rem => pushReminder(`st${st.id}`, rem));
  }
  return ids;
}

function defaultOpenBoxId(form: TrailForm, focus: EditFocus): string | null {
  if (focus.mode === "template") {
    const prefix = focus.stageIndex === 0 ? "s0" : `st${form.stages[focus.stageIndex - 1]?.id ?? 0}`;
    const inst = focus.stageIndex === 0 ? form.instant : form.stages[focus.stageIndex - 1]?.instant;
    if (focus.audience === "admin" && (inst?.audience === "admin" || inst?.audience === "both")) {
      return `${prefix}-tpl-admin`;
    }
    if (focus.audience === "client" && (inst?.audience === "client" || inst?.audience === "both")) {
      return `${prefix}-tpl-client`;
    }
  }
  const all = collectVisibleBoxIds(form, focus);
  return all[0] || null;
}

function cleanSingleReminder(
  rem: Reminder,
  effTriggers: string[],
  stageLabel: string,
  stagePrefix: string,
  byKey: Map<string, WorkItem>,
  catalogConditions: ConditionCatalogItem[] = [],
): { reminder?: Reminder; error?: string; errorBoxId?: string } {
  const effWorks = effTriggers.map(k => byKey.get(k));
  const validBaseDates = getApplicableBaseDates(effWorks);
  const countDaysFrom: BaseDate = validBaseDates.some(d => d.id === rem.countDaysFrom)
    ? rem.countDaysFrom
    : (validBaseDates[0]?.id || "trigger_date");
  const liveConds = getApplicableConditions(effWorks, catalogConditions, "reminder");
  const allowedConds = liveConds.map(c => c.key);
  const rawConds = normalizeConditionsList(rem.conditions, rem.condition);
  const filteredConds = rawConds.filter(k => allowedConds.includes(k));
  const conditions = filteredConds.length ? filteredConds : ["any"];
  const condition = conditions[0] || "any";
  const conditionValues = normalizeConditionValues(rem.conditionValues, rem.condition, rem.conditionValue);
  const conditionValue = conditionValues[condition] ?? rem.conditionValue ?? 50;
  const repeatMode: RepeatMode = countDaysFrom === "trigger_date" && rem.repeatMode === "until_due" ? "off" : rem.repeatMode;
  const onTimeout = repeatMode === "permanent" && rem.onTimeout?.enabled
    ? { ...rem.onTimeout, enabled: false }
    : rem.onTimeout;
  const clientSteps = rem.clientSteps;
  const adminSteps = rem.adminSteps;

  const showClient = rem.audience === "client" || rem.audience === "both";
  const showAdmin = rem.audience === "admin" || rem.audience === "both";
  const label = triggersLabel(effTriggers, byKey);

  if (repeatMode !== "off") {
    const hourly = isHourlyReminder(rem);
    const winCheck = describeRepeatWindowSlots(rem.repeatWindowStart, rem.repeatWindowEnd, rem.repeatPerDay, hourly);
    if (winCheck.error) {
      return { error: `${winCheck.error} (in ${stageLabel} Reminder: ${label})`, errorBoxId: `${stagePrefix}-r${rem.id}` };
    }
  }

  if (showClient) {
    if (rem.clientMode === "universal") {
      if (!clientSteps[0]?.text.trim()) {
        return { error: `Write the Client message in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-client-u` };
      }
      if (clientSteps[0]?.channel !== "whatsapp" && !clientSteps[0]?.subject.trim()) {
        return { error: `Write the Email subject for Client message in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-client-u` };
      }
    } else {
      const badIdx = clientSteps.findIndex(st => !st.text.trim());
      if (badIdx >= 0) {
        return { error: `Write the Client message in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-client-${badIdx}` };
      }
      const badSubIdx = clientSteps.findIndex(st => st.channel !== "whatsapp" && !st.subject.trim());
      if (badSubIdx >= 0) {
        return { error: `Write the Email subject for Client Message ${badSubIdx + 1} in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-client-${badSubIdx}` };
      }
    }
  }
  if (showAdmin) {
    if (rem.adminMode === "universal") {
      if (!adminSteps[0]?.text.trim()) {
        return { error: `Write the Admin message in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-admin-u` };
      }
      if (adminSteps[0]?.channel !== "whatsapp" && !adminSteps[0]?.subject.trim()) {
        return { error: `Write the Email subject for Admin message in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-admin-u` };
      }
    } else {
      const badIdx = adminSteps.findIndex(st => !st.text.trim());
      if (badIdx >= 0) {
        return { error: `Write the Admin message in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-admin-${badIdx}` };
      }
      const badSubIdx = adminSteps.findIndex(st => st.channel !== "whatsapp" && !st.subject.trim());
      if (badSubIdx >= 0) {
        return { error: `Write the Email subject for Admin Message ${badSubIdx + 1} in ${stageLabel} Reminder (${label}).`, errorBoxId: `${stagePrefix}-r${rem.id}-admin-${badSubIdx}` };
      }
    }
  }

  const maxSteps = Math.max(showClient ? clientSteps.length : 0, showAdmin ? adminSteps.length : 0);
  const cleanStopOn = rem.stopOn.filter(k => !effTriggers.includes(k));
  if ((repeatMode === "permanent" || repeatMode === "limited" || repeatMode === "until_due" || maxSteps > 1) && cleanStopOn.length === 0) {
    return { error: `Add at least one Stop Trigger for ${stageLabel} Reminder (${label}).` };
  }

  return {
    reminder: {
      ...rem,
      countDaysFrom,
      repeatMode,
      onTimeout,
      condition,
      conditionValue,
      conditions,
      conditionValues,
      stopOn: cleanStopOn,
      clientSteps,
      adminSteps,
      stopChains: {},
    },
  };
}

function checkInstantSubjects(
  inst: InstantBlockState,
  stageLabel: string,
  stagePrefix: string,
): { error: string; errorBoxId: string } | null {
  if (inst.audience === "off") return null;
  const checkWho = (who: "client" | "admin", msg: SingleMsg) => {
    for (const tpl of msg.templates || []) {
      if (!tpl.text.trim()) continue;
      if (tpl.channel !== "whatsapp" && !tpl.subject.trim()) {
        return {
          error: `Write the Email subject for ${who === "admin" ? "Admin" : "Client"} template “${tpl.name}” in ${stageLabel}.`,
          errorBoxId: `${stagePrefix}-tpl-${who}`,
        };
      }
    }
    return null;
  };
  if (inst.audience === "client" || inst.audience === "both") {
    const err = checkWho("client", inst.client);
    if (err) return err;
  }
  if (inst.audience === "admin" || inst.audience === "both") {
    const err = checkWho("admin", inst.admin);
    if (err) return err;
  }
  return null;
}

function mergeLegacyTemplates(current: SingleMsg, pulled: TemplateItem[]): SingleMsg {
  const existing = (current.templates || []).filter(t => t.text.trim().length > 0);
  const normalizedPulled = normalizeMsg({ templates: pulled }).templates.filter(t => t.text.trim().length > 0);
  if (existing.length === 0) return normalizeMsg({ templates: normalizedPulled });
  const seenIds = new Set(existing.map(t => t.id.toLowerCase()));
  const seenContent = new Set(existing.map(t => `${t.name.trim().toLowerCase()}::${t.text.trim()}`));
  const extras: TemplateItem[] = [];
  for (const item of normalizedPulled) {
    const idKey = item.id.toLowerCase();
    const contentKey = `${item.name.trim().toLowerCase()}::${item.text.trim()}`;
    if (seenIds.has(idKey) || seenContent.has(contentKey)) continue;
    seenIds.add(idKey);
    seenContent.add(contentKey);
    extras.push({ ...item, isDefault: false });
  }
  return syncSingleMsg([...existing, ...extras].slice(0, 25));
}

function mergeLegacyMeta(items: Array<MigratedLegacyMeta | undefined>): MigratedLegacyMeta | undefined {
  const events = [...new Set(items.flatMap(m => m?.events || []).filter(Boolean))];
  const templateIds = [...new Set(items.flatMap(m => m?.templateIds || []).filter(Boolean))];
  const ruleIds = [...new Set(items.flatMap(m => m?.ruleIds || []).filter(Boolean))];
  if (!events.length && !templateIds.length && !ruleIds.length) return undefined;
  return { events, templateIds, ruleIds };
}

function formSnapshotKey(f: TrailForm): string {
  return JSON.stringify({
    triggers: f.triggers,
    scope: f.scope,
    selectedPackages: f.selectedPackages,
    overrideUniversal: f.overrideUniversal !== false,
    conditionPolicy: f.conditionPolicy === "force_trail" ? "force_trail" : "package_default",
    instant: f.instant,
    reminders: f.reminders,
    stages: f.stages,
    control: f.control,
    adminActionControl: f.adminActionControl,
    userActionControl: f.userActionControl,
    migratedLegacy: f.migratedLegacy,
  });
}

function prepareTrailForSave(form: TrailForm, byKey: Map<string, WorkItem>, catalogConditions: ConditionCatalogItem[] = []): { trail: TrailForm; error: string | null; errorBoxId?: string } {
  if (!form.triggers.length) return { trail: form, error: "Choose at least one trigger point." };

  const hasScope = allTrailTriggerKeys(form).some(k => byKey.get(k)?.supportsScope);
  if (hasScope && !form.scope) {
    return {
      trail: form,
      error: "Please choose 'Applies to' (All packages or a specific package scope) before saving.",
    };
  }
  if (hasScope && (form.scope === "include" || form.scope === "exclude") && form.selectedPackages.length === 0) {
    return {
      trail: form,
      error: `Select at least one package to ${form.scope} (or switch Packages to All).`,
    };
  }

  const cleanInstant = cleanInstantForSave(form.instant, form.triggers, byKey, catalogConditions);
  const rootSubErr = checkInstantSubjects(cleanInstant, "Stage 1", "s0");
  if (rootSubErr) return { trail: form, error: rootSubErr.error, errorBoxId: rootSubErr.errorBoxId };
  const cleanReminders: Reminder[] = [];
  for (let i = 0; i < form.reminders.length; i++) {
    const rem = form.reminders[i];
    const effTriggers = rem.startTrigger !== "__main__" ? [rem.startTrigger] : form.triggers;
    const res = cleanSingleReminder(rem, effTriggers, `Stage 1`, "s0", byKey, catalogConditions);
    if (res.error || !res.reminder) return { trail: form, error: res.error || "Invalid reminder.", errorBoxId: res.errorBoxId };
    cleanReminders.push(res.reminder);
  }

  const cleanStages: TrailStage[] = [];
  for (let i = 0; i < form.stages.length; i++) {
    const st = form.stages[i];
    const stageNum = i + 2;
    const isTimeoutStage = st.source === "previous_timeout";
    const effStageTriggers = st.triggers.length ? st.triggers : (isTimeoutStage ? form.triggers : []);
    if (!effStageTriggers.length) return { trail: form, error: `Choose at least one trigger point for Stage ${stageNum}.` };
    const stInstant = cleanInstantForSave(st.instant, effStageTriggers, byKey, catalogConditions);
    const stSubErr = checkInstantSubjects(stInstant, `Stage ${stageNum}`, `st${st.id}`);
    if (stSubErr) return { trail: form, error: stSubErr.error, errorBoxId: stSubErr.errorBoxId };
    const stReminders: Reminder[] = [];
    for (const rem of stageRemindersOf(st)) {
      const effTriggers = rem.startTrigger !== "__main__" ? [rem.startTrigger] : effStageTriggers;
      const res = cleanSingleReminder(rem, effTriggers, `Stage ${stageNum}`, `st${st.id}`, byKey, catalogConditions);
      if (res.error || !res.reminder) return { trail: form, error: res.error || "Invalid reminder.", errorBoxId: res.errorBoxId };
      stReminders.push(res.reminder);
    }
    const cleanStartActions = normalizeSystemActions(st.onStartActions);
    if (stInstant.audience === "off" && (stInstant.systemActions || []).length === 0 && stReminders.length === 0 && cleanStartActions.length === 0) {
      return { trail: form, error: `Stage ${stageNum} (${isTimeoutStage ? "After timeout" : triggersLabel(effStageTriggers, byKey)}) is empty — write a Template, add a Reminder, select a System Action, or remove Stage ${stageNum}.` };
    }
    cleanStages.push({
      id: st.id,
      source: isTimeoutStage ? "previous_timeout" : "trigger",
      parentStageId: st.parentStageId ?? 0,
      triggers: effStageTriggers,
      onStartActions: cleanStartActions,
      onStartConditionPolicy: st.onStartConditionPolicy === "force_trail" ? "force_trail" : "package_default",
      instant: stInstant,
      reminders: stReminders,
      reminder: stReminders[0] || null,
    });
  }

  if (cleanInstant.audience === "off" && (cleanInstant.systemActions || []).length === 0 && cleanReminders.length === 0 && cleanStages.length === 0) {
    return { trail: form, error: "Write a Template (Auto Message), select a System Action, or add at least one Reminder before saving." };
  }

  const mergedMigratedLegacy = mergeLegacyMeta([
    form.migratedLegacy,
    ...form.stages.map(st => st.migratedLegacy),
  ]);

  return {
    trail: {
      ...form,
      scope: (hasScope ? (form.scope || "all") : "all") as PackageScopeMode,
      selectedPackages: hasScope ? form.selectedPackages : [],
      instant: cleanInstant,
      reminders: cleanReminders,
      stages: cleanStages,
      migratedLegacy: mergedMigratedLegacy,
    },
    error: null,
  };
}

function trailScopeBadgeLabel(trail: TrailForm): string {
  if (trail.scope === "monthly") return "Monthly";
  if (trail.scope === "onetime") return "One-time";
  if (trail.scope === "include") {
    const n = trail.selectedPackages.length;
    return n > 0 ? `${n} ${n === 1 ? "package" : "packages"}` : "Specific packages";
  }
  if (trail.scope === "exclude") {
    const n = trail.selectedPackages.length;
    return n > 0 ? `Excl. ${n} ${n === 1 ? "package" : "packages"}` : "Exclude packages";
  }
  return "All packages";
}

function summarizeAudienceSet(list: (InstantAudience | ReminderAudience)[]): string {
  const hasClient = list.some(a => a === "client" || a === "both");
  const hasAdmin = list.some(a => a === "admin" || a === "both");
  if (hasClient && hasAdmin) return "Client & Admin";
  if (hasAdmin) return "Admin";
  return "Client";
}

function collectChannelsFromMsg(msg: SingleMsg | undefined, out: Set<"whatsapp" | "email">) {
  if (!msg) return;
  const activeTpls = (msg.templates || []).filter(t => t.text.trim());
  const channels = activeTpls.length ? activeTpls.map(t => t.channel) : (msg.text.trim() ? [msg.channel] : []);
  for (const ch of channels) {
    if (ch === "whatsapp" || ch === "both") out.add("whatsapp");
    if (ch === "email" || ch === "both") out.add("email");
  }
}

function collectChannelsFromSteps(steps: MessageStep[] | undefined, out: Set<"whatsapp" | "email">) {
  for (const st of steps || []) {
    if (st.channel === "whatsapp" || st.channel === "both") out.add("whatsapp");
    if (st.channel === "email" || st.channel === "both") out.add("email");
  }
}

function buildTrailCardSummary(form: TrailForm, byKey: Map<string, WorkItem>): { title: string; badges: string[] } {
  const stageTriggerLabels: string[] = [];
  const pushTriggerLabel = (keys: string[]) => {
    const label = triggersLabel(keys, byKey);
    if (label && !stageTriggerLabels.includes(label)) stageTriggerLabels.push(label);
  };
  pushTriggerLabel(form.triggers);
  for (const st of form.stages) pushTriggerLabel(st.triggers);
  const title = stageTriggerLabels.join(" → ") || "Automated message trail";

  const badges: string[] = [];
  const hasScope = allTrailTriggerKeys(form).some(k => byKey.get(k)?.supportsScope);
  if (hasScope) {
    badges.push(trailScopeBadgeLabel(form));
    if (form.scope === "monthly" || form.scope === "onetime" || form.scope === "include") {
      badges.push(form.overrideUniversal !== false ? "Replaces universal" : "Runs with universal");
    }
  }

  const instantAuds: InstantAudience[] = [];
  const remAuds: ReminderAudience[] = [];
  const channels = new Set<"whatsapp" | "email">();
  let hasAutoAction = false;

  const inspectInstant = (inst: InstantBlockState) => {
    if ((inst.systemActions || []).length > 0) hasAutoAction = true;
    if (inst.audience === "off") return;
    instantAuds.push(inst.audience);
    if (inst.audience === "client" || inst.audience === "both") collectChannelsFromMsg(inst.client, channels);
    if (inst.audience === "admin" || inst.audience === "both") collectChannelsFromMsg(inst.admin, channels);
  };
  const inspectReminders = (rems: Reminder[]) => {
    for (const rem of rems) {
      remAuds.push(rem.audience);
      if (rem.audience === "client" || rem.audience === "both") collectChannelsFromSteps(rem.clientSteps, channels);
      if (rem.audience === "admin" || rem.audience === "both") collectChannelsFromSteps(rem.adminSteps, channels);
      if (rem.onTimeout?.enabled && (rem.onTimeout.actions || []).length > 0) hasAutoAction = true;
    }
  };

  inspectInstant(form.instant);
  inspectReminders(form.reminders);
  for (const st of form.stages) {
    if ((st.onStartActions || []).length > 0) hasAutoAction = true;
    inspectInstant(st.instant);
    inspectReminders(stageRemindersOf(st));
  }

  if (instantAuds.length > 0) {
    badges.push(`${instantAuds.length} Instant · ${summarizeAudienceSet(instantAuds)}`);
  }
  if (remAuds.length > 0) {
    const noun = remAuds.length === 1 ? "Reminder" : "Reminders";
    badges.push(`${remAuds.length} ${noun} · ${summarizeAudienceSet(remAuds)}`);
  }
  const stageCount = 1 + form.stages.length;
  badges.push(`${stageCount} ${stageCount === 1 ? "Stage" : "Stages"}`);
  if (channels.has("whatsapp") && channels.has("email")) badges.push("WhatsApp + Email");
  else if (channels.has("whatsapp")) badges.push("WhatsApp");
  else if (channels.has("email")) badges.push("Email");

  if (hasAutoAction) badges.push("Auto-action");

  return { title, badges };
}

/**
 * Searchable multi-select combobox with inline chips, grouped options, and Escape safety.
 * Used as SSOT for Trigger points, Stop triggers, and Include/Exclude packages.
 */
function SearchableMultiSelect({
  ariaLabel,
  placeholder,
  addPlaceholder,
  options,
  values,
  single = false,
  tone,
  onChange,
}: {
  ariaLabel: string;
  placeholder: string;
  addPlaceholder: string;
  options: ComboOption[];
  values: string[];
  single?: boolean;
  tone?: "start" | "stop" | "condition";
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [menuStyle, setMenuStyle] = useState<{ top?: number; bottom?: number; left: number; width: number; maxHeight: number } | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const labelByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of options) m.set(o.key, o.label);
    return m;
  }, [options]);

  const subByKey = useMemo(() => {
    const m = new Map<string, string>();
    for (const o of options) {
      if (o.sub) m.set(o.key, o.sub);
    }
    return m;
  }, [options]);

  const updateMenuPos = useCallback(() => {
    const el = boxRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const openDown = spaceBelow >= 260 || spaceBelow >= spaceAbove;
    const maxHeight = Math.min(540, Math.max(220, openDown ? spaceBelow : spaceAbove));
    const width = single ? Math.min(window.innerWidth - rect.left - 12, Math.max(rect.width, 300)) : rect.width;
    setMenuStyle({
      left: rect.left,
      width,
      maxHeight,
      ...(openDown ? { top: rect.bottom + 4 } : { bottom: window.innerHeight - rect.top + 4 }),
    });
  }, [single]);

  useEffect(() => {
    if (!open) return;
    updateMenuPos();
    const onDocDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onScrollOrResize = () => updateMenuPos();
    document.addEventListener("mousedown", onDocDown);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      document.removeEventListener("mousedown", onDocDown);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [open, updateMenuPos]);

  const grouped = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = options.filter(o =>
      !q || o.label.toLowerCase().includes(q) || o.group.toLowerCase().includes(q) || (o.sub || "").toLowerCase().includes(q),
    );
    const map = new Map<string, ComboOption[]>();
    for (const o of filtered) {
      const list = map.get(o.group) || [];
      list.push(o);
      map.set(o.group, list);
    }
    return Array.from(map.entries());
  }, [options, query]);

  function toggleKey(key: string) {
    if (single) {
      onChange([key]);
      setQuery("");
      setOpen(false);
      return;
    }
    if (values.includes(key)) onChange(values.filter(k => k !== key));
    else onChange([...values, key]);
    inputRef.current?.focus();
    requestAnimationFrame(updateMenuPos);
  }

  return (
    <div
      ref={wrapRef}
      className={s.comboWrap}
      onKeyDown={e => {
        if (e.key === "Escape" && open) {
          e.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <div
        ref={boxRef}
        className={s.comboBox}
        data-open={open}
        data-tone={tone}
        onClick={() => { setOpen(true); inputRef.current?.focus(); }}
      >
        {values.map(k => {
          const name = labelByKey.get(k) || k;
          return (
            <span key={k} className={s.comboChip} title={subByKey.get(k) || name}>
              <span>{name}</span>
              {!single && (
                <button
                  type="button"
                  aria-label={`Remove ${name}`}
                  onClick={e => { e.stopPropagation(); onChange(values.filter(x => x !== k)); }}
                >✕</button>
              )}
            </span>
          );
        })}
        <input
          ref={inputRef}
          type="text"
          className={s.comboInput}
          aria-label={ariaLabel}
          placeholder={values.length > 0 ? addPlaceholder : placeholder}
          value={query}
          onFocus={() => setOpen(true)}
          onChange={e => { setQuery(e.target.value); setOpen(true); }}
        />
        <span className={s.comboCaret} aria-hidden="true">▾</span>
      </div>

      {open && menuStyle && (
        <div
          className={s.comboMenu}
          style={menuStyle}
          role="listbox"
          aria-multiselectable={!single}
        >
          {grouped.length === 0 ? (
            <div className={s.comboEmpty}>No matching items</div>
          ) : (
            grouped.map(([group, list]) => (
              <div key={group}>
                <div className={s.comboGroup}>{group}</div>
                {list.map(item => {
                  const selected = values.includes(item.key);
                  return (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      title={item.sub || item.label}
                      className={s.comboOpt}
                      data-selected={selected}
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => toggleKey(item.key)}
                    >
                      <span className={s.comboCheck} aria-hidden="true">✓</span>
                      <span className={s.comboOptLabel}>{item.label}</span>
                      {item.badges && item.badges.length > 0 && (
                        <span className={s.optBadges}>
                          {item.badges.includes("T") && (
                            <span className={s.optBadgeT} title="Template configured on this trigger">T</span>
                          )}
                          {item.badges.includes("R") && (
                            <span className={s.optBadgeR} title="Reminder configured on this trigger">R</span>
                          )}
                          {item.badges.includes("L") && (
                            <span className={s.optBadgeL} title="Unmigrated legacy templates or reminders available">L</span>
                          )}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function MultiTriggerSelect({
  ariaLabel,
  emptyPlaceholder,
  addPlaceholder,
  values,
  exclude = [],
  folders,
  byKey,
  triggerBadges,
  showHint = false,
  single = false,
  tone = "start",
  defaultOption,
  onChange,
}: {
  ariaLabel: string;
  emptyPlaceholder: string;
  addPlaceholder: string;
  values: string[];
  exclude?: string[];
  folders: WorkFolder[];
  byKey: Map<string, WorkItem>;
  triggerBadges?: Map<string, TriggerBadgeInfo>;
  showHint?: boolean;
  single?: boolean;
  tone?: "start" | "stop";
  defaultOption?: { key: string; label: string };
  onChange: (next: string[]) => void;
}) {
  const options = useMemo<ComboOption[]>(() => {
    const out: ComboOption[] = defaultOption ? [{ key: defaultOption.key, label: defaultOption.label, group: "Default" }] : [];
    for (const group of folders) {
      for (const item of group.items) {
        if (!exclude.includes(item.key)) {
          const info = triggerBadges?.get(item.key);
          const badges: ("T" | "R" | "L")[] = [];
          if (info?.hasTemplate) badges.push("T");
          if (info?.hasReminder) badges.push("R");
          if (info?.hasLegacy) badges.push("L");
          out.push({ key: item.key, label: item.label, group: group.folder, sub: item.when, ...(badges.length ? { badges } : {}) });
        }
      }
    }
    return out;
  }, [folders, exclude, triggerBadges, defaultOption]);

  const primaryWork = values.length === 1 ? byKey.get(values[0]) : undefined;
  const hintText = values.length === 0
    ? "Select one or more works that trigger this step."
    : values.length === 1
      ? (primaryWork?.when || "")
      : `${values.length} triggers selected in this group.`;

  return <>
    <SearchableMultiSelect
      ariaLabel={ariaLabel}
      placeholder={emptyPlaceholder}
      addPlaceholder={addPlaceholder}
      options={options}
      values={values}
      single={single}
      tone={tone}
      onChange={onChange}
    />
    {showHint && <p className={s.whenHint}>{hintText}</p>}
  </>;
}

function MessageEditor({
  title,
  step,
  showTiming,
  timingMode = "manual",
  packageStageOptions,
  baseDate = "due_date",
  canRemove,
  flat = false,
  hideChannel = false,
  onPreview,
  onMoveUp,
  onMoveDown,
  onChange,
  onRemove,
}: {
  title: string;
  step: MessageStep;
  showTiming: boolean;
  timingMode?: TimingMode;
  packageStageOptions?: { id: PackageStage; label: string }[];
  baseDate?: BaseDate;
  canRemove?: boolean;
  flat?: boolean;
  hideChannel?: boolean;
  boxId?: string;
  accordion?: AccordionCtrl;
  onPreview?: (req: PreviewRequest) => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onChange: (patch: Partial<MessageStep>) => void;
  onRemove?: () => void;
}) {
  const editorRef = useRef<VisualTextEditorHandle | null>(null);
  const [varsExpanded, setVarsExpanded] = useState(false);
  const [copiedVars, setCopiedVars] = useState(false);
  const copyVarsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hoveredVar, setHoveredVar] = useState<{
    ph: (typeof PLACEHOLDERS)[number];
    left: number;
    top: number;
  } | null>(null);
  const effectivePos = step.pos;

  useEffect(() => {
    return () => {
      if (copyVarsTimerRef.current) clearTimeout(copyVarsTimerRef.current);
    };
  }, []);

  async function copyAllVariables() {
    const text = formatPlaceholdersReference();
    let ok = false;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok && typeof document !== "undefined") {
      try {
        const ta = document.createElement("textarea");
        ta.value = text;
        ta.setAttribute("readonly", "");
        ta.style.position = "fixed";
        ta.style.left = "-9999px";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand("copy");
        document.body.removeChild(ta);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopiedVars(true);
      if (copyVarsTimerRef.current) clearTimeout(copyVarsTimerRef.current);
      copyVarsTimerRef.current = setTimeout(() => {
        setCopiedVars(false);
        copyVarsTimerRef.current = null;
      }, 2000);
    }
  }

  function showVarTip(el: HTMLElement, ph: (typeof PLACEHOLDERS)[number]) {
    const rect = el.getBoundingClientRect();
    const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - 316));
    const top = Math.max(96, rect.top - 8);
    setHoveredVar({ ph, left, top });
  }

  function insertPlaceholder(token: string) {
    if (token === "{{developerComment}}") {
      const block = "{{#if developerComment}}\n*Message from Developer:*\n{{developerComment}}\n{{/if}}";
      const sep = step.text && !step.text.endsWith("\n") ? "\n\n" : "";
      onChange({ text: `${step.text}${sep}${block}` });
      return;
    }
    if (editorRef.current) {
      editorRef.current.insertText(token);
      return;
    }
    onChange({ text: `${step.text}${token}` });
  }

  return <div className={flat ? s.docFlatGroup : s.msgCard}>
    {(showTiming || canRemove || onMoveUp || onMoveDown) && (
      <div className={s.msgTitleRow}>
        <strong>{title}</strong>
        <div className={s.inlineGroup}>
          {onMoveUp && (
            <button type="button" className={s.miniBtn} onClick={onMoveUp}>↑ Move up</button>
          )}
          {onMoveDown && (
            <button type="button" className={s.miniBtn} onClick={onMoveDown}>↓ Move down</button>
          )}
          {canRemove && onRemove && (
            <button type="button" className={s.miniDangerBtn} onClick={onRemove}>Remove</button>
          )}
        </div>
      </div>
    )}

    {(showTiming || !hideChannel) && (
      <div className={showTiming && !hideChannel ? s.timingChannelRow : s.stackField}>
        {showTiming && (
          <div className={s.stackField}>
            <label className={s.stackLabel}>{timingMode === "package" ? "Package stage" : "When to send"}</label>
            {timingMode === "package" ? (
              <CapsuleSelect
                className={s.select}
                ariaLabel={`${title} package stage`}
                value={packageStageOptions?.some(o => o.id === step.packageStage) ? (step.packageStage || packageStageOptions[0].id) : (packageStageOptions?.[0]?.id || "on_due")}
                showSelectedTick
                onChange={value => onChange({ packageStage: value as PackageStage })}
                options={(packageStageOptions || [
                  { id: "pre_due", label: "Pre-Due (Package pre-due reminder days)" },
                  { id: "on_due", label: "On Due Date (Due day)" },
                  { id: "grace", label: "During Grace (Package grace reminder days)" },
                ]).map(opt => ({ value: opt.id, label: opt.label }))}
              />
            ) : (
              <div className={effectivePos !== "on" ? s.timingFields : s.stackField}>
                {effectivePos !== "on" && <>
                  <NumberInput
                    className={s.numInput}
                    min={0}
                    max={step.unit === "hours" ? 720 : 365}
                    aria-label={`${title} amount`}
                    value={step.amount}
                    emptyOnBlur="zero"
                    onValueChange={n => onChange({ amount: Math.max(0, n) })}
                  />
                  <CapsuleSelect
                    className={s.compactSelect}
                    ariaLabel={`${title} unit`}
                    value={step.unit}
                    showSelectedTick
                    onChange={value => onChange({ unit: value as Unit })}
                    options={[{ value: "days", label: "days" }, { value: "hours", label: "hours" }]}
                  />
                </>}
                <CapsuleSelect
                  className={s.select}
                  ariaLabel={`${title} position`}
                  value={effectivePos}
                  showSelectedTick
                  onChange={value => onChange({ pos: value as TimingPos })}
                  options={[
                    { value: "before", label: timingPositionLabel("before", baseDate) },
                    { value: "on", label: timingPositionLabel("on", baseDate) },
                    { value: "after", label: timingPositionLabel("after", baseDate) },
                  ]}
                />
              </div>
            )}
          </div>
        )}

        {!hideChannel && (
          <div className={s.stackField}>
            <label className={s.stackLabel}>Channel</label>
            <CapsuleSelect
              className={s.select}
              ariaLabel={`${title} channel`}
              value={step.channel}
              showSelectedTick
              onChange={value => onChange({ channel: value as Channel })}
              options={[
                { value: "whatsapp", label: "WhatsApp only" },
                { value: "email", label: "Email only" },
                { value: "both", label: "Both (WhatsApp + Email)" },
              ]}
            />
          </div>
        )}
      </div>
    )}

    <div className={s.stackField}>
      <label className={s.stackLabel}>Email subject</label>
      <input
        type="text"
        className={s.textInput}
        aria-label={`${title} email subject`}
        placeholder={step.channel === "whatsapp"
          ? "Email subject (optional for WhatsApp — ready if switched to Email/Both later)"
          : "Email subject (required for Email)…"}
        maxLength={300}
        value={step.subject}
        onChange={e => onChange({ subject: e.target.value })}
      />
      {step.channel !== "whatsapp" && !step.subject.trim() && (
        <span className={s.subjectWarn}>Add an Email subject to send via Email.</span>
      )}
    </div>

    <div className={s.stackField}>
      <label className={s.stackLabel}>Message text</label>

      <VisualTextEditor
        ariaLabel="Message text"
        mode="message"
        value={step.text}
        onChange={text => onChange({ text })}
        placeholder="Write your message here…"
        minHeight={96}
        showUnderline={false}
        handleRef={editorRef}
        extraToolbar={onPreview ? (
          <button
            type="button"
            className={s.miniBtn}
            onClick={() => onPreview({
              title,
              channel: step.channel,
              subject: step.subject,
              text: step.text,
            })}
          >
            Preview
          </button>
        ) : null}
      />

      <div className={s.varPillRow}>
        <div className={s.varPillList} data-collapsed={!varsExpanded}>
          <span className={s.stackHint}>Insert variable:</span>
          <button
            type="button"
            className={s.varCopyBtn}
            data-copied={copiedVars ? "true" : undefined}
            title={copiedVars ? "Copied!" : "Copy all variables with description"}
            aria-label="Copy all variables with description"
            onMouseDown={e => e.preventDefault()}
            onClick={() => { void copyAllVariables(); }}
          >
            {copiedVars ? (
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M3.5 8.5L6.5 11.5L12.5 4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
                <path d="M10.5 5.5V3.5C10.5 2.95 10.05 2.5 9.5 2.5H3.5C2.95 2.5 2.5 2.95 2.5 3.5V9.5C2.5 10.05 2.95 10.5 3.5 10.5H5.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            )}
          </button>
          {PLACEHOLDERS.map(ph => (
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
        <button
          type="button"
          className={s.varMoreBtn}
          aria-expanded={varsExpanded}
          onClick={() => setVarsExpanded(v => !v)}
        >
          {varsExpanded ? "Less ▴" : "+ More ▾"}
        </button>
      </div>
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
  </div>;
}

function AudienceFilterPills({
  value,
  onChange,
  ariaLabel = "Filter audience",
}: {
  value: LibraryAudience;
  onChange: (next: LibraryAudience) => void;
  ariaLabel?: string;
}) {
  const opts: { id: LibraryAudience; label: string }[] = [
    { id: "client", label: "Client" },
    { id: "admin", label: "Admin" },
    { id: "both", label: "Both" },
  ];
  return (
    <div className={s.audFilterGroup} role="group" aria-label={ariaLabel}>
      {opts.map(opt => (
        <button
          key={opt.id}
          type="button"
          className={value === opt.id ? `${s.audFilterBtn} ${s.audFilterBtnActive}` : s.audFilterBtn}
          aria-pressed={value === opt.id}
          onClick={() => onChange(opt.id)}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function TemplateEditorBlock({
  label,
  audience = "client",
  msg,
  initialTemplateId,
  boxId,
  accordion,
  saving,
  hasUnsavedLegacy,
  syncSnapSeq = 0,
  topControls,
  onQuickSave,
  onChange,
}: {
  label: string;
  audience?: "client" | "admin";
  msg: SingleMsg;
  initialTemplateId?: string;
  boxId?: string;
  accordion?: AccordionCtrl;
  saving?: boolean;
  hasUnsavedLegacy?: boolean;
  syncSnapSeq?: number;
  topControls?: React.ReactNode;
  onQuickSave?: (next: SingleMsg) => Promise<QuickSaveResult>;
  onChange: (next: SingleMsg) => void;
}) {
  const lib = useMessageLibrary();
  const [audFilter, setAudFilter] = useState<LibraryAudience>(audience);
  const list = msg.templates?.length ? msg.templates : syncSingleMsg([]).templates;
  const defaultTpl = list.find(t => t.isDefault) || list[0];
  const [selectedId, setSelectedId] = useState<string>(() => (
    initialTemplateId && list.some(t => t.id === initialTemplateId) ? initialTemplateId : defaultTpl.id
  ));
  const [promptMode, setPromptMode] = useState<"" | "new" | "save_as" | "rename">("");
  const [nameInput, setNameInput] = useState("");
  const [promptAudience, setPromptAudience] = useState<LibraryAudience>(audience);
  const [promptError, setPromptError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [savedSnap, setSavedSnap] = useState<Record<string, { channel: Channel; subject: string; text: string }>>(() =>
    Object.fromEntries(list.map(t => [t.id, { channel: t.channel, subject: t.subject, text: t.text }])),
  );

  const activeTpl = list.find(t => t.id === selectedId) || defaultTpl;
  const isUnsavedPlaceholder = activeTpl.name.trim().toLowerCase() === "default"
    && !lib.items.some(i => i.id === activeTpl.id && i.kind === "template");
  const visibleLibTemplates = useMemo(
    () => filterLibraryItems(lib.items, "template", audFilter),
    [lib.items, audFilter],
  );
  const dropdownOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: { value: string; label: string }[] = isUnsavedPlaceholder
      ? [{ value: "", label: visibleLibTemplates.length ? "Select saved template…" : "No saved templates yet" }]
      : [];
    for (const t of list) {
      if (t.id === activeTpl.id && isUnsavedPlaceholder) continue;
      seen.add(t.id);
      opts.push({ value: t.id, label: `${t.name}${t.isDefault ? " ★ Default" : ""}` });
    }
    for (const item of visibleLibTemplates) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      opts.push({ value: item.id, label: item.name });
    }
    return opts;
  }, [list, visibleLibTemplates, isUnsavedPlaceholder, activeTpl.id]);

  useEffect(() => {
    if (!syncSnapSeq) return;
    setSavedSnap(Object.fromEntries(list.map(t => [t.id, { channel: t.channel, subject: t.subject, text: t.text }])));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [syncSnapSeq]);

  const libItem = lib.items.find(i => i.id === activeTpl.id && i.kind === "template");
  const snap = savedSnap[activeTpl.id] || { channel: activeTpl.channel, subject: activeTpl.subject, text: activeTpl.text };
  const isLibDrifted = Boolean(libItem) && (
    activeTpl.channel !== libItem!.channel
    || (activeTpl.subject || "").trim() !== (libItem!.subject || "").trim()
    || (activeTpl.text || "").trim() !== (libItem!.text || "").trim()
  );
  const isDirty = activeTpl.channel !== snap.channel || activeTpl.subject !== snap.subject || activeTpl.text !== snap.text;
  const canSave = isDirty || isLibDrifted || Boolean(hasUnsavedLegacy);
  const busy = Boolean(saving) || quickBusy;

  function flashSaved(labelText = "Saved ✓") {
    setSavedNotice(labelText);
    window.setTimeout(() => setSavedNotice(curr => (curr === labelText ? "" : curr)), 2400);
  }

  function patchActive(patch: Partial<Pick<TemplateItem, "channel" | "subject" | "text">>) {
    if (savedNotice) setSavedNotice("");
    if (promptError) setPromptError("");
    const nextList = list.map(t => (t.id === activeTpl.id ? { ...t, ...patch } : t));
    onChange(syncSingleMsg(nextList));
  }

  async function runQuickSave(nextMsg: SingleMsg, okLabel: string, draftLabel?: string, snapUpdate?: { id: string; channel: Channel; subject: string; text: string }) {
    if (!onQuickSave) {
      if (snapUpdate) {
        setSavedSnap(curr => ({ ...curr, [snapUpdate.id]: { channel: snapUpdate.channel, subject: snapUpdate.subject, text: snapUpdate.text } }));
      }
      flashSaved(draftLabel || okLabel);
      return;
    }
    setQuickBusy(true);
    try {
      const res = await onQuickSave(nextMsg);
      if (res.ok) {
        if (snapUpdate) {
          setSavedSnap(curr => ({ ...curr, [snapUpdate.id]: { channel: snapUpdate.channel, subject: snapUpdate.subject, text: snapUpdate.text } }));
        }
        setPromptError("");
        flashSaved(okLabel);
      } else if (draftLabel) {
        flashSaved(draftLabel);
      } else {
        setPromptError(res.message || "Could not save yet — complete required fields first.");
      }
    } finally {
      setQuickBusy(false);
    }
  }

  async function saveActiveTemplate() {
    if (!canSave || busy) return;
    if (isUnsavedPlaceholder) {
      openPrompt("save_as");
      return;
    }
    const nextMsg = syncSingleMsg(list);
    onChange(nextMsg);
    const libRes = await lib.upsertItem({
      id: activeTpl.id,
      kind: "template",
      audience,
      name: activeTpl.name,
      channel: activeTpl.channel,
      subject: activeTpl.subject,
      text: activeTpl.text,
    });
    if (!libRes.ok) {
      setPromptError(libRes.error || "Could not save template to library.");
      return;
    }
    await runQuickSave(nextMsg, "Saved ✓", undefined, {
      id: activeTpl.id,
      channel: activeTpl.channel,
      subject: activeTpl.subject,
      text: activeTpl.text,
    });
  }

  function openPrompt(mode: "new" | "save_as" | "rename") {
    setPromptMode(mode);
    setPromptError("");
    setPromptAudience(audience);
    if (mode === "rename") setNameInput(activeTpl.name);
    else if (mode === "save_as") setNameInput(isUnsavedPlaceholder ? "" : `${activeTpl.name} copy`);
    else setNameInput("");
  }

  async function confirmPrompt() {
    const clean = nameInput.trim();
    if (!clean || busy) return;
    const duplicate = list.some(t =>
      (promptMode === "rename" ? t.id !== activeTpl.id : true)
      && t.name.trim().toLowerCase() === clean.toLowerCase(),
    ) || lib.items.some(item =>
      item.kind === "template"
      && (promptMode === "rename" ? item.id !== activeTpl.id : true)
      && item.name.trim().toLowerCase() === clean.toLowerCase(),
    );
    if (duplicate) {
      setPromptError("A saved template with this name already exists.");
      return;
    }
    const mode = promptMode;
    const chosenAud = promptAudience;
    if (mode === "rename") {
      if (lib.items.some(i => i.id === activeTpl.id)) {
        const res = await lib.renameItem(activeTpl.id, clean, chosenAud);
        if (!res.ok) {
          setPromptError(res.error || "Could not rename template.");
          return;
        }
      }
      setPromptMode("");
      setNameInput("");
      setPromptError("");
      const nextMsg = syncSingleMsg(list.map(t => (t.id === activeTpl.id ? { ...t, name: clean } : t)));
      onChange(nextMsg);
      await runQuickSave(nextMsg, "Saved ✓", "Renamed in form");
    } else if (mode === "save_as") {
      const created = blankTemplate(clean, isUnsavedPlaceholder ? activeTpl.isDefault : false, {
        channel: activeTpl.channel,
        subject: activeTpl.subject,
        text: activeTpl.text,
      });
      const res = await lib.upsertItem({
        id: created.id,
        kind: "template",
        audience: chosenAud,
        name: created.name,
        channel: created.channel,
        subject: created.subject,
        text: created.text,
      });
      if (!res.ok) {
        setPromptError(res.error || "Could not save template.");
        return;
      }
      setPromptMode("");
      setNameInput("");
      setPromptError("");
      // Replace unsaved placeholder, or keep saved original at its last snapshot.
      const nextList = isUnsavedPlaceholder
        ? list.map(t => (t.id === activeTpl.id ? created : t))
        : [...list.map(t => (t.id === activeTpl.id ? { ...t, ...snap } : t)), created];
      const nextMsg = syncSingleMsg(nextList);
      onChange(nextMsg);
      setSavedSnap(curr => ({
        ...curr,
        [created.id]: { channel: created.channel, subject: created.subject, text: created.text },
      }));
      setSelectedId(created.id);
      await runQuickSave(nextMsg, "Saved ✓", "Added in form · Click Save changes");
    } else if (mode === "new") {
      const created = blankTemplate(clean, isUnsavedPlaceholder ? activeTpl.isDefault : false, { channel: activeTpl.channel, subject: "", text: "" });
      const res = await lib.upsertItem({
        id: created.id,
        kind: "template",
        audience: chosenAud,
        name: created.name,
        channel: created.channel,
        subject: "",
        text: "",
      });
      if (!res.ok) {
        setPromptError(res.error || "Could not create template.");
        return;
      }
      setPromptMode("");
      setNameInput("");
      setPromptError("");
      const nextList = isUnsavedPlaceholder
        ? list.map(t => (t.id === activeTpl.id ? created : t))
        : [...list, created];
      onChange(syncSingleMsg(nextList));
      setSavedSnap(curr => ({
        ...curr,
        [created.id]: { channel: created.channel, subject: "", text: "" },
      }));
      setSelectedId(created.id);
    }
  }

  function setAsDefault() {
    if (busy) return;
    const nextMsg = syncSingleMsg(list.map(t => ({ ...t, isDefault: t.id === activeTpl.id })));
    onChange(nextMsg);
    void runQuickSave(nextMsg, "Saved ✓", "Default updated in form");
  }

  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  async function deleteActive() {
    if (list.length <= 1 || busy) return;
    if (!(await confirm({
      title: "Delete template?",
      message: <>Delete template <strong>&ldquo;{activeTpl.name}&rdquo;</strong>? This cannot be undone.</>,
      confirmLabel: "Delete permanently",
    }))) return;
    if (lib.items.some(i => i.id === activeTpl.id)) {
      const res = await lib.deleteItem(activeTpl.id);
      if (!res.ok) {
        setPromptError(res.error || "Could not delete template.");
        return;
      }
    }
    const remaining = list.filter(t => t.id !== activeTpl.id);
    const next = syncSingleMsg(remaining);
    onChange(next);
    setSelectedId(next.templates[0].id);
    void runQuickSave(next, "Saved ✓", "Deleted in form");
  }

  const collapsible = Boolean(boxId && accordion);
  const expanded = !collapsible || accordion!.isOpen(boxId!);
  const chBrief = activeTpl.channel === "both" ? "Email + WhatsApp" : activeTpl.channel === "email" ? "Email" : "WhatsApp";
  const tplCountBrief = list.length > 1 ? `${list.length} templates · ${activeTpl.name}` : activeTpl.name;
  const textSnippet = activeTpl.text.trim() ? activeTpl.text.trim().replace(/\s+/g, " ") : "Not written yet";

  const bodyContent = (
    <div className={s.tplEditorBody}>
      <div className={s.tplBar}>
        <div className={s.gridTemplateChannel}>
          <div className={s.stackField}>
            <label className={s.stackLabel}>Saved template</label>
            <CapsuleSelect
              className={s.select}
              ariaLabel={`${label} template`}
              value={isUnsavedPlaceholder ? "" : activeTpl.id}
              menuHeader={(
                <>
                  <span className={s.miniLabel}>Show:</span>
                  <AudienceFilterPills value={audFilter} onChange={setAudFilter} ariaLabel={`${label} saved template filter`} />
                </>
              )}
              onChange={value => {
                setPromptMode("");
                setPromptError("");
                setSavedNotice("");
                if (!value) return;
                if (list.some(t => t.id === value)) {
                  setSelectedId(value);
                  return;
                }
                const picked = lib.items.find(item => item.id === value && item.kind === "template");
                if (picked) {
                  const attached: TemplateItem = {
                    id: picked.id,
                    name: picked.name,
                    channel: picked.channel,
                    subject: picked.subject,
                    text: picked.text,
                    isDefault: isUnsavedPlaceholder ? activeTpl.isDefault : false,
                  };
                  const nextList = isUnsavedPlaceholder
                    ? list.map(t => (t.id === activeTpl.id ? attached : t))
                    : [...list, attached];
                  onChange(syncSingleMsg(nextList));
                  setSavedSnap(curr => ({
                    ...curr,
                    [picked.id]: { channel: picked.channel, subject: picked.subject, text: picked.text },
                  }));
                  setSelectedId(picked.id);
                }
              }}
              options={dropdownOptions}
            />
            <span className={s.stackHint}>Auto sending uses ★ Default</span>
          </div>

          <div className={s.stackField}>
            <label className={s.stackLabel}>Channel</label>
            <CapsuleSelect
              className={s.select}
              ariaLabel={`${label} channel`}
              value={activeTpl.channel}
              onChange={value => patchActive({ channel: value as Channel })}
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
            className={canSave ? s.miniPrimaryBtn : s.miniBtn}
            disabled={!canSave || busy}
            onClick={() => { void saveActiveTemplate(); }}
          >
            {quickBusy ? "Saving…" : "Save"}
          </button>
          <button type="button" className={s.miniBtn} disabled={busy} onClick={() => openPrompt("save_as")}>Save as new</button>
          <button type="button" className={s.miniBtn} disabled={busy} onClick={() => openPrompt("new")}>+ New</button>
          {!activeTpl.isDefault && (
            <button type="button" className={s.miniBtn} disabled={busy} onClick={setAsDefault}>Set Default</button>
          )}
          <button type="button" className={s.miniBtn} disabled={busy || isUnsavedPlaceholder} onClick={() => openPrompt("rename")}>Rename</button>
          {list.length > 1 && (
            <button type="button" className={s.miniDangerBtn} disabled={busy} onClick={() => void deleteActive()}>Delete</button>
          )}
          {savedNotice && <span className={s.tplSavedTag}>{savedNotice}</span>}
          {confirmDialog}
        </div>

        {promptMode && (
          <div className={s.tplPromptRow}>
            <span className={s.miniLabel}>
              {promptMode === "new" ? "New template name:" : promptMode === "save_as" ? "Save copy as:" : "Rename to:"}
            </span>
            <input
              type="text"
              className={s.tplPromptInput}
              maxLength={80}
              autoFocus
              value={nameInput}
              onChange={e => { setNameInput(e.target.value); if (promptError) setPromptError(""); }}
              onKeyDown={e => {
                if (e.key === "Enter") { e.preventDefault(); void confirmPrompt(); }
                if (e.key === "Escape") { e.preventDefault(); setPromptMode(""); setPromptError(""); }
              }}
            />
            <AudienceFilterPills value={promptAudience} onChange={setPromptAudience} ariaLabel="Template audience" />
            <button type="button" className={s.miniBtn} disabled={!nameInput.trim() || busy} onClick={() => { void confirmPrompt(); }}>Save</button>
            <button type="button" className={s.miniBtn} onClick={() => { setPromptMode(""); setPromptError(""); }}>Cancel</button>
          </div>
        )}
        {promptError && <span className={s.tplErrText}>{promptError}</span>}
      </div>

      <MessageEditor
        title={`${label} — ${activeTpl.name}`}
        step={{ amount: 0, unit: "days", pos: "after", channel: activeTpl.channel, subject: activeTpl.subject, text: activeTpl.text }}
        showTiming={false}
        hideChannel={true}
        flat={true}
        onPreview={accordion?.openPreview}
        onChange={patch => patchActive(patch)}
      />
    </div>
  );

  return (
    <div className={s.docMsgItem}>
      <div className={s.blockHead}>
        <div className={s.inlineGroup}>
          <span className={s.audienceTag}>{label}</span>
        </div>
        <span className={s.cardSub}>
          {list.length > 1
            ? `${list.length} templates · Auto sends ★ Default`
            : "Sent immediately · Auto sends ★ Default"}
        </span>
      </div>
      {topControls}
      {bodyContent}
    </div>
  );
}

function ReminderLibraryBar({
  who,
  step,
  onApply,
  onPatch,
}: {
  who: "client" | "admin";
  step: MessageStep;
  onApply: (patch: Partial<MessageStep>) => void;
  onPatch: (patch: Partial<MessageStep>) => void;
}) {
  const lib = useMessageLibrary();
  const [audFilter, setAudFilter] = useState<LibraryAudience>(who);
  const [promptMode, setPromptMode] = useState<"" | "new" | "save_as" | "rename">("");
  const [nameInput, setNameInput] = useState("");
  const [promptAudience, setPromptAudience] = useState<LibraryAudience>(who);
  const [promptError, setPromptError] = useState("");
  const [savedNotice, setSavedNotice] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const visibleReminders = useMemo(
    () => filterLibraryItems(lib.items, "reminder", audFilter),
    [lib.items, audFilter],
  );
  const activeItem = useMemo(
    () => (step.libraryId ? lib.items.find(i => i.id === step.libraryId && i.kind === "reminder") || null : null),
    [lib.items, step.libraryId],
  );
  const isDirty = activeItem
    ? activeItem.channel !== step.channel || activeItem.subject !== step.subject || activeItem.text !== step.text
    : Boolean(step.text.trim() || step.subject.trim());

  function flashSaved(labelText = "Saved ✓") {
    setSavedNotice(labelText);
    window.setTimeout(() => setSavedNotice(curr => (curr === labelText ? "" : curr)), 2400);
  }

  function openPrompt(mode: "new" | "save_as" | "rename") {
    setPromptMode(mode);
    setPromptError("");
    setPromptAudience(who);
    if (mode === "rename" && activeItem) setNameInput(activeItem.name);
    else if (mode === "save_as") setNameInput(activeItem ? `${activeItem.name} copy` : "");
    else setNameInput("");
  }

  async function saveActive() {
    if (!activeItem) {
      openPrompt("save_as");
      return;
    }
    const res = await lib.upsertItem({
      ...activeItem,
      channel: step.channel,
      subject: step.subject,
      text: step.text,
    });
    if (!res.ok) {
      setPromptError(res.error || "Could not save reminder.");
      return;
    }
    setPromptError("");
    flashSaved("Saved ✓");
  }

  async function confirmPrompt() {
    const clean = nameInput.trim();
    if (!clean) return;
    const dup = lib.items.some(item =>
      item.kind === "reminder"
      && (promptMode === "rename" && activeItem ? item.id !== activeItem.id : true)
      && item.name.trim().toLowerCase() === clean.toLowerCase(),
    );
    if (dup) {
      setPromptError("A saved reminder with this name already exists.");
      return;
    }
    const mode = promptMode;
    const chosenAud = promptAudience;

    if (mode === "rename" && activeItem) {
      const res = await lib.renameItem(activeItem.id, clean, chosenAud);
      if (!res.ok) { setPromptError(res.error || "Could not rename reminder."); return; }
      onPatch({ libraryName: clean });
      flashSaved("Saved ✓");
    } else if (mode === "save_as") {
      const id = newObjectIdHex();
      const res = await lib.upsertItem({
        id,
        kind: "reminder",
        audience: chosenAud,
        name: clean,
        channel: step.channel,
        subject: step.subject,
        text: step.text,
      });
      if (!res.ok) { setPromptError(res.error || "Could not save reminder."); return; }
      onPatch({ libraryId: id, libraryName: clean });
      flashSaved("Saved ✓");
    } else if (mode === "new") {
      const id = newObjectIdHex();
      const res = await lib.upsertItem({
        id,
        kind: "reminder",
        audience: chosenAud,
        name: clean,
        channel: step.channel,
        subject: "",
        text: "",
      });
      if (!res.ok) { setPromptError(res.error || "Could not create reminder."); return; }
      onApply({ libraryId: id, libraryName: clean, channel: step.channel, subject: "", text: "" });
      flashSaved("Created ✓");
    }
    setPromptMode("");
    setNameInput("");
    setPromptError("");
  }

  async function deleteActive() {
    if (!activeItem) return;
    if (!(await confirm({
      title: "Delete saved reminder?",
      message: <>Delete saved reminder <strong>&ldquo;{activeItem.name}&rdquo;</strong> from the library? Existing trails will keep their current message text.</>,
      confirmLabel: "Delete permanently",
    }))) return;
    const res = await lib.deleteItem(activeItem.id);
    if (!res.ok) { setPromptError(res.error || "Could not delete reminder."); return; }
    onPatch({ libraryId: undefined, libraryName: undefined });
    flashSaved("Deleted");
  }

  const options = [
    { value: "", label: visibleReminders.length ? "Select saved reminder…" : "No saved reminders yet" },
    ...visibleReminders.map(item => ({ value: item.id, label: item.name })),
  ];
  if (activeItem && !visibleReminders.some(i => i.id === activeItem.id)) {
    options.push({ value: activeItem.id, label: activeItem.name });
  }

  return (
    <div className={s.tplBar}>
      <div className={s.gridTemplateChannel}>
        <div className={s.stackField}>
          <label className={s.stackLabel}>Saved reminder</label>
          <CapsuleSelect
            className={s.select}
            ariaLabel="Saved reminder"
            value={activeItem?.id || ""}
            menuHeader={(
              <>
                <span className={s.miniLabel}>Show:</span>
                <AudienceFilterPills value={audFilter} onChange={setAudFilter} ariaLabel="Filter saved reminders by audience" />
              </>
            )}
            onChange={value => {
              setPromptMode("");
              setPromptError("");
              setSavedNotice("");
              if (!value) {
                onPatch({ libraryId: undefined, libraryName: undefined });
                return;
              }
              const picked = lib.items.find(item => item.id === value && item.kind === "reminder");
              if (picked) {
                onApply({
                  libraryId: picked.id,
                  libraryName: picked.name,
                  channel: picked.channel,
                  subject: picked.subject,
                  text: picked.text,
                });
              }
            }}
            options={options}
          />
        </div>

        <div className={s.stackField}>
          <label className={s.stackLabel}>Channel</label>
          <CapsuleSelect
            className={s.select}
            ariaLabel="Reminder channel"
            value={step.channel}
            onChange={value => {
              if (savedNotice) setSavedNotice("");
              onPatch({ channel: value as Channel });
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
          className={isDirty ? s.miniPrimaryBtn : s.miniBtn}
          disabled={activeItem ? !isDirty : !step.text.trim()}
          onClick={saveActive}
        >
          Save
        </button>
        <button type="button" className={s.miniBtn} onClick={() => openPrompt("save_as")}>Save as new</button>
        <button type="button" className={s.miniBtn} onClick={() => openPrompt("new")}>+ New</button>
        <button type="button" className={s.miniBtn} disabled={!activeItem} onClick={() => openPrompt("rename")}>Rename</button>
        {activeItem && (
          <button type="button" className={s.miniDangerBtn} onClick={() => void deleteActive()}>Delete</button>
        )}
        {savedNotice && <span className={s.tplSavedTag}>{savedNotice}</span>}
        {confirmDialog}
      </div>

      {promptMode && (
        <div className={s.tplPromptRow}>
          <span className={s.miniLabel}>
            {promptMode === "new" ? "New reminder name:" : promptMode === "save_as" ? "Save copy as:" : "Rename to:"}
          </span>
          <input
            type="text"
            className={s.tplPromptInput}
            maxLength={80}
            autoFocus
            value={nameInput}
            onChange={e => { setNameInput(e.target.value); if (promptError) setPromptError(""); }}
            onKeyDown={e => {
              if (e.key === "Enter") { e.preventDefault(); confirmPrompt(); }
              if (e.key === "Escape") { e.preventDefault(); setPromptMode(""); setPromptError(""); }
            }}
          />
          <AudienceFilterPills value={promptAudience} onChange={setPromptAudience} ariaLabel="Reminder audience" />
          <button type="button" className={s.miniBtn} disabled={!nameInput.trim()} onClick={confirmPrompt}>Save</button>
          <button type="button" className={s.miniBtn} onClick={() => { setPromptMode(""); setPromptError(""); }}>Cancel</button>
        </div>
      )}
      {promptError && <span className={s.tplErrText}>{promptError}</span>}
    </div>
  );
}

function PlanPolicyControl({
  actions,
  availableActions,
  policy,
  onChange,
  scopeLabel,
  ariaLabel,
  mode = "both",
}: {
  actions?: { key: string }[];
  availableActions?: { key: string; label?: string }[];
  policy?: "package_default" | "force_trail";
  onChange: (next: "package_default" | "force_trail") => void;
  scopeLabel: "trail" | "stage";
  ariaLabel: string;
  mode?: "selector" | "warning" | "both";
}) {
  const selectedPlanActions = (actions || []).filter(a => a.key.startsWith("plan."));
  const hasSelectedPlanAction = selectedPlanActions.length > 0;
  const hasAnyPlanOption = availableActions
    ? availableActions.some(a => a.key.startsWith("plan."))
    : hasSelectedPlanAction;
  const effective = policy === "force_trail" ? "force_trail" : "package_default";
  const scopeText = scopeLabel === "stage" ? "Stage" : "Trail";
  const labelMap = new Map((availableActions || []).map(a => [a.key, a.label || a.key]));
  const selectedPlanNames = selectedPlanActions.map(a => labelMap.get(a.key) || a.key).join(", ");

  const showSelector = (mode === "selector" || mode === "both") && hasAnyPlanOption;
  const showWarning = (mode === "warning" || mode === "both") && hasSelectedPlanAction;
  if (!showSelector && !showWarning) return null;

  return (
    <>
      {showSelector && (
        <div className={s.stackField} style={{ marginTop: "8px" }}>
          <label className={s.stackLabel}>
            Who controls plan pause / expiry?
            <InfoTip text={`'Follow Package Settings' obeys the package's own due/grace rules. 'Follow This ${scopeText} Only' overrides package rules and forces any selected plan action below.`} />
          </label>
          <CapsuleSelect
            className={s.select}
            ariaLabel={ariaLabel}
            value={effective}
            showSelectedTick
            onChange={value => onChange(value === "force_trail" ? "force_trail" : "package_default")}
            options={[
              { value: "package_default", label: "Follow Package Settings (use the package's own due/grace rules)" },
              { value: "force_trail", label: `Follow This ${scopeText} Only (override package rules & force selected action)` },
            ]}
          />
        </div>
      )}
      {showWarning && (
        effective === "package_default" ? (
          <div className={s.policyWarn} style={{ marginTop: "8px" }}>
            <strong>Conflict warning:</strong> <strong>{selectedPlanNames}</strong> will be <strong>SKIPPED</strong> at runtime because &ldquo;Follow Package Settings&rdquo; is active. Switch to &ldquo;Follow This {scopeText} Only&rdquo; above if you want to bypass package rules and run it.
          </div>
        ) : (
          <div className={s.policyWarn} style={{ marginTop: "8px" }}>
            <strong>Bypass warning:</strong> <strong>{selectedPlanNames}</strong> will override the package&apos;s built-in payment, grace, and auto-deactivation rules and run on this {scopeLabel}&apos;s schedule.
          </div>
        )
      )}
    </>
  );
}

function ConditionsField({
  visibleConditions,
  conditions,
  conditionValues,
  fallbackValue = 50,
  conditionPolicy = "package_default",
  onChangePolicy,
  onChange,
}: {
  visibleConditions: { id: string; label: string; group: string; valueConfig?: { min: number; max: number; defaultVal: number } }[];
  conditions: string[];
  conditionValues: Record<string, number>;
  fallbackValue?: number;
  conditionPolicy?: "package_default" | "force_trail";
  onChangePolicy?: (next: "package_default" | "force_trail") => void;
  onChange: (next: {
    conditions: string[];
    condition: string;
    conditionValues: Record<string, number>;
    conditionValue: number;
  }) => void;
}) {
  if (visibleConditions.length <= 1 && !onChangePolicy) return null;
  const allowed = visibleConditions.map(c => c.id);
  const valid = conditions.filter(k => allowed.includes(k));
  const safeConditions = valid.length ? valid : ["any"];
  const numericDefs = safeConditions
    .map(k => visibleConditions.find(item => item.id === k))
    .filter((def): def is (typeof visibleConditions)[number] & { valueConfig: NonNullable<(typeof visibleConditions)[number]["valueConfig"]> } => Boolean(def?.valueConfig));
  const showCustom = visibleConditions.length > 1;
  const effectivePolicy = conditionPolicy === "force_trail" ? "force_trail" : "package_default";

  return (
    <div className={`${s.field} ${s.fieldFull}`}>
      {onChangePolicy && (
        <div className={s.stackField} style={{ marginBottom: showCustom ? "8px" : "0" }}>
          <label className={s.stackLabel}>
            Which rules should decide if this sends?
            <InfoTip text="Choose whether the package's built-in payment/grace rules remain active (with optional extra filters below), or your custom conditions override package rules." />
          </label>
          <CapsuleSelect
            className={s.select}
            ariaLabel="Condition mode"
            value={effectivePolicy}
            showSelectedTick
            onChange={value => onChangePolicy(value === "force_trail" ? "force_trail" : "package_default")}
            options={[
              { value: "package_default", label: "Use Package Rules + extra conditions below (recommended)" },
              { value: "force_trail", label: "Override Package Rules — use only my custom conditions below" },
            ]}
          />
          {effectivePolicy === "force_trail" ? (
            <div className={s.policyWarn}>
              <strong>Warning:</strong> Package&apos;s built-in payment, grace, and auto-deactivation rules will be ignored. Only your custom conditions and trail rules will apply.
            </div>
          ) : (
            <span className={s.policyHint}>
              Package rules remain active. Any conditions selected below act as extra AND filters and do not override package rules.
            </span>
          )}
        </div>
      )}
      {showCustom && visibleConditions.length > 1 && (
        <>
          <label className={s.labelRow}>
            <span>
              Send only if
              <InfoTip text="Message will only send if ALL selected conditions are true at that moment." />
            </span>
          </label>
          <SearchableMultiSelect
        tone="condition"
        ariaLabel="Send only if conditions"
        placeholder="Add condition (default: Always run)…"
        addPlaceholder="Add another condition…"
        options={visibleConditions.map(item => ({ key: item.id, label: item.label, group: item.group }))}
        values={safeConditions}
        onChange={nextRaw => {
          const nextConds = mergeMultiConditions(safeConditions, nextRaw);
          const nextVals = { ...conditionValues };
          for (const k of nextConds) {
            const def = visibleConditions.find(c => c.id === k);
            if (def?.valueConfig && nextVals[k] === undefined) nextVals[k] = def.valueConfig.defaultVal;
          }
          onChange({
            conditions: nextConds,
            condition: nextConds[0] || "any",
            conditionValues: nextVals,
            conditionValue: nextVals[nextConds[0]] ?? fallbackValue,
          });
        }}
      />
      {numericDefs.length > 0 && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px 14px", marginTop: "6px" }}>
          {numericDefs.map(def => {
            const curVal = conditionValues[def.id] ?? def.valueConfig.defaultVal;
            return (
              <label key={def.id} className={s.inlineRow} style={{ fontSize: "12px", color: "var(--pn-muted)" }}>
                <span>{def.label}:</span>
                <NumberInput
                  className={s.numInput}
                  min={def.valueConfig.min}
                  max={def.valueConfig.max}
                  aria-label={`${def.label} value`}
                  value={curVal}
                  emptyOnBlur="zero"
                  onValueChange={n => {
                    const safe = Math.max(0, n);
                    const nextVals = { ...conditionValues, [def.id]: safe };
                    onChange({
                      conditions: safeConditions,
                      condition: safeConditions[0] || "any",
                      conditionValues: nextVals,
                      conditionValue: safeConditions[0] === def.id ? safe : (nextVals[safeConditions[0]] ?? fallbackValue),
                    });
                  }}
                />
              </label>
            );
          })}
        </div>
      )}
        </>
      )}
    </div>
  );
}

function InstantAutoMsgBlock({
  state,
  stagePrefix = "s0",
  stageTriggers = [],
  actorTriggers,
  byKey,
  catalogConditions = [],
  catalogActions = [],
  accordion,
  adminActionControl,
  userActionControl,
  focusAudience,
  focusTemplateId,
  saving,
  hasUnsavedLegacy,
  syncSnapSeq = 0,
  onQuickSaveAudience,
  onChangeAdminControl,
  onChangeUserControl,
  onChange,
}: {
  state: InstantBlockState;
  stagePrefix?: string;
  stageTriggers?: string[];
  actorTriggers?: string[];
  byKey?: Map<string, WorkItem>;
  catalogConditions?: ConditionCatalogItem[];
  catalogActions?: SystemActionCatalogItem[];
  accordion?: AccordionCtrl;
  adminActionControl?: "auto" | "review" | "off";
  userActionControl?: "auto" | "review" | "off";
  focusAudience?: "client" | "admin";
  focusTemplateId?: string;
  saving?: boolean;
  hasUnsavedLegacy?: boolean;
  syncSnapSeq?: number;
  onQuickSaveAudience?: (who: "client" | "admin", next: SingleMsg) => Promise<QuickSaveResult>;
  onChangeAdminControl?: (next: "auto" | "review" | "off") => void;
  onChangeUserControl?: (next: "auto" | "review" | "off") => void;
  onChange: (next: InstantBlockState) => void;
}) {
  const showClient = state.audience === "client" || state.audience === "both";
  const showAdmin = state.audience === "admin" || state.audience === "both";

  const hasActorControls = Boolean(onChangeAdminControl && onChangeUserControl);
  const actorTriggerKeys = (actorTriggers ?? stageTriggers).filter(Boolean);
  let showAdminActor = false;
  let showUserActor = false;
  if (hasActorControls && actorTriggerKeys.length > 0) {
    for (const k of actorTriggerKeys) {
      const actors = byKey?.get(k)?.actors;
      if (Array.isArray(actors) && actors.length > 0) {
        if (actors.includes("admin")) showAdminActor = true;
        if (actors.includes("user")) showUserActor = true;
      } else {
        showAdminActor = true;
        showUserActor = true;
      }
    }
  }
  const hasVisibleActorControls = showAdminActor || showUserActor;
  const adminControlVal = adminActionControl || "auto";
  const userControlVal = userActionControl || "auto";
  const visibleConditions = useMemo(() => (
    byKey
      ? getApplicableConditions(stageTriggers.map(k => byKey.get(k)), catalogConditions, "reminder")
          .map(c => ({ id: c.key, label: c.label, group: c.group || "Conditions", valueConfig: c.valueConfig }))
      : []
  ), [byKey, stageTriggers, catalogConditions]);
  const hasConditions = visibleConditions.length > 1;
  const hasRulesToConfigure = state.audience !== "off" && (hasVisibleActorControls || hasConditions);
  const conditions = normalizeConditionsList(state.conditions, state.condition || "any");
  const conditionValues = normalizeConditionValues(state.conditionValues, state.condition || "any", state.conditionValue ?? 50);

  const [rulesOpen, setRulesOpen] = useState(false);
  const [draftAdminCtrl, setDraftAdminCtrl] = useState<"auto" | "review" | "off">(adminControlVal);
  const [draftUserCtrl, setDraftUserCtrl] = useState<"auto" | "review" | "off">(userControlVal);
  const [draftConds, setDraftConds] = useState<string[]>(conditions);
  const [draftCondVals, setDraftCondVals] = useState<Record<string, number>>(conditionValues);
  const [draftCond, setDraftCond] = useState<string>(state.condition || "any");
  const [draftCondVal, setDraftCondVal] = useState<number>(state.conditionValue ?? 50);

  function openInstantSettings() {
    setDraftAdminCtrl(adminControlVal);
    setDraftUserCtrl(userControlVal);
    setDraftConds(conditions);
    setDraftCondVals(conditionValues);
    setDraftCond(state.condition || "any");
    setDraftCondVal(state.conditionValue ?? 50);
    setRulesOpen(true);
  }

  function applyInstantSettings() {
    if (onChangeAdminControl && showAdminActor) onChangeAdminControl(draftAdminCtrl);
    if (onChangeUserControl && showUserActor) onChangeUserControl(draftUserCtrl);
    onChange({
      ...state,
      conditions: draftConds,
      conditionValues: draftCondVals,
      condition: draftCond,
      conditionValue: draftCondVal,
    });
    setRulesOpen(false);
  }

  const allowAdminReviewInDraft = state.audience !== "admin" || draftAdminCtrl === "review";

  return (
    <div className={s.stageSection} data-outline-section={`${stagePrefix}-instant`}>
      <div className={s.blockHead}>
        <div className={s.blockTitle}>
          <span className={s.sectionTitle}>
            Instant Auto Message
            <InfoTip text="Sends immediately once when the trigger happens (if conditions match). Turn Off if you only want delayed follow-up reminders." />
          </span>
        </div>
        <div className={s.inlineGroup}>
          <CapsuleSelect
            className={s.compactSelect}
            ariaLabel="Instant message audience"
            value={state.audience}
            onChange={value => {
              const nextAud = value as InstantAudience;
              onChange({ ...state, audience: nextAud });
              if (accordion) {
                if (nextAud === "admin") accordion.openOnly(`${stagePrefix}-tpl-admin`);
                else if (nextAud === "client") accordion.openOnly(`${stagePrefix}-tpl-client`);
                else if (nextAud === "both" && state.audience === "off") accordion.openOnly(`${stagePrefix}-tpl-client`);
              }
            }}
            options={[
              { value: "off", label: "Off (Don't send instant message)" },
              { value: "client", label: "Client only" },
              { value: "admin", label: "Admin / Team only" },
              { value: "both", label: "Both (Client & Admin)" },
            ]}
          />
          {hasRulesToConfigure && (
            <button type="button" className={s.rulesTriggerBtn} onClick={openInstantSettings}>
              ⚙ Settings
            </button>
          )}
        </div>
      </div>

      {state.audience === "off" && (
        <span className={s.cardSub}>Instant auto message is off for this stage.</span>
      )}

      {showClient && (
        <div data-outline-section={`${stagePrefix}-tpl-client`}>
          <TemplateEditorBlock
            label="Client instant message"
            audience="client"
            msg={state.client}
            initialTemplateId={focusAudience === "client" ? focusTemplateId : undefined}
            boxId={`${stagePrefix}-tpl-client`}
            accordion={accordion}
            saving={saving}
            hasUnsavedLegacy={hasUnsavedLegacy}
            syncSnapSeq={syncSnapSeq}
            onQuickSave={onQuickSaveAudience ? next => onQuickSaveAudience("client", next) : undefined}
            onChange={client => onChange({ ...state, client })}
          />
        </div>
      )}

      {showAdmin && (
        <div data-outline-section={`${stagePrefix}-tpl-admin`}>
          <TemplateEditorBlock
            label="Admin / Team instant message"
            audience="admin"
            msg={state.admin}
            initialTemplateId={focusAudience === "admin" ? focusTemplateId : undefined}
            boxId={`${stagePrefix}-tpl-admin`}
            accordion={accordion}
            saving={saving}
            hasUnsavedLegacy={hasUnsavedLegacy}
            syncSnapSeq={syncSnapSeq}
            onQuickSave={onQuickSaveAudience ? next => onQuickSaveAudience("admin", next) : undefined}
            onChange={admin => onChange({ ...state, admin })}
          />
        </div>
      )}

      {(() => {
        const availActions = getApplicableSystemActions(
          stageTriggers.map(k => byKey?.get(k)),
          catalogActions,
          "stage_start",
        );
        if (availActions.length === 0) return null;
        return (
          <div className={s.stageStartBox} data-outline-section={`${stagePrefix}-tpl-actions`}>
            <div className={s.stageStartHead}>
              <strong>
                System Action (Optional)
                <InfoTip text="Runs automatically when this trigger fires (no Follow-up Reminder needed). Uses the same System Actions engine and respects this Template's conditions." />
              </strong>
              <span className={s.stackHint}>Runs automatically on trigger (e.g. Add Client / Lead to Offer Subscription)</span>
            </div>
            <SystemActionsEditor
              actions={state.systemActions || []}
              availableActions={availActions}
              emptyLabel="Select One"
              onChange={systemActions => onChange({ ...state, systemActions })}
            />
          </div>
        );
      })()}

      <RulesDialogShell
        open={rulesOpen}
        title="Instant Message — Settings"
        subtitle="Configure send control and conditions for this stage's instant message."
        onClose={() => setRulesOpen(false)}
        onApply={applyInstantSettings}
      >
        {hasVisibleActorControls && (
          <div className={s.rulesModalSection}>
            <h4 className={s.rulesModalSectionTitle}>Send Control</h4>
            <div className={showAdminActor && showUserActor ? s.grid2 : undefined}>
              {showAdminActor && (
                <div className={s.stackField}>
                  <label className={s.stackLabel}>When Admin does it</label>
                  <CapsuleSelect
                    className={s.select}
                    ariaLabel="When Admin performs this trigger"
                    value={draftAdminCtrl}
                    onChange={value => setDraftAdminCtrl(value as "auto" | "review" | "off")}
                    options={[
                      { value: "auto", label: "Auto (send immediately)" },
                      ...(allowAdminReviewInDraft ? [{ value: "review", label: "Show live Send popup" }] : []),
                      { value: "off", label: "Off" },
                    ]}
                  />
                  <span className={s.stackHint}>
                    {draftAdminCtrl === "review"
                      ? "Opens live Send / Edit popup on Admin's screen."
                      : draftAdminCtrl === "off"
                        ? "No instant message on Admin action."
                        : "Sends immediately on Admin action."}
                  </span>
                </div>
              )}
              {showUserActor && (
                <div className={s.stackField}>
                  <label className={s.stackLabel}>When Client / System does it</label>
                  <CapsuleSelect
                    className={s.select}
                    ariaLabel="When Client or System triggers this automatically"
                    value={draftUserCtrl}
                    onChange={value => setDraftUserCtrl(value as "auto" | "review" | "off")}
                    options={[
                      { value: "auto", label: "Auto (send immediately)" },
                      { value: "review", label: "Hold in Review & delivery" },
                      { value: "off", label: "Off" },
                    ]}
                  />
                  <span className={s.stackHint}>
                    {draftUserCtrl === "review"
                      ? "Holds in Review & delivery for Admin approval."
                      : draftUserCtrl === "off"
                        ? "No instant message on Client / System trigger."
                        : "Sends automatically on Client / System trigger."}
                  </span>
                </div>
              )}
            </div>
          </div>
        )}
        {hasConditions && (
          <div className={s.rulesModalSection}>
            <h4 className={s.rulesModalSectionTitle}>Conditions</h4>
            <div className={s.grid2}>
              <ConditionsField
                visibleConditions={visibleConditions}
                conditions={draftConds}
                conditionValues={draftCondVals}
                fallbackValue={draftCondVal}
                conditionPolicy="force_trail"
                onChange={next => {
                  if (next.conditions !== undefined) setDraftConds(next.conditions);
                  if (next.conditionValues !== undefined) setDraftCondVals(next.conditionValues);
                  if (next.condition !== undefined) setDraftCond(next.condition);
                  if (next.conditionValue !== undefined) setDraftCondVal(next.conditionValue);
                }}
              />
            </div>
          </div>
        )}
      </RulesDialogShell>
    </div>
  );
}

function AudienceBlock({
  who,
  title,
  mode,
  steps,
  timingMode = "manual",
  packageStageOptions,
  baseDate,
  canCopyClient,
  hideHeaderTitle = false,
  boxPrefix,
  accordion,
  onModeChange,
  onCopyClient,
  onUpdateSteps,
}: {
  who: "client" | "admin";
  title: string;
  mode: MessageMode;
  steps: MessageStep[];
  timingMode?: TimingMode;
  packageStageOptions?: { id: PackageStage; label: string }[];
  baseDate: BaseDate;
  canCopyClient?: boolean;
  hideHeaderTitle?: boolean;
  boxPrefix?: string;
  accordion?: AccordionCtrl;
  onModeChange: (mode: MessageMode) => void;
  onCopyClient?: () => void;
  onUpdateSteps: (next: MessageStep[]) => void;
}) {
  const universal = who === "admin" && mode === "universal";
  const adminSyncsClient = who === "admin" && Boolean(canCopyClient) && universal;
  const primaryStep = steps[0] || blankStep(baseDate === "trigger_date" ? "after" : "before", 3);

  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const pendingFlipRef = useRef<{ oldTops: number[]; fromIdx: number; toIdx: number } | null>(null);
  const moveTimerRef = useRef<number | null>(null);
  const displacedTimerRef = useRef<number | null>(null);
  const [moveAnim, setMoveAnim] = useState<{ movedIdx: number; displacedIdx: number | null } | null>(null);

  useEffect(() => () => {
    if (moveTimerRef.current !== null) window.clearTimeout(moveTimerRef.current);
    if (displacedTimerRef.current !== null) window.clearTimeout(displacedTimerRef.current);
  }, []);

  useLayoutEffect(() => {
    const flip = pendingFlipRef.current;
    if (!flip) return;
    pendingFlipRef.current = null;

    const reducedMotion = typeof window !== "undefined"
      && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const { oldTops, fromIdx, toIdx } = flip;
    const elTo = itemRefs.current[toIdx];
    const elFrom = itemRefs.current[fromIdx];
    const targets: Array<{ el: HTMLDivElement; oldTop: number; scale: number; zIndex: string }> = [];
    if (elTo && oldTops[fromIdx] !== undefined) targets.push({ el: elTo, oldTop: oldTops[fromIdx], scale: 1.01, zIndex: "2" });
    if (elFrom && oldTops[toIdx] !== undefined) targets.push({ el: elFrom, oldTop: oldTops[toIdx], scale: 0.985, zIndex: "1" });

    if (!reducedMotion && targets.length > 0) {
      for (const { el, oldTop, scale, zIndex } of targets) {
        const newTop = el.getBoundingClientRect().top;
        const deltaY = oldTop - newTop;
        el.style.position = "relative";
        el.style.zIndex = zIndex;
        if (Math.abs(deltaY) > 1) {
          el.style.transition = "none";
          el.style.transform = `translateY(${deltaY}px) scale(${scale})`;
        }
      }
      // Force reflow so the inverted transform commits before transitioning
      void elTo?.offsetHeight;
      void elFrom?.offsetHeight;
      for (const { el } of targets) {
        el.style.transition = "transform 360ms cubic-bezier(0.22, 1, 0.36, 1)";
        el.style.transform = "";
      }
    }

    if (displacedTimerRef.current !== null) window.clearTimeout(displacedTimerRef.current);
    displacedTimerRef.current = window.setTimeout(() => {
      for (const { el } of targets) {
        el.style.transition = "";
        el.style.transform = "";
        el.style.zIndex = "";
        el.style.position = "";
      }
      setMoveAnim(prev => (prev ? { ...prev, displacedIdx: null } : null));
      if (elTo) {
        const rect = elTo.getBoundingClientRect();
        if (rect.top < 0 || rect.bottom > window.innerHeight) {
          elTo.scrollIntoView({ block: "nearest", behavior: reducedMotion ? "auto" : "smooth" });
        }
      }
    }, reducedMotion ? 0 : 380);
  }, [steps]);

  function moveStep(idx: number, dir: -1 | 1) {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= steps.length) return;
    const oldTops = steps.map((_, i) => itemRefs.current[i]?.getBoundingClientRect().top ?? 0);
    pendingFlipRef.current = { oldTops, fromIdx: idx, toIdx: nextIdx };
    setMoveAnim({ movedIdx: nextIdx, displacedIdx: idx });
    if (moveTimerRef.current !== null) window.clearTimeout(moveTimerRef.current);
    moveTimerRef.current = window.setTimeout(() => setMoveAnim(null), 900);
    const next = [...steps];
    const [moved] = next.splice(idx, 1);
    next.splice(nextIdx, 0, moved);
    onUpdateSteps(next);
  }

  return (
    <div className={s.flatSection}>
      <div className={s.blockHead}>
        {!hideHeaderTitle ? <span className={s.audienceTag}>{title}</span> : <span />}
        {who === "admin" && (
          <div className={s.inlineGroup}>
            {canCopyClient && mode === "separate" && onCopyClient && (
              <button type="button" className={s.miniBtn} onClick={onCopyClient}>Copy client&apos;s days</button>
            )}
            <CapsuleSelect
              className={s.compactSelect}
              ariaLabel={`${title} message style`}
              value={mode}
              onChange={value => onModeChange(value as MessageMode)}
              options={[
                { value: "separate", label: "Separate message per timing" },
                { value: "universal", label: canCopyClient ? "1 universal message (same days as Client)" : "1 universal message (all timings)" },
              ]}
            />
          </div>
        )}
      </div>

      {universal && !adminSyncsClient && (
        <div className={s.timingList}>
          <span className={s.miniLabel}>Timings (shared by this message)</span>
          {steps.map((slot, idx) => (
            <div key={idx} className={s.timingRow}>
              <span className={s.timingNum}>#{idx + 1}</span>
              {timingMode === "package" ? (
                <CapsuleSelect
                  className={s.select}
                  ariaLabel="Package stage"
                  value={packageStageOptions?.some(o => o.id === slot.packageStage) ? (slot.packageStage || packageStageOptions[0].id) : (packageStageOptions?.[0]?.id || "on_due")}
                  showSelectedTick
                  onChange={value => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, packageStage: value as PackageStage } : st))}
                  options={(packageStageOptions || [
                    { id: "pre_due", label: "Pre-Due (Package pre-due reminder days)" },
                    { id: "on_due", label: "On Due Date (Due day)" },
                    { id: "grace", label: "During Grace (Package grace reminder days)" },
                  ]).map(opt => ({ value: opt.id, label: opt.label }))}
                />
              ) : (
                <>
                  {slot.pos !== "on" && <>
                    <NumberInput
                      className={s.numInput}
                      min={0}
                      max={slot.unit === "hours" ? 720 : 365}
                      value={slot.amount}
                      emptyOnBlur="zero"
                      onValueChange={n => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, amount: Math.max(0, n) } : st))}
                    />
                    <CapsuleSelect
                      className={s.compactSelect}
                      ariaLabel="Timing unit"
                      value={slot.unit}
                      onChange={value => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, unit: value as Unit } : st))}
                      options={[{ value: "days", label: "days" }, { value: "hours", label: "hours" }]}
                    />
                  </>}
                  <CapsuleSelect
                    className={s.compactSelect}
                    ariaLabel="Timing position"
                    value={slot.pos}
                    onChange={value => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, pos: value as TimingPos } : st))}
                    options={[
                      { value: "before", label: timingPositionLabel("before", baseDate) },
                      { value: "on", label: timingPositionLabel("on", baseDate) },
                      { value: "after", label: timingPositionLabel("after", baseDate) },
                    ]}
                  />
                </>
              )}
              {steps.length > 1 && (
                <button type="button" className={s.miniDangerBtn} aria-label="Remove timing" onClick={() => onUpdateSteps(steps.filter((_, i) => i !== idx))}>Remove</button>
              )}
            </div>
          ))}
          {steps.length < 10 && (
            <button type="button" className={s.subtleAdd} onClick={() => onUpdateSteps([...steps, blankStep("after", 2)])}>
              + Add timing
            </button>
          )}
        </div>
      )}

      {adminSyncsClient && (
        <span className={s.cardSub}>Follows Client&apos;s timings automatically — write one message for Admin below.</span>
      )}

      {universal ? (
        <div className={s.docMsgItem}>
          <ReminderLibraryBar
            who={who}
            step={primaryStep}
            onApply={patch => onUpdateSteps(steps.map(st => ({ ...st, ...patch })))}
            onPatch={patch => onUpdateSteps(steps.map(st => ({ ...st, ...patch })))}
          />
          <MessageEditor
            title="Universal Admin message"
            step={primaryStep}
            showTiming={false}
            hideChannel={true}
            flat={true}
            onPreview={accordion?.openPreview}
            onChange={patch => onUpdateSteps(steps.map(st => ({ ...st, channel: patch.channel ?? st.channel, subject: patch.subject ?? st.subject, text: patch.text ?? st.text })))}
          />
        </div>
      ) : (
        <div className={s.docFlatGroup}>
          {steps.map((step, idx) => (
            <div
              key={idx}
              ref={el => { itemRefs.current[idx] = el; }}
              className={s.docMsgItem}
              data-just-moved={moveAnim?.movedIdx === idx ? "true" : undefined}
              data-just-displaced={moveAnim?.displacedIdx === idx ? "true" : undefined}
            >
              <ReminderLibraryBar
                who={who}
                step={step}
                onApply={patch => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, ...patch } : st))}
                onPatch={patch => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, ...patch } : st))}
              />
              <MessageEditor
                title={`Message #${idx + 1}`}
                step={step}
                showTiming={true}
                timingMode={timingMode}
                packageStageOptions={packageStageOptions}
                baseDate={baseDate}
                canRemove={steps.length > 1}
                flat={true}
                hideChannel={true}
                onPreview={accordion?.openPreview}
                onMoveUp={idx > 0 ? () => moveStep(idx, -1) : undefined}
                onMoveDown={idx < steps.length - 1 ? () => moveStep(idx, 1) : undefined}
                onChange={patch => onUpdateSteps(steps.map((st, i) => i === idx ? { ...st, ...patch } : st))}
                onRemove={() => onUpdateSteps(steps.filter((_, i) => i !== idx))}
              />
            </div>
          ))}
          {steps.length < 10 && (
            <button
              type="button"
              className={s.subtleAdd}
              onClick={() => onUpdateSteps([...steps, blankStep("after", 2)])}
            >
              + Add follow-up message
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ActionControlField({
  ctrl,
  value,
  onChange,
}: {
  ctrl: SystemActionControlDef;
  value: string | number | boolean | undefined;
  onChange: (next: string | number | boolean) => void;
}) {
  if (ctrl.type === "boolean") {
    return (
      <label className={s.actionCheckLabel}>
        <input
          type="checkbox"
          checked={value !== undefined ? Boolean(value) : Boolean(ctrl.defaultVal)}
          onChange={e => onChange(e.target.checked)}
        />
        <span>
          {ctrl.label}
          {ctrl.description && <InfoTip text={ctrl.description} />}
        </span>
      </label>
    );
  }
  if (ctrl.type === "select") {
    const val = typeof value === "string" ? value : String(ctrl.defaultVal ?? "");
    return (
      <div className={s.stackField}>
        <label className={s.stackLabel}>{ctrl.label}</label>
        <CapsuleSelect className={s.select} ariaLabel={ctrl.label} value={val} placeholder="Select One" showSelectedTick onChange={onChange} options={(ctrl.options || []).map(opt => ({ value: opt.value, label: opt.label }))} />
      </div>
    );
  }
  if (ctrl.type === "number") {
    const numVal = typeof value === "number" && Number.isFinite(value) ? value : Number(ctrl.defaultVal ?? 1);
    return (
      <div className={s.stackField}>
        <label className={s.stackLabel}>{ctrl.label}{ctrl.unit ? ` (${ctrl.unit})` : ""}</label>
        <NumberInput
          className={s.numInput}
          min={ctrl.min ?? 0}
          max={ctrl.max ?? 365}
          value={numVal}
          emptyOnBlur="revert"
          onValueChange={n => onChange(n)}
        />
      </div>
    );
  }
  const strVal = typeof value === "string" ? value : String(ctrl.defaultVal ?? "");
  return (
    <div className={s.stackField}>
      <label className={s.stackLabel}>{ctrl.label}</label>
      <input
        type="text"
        className={s.input}
        maxLength={ctrl.maxLength ?? 300}
        placeholder={ctrl.placeholder || ""}
        value={strVal}
        onChange={e => onChange(e.target.value)}
      />
    </div>
  );
}

function SystemActionsEditor({
  actions,
  availableActions,
  onChange,
  emptyLabel = "Select One",
}: {
  actions: SystemActionItem[];
  availableActions: SystemActionCatalogItem[];
  onChange: (next: SystemActionItem[]) => void;
  emptyLabel?: string;
}) {
  const byActionKey = useMemo(() => new Map(availableActions.map(a => [a.key, a])), [availableActions]);
  const selectedKeys = useMemo(() => new Set(actions.map(a => a.key)), [actions]);
  const pickable = useMemo(() => availableActions.filter(a => !selectedKeys.has(a.key)), [availableActions, selectedKeys]);

  function addAction(key: string) {
    if (!key) return;
    const def = byActionKey.get(key);
    if (!def) return;
    onChange([...actions, { key, config: defaultConfigForAction(def) }]);
  }

  function updateActionConfig(idx: number, ctrlKey: string, val: string | number | boolean) {
    onChange(actions.map((item, i) => (
      i === idx ? { ...item, config: { ...item.config, [ctrlKey]: val } } : item
    )));
  }

  function removeAction(idx: number) {
    onChange(actions.filter((_, i) => i !== idx));
  }

  const groupedPickable = useMemo(() => {
    const map = new Map<string, SystemActionCatalogItem[]>();
    for (const item of pickable) {
      const list = map.get(item.group) || [];
      list.push(item);
      map.set(item.group, list);
    }
    return [...map.entries()];
  }, [pickable]);

  return (
    <div className={s.actionList}>
      {actions.map((item, idx) => {
        const def = byActionKey.get(item.key);
        return (
          <div key={`${item.key}-${idx}`} className={s.actionItemRow}>
            <div className={s.actionItemHead}>
              <span className={s.actionItemTitle}>
                <span className={s.actionSelectedTick} aria-hidden="true">✓</span>
                {def?.label || item.key}
              </span>
              <button type="button" className={s.miniDangerBtn} onClick={() => removeAction(idx)}>
                Remove
              </button>
            </div>
            {def?.description && <span className={s.stackHint}>{def.description}</span>}
            {def && def.controls.length > 0 && (() => {
              const mainCtrls = def.controls.filter(c => c.type !== "boolean");
              const boolCtrls = def.controls.filter(c => c.type === "boolean");
              return (
                <>
                  {mainCtrls.length > 0 && (
                    <div className={s.actionControlsGrid}>
                      {mainCtrls.map(ctrl => (
                        <ActionControlField
                          key={ctrl.key}
                          ctrl={ctrl}
                          value={item.config[ctrl.key]}
                          onChange={val => updateActionConfig(idx, ctrl.key, val)}
                        />
                      ))}
                    </div>
                  )}
                  {boolCtrls.length > 0 && (
                    <div className={s.actionChecksGrid}>
                      {boolCtrls.map(ctrl => (
                        <ActionControlField
                          key={ctrl.key}
                          ctrl={ctrl}
                          value={item.config[ctrl.key]}
                          onChange={val => updateActionConfig(idx, ctrl.key, val)}
                        />
                      ))}
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        );
      })}
      {pickable.length > 0 && actions.length < 5 && (
        <div className={actions.length > 0 ? s.actionAddWrap : undefined}>
          <CapsuleSelect
            className={s.select}
            ariaLabel="Add system action"
            value=""
            placeholder={actions.length > 0 ? "+ Add another action (Select One)" : emptyLabel}
            showSelectedTick
            onChange={addAction}
            options={[
              { value: "", label: actions.length > 0 ? "+ Add another action (Select One)" : emptyLabel },
              ...groupedPickable.flatMap(([group, items]) => items.map(a => ({ value: a.key, label: `${group} · ${a.label}` }))),
            ]}
          />
        </div>
      )}
    </div>
  );
}

function computeReminderMeta({
  rem,
  stageTriggers,
  byKey,
  scope,
  catalogConditions,
  catalogActions,
}: {
  rem: Reminder;
  stageTriggers: string[];
  byKey: Map<string, WorkItem>;
  scope: PackageScopeMode | "";
  catalogConditions: ConditionCatalogItem[];
  catalogActions: SystemActionCatalogItem[];
}) {
  const effectiveTriggers = rem.startTrigger !== "__main__" ? [rem.startTrigger] : stageTriggers;
  const effectiveWorks = effectiveTriggers.map(k => byKey.get(k));
  const liveReminderConds = getApplicableConditions(effectiveWorks, catalogConditions, "reminder");
  const liveEscalationActions = getApplicableSystemActions(effectiveWorks, catalogActions, "escalation", scope);
  const allowedConds = liveReminderConds.map(c => c.key);
  const visibleConditions = liveReminderConds.map(c => ({ id: c.key, label: c.label, group: c.group || "Conditions", valueConfig: c.valueConfig }));
  const rawConditions = normalizeConditionsList(rem.conditions, rem.condition);
  const validConds = rawConditions.filter(k => allowedConds.includes(k));
  const safeConditions = validConds.length ? validConds : ["any"];
  const conditionValues = normalizeConditionValues(rem.conditionValues, rem.condition, rem.conditionValue);
  const visibleBaseDates = getApplicableBaseDates(effectiveWorks, scope);
  const safeBaseDate: BaseDate = visibleBaseDates.some(d => d.id === rem.countDaysFrom)
    ? rem.countDaysFrom
    : (visibleBaseDates[0]?.id || "trigger_date");
  const resolvedPkgTimingKind: PackageTimingKind | null = (() => {
    for (const w of effectiveWorks) {
      const k = w?.packageTimingKind || null;
      if (k === "monthly_billing" && scope !== "onetime") return "monthly_billing";
      if (k === "onetime_inactivity" && scope !== "monthly") return "onetime_inactivity";
    }
    return null;
  })();
  const canPackageTiming = resolvedPkgTimingKind !== null;
  const effectiveTimingMode: TimingMode = canPackageTiming && rem.timingMode === "package" ? "package" : "manual";
  const packageStageOptions: { id: PackageStage; label: string }[] = resolvedPkgTimingKind === "onetime_inactivity"
    ? [
        { id: "pre_deactivation", label: "Pre-Deactivation Countdown (Package countdown days)" },
        { id: "on_deactivation", label: "On Auto-Deactivation Date (Inactivity deactivation day)" },
      ]
    : [
        { id: "pre_due", label: "Pre-Due (Package pre-due reminder days)" },
        { id: "on_due", label: "On Due Date (Due day)" },
        { id: "grace", label: "During Grace (Package grace reminder days)" },
      ];
  const isDueAnchored = effectiveTimingMode === "package" || safeBaseDate !== "trigger_date";
  const dueTargetLabel = effectiveTimingMode === "package" && resolvedPkgTimingKind === "onetime_inactivity"
    ? "auto-deactivation date"
    : safeBaseDate === "grace_end_date"
    ? "grace end date"
    : safeBaseDate === "expiry_date"
      ? "expiry date"
      : safeBaseDate === "deadline_date"
        ? "project deadline"
        : safeBaseDate === "deactivation_date"
          ? "auto-deactivation date"
          : "due date";
  const timeoutCfg: TimeoutConfig = rem.onTimeout || defaultTimeoutConfig(0);
  const hasStageContinueAction = timeoutCfg.actions.some(a => a.key === "stage.continue");
  const isHourly = isHourlyReminder({ ...rem, timingMode: effectiveTimingMode });
  const everyHoursVal = Math.min(24, Math.max(1, Math.round(rem.repeatEveryHours || 1)));
  const isDeactivationReminder = safeBaseDate === "deactivation_date"
    || (effectiveTimingMode === "package" && resolvedPkgTimingKind === "onetime_inactivity");

  return {
    effectiveTriggers,
    liveEscalationActions,
    visibleConditions,
    safeConditions,
    conditionValues,
    visibleBaseDates,
    safeBaseDate,
    resolvedPkgTimingKind,
    canPackageTiming,
    effectiveTimingMode,
    packageStageOptions,
    isDueAnchored,
    dueTargetLabel,
    timeoutCfg,
    hasStageContinueAction,
    isHourly,
    everyHoursVal,
    isDeactivationReminder,
  };
}

function ReminderCard({
  index,
  depth,
  stagePrefix = "s0",
  stageId = 0,
  accordion,
  reminder,
  stageTriggers,
  stageTriggersLabel,
  folders,
  byKey,
  scope = "",
  catalogConditions = [],
  catalogActions = [],
  triggerBadges,
  existingTrails,
  currentTrailId,
  currentStages,
  onCreateTimeoutStage,
  onDiscardTimeoutStage,
  onChange,
  onRemove,
}: {
  index: number;
  depth: number;
  stagePrefix?: string;
  stageId?: number;
  accordion?: AccordionCtrl;
  reminder: Reminder;
  stageTriggers: string[];
  stageTriggersLabel: string;
  folders: WorkFolder[];
  byKey: Map<string, WorkItem>;
  scope?: PackageScopeMode | "";
  catalogConditions?: ConditionCatalogItem[];
  catalogActions?: SystemActionCatalogItem[];
  triggerBadges?: Map<string, TriggerBadgeInfo>;
  existingTrails?: TrailForm[];
  currentTrailId?: string;
  currentStages?: TrailStage[];
  onCreateTimeoutStage?: (parentStageId: number, parentTriggers: string[], parentStopOn: string[]) => number;
  onDiscardTimeoutStage?: (stageId: number) => void;
  onChange: (reminder: Reminder) => void;
  onRemove: () => void;
}) {
  const set = (patch: Partial<Reminder>) => onChange({ ...reminder, ...patch });

  const viewMeta = useMemo(
    () => computeReminderMeta({ rem: reminder, stageTriggers, byKey, scope, catalogConditions, catalogActions }),
    [reminder, stageTriggers, byKey, scope, catalogConditions, catalogActions],
  );

  const [rulesOpen, setRulesOpen] = useState(false);
  const [draft, setDraft] = useState<Reminder>(reminder);
  const createdStageIdsRef = useRef<number[]>([]);

  const draftMeta = useMemo(
    () => computeReminderMeta({ rem: draft, stageTriggers, byKey, scope, catalogConditions, catalogActions }),
    [draft, stageTriggers, byKey, scope, catalogConditions, catalogActions],
  );

  function openRulesModal() {
    createdStageIdsRef.current = [];
    setDraft(reminder);
    setRulesOpen(true);
  }

  function closeRulesModal() {
    if (onDiscardTimeoutStage && createdStageIdsRef.current.length > 0) {
      for (const sid of createdStageIdsRef.current) onDiscardTimeoutStage(sid);
    }
    createdStageIdsRef.current = [];
    setRulesOpen(false);
  }

  function applyRulesModal() {
    createdStageIdsRef.current = [];
    onChange(draft);
    setRulesOpen(false);
  }

  const setDraftFields = (patch: Partial<Reminder>) => setDraft(curr => ({ ...curr, ...patch }));
  const setDraftTimeout = (patch: Partial<TimeoutConfig>) => setDraft(curr => ({
    ...curr,
    onTimeout: { ...(curr.onTimeout || defaultTimeoutConfig(0)), ...patch },
  }));

  const timeoutStages = (currentStages || []).filter(st => st.source === "previous_timeout" && st.id !== stageId);
  const showClient = reminder.audience === "client" || reminder.audience === "both";
  const showAdmin = reminder.audience === "admin" || reminder.audience === "both";

  function copyClientDays() {
    set({
      adminMode: "separate",
      adminSteps: reminder.clientSteps.map(st => ({ ...st })),
    });
  }

  function handleDraftStartTriggerChange(nextStart: string) {
    const targetKeys = nextStart === "__main__" ? stageTriggers : [nextStart];
    const targetWorks = targetKeys.map(k => byKey.get(k));
    const liveNext = getApplicableConditions(targetWorks, catalogConditions, "reminder");
    const nextAllowed = liveNext.map(c => c.key);
    const nextBaseDates = getApplicableBaseDates(targetWorks, scope);
    const preferredBase = nextBaseDates[0]?.id || "trigger_date";
    const nextBase: BaseDate = !nextBaseDates.some(d => d.id === draft.countDaysFrom)
      ? preferredBase
      : (draft.countDaysFrom === "trigger_date" && preferredBase !== "trigger_date" ? preferredBase : draft.countDaysFrom);
    const nextConds = normalizeConditionsList(draft.conditions, draft.condition).filter(k => nextAllowed.includes(k));
    const safeNextConds = nextConds.length ? nextConds : ["any"];
    const nextCanPkg = targetWorks.some(w => {
      const k = w?.packageTimingKind || null;
      return (k === "monthly_billing" && scope !== "onetime") || (k === "onetime_inactivity" && scope !== "monthly");
    });
    setDraftFields({
      startTrigger: nextStart,
      timingMode: nextCanPkg ? (draft.timingMode || "manual") : "manual",
      countDaysFrom: nextBase,
      repeatMode: nextBase === "trigger_date" && draft.repeatMode === "until_due" ? "off" : draft.repeatMode,
      condition: safeNextConds[0] || "any",
      conditions: safeNextConds,
      stopOn: draft.stopOn.filter(k => !targetKeys.includes(k)),
    });
  }

  function handleDraftBaseDateChange(nextBase: BaseDate) {
    if (nextBase === "trigger_date") {
      setDraftFields({
        countDaysFrom: nextBase,
        repeatMode: draft.repeatMode === "until_due" ? "off" : draft.repeatMode,
      });
      return;
    }
    if (nextBase === "deactivation_date") {
      const onlyDefaultPaidStop = draft.stopOn.length === 0 || (draft.stopOn.length === 1 && draft.stopOn[0] === "payment.received");
      const inactivityStops = ["project.completed", "project.deactivated"].filter(k => byKey.has(k));
      setDraftFields({
        countDaysFrom: nextBase,
        ...(onlyDefaultPaidStop && inactivityStops.length ? { stopOn: inactivityStops } : {}),
      });
      return;
    }
    setDraftFields({ countDaysFrom: nextBase });
  }

  return <div className={s.remSection} data-depth={Math.min(depth, 3)}>
    <header className={s.remHeaderBar}>
      <div className={s.remHeaderInfo} data-outline-section={`${stagePrefix}-condition`}>
        <strong data-outline-section={`${stagePrefix}-stop`}>
          {index === 0 ? "Follow-up Reminder" : `Follow-up Reminder ${index + 1}`}
        </strong>
      </div>
      <div className={s.remHeaderActions}>
        <CapsuleSelect
          className={s.compactSelect}
          ariaLabel="Reminder audience"
          value={reminder.audience}
          onChange={value => {
            const nextAud = value as ReminderAudience;
            set({ audience: nextAud });
            if (accordion) {
              if (nextAud === "admin") {
                accordion.openOnly(`${stagePrefix}-r${reminder.id}-admin-${reminder.adminMode === "universal" ? "u" : "0"}`);
              } else if (nextAud === "client") {
                accordion.openOnly(`${stagePrefix}-r${reminder.id}-client-${reminder.clientMode === "universal" ? "u" : "0"}`);
              } else if (nextAud === "both" && reminder.audience === "client") {
                accordion.openOnly(`${stagePrefix}-r${reminder.id}-admin-${reminder.adminMode === "universal" ? "u" : "0"}`);
              } else if (nextAud === "both" && reminder.audience === "admin") {
                accordion.openOnly(`${stagePrefix}-r${reminder.id}-client-${reminder.clientMode === "universal" ? "u" : "0"}`);
              }
            }
          }}
          options={[
            { value: "client", label: "Client only" },
            { value: "admin", label: "Admin / Team only" },
            { value: "both", label: "Both (Client & Admin)" },
          ]}
        />
        <button type="button" className={s.rulesTriggerBtn} onClick={openRulesModal}>
          ⚙ Settings
        </button>
        <button
          type="button"
          className={s.miniDangerBtn}
          aria-label={`Remove reminder ${index + 1}`}
          onClick={onRemove}
        >
          Remove
        </button>
      </div>
    </header>

    <div className={s.remBodyFlat}>
      {/* Client messages first, then Admin / Team messages */}
      {showClient && (
        <div data-outline-section={`${stagePrefix}-rem-client`}>
          <AudienceBlock
            who="client"
            title="Client messages"
            mode={reminder.clientMode}
            steps={reminder.clientSteps}
            timingMode={viewMeta.effectiveTimingMode}
            packageStageOptions={viewMeta.packageStageOptions}
            baseDate={viewMeta.safeBaseDate}
            boxPrefix={`${stagePrefix}-r${reminder.id}-client`}
            accordion={accordion}
            onModeChange={clientMode => {
              set({ clientMode });
              if (accordion) {
                accordion.openOnly(`${stagePrefix}-r${reminder.id}-client-${clientMode === "universal" ? "u" : "0"}`);
              }
            }}
            onUpdateSteps={clientSteps => set({ clientSteps })}
          />
        </div>
      )}
      {showClient && showAdmin && <div className={s.subDivider} role="separator" />}
      {showAdmin && (
        <div data-outline-section={`${stagePrefix}-rem-admin`}>
          <AudienceBlock
            who="admin"
            title="Admin / Team messages"
            mode={reminder.adminMode}
            steps={reminder.adminSteps}
            timingMode={viewMeta.effectiveTimingMode}
            packageStageOptions={viewMeta.packageStageOptions}
            baseDate={viewMeta.safeBaseDate}
            canCopyClient={showClient}
            boxPrefix={`${stagePrefix}-r${reminder.id}-admin`}
            accordion={accordion}
            onModeChange={adminMode => {
              set({ adminMode });
              if (accordion) {
                accordion.openOnly(`${stagePrefix}-r${reminder.id}-admin-${adminMode === "universal" ? "u" : "0"}`);
              }
            }}
            onCopyClient={copyClientDays}
            onUpdateSteps={adminSteps => set({ adminSteps })}
          />
        </div>
      )}
    </div>

    <RulesDialogShell
      open={rulesOpen}
      title="Follow-up Reminder — Settings"
      subtitle="Configure start trigger, timing, conditions, repeat schedule, stop triggers, and timeout actions."
      onClose={closeRulesModal}
      onApply={applyRulesModal}
    >
      {/* Section 1: Start & Timing */}
      <div className={s.rulesModalSection}>
        <h4 className={s.rulesModalSectionTitle}>Start &amp; Timing</h4>
        <div className={s.grid2}>
          <div className={`${s.field} ${s.fieldFull}`}>
            <label className={s.labelRow}><span>Start when</span></label>
            <MultiTriggerSelect
              single
              ariaLabel="Start reminder trigger"
              emptyPlaceholder="Search & select trigger…"
              addPlaceholder="Change trigger…"
              values={[draft.startTrigger || "__main__"]}
              folders={folders}
              byKey={byKey}
              defaultOption={{ key: "__main__", label: `Same as stage trigger (${stageTriggersLabel || "selected trigger"})` }}
              onChange={next => handleDraftStartTriggerChange(next[0] || "__main__")}
            />
          </div>

          {draftMeta.canPackageTiming && (
            <div className={s.field}>
              <label className={s.labelRow}>
                <span>
                  Timing mode
                  <InfoTip text="Follow Package Timing reads reminder days from each package automatically; Custom Timing lets you enter exact days manually." />
                </span>
              </label>
              <CapsuleSelect
                className={s.select}
                ariaLabel="Timing mode"
                value={draftMeta.effectiveTimingMode}
                showSelectedTick
                onChange={value => setDraftFields({ timingMode: value === "package" ? "package" : "manual" })}
                options={[
                  { value: "package", label: "Follow Package Timing (Auto)" },
                  { value: "manual", label: "Custom Timing (Manual)" },
                ]}
              />
            </div>
          )}

          {draftMeta.effectiveTimingMode !== "package" && (
            <div className={s.field}>
              <label className={s.labelRow}>
                <span>
                  Count days from
                  <InfoTip text="Sets Day 0 for counting follow-up days (e.g. Trigger date, Due date, or Auto-Deactivation Date). Disabled if this trigger only has one date option." />
                </span>
              </label>
              <CapsuleSelect
                className={s.select}
                ariaLabel="Count days from"
                disabled={draftMeta.visibleBaseDates.length <= 1}
                value={draftMeta.safeBaseDate}
                onChange={value => handleDraftBaseDateChange(value as BaseDate)}
                options={draftMeta.visibleBaseDates.map(item => ({ value: item.id, label: item.label }))}
              />
            </div>
          )}
        </div>
      </div>

      {/* Section 2: Conditions & Plan Policy */}
      {(draftMeta.visibleConditions.length > 1 || draftMeta.isDeactivationReminder) && (
        <div className={s.rulesModalSection}>
          <h4 className={s.rulesModalSectionTitle}>Conditions</h4>
          <div className={s.grid2}>
            <div className={s.fieldFull}>
              <ConditionsField
                visibleConditions={draftMeta.visibleConditions}
                conditions={draftMeta.safeConditions}
                conditionValues={draftMeta.conditionValues}
                fallbackValue={draft.conditionValue}
                conditionPolicy={draftMeta.isDeactivationReminder ? (draft.conditionPolicy === "force_trail" ? "force_trail" : "package_default") : "force_trail"}
                onChangePolicy={draftMeta.isDeactivationReminder ? (conditionPolicy => setDraftFields({ conditionPolicy })) : undefined}
                onChange={next => setDraftFields(next)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Section 3: Repeat Schedule */}
      <div className={s.rulesModalSection}>
        <h4 className={s.rulesModalSectionTitle}>Repeat Schedule</h4>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-start" }}>
          <div className={s.stackField} style={{ flex: "1 1 200px", minWidth: 0 }}>
            <label className={s.stackLabel}>
              Repeat mode
              <InfoTip text="Repeats your LAST follow-up message after all scheduled steps above finish." />
            </label>
            <CapsuleSelect
              className={s.select}
              ariaLabel="Repeat mode"
              value={draft.repeatMode}
              showSelectedTick
              onChange={value => {
                const nextMode = value as RepeatMode;
                setDraftFields({
                  repeatMode: nextMode,
                  ...(nextMode !== "off" && draftMeta.isHourly && !draft.repeatWindowStart && !draft.repeatWindowEnd
                    ? { repeatWindowStart: "10:00", repeatWindowEnd: "20:00" }
                    : {}),
                  ...(nextMode === "permanent" && draftMeta.timeoutCfg.enabled ? { onTimeout: { ...draftMeta.timeoutCfg, enabled: false } } : {}),
                });
              }}
              options={[
                { value: "off", label: "Off — Send scheduled steps once (no repeat)" },
                ...(draftMeta.isDueAnchored ? [{ value: "until_due", label: `Repeat until ${draftMeta.dueTargetLabel}` }] : []),
                { value: "permanent", label: draftMeta.isHourly ? "Repeat hourly until stopped" : "Repeat daily until stopped" },
                { value: "limited", label: "Repeat for fixed number of days" },
              ]}
            />
          </div>
          {draft.repeatMode === "limited" && (
            <div className={s.stackField} style={{ flex: "0 0 auto" }}>
              <label className={s.stackLabel}>For (days)</label>
              <NumberInput
                className={s.numInput}
                min={1}
                max={180}
                aria-label="Repeat for days"
                value={draft.repeatForDays}
                emptyOnBlur="revert"
                onValueChange={n => setDraftFields({ repeatForDays: Math.max(1, n) })}
              />
            </div>
          )}
          {draft.repeatMode !== "off" && (draftMeta.isHourly ? (
            <div className={s.stackField} style={{ flex: "0 0 auto" }}>
              <label className={s.stackLabel}>Every (hours)</label>
              <NumberInput
                className={s.numInput}
                min={1}
                max={24}
                aria-label="Repeat every hours"
                value={draftMeta.everyHoursVal}
                emptyOnBlur="revert"
                onValueChange={n => setDraftFields({ repeatEveryHours: Math.min(24, Math.max(1, Math.round(n))) })}
              />
            </div>
          ) : (
            <>
              <div className={s.stackField} style={{ flex: "0 0 auto" }}>
                <label className={s.stackLabel}>Every (days)</label>
                <NumberInput
                  className={s.numInput}
                  min={1}
                  max={90}
                  aria-label="Repeat every days"
                  value={draft.repeatEveryDays}
                  emptyOnBlur="revert"
                  onValueChange={n => setDraftFields({ repeatEveryDays: Math.max(1, n) })}
                />
              </div>
              <div className={s.stackField} style={{ flex: "0 0 130px" }}>
                <label className={s.stackLabel}>Per day</label>
                <CapsuleSelect
                  className={s.select}
                  ariaLabel="Per day frequency"
                  value={String(draft.repeatPerDay)}
                  showSelectedTick
                  onChange={value => {
                    const nextPerDay = Number(value || 1);
                    setDraftFields({
                      repeatPerDay: nextPerDay,
                      ...(nextPerDay > 1 && !draft.repeatWindowStart && !draft.repeatWindowEnd
                        ? { repeatWindowStart: "10:00", repeatWindowEnd: "20:00" }
                        : {}),
                    });
                  }}
                  options={[
                    { value: "1", label: "1x / day" },
                    { value: "2", label: "2x / day" },
                    { value: "3", label: "3x / day" },
                    { value: "4", label: "4x / day" },
                  ]}
                />
              </div>
            </>
          ))}
        </div>
        {draft.repeatMode !== "off" && (() => {
          const showEndTime = draftMeta.isHourly || draft.repeatPerDay > 1;
          const win = describeRepeatWindowSlots(draft.repeatWindowStart, draft.repeatWindowEnd, draft.repeatPerDay, draftMeta.isHourly);
          const tzLabel = draft.repeatTimezone === "client_local" && draft.audience !== "admin"
            ? (draft.audience === "both" ? "Client: local time · Admin: India IST" : "Client's local time")
            : "India (IST)";
          return (
            <div className={s.stackField} style={{ marginTop: 4 }}>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: showEndTime ? "repeat(3, minmax(0, 1fr))" : "repeat(2, minmax(0, 1fr))",
                  gap: 12,
                  alignItems: "end",
                }}
              >
                <div className={s.stackField} style={{ minWidth: 0 }}>
                  <label className={s.stackLabel} title="Worker checks every ~1 minute. Set at least 5+ minutes ahead of current time if you want today's first slot to send today.">
                    Start time <span aria-hidden="true" style={{ opacity: 0.7, cursor: "help" }}>ⓘ</span>
                  </label>
                  <input
                    type="time"
                    className={s.numInput}
                    style={{ width: "100%", textAlign: "left" }}
                    aria-label="Reminder window start time"
                    value={draft.repeatWindowStart || ""}
                    onChange={e => setDraftFields({ repeatWindowStart: e.target.value })}
                  />
                </div>
                {showEndTime && (
                  <div className={s.stackField} style={{ minWidth: 0 }}>
                    <label className={s.stackLabel}>
                      End time
                      <InfoTip text={draftMeta.isHourly ? "Hourly repeats only send between Start time and End time (skips nighttime)." : "1x/day sends at Start time; 2x/day sends at both Start time and End time."} />
                    </label>
                    <input
                      type="time"
                      className={s.numInput}
                      style={{ width: "100%", textAlign: "left" }}
                      aria-label="Reminder window end time"
                      value={draft.repeatWindowEnd || ""}
                      onChange={e => setDraftFields({ repeatWindowEnd: e.target.value })}
                    />
                  </div>
                )}
                <div className={s.stackField} style={{ minWidth: 0 }}>
                  <label className={s.stackLabel}>Timezone</label>
                  <CapsuleSelect
                    className={s.select}
                    ariaLabel="Reminder window timezone"
                    value={draft.audience === "admin" ? "ist" : (draft.repeatTimezone || "ist")}
                    onChange={value => setDraftFields({ repeatTimezone: value as RepeatTimezoneMode })}
                    options={draft.audience === "admin"
                      ? [{ value: "ist", label: "India (IST)" }]
                      : [
                          { value: "ist", label: "India (IST) — Default" },
                          { value: "client_local", label: "Client's local time (by phone)" },
                        ]}
                  />
                </div>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
                {win.error ? (
                  <p className={s.whenHint} style={{ color: "var(--pn-err, #b91c1c)", fontWeight: 600, margin: 0 }}>{win.error}</p>
                ) : draftMeta.isHourly ? (
                  win.slots.length === 2 ? (
                    <p className={s.whenHint} style={{ margin: 0 }}>
                      Repeats every <strong>{draftMeta.everyHoursVal}h</strong> between <strong>{win.slots[0]} – {win.slots[1]}</strong> ({tzLabel})
                    </p>
                  ) : (
                    <p className={s.whenHint} style={{ margin: 0 }}>
                      Repeats every <strong>{draftMeta.everyHoursVal}h</strong> (24/7 — set Start &amp; End time to skip nighttime).
                    </p>
                  )
                ) : win.slots.length > 0 ? (
                  <p className={s.whenHint} style={{ margin: 0 }}>
                    Will send at: <strong>{win.slots.join(", ")}</strong> ({tzLabel})
                  </p>
                ) : (
                  <p className={s.whenHint} style={{ margin: 0 }}>
                    Optional: set a Start{draft.repeatPerDay > 1 ? " & End" : ""} time (Default: {tzLabel}) so reminders never send at night.
                  </p>
                )}
                {(draft.repeatWindowStart || draft.repeatWindowEnd) && (
                  <button
                    type="button"
                    className={s.miniBtn}
                    onClick={() => setDraftFields({ repeatWindowStart: "", repeatWindowEnd: "" })}
                  >
                    Clear time
                  </button>
                )}
              </div>
              {(() => {
                const m = /^(\d{2}):(\d{2})$/.exec((draft.repeatWindowStart || "").trim());
                if (!m || win.error) return null;
                const startMin = Number(m[1]) * 60 + Number(m[2]);
                const istNow = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
                const [nh, nm] = istNow.split(":").map(Number);
                const nowMin = (nh === 24 ? 0 : nh) * 60 + nm;
                const diff = startMin - nowMin;
                if (diff > 5) return null;
                return (
                  <p className={s.whenHint} style={{ color: "var(--pn-warn, #b45309)", fontWeight: 600, margin: "4px 0 0" }}>
                    {diff <= 0
                      ? "Note: This time has already passed today (IST) — today's slot will be skipped and the first reminder will schedule for the next cycle. Set 5+ minutes ahead to send today."
                      : "Note: This time is within 5 minutes of now (IST) — today's slot may be missed because the worker runs every ~1 minute. Set 5+ minutes ahead to send today."}
                  </p>
                );
              })()}
            </div>
          );
        })()}
      </div>

      {/* Section 4: Stop Triggers & After Wait / Timeout */}
      <div className={s.rulesModalSection}>
        <h4 className={s.rulesModalSectionTitle}>Stop &amp; Timeout Escalation</h4>
        <div className={s.stackField}>
          <label className={s.stackLabel}>
            Stop when
            <InfoTip text="As soon as any selected event happens, all future repeat/pending reminders and scheduled next-stage actions stop immediately." />
          </label>
          <MultiTriggerSelect
            tone="stop"
            ariaLabel="Add stop trigger"
            emptyPlaceholder="Search & select stop triggers…"
            addPlaceholder="Add another stop trigger…"
            values={draft.stopOn}
            exclude={draftMeta.effectiveTriggers}
            folders={folders}
            byKey={byKey}
            triggerBadges={triggerBadges}
            onChange={stopOn => setDraftFields({ stopOn })}
          />
          <span className={s.stackHint}>Reminders stop immediately when any selected work happens</span>
          {(() => {
            const cov = describeTriggerCoverage(
              draft.stopOn,
              existingTrails || [],
              currentTrailId,
              currentStages || [],
              byKey,
            );
            if (!cov.length) return null;
            return (
              <div className={s.stopNotes}>
                {cov.map(info => {
                  const parts: string[] = [];
                  if (info.activeTemplates > 0) parts.push(`${info.activeTemplates} active template${info.activeTemplates === 1 ? "" : "s"}`);
                  if (info.activeReminders > 0) parts.push(`${info.activeReminders} active reminder${info.activeReminders === 1 ? "" : "s"}`);
                  if (info.activeCount > 0) {
                    const scopeNote = info.scopeLabels.length ? ` (${info.scopeLabels.join(", ")})` : "";
                    return (
                      <div key={info.triggerKey} className={s.stopInfoNote}>
                        ✓ “{info.triggerLabel}” already has {parts.join(" & ")} in another trail{scopeNote} — it will run automatically when this reminder stops. No need to add Stage 2 unless you want a separate message.
                      </div>
                    );
                  }
                  if (info.inCurrentTrailStage !== null) {
                    return (
                      <div key={info.triggerKey} className={s.stopInfoNote}>
                        ✓ “{info.triggerLabel}” is already handled in Stage {info.inCurrentTrailStage} of this trail.
                      </div>
                    );
                  }
                  return (
                    <div key={info.triggerKey} className={s.stopInfoNote} data-kind="paused">
                      Note: “{info.triggerLabel}” exists in {info.pausedCount} paused trail{info.pausedCount === 1 ? "" : "s"} (currently off — won&apos;t send until activated).
                    </div>
                  );
                })}
              </div>
            );
          })()}
        </div>

        {draft.repeatMode !== "permanent" && (
          <div className={s.timeoutBox} data-enabled={draftMeta.timeoutCfg.enabled}>
            <div className={s.timeoutHead}>
              <label className={s.timeoutToggle}>
                <input
                  type="checkbox"
                  checked={draftMeta.timeoutCfg.enabled}
                  onChange={e => setDraftTimeout({ enabled: e.target.checked })}
                />
                <span>
                  {draftMeta.isDueAnchored
                    ? `On ${draftMeta.dueTargetLabel} (if none of the "Stop when" events happen) — run this next`
                    : 'After your last follow-up message (if none of the "Stop when" events happen) — run this next'}
                  <InfoTip text="Targets your last scheduled follow-up message above (not the repeat end date). Runs only if none of your 'Stop when' events happen." />
                </span>
              </label>
            </div>
            {draftMeta.timeoutCfg.enabled && (
              <>
                <div className={s.timeoutWaitGrid}>
                  <CapsuleSelect
                    className={s.select}
                    ariaLabel="When to run next action"
                    value={draftMeta.timeoutCfg.afterDays === 0 ? "0" : draftMeta.timeoutCfg.afterDays === 1 ? "1" : "custom"}
                    showSelectedTick
                    onChange={v => {
                      if (v === "0") setDraftTimeout({ afterDays: 0 });
                      else if (v === "1") setDraftTimeout({ afterDays: 1 });
                      else setDraftTimeout({ afterDays: Math.max(2, draftMeta.timeoutCfg.afterDays || 2) });
                    }}
                    options={[
                      { value: "0", label: draftMeta.isDueAnchored ? `On ${draftMeta.dueTargetLabel} (Immediately)` : "Immediately" },
                      { value: "1", label: draftMeta.isDueAnchored ? `1 day after ${draftMeta.dueTargetLabel}` : "Next day (1 day)" },
                      { value: "custom", label: "After custom days…" },
                    ]}
                  />
                  <div className={s.timeoutWaitRow}>
                    {draftMeta.timeoutCfg.afterDays > 1 && (
                      <>
                        <span>{draftMeta.isDueAnchored ? "+" : "After"}</span>
                        <NumberInput
                          className={s.numInput}
                          min={1}
                          max={365}
                          aria-label="Wait days before system action"
                          value={draftMeta.timeoutCfg.afterDays}
                          emptyOnBlur="revert"
                          onValueChange={n => setDraftTimeout({ afterDays: Math.max(1, Math.min(365, n)) })}
                        />
                        <span>days</span>
                      </>
                    )}
                    <InfoTip
                      text={
                        draftMeta.isDueAnchored
                          ? `Counted from ${draftMeta.dueTargetLabel}. 'Immediately' runs on ${draftMeta.dueTargetLabel}; 'After 5 days' runs 5 days later.`
                          : "Counted from your LAST follow-up message above (does not auto-add repeat days). Example: if your last message is Day 46 + 14-day repeat, choose 'After 14 days' to run on Day 60."
                      }
                    />
                  </div>
                </div>
                <span className={s.stackHint}>
                  {draftMeta.isDueAnchored
                    ? `Targets ${draftMeta.dueTargetLabel}.`
                    : draft.repeatMode === "limited"
                      ? `Targets your last follow-up message above (does not auto-add your ${draft.repeatForDays}-day repeat — set "After ${draft.repeatForDays} days" to run after repeat finishes).`
                      : "Targets your last follow-up message above."}
                </span>
                <div className={s.stackField}>
                  <PlanPolicyControl
                    mode="selector"
                    actions={draftMeta.timeoutCfg.actions}
                    availableActions={draftMeta.liveEscalationActions}
                    policy={draftMeta.timeoutCfg.conditionPolicy}
                    onChange={conditionPolicy => setDraftTimeout({ conditionPolicy })}
                    scopeLabel="trail"
                    ariaLabel="Timeout condition policy"
                  />
                  <div className={`${s.stackField} ${s.actionSectionBlock}`}>
                    <label className={s.stackLabel}>Action to run next</label>
                    <SystemActionsEditor
                      actions={draftMeta.timeoutCfg.actions}
                      availableActions={draftMeta.liveEscalationActions}
                      onChange={nextActions => {
                        const stillHasContinue = nextActions.some(a => a.key === "stage.continue");
                        setDraftTimeout({
                          actions: nextActions,
                          ...(!stillHasContinue ? { nextStageId: null } : {}),
                        });
                      }}
                    />
                    {draftMeta.hasStageContinueAction && (
                      <div className={s.stageLinkRow}>
                        <span>Target stage:</span>
                        <CapsuleSelect
                          className={s.select}
                          ariaLabel="Target timeout stage"
                          value={draftMeta.timeoutCfg.nextStageId !== null && draftMeta.timeoutCfg.nextStageId !== undefined ? String(draftMeta.timeoutCfg.nextStageId) : ""}
                          placeholder="Select One"
                          showSelectedTick
                          onChange={value => setDraftTimeout({ nextStageId: value ? Number(value) : null })}
                          options={(() => {
                            const { labelById } = buildStageHierarchy(currentStages || []);
                            return [
                              { value: "", label: "Select One" },
                              ...timeoutStages.map(st => ({
                                value: String(st.id),
                                label: `${labelById.get(st.id) || `Sub-stage ${st.id}`} (After timeout)`,
                              })),
                            ];
                          })()}
                        />
                        {onCreateTimeoutStage && (currentStages?.length || 0) < MAX_CHAIN_DEPTH && (
                          <button
                            type="button"
                            className={s.miniBtn}
                            onClick={() => {
                              const newId = onCreateTimeoutStage(stageId, draftMeta.effectiveTriggers, draft.stopOn);
                              createdStageIdsRef.current.push(newId);
                              setDraftTimeout({ nextStageId: newId });
                            }}
                          >
                            + Create &amp; link Stage {(currentStages?.length || 0) + 2}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <PlanPolicyControl
                    mode="warning"
                    actions={draftMeta.timeoutCfg.actions}
                    availableActions={draftMeta.liveEscalationActions}
                    policy={draftMeta.timeoutCfg.conditionPolicy}
                    onChange={conditionPolicy => setDraftTimeout({ conditionPolicy })}
                    scopeLabel="trail"
                    ariaLabel="Timeout condition policy"
                  />
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </RulesDialogShell>
  </div>;
}

function TrailStageBlock({
  stagePrefix = "s0",
  stageId = 0,
  accordion,
  stageTriggers,
  stageTriggersLabel,
  depth,
  showTriggerSelect,
  instant,
  adminActionControl,
  userActionControl,
  focusAudience,
  focusTemplateId,
  saving,
  legacyRefreshSeq = 0,
  syncSnapSeq = 0,
  stageLegacyPulled = false,
  onApplyStageLegacy,
  onQuickSaveAudience,
  onChangeAdminControl,
  onChangeUserControl,
  reminders,
  folders,
  byKey,
  scope = "",
  catalogConditions = [],
  catalogActions = [],
  triggerBadges,
  existingTrails,
  currentTrailId,
  currentStages,
  duplicateWarningItems,
  triggerExtras,
  onCreateTimeoutStage,
  onDiscardTimeoutStage,
  onChangeTriggers,
  onChangeInstant,
  onChangeReminders,
}: {
  stagePrefix?: string;
  stageId?: number;
  accordion?: AccordionCtrl;
  stageTriggers: string[];
  stageTriggersLabel: string;
  depth: number;
  showTriggerSelect?: boolean;
  instant: InstantBlockState;
  adminActionControl?: "auto" | "review" | "off";
  userActionControl?: "auto" | "review" | "off";
  focusAudience?: "client" | "admin";
  focusTemplateId?: string;
  saving?: boolean;
  legacyRefreshSeq?: number;
  syncSnapSeq?: number;
  stageLegacyPulled?: boolean;
  onApplyStageLegacy?: (payload: LegacyPullPayload) => void;
  onQuickSaveAudience?: (who: "client" | "admin", next: SingleMsg) => Promise<QuickSaveResult>;
  onChangeAdminControl?: (next: "auto" | "review" | "off") => void;
  onChangeUserControl?: (next: "auto" | "review" | "off") => void;
  reminders: Reminder[];
  folders: WorkFolder[];
  byKey: Map<string, WorkItem>;
  scope?: PackageScopeMode | "";
  catalogConditions?: ConditionCatalogItem[];
  catalogActions?: SystemActionCatalogItem[];
  triggerBadges?: Map<string, TriggerBadgeInfo>;
  existingTrails?: TrailForm[];
  currentTrailId?: string;
  currentStages?: TrailStage[];
  duplicateWarningItems?: TriggerCoverageInfo[];
  triggerExtras?: React.ReactNode;
  onCreateTimeoutStage?: (parentStageId: number, parentTriggers: string[], parentStopOn: string[]) => number;
  onDiscardTimeoutStage?: (stageId: number) => void;
  onChangeTriggers?: (next: string[]) => void;
  onChangeInstant: (next: InstantBlockState) => void;
  onChangeReminders: (next: Reminder[]) => void;
}) {
  const [stageLegacyData, setStageLegacyData] = useState<LegacyPullPayload | null>(null);
  const stageTriggersCsv = useMemo(() => [...stageTriggers].sort().join(","), [stageTriggers]);
  const canPullLegacy = Boolean(showTriggerSelect && onApplyStageLegacy);

  useEffect(() => {
    setStageLegacyData(null);
  }, [canPullLegacy, stageTriggersCsv, legacyRefreshSeq]);

  function addStageReminder() {
    const created = newReminder([], stageTriggers[0]);
    onChangeReminders([...reminders, created]);
    if (accordion) accordion.openOnly(`${stagePrefix}-r${created.id}-client-0`);
  }

  return (
    <div style={{ display: "grid", gap: "12px" }}>
      {showTriggerSelect && onChangeTriggers && (
        <div className={s.field}>
          <label className={s.labelRow}>
            <span>Trigger point</span>
            <span className={s.labelMuted}>{stageTriggers.length} selected</span>
          </label>
          <MultiTriggerSelect
            ariaLabel={`Stage ${depth + 1} trigger point`}
            emptyPlaceholder="Search & select trigger point…"
            addPlaceholder="Add another trigger…"
            values={stageTriggers}
            folders={folders}
            byKey={byKey}
            triggerBadges={triggerBadges}
            onChange={onChangeTriggers}
          />
          {stageLegacyData && onApplyStageLegacy && (
            <div className={s.legacyBanner} data-pulled={stageLegacyPulled} role="status">
              <div className={s.noticeText}>
                <strong>
                  {stageLegacyPulled
                    ? `Legacy templates loaded into Stage ${depth + 1}`
                    : (() => {
                        const cCount = stageLegacyData.clientTemplates?.length || 0;
                        const aCount = stageLegacyData.adminTemplates?.length || 0;
                        const totalTpl = cCount + aCount;
                        const remCount = stageLegacyData.reminders?.length || 0;
                        const parts: string[] = [];
                        if (totalTpl > 0) {
                          const split = [cCount ? `${cCount} Client` : "", aCount ? `${aCount} Admin` : ""].filter(Boolean).join(", ");
                          parts.push(`${totalTpl} legacy template${totalTpl === 1 ? "" : "s"} (${split})`);
                        }
                        if (remCount > 0) parts.push(`${remCount} reminder${remCount === 1 ? "" : "s"}`);
                        return `${parts.join(" & ")} found for Stage ${depth + 1}`;
                      })()}
                </strong>
                <span>
                  {stageLegacyPulled
                    ? "Review or edit below. Old system stays untouched until you click Save."
                    : "Pull existing templates & reminders into this stage as-is. Old system stays safe until Save."}
                </span>
              </div>
              {!stageLegacyPulled && (
                <button
                  type="button"
                  className={s.primaryBtn}
                  onClick={() => onApplyStageLegacy(stageLegacyData)}
                >
                  Get Legacy
                </button>
              )}
            </div>
          )}
          {duplicateWarningItems && duplicateWarningItems.length > 0 && (
            <div className={s.stopNotes}>
              {duplicateWarningItems.map(info => {
                const parts: string[] = [];
                if (info.activeTemplates > 0) parts.push(`${info.activeTemplates} active template${info.activeTemplates === 1 ? "" : "s"}`);
                if (info.activeReminders > 0) parts.push(`${info.activeReminders} active reminder${info.activeReminders === 1 ? "" : "s"}`);
                const scopeNote = info.scopeLabels.length ? ` (${info.scopeLabels.join(", ")})` : "";
                return (
                  <div key={info.triggerKey} className={s.dupWarnNote} role="status">
                    Heads up: “{info.triggerLabel}” already has {parts.join(" & ")} in another active trail{scopeNote}. Adding a message here may send a duplicate.
                  </div>
                );
              })}
            </div>
          )}
          {triggerExtras}
        </div>
      )}

      {/* 1. Template (Instant Auto Message) */}
      <InstantAutoMsgBlock
        state={instant}
        stagePrefix={stagePrefix}
        stageTriggers={stageTriggers}
        actorTriggers={stageId === 0
          ? [
              ...stageTriggers,
              ...(currentStages || [])
                .filter(st => st.instant?.audience && st.instant.audience !== "off")
                .flatMap(st => st.triggers || []),
            ]
          : stageTriggers}
        byKey={byKey}
        catalogConditions={catalogConditions}
        catalogActions={catalogActions}
        accordion={accordion}
        adminActionControl={adminActionControl}
        userActionControl={userActionControl}
        focusAudience={focusAudience}
        focusTemplateId={focusTemplateId}
        saving={saving}
        hasUnsavedLegacy={stageLegacyPulled}
        syncSnapSeq={syncSnapSeq}
        onQuickSaveAudience={onQuickSaveAudience}
        onChangeAdminControl={onChangeAdminControl}
        onChangeUserControl={onChangeUserControl}
        onChange={onChangeInstant}
      />

      <div className={s.docDivider} role="separator" aria-label="End of Instant Auto Message, start of Follow-up Reminder" />

      {/* 2. Follow-up Reminder */}
      <div style={{ display: "grid", gap: "8px" }} data-outline-section={`${stagePrefix}-reminder`}>
        {reminders.length === 0 && (
          <div className={s.blockHead}>
            <span className={s.sectionTitle}>Follow-up Reminder</span>
            <span className={s.cardSub}>Optional — send scheduled follow-ups</span>
          </div>
        )}

        {reminders.map((rem, idx) => (
          <div key={rem.id} style={{ display: "grid", gap: "8px" }}>
            {idx > 0 && <div className={s.subDivider} role="separator" />}
            <ReminderCard
              index={idx}
              depth={depth}
              stagePrefix={stagePrefix}
              accordion={accordion}
              reminder={rem}
              stageTriggers={stageTriggers}
              stageTriggersLabel={stageTriggersLabel}
              folders={folders}
              byKey={byKey}
              scope={scope}
              stageId={stageId}
              catalogConditions={catalogConditions}
              catalogActions={catalogActions}
              triggerBadges={triggerBadges}
              existingTrails={existingTrails}
              currentTrailId={currentTrailId}
              currentStages={currentStages}
              onCreateTimeoutStage={onCreateTimeoutStage}
              onDiscardTimeoutStage={onDiscardTimeoutStage}
              onChange={next => onChangeReminders(reminders.map(item => item.id === rem.id ? next : item))}
              onRemove={() => onChangeReminders(reminders.filter(item => item.id !== rem.id))}
            />
          </div>
        ))}
        {reminders.length === 0 && (
          <button type="button" className={s.addBtn} onClick={addStageReminder}>
            {stageTriggersLabel ? `+ Add reminder on “${stageTriggersLabel}”` : "+ Add follow-up reminder"}
          </button>
        )}
      </div>
    </div>
  );
}

function FormDialog({
  initial,
  initialFocus,
  existingTrails,
  triggerBadges,
  folders,
  byKey,
  packages,
  catalogConditions = [],
  catalogActions = [],
  isLive,
  saving,
  error,
  onClose,
  onSave,
  onRefresh,
}: {
  initial: TrailForm;
  initialFocus?: EditFocus;
  existingTrails: TrailForm[];
  triggerBadges: Map<string, TriggerBadgeInfo>;
  folders: WorkFolder[];
  byKey: Map<string, WorkItem>;
  packages: ActionPackageOption[];
  catalogConditions?: ConditionCatalogItem[];
  catalogActions?: SystemActionCatalogItem[];
  isLive: boolean;
  saving: boolean;
  error: string;
  onClose: () => void;
  onSave: (form: TrailForm, opts?: { keepOpen?: boolean }) => Promise<TrailForm | null> | void;
  onRefresh?: (trailId?: string) => Promise<{ ok: boolean; trail?: TrailForm | null; deleted?: boolean; error?: string }>;
}) {
  const [form, setForm] = useState<TrailForm>(initial);
  const formRef = useRef<TrailForm>(form);
  formRef.current = form;
  const [savedSnapKey, setSavedSnapKey] = useState<string>(() => formSnapshotKey(initial));
  const [refreshing, setRefreshing] = useState(false);
  const [confirmRefreshOpen, setConfirmRefreshOpen] = useState(false);
  const [statusNotice, setStatusNotice] = useState("");
  const [syncSnapSeq, setSyncSnapSeq] = useState(0);
  const [activeFocus, setActiveFocus] = useState<EditFocus>(initialFocus || { mode: "full" });
  const [activeOutline, setActiveOutline] = useState<string>("trigger");
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const scrollLockUntilRef = useRef(0);
  const [openBoxIds, setOpenBoxIds] = useState<Set<string>>(() => {
    const first = defaultOpenBoxId(initial, initialFocus || { mode: "full" });
    return first ? new Set([first]) : new Set();
  });
  const [localError, setLocalError] = useState("");
  const [previewItem, setPreviewItem] = useState<PreviewRequest | null>(null);
  const [legacyData, setLegacyData] = useState<LegacyPullPayload | null>(null);
  const [legacyPulled, setLegacyPulled] = useState(false);
  const [pullSeq, setPullSeq] = useState(0);
  const [stagePullSeq, setStagePullSeq] = useState<Record<number, number>>({});
  const [legacyRefreshSeq, setLegacyRefreshSeq] = useState(0);
  const [autoLoadedFromTrigger, setAutoLoadedFromTrigger] = useState(false);
  const [autoLoadedDirty, setAutoLoadedDirty] = useState(false);
  const [skipAutoLoad, setSkipAutoLoad] = useState(false);

  const rootTrigLabelRef = useRef("");
  const accordion = useMemo<AccordionCtrl>(() => ({
    isOpen: (id: string) => openBoxIds.has(id),
    toggle: (id: string, multi: boolean) => {
      setOpenBoxIds(curr => {
        if (multi) {
          const next = new Set(curr);
          if (next.has(id)) next.delete(id);
          else next.add(id);
          return next;
        }
        if (curr.size === 1 && curr.has(id)) return new Set();
        return new Set([id]);
      });
    },
    openOnly: (id: string) => {
      setOpenBoxIds(new Set([id]));
    },
    openPreview: (req: PreviewRequest) => {
      setPreviewItem({ ...req, triggerLabel: req.triggerLabel || rootTrigLabelRef.current });
    },
  }), [openBoxIds]);

  const [collapsedOutline, setCollapsedOutline] = useState<Record<string, boolean>>({});
  const [outlineWidth, setOutlineWidth] = useState(280);
  const startOutlineResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = outlineWidth;
    const onMove = (ev: PointerEvent) => {
      setOutlineWidth(Math.max(220, Math.min(440, startW + (ev.clientX - startX))));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  function toggleOutlineFold(stagePrefix: string) {
    setCollapsedOutline(curr => ({ ...curr, [stagePrefix]: !curr[stagePrefix] }));
  }

  function jumpToOutline(sectionId: string) {
    const body = bodyRef.current;
    if (!body) return;
    const target = body.querySelector<HTMLElement>(`[data-outline-section="${sectionId}"]`);
    if (!target) return;
    setActiveOutline(sectionId);
    scrollLockUntilRef.current = Date.now() + 550;
    const top = target.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
    body.scrollTo({ top: Math.max(0, top - 16), behavior: "smooth" });
  }

  function handleBodyScroll() {
    if (Date.now() < scrollLockUntilRef.current) return;
    const body = bodyRef.current;
    if (!body) return;
    const sections = Array.from(body.querySelectorAll<HTMLElement>("[data-outline-section]"));
    if (!sections.length) return;
    const bodyTop = body.getBoundingClientRect().top;
    const threshold = 56;
    let current = sections[0].getAttribute("data-outline-section") || "trigger";
    for (const sec of sections) {
      const relTop = sec.getBoundingClientRect().top - bodyTop;
      if (relTop <= threshold) {
        current = sec.getAttribute("data-outline-section") || current;
      } else {
        break;
      }
    }
    setActiveOutline(curr => (curr === current ? curr : current));
  }
  const set = (patch: Partial<TrailForm>) => {
    if (localError) setLocalError("");
    if (
      autoLoadedFromTrigger
      && !autoLoadedDirty
      && (
        "instant" in patch
        || "reminders" in patch
        || "stages" in patch
        || "scope" in patch
        || "selectedPackages" in patch
        || "control" in patch
        || "adminActionControl" in patch
        || "userActionControl" in patch
      )
    ) {
      setAutoLoadedDirty(true);
    }
    setForm(curr => ({ ...curr, ...patch }));
  };

  const requestCloseRef = useRef<() => void>(() => {});

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (previewItem) {
        setPreviewItem(null);
        return;
      }
      if (confirmRefreshOpen) {
        setConfirmRefreshOpen(false);
        return;
      }
      requestCloseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewItem, confirmRefreshOpen]);

  const triggersCsv = useMemo(() => [...form.triggers].sort().join(","), [form.triggers]);
  useEffect(() => {
    setLegacyPulled(false);
    setLegacyData(null);
  }, [triggersCsv]);

  function applyLegacyPull() {
    if (!legacyData) return;
    const hasClient = (legacyData.clientTemplates?.length || 0) > 0;
    const hasAdmin = (legacyData.adminTemplates?.length || 0) > 0;
    const hadExistingTemplates =
      (form.instant.client.templates || []).some(t => t.text.trim().length > 0)
      || (form.instant.admin.templates || []).some(t => t.text.trim().length > 0);

    const nextClient = hasClient
      ? mergeLegacyTemplates(form.instant.client, legacyData.clientTemplates)
      : form.instant.client;
    const nextAdmin = hasAdmin
      ? mergeLegacyTemplates(form.instant.admin, legacyData.adminTemplates)
      : form.instant.admin;
    let nextAudience: InstantAudience = form.instant.audience;
    if (hasClient && hasAdmin) nextAudience = "both";
    else if (hasClient) nextAudience = (nextAudience === "admin" || nextAudience === "both") ? "both" : "client";
    else if (hasAdmin) nextAudience = (nextAudience === "client" || nextAudience === "both") ? "both" : "admin";

    const alreadyPulledRules = new Set(form.migratedLegacy?.ruleIds || []);
    const incomingRuleIds = Array.isArray(legacyData.ruleIds) ? legacyData.ruleIds : [];
    const pulledReminders = Array.isArray(legacyData.reminders) && legacyData.reminders.length > 0
      ? legacyData.reminders
          .filter((_, idx) => !incomingRuleIds[idx] || !alreadyPulledRules.has(incomingRuleIds[idx]))
          .map(r => normalizeReminder(r, 0))
      : [];

    setForm(curr => ({
      ...curr,
      control: hadExistingTemplates ? (curr.control || "auto") : (legacyData.control || curr.control || "auto"),
      adminActionControl: hadExistingTemplates
        ? (curr.adminActionControl || (curr.control === "review" ? "review" : "auto"))
        : (legacyData.adminActionControl || legacyData.control || curr.adminActionControl || "auto"),
      userActionControl: hadExistingTemplates
        ? (curr.userActionControl || (curr.control === "review" ? "review" : "auto"))
        : (legacyData.userActionControl || curr.userActionControl || "auto"),
      instant: {
        audience: nextAudience,
        client: nextClient,
        admin: nextAdmin,
      },
      reminders: pulledReminders.length > 0 ? [...curr.reminders, ...pulledReminders] : curr.reminders,
      migratedLegacy: {
        events: [...new Set([...(curr.migratedLegacy?.events || []), ...(legacyData.events || [])])],
        templateIds: [...new Set([...(curr.migratedLegacy?.templateIds || []), ...(legacyData.templateIds || [])])],
        ruleIds: [...new Set([...(curr.migratedLegacy?.ruleIds || []), ...(legacyData.ruleIds || [])])],
      },
    }));
    setLegacyPulled(true);
    setPullSeq(v => v + 1);
    if (hasClient) accordion.openOnly("s0-tpl-client");
    else if (hasAdmin) accordion.openOnly("s0-tpl-admin");
    else if (pulledReminders.length > 0) accordion.openOnly(`s0-r${pulledReminders[0].id}-client-0`);
  }

  const primaryKey = form.triggers[0] || "";
  const supportsScopeFor = (next: Pick<TrailForm, "triggers" | "reminders" | "stages">) =>
    allTrailTriggerKeys(next).some(k => byKey.get(k)?.supportsScope);
  const hasPackageScope = supportsScopeFor(form);
  const relatedTrails = useMemo(() => findRelatedTrails(form, existingTrails, byKey), [form, existingTrails, byKey]);
  const totalTemplates = useMemo(() => countTemplates(form.instant, form.stages), [form.instant, form.stages]);
  const totalReminders = useMemo(() => countReminders(form.reminders, form.stages), [form.reminders, form.stages]);

  const packageOptions = useMemo<ComboOption[]>(() => (
    packages.map(p => ({ key: p.slug, label: p.name, group: "Packages & Plans" }))
  ), [packages]);

  function isFormBlank(f: TrailForm): boolean {
    return !hasInstantContent(f.instant) && f.reminders.length === 0 && f.stages.length === 0 && !f.migratedLegacy;
  }

  function loadExistingIntoForm(trail: TrailForm, fromAuto: boolean) {
    setLocalError("");
    setLegacyPulled(false);
    setConfirmRefreshOpen(false);
    setForm(trail);
    setSavedSnapKey(formSnapshotKey(trail));
    setAutoLoadedFromTrigger(fromAuto);
    setAutoLoadedDirty(false);
    setPullSeq(v => v + 1);
    const first = defaultOpenBoxId(trail, { mode: "full" });
    if (first) accordion.openOnly(first);
  }

  function changeRootTriggers(nextTriggers: string[]) {
    // If an existing trail was just auto-loaded and the user has not edited it yet,
    // clearing or switching triggers resets cleanly instead of mutating the loaded trail's triggers.
    if (autoLoadedFromTrigger && !autoLoadedDirty) {
      if (nextTriggers.length === 0) {
        setLocalError("");
        setLegacyPulled(false);
        setAutoLoadedFromTrigger(false);
        setForm(emptyForm());
        setPullSeq(v => v + 1);
        accordion.openOnly("s0-tpl-client");
        return;
      }
      const exactMatches = existingTrails.filter(t => Boolean(t._id) && sameSorted(t.triggers, nextTriggers));
      if (exactMatches.length === 1) {
        loadExistingIntoForm(exactMatches[0], true);
        return;
      }
      setLocalError("");
      setLegacyPulled(false);
      setAutoLoadedFromTrigger(false);
      setForm({ ...emptyForm(), triggers: nextTriggers });
      setPullSeq(v => v + 1);
      accordion.openOnly("s0-tpl-client");
      return;
    }

    // If user cleared all triggers in a fresh new form, re-enable auto-load for the next trigger they pick.
    if (!form._id && nextTriggers.length === 0 && skipAutoLoad) {
      setSkipAutoLoad(false);
    }

    // Auto-get existing saved trail when creating a new trail on an untouched form and 1 exact match exists.
    if (!form._id && !skipAutoLoad && nextTriggers.length > 0 && isFormBlank(form)) {
      const exactMatches = existingTrails.filter(t => Boolean(t._id) && sameSorted(t.triggers, nextTriggers));
      if (exactMatches.length === 1) {
        loadExistingIntoForm(exactMatches[0], true);
        return;
      }
    }

    const nextWorks = nextTriggers.map(k => byKey.get(k));
    const liveNext = getApplicableConditions(nextWorks, catalogConditions, "reminder");
    const nextAllowed = liveNext.map(c => c.key);
    const nextBaseDates = getApplicableBaseDates(nextWorks);
    const preferredBase = nextBaseDates[0]?.id || "trigger_date";
    const syncRem = (rem: Reminder): Reminder => {
      if (rem.startTrigger !== "__main__") return rem;
      const nextBase: BaseDate = !nextBaseDates.some(d => d.id === rem.countDaysFrom)
        ? preferredBase
        : (rem.countDaysFrom === "trigger_date" && preferredBase !== "trigger_date" ? preferredBase : rem.countDaysFrom);
      const validConds = normalizeConditionsList(rem.conditions, rem.condition).filter(k => nextAllowed.includes(k));
      const conditions = validConds.length ? validConds : ["any"];
      return {
        ...rem,
        countDaysFrom: nextBase,
        repeatMode: nextBase === "trigger_date" && rem.repeatMode === "until_due" ? "off" : rem.repeatMode,
        condition: conditions[0] || "any",
        conditions,
        stopOn: rem.stopOn.filter(k => !nextTriggers.includes(k)),
      };
    };
    const nextReminders = form.reminders.map(syncRem);
    const stillSupportsScope = supportsScopeFor({ ...form, triggers: nextTriggers, reminders: nextReminders });
    const hasAnyTrigger = allTrailTriggerKeys({ triggers: nextTriggers, reminders: nextReminders, stages: form.stages }).length > 0;
    set({
      triggers: nextTriggers,
      reminders: nextReminders,
      ...(!stillSupportsScope && hasAnyTrigger ? { selectedPackages: [] } : {}),
    });
  }

  function updateRootReminders(nextReminders: Reminder[]) {
    const stillSupportsScope = supportsScopeFor({ ...form, reminders: nextReminders });
    const hasAnyTrigger = allTrailTriggerKeys({ triggers: form.triggers, reminders: nextReminders, stages: form.stages }).length > 0;
    set({
      reminders: nextReminders,
      ...(!stillSupportsScope && hasAnyTrigger ? { selectedPackages: [] } : {}),
    });
  }

  function lastStopTriggers(): string[] {
    for (let i = form.stages.length - 1; i >= 0; i--) {
      const rem = form.stages[i].reminder;
      if (rem?.stopOn?.length) return [...rem.stopOn];
    }
    for (let i = form.reminders.length - 1; i >= 0; i--) {
      if (form.reminders[i].stopOn.length) return [...form.reminders[i].stopOn];
    }
    return [];
  }

  function addStage(mode: "template" | "reminder") {
    const created = newTrailStage(mode, [], []);
    set({ stages: [...form.stages, created] });
    if (mode === "template") accordion.openOnly(`st${created.id}-tpl-client`);
    else if (created.reminder) accordion.openOnly(`st${created.id}-r${created.reminder.id}-client-0`);
  }

  function updateStage(stageId: number, patch: Partial<TrailStage>) {
    const nextStages = form.stages.map(st => (st.id === stageId ? { ...st, ...patch } : st));
    const stillSupportsScope = supportsScopeFor({ ...form, stages: nextStages });
    const hasAnyTrigger = allTrailTriggerKeys({ triggers: form.triggers, reminders: form.reminders, stages: nextStages }).length > 0;
    set({
      stages: nextStages,
      ...(!stillSupportsScope && hasAnyTrigger ? { selectedPackages: [] } : {}),
    });
  }

  function changeStageTriggers(stage: TrailStage, nextTriggers: string[]) {
    const nextWorks = nextTriggers.map(k => byKey.get(k));
    const liveNext = getApplicableConditions(nextWorks, catalogConditions, "reminder");
    const nextAllowed = liveNext.map(c => c.key);
    const nextBaseDates = getApplicableBaseDates(nextWorks);
    const preferredBase = nextBaseDates[0]?.id || "trigger_date";
    const nextReminders = stageRemindersOf(stage).map(rem => {
      if (rem.startTrigger !== "__main__") return rem;
      const nextBase: BaseDate = !nextBaseDates.some(d => d.id === rem.countDaysFrom)
        ? preferredBase
        : (rem.countDaysFrom === "trigger_date" && preferredBase !== "trigger_date" ? preferredBase : rem.countDaysFrom);
      const validConds = normalizeConditionsList(rem.conditions, rem.condition).filter(k => nextAllowed.includes(k));
      const conditions = validConds.length ? validConds : ["any"];
      return {
        ...rem,
        countDaysFrom: nextBase,
        repeatMode: nextBase === "trigger_date" && rem.repeatMode === "until_due" ? "off" : rem.repeatMode,
        condition: conditions[0] || "any",
        conditions,
        stopOn: rem.stopOn.filter(k => !nextTriggers.includes(k)),
      };
    });
    updateStage(stage.id, { triggers: nextTriggers, reminders: nextReminders, reminder: nextReminders[0] || null, migratedLegacy: undefined });
  }

  function applyStageLegacyPull(stageId: number, payload: LegacyPullPayload) {
    const stage = formRef.current.stages.find(st => st.id === stageId);
    if (!stage) return;
    const hasClient = (payload.clientTemplates?.length || 0) > 0;
    const hasAdmin = (payload.adminTemplates?.length || 0) > 0;

    const nextClient = hasClient
      ? mergeLegacyTemplates(stage.instant.client, payload.clientTemplates)
      : stage.instant.client;
    const nextAdmin = hasAdmin
      ? mergeLegacyTemplates(stage.instant.admin, payload.adminTemplates)
      : stage.instant.admin;
    let nextAudience: InstantAudience = stage.instant.audience;
    if (hasClient && hasAdmin) nextAudience = "both";
    else if (hasClient) nextAudience = (nextAudience === "admin" || nextAudience === "both") ? "both" : "client";
    else if (hasAdmin) nextAudience = (nextAudience === "client" || nextAudience === "both") ? "both" : "admin";

    const existingRems = stageRemindersOf(stage);
    const pulledRems = Array.isArray(payload.reminders) && payload.reminders.length > 0
      ? payload.reminders.map(r => normalizeReminder(r, 0))
      : [];
    const nextReminders = existingRems.length === 0 && pulledRems.length > 0 ? pulledRems : existingRems;

    const nextMeta = mergeLegacyMeta([
      stage.migratedLegacy,
      {
        events: payload.events || [],
        templateIds: payload.templateIds || [],
        ruleIds: payload.ruleIds || [],
      },
    ]);

    updateStage(stageId, {
      instant: { audience: nextAudience, client: nextClient, admin: nextAdmin },
      reminders: nextReminders,
      reminder: nextReminders[0] || null,
      migratedLegacy: nextMeta,
    });
    setStagePullSeq(curr => ({ ...curr, [stageId]: (curr[stageId] || 0) + 1 }));
    if (hasClient) accordion.openOnly(`st${stageId}-tpl-client`);
    else if (hasAdmin) accordion.openOnly(`st${stageId}-tpl-admin`);
    else if (nextReminders[0]) accordion.openOnly(`st${stageId}-r${nextReminders[0].id}-client-0`);
  }

  function flashStatus(labelText: string) {
    setStatusNotice(labelText);
    window.setTimeout(() => setStatusNotice(curr => (curr === labelText ? "" : curr)), 2600);
  }

  async function quickSaveWithPatch(buildNext: (curr: TrailForm) => TrailForm, opts?: { syncTemplates?: boolean }): Promise<QuickSaveResult> {
    const nextForm = buildNext(formRef.current);
    const { trail, error: valError, errorBoxId } = prepareTrailForSave(nextForm, byKey, catalogConditions);
    if (valError) {
      setLocalError(valError);
      if (errorBoxId) accordion.openOnly(errorBoxId);
      return { ok: false, message: valError };
    }
    setLocalError("");
    const saved = await onSave(trail, { keepOpen: true });
    if (!saved) {
      return { ok: false, message: "Could not save changes." };
    }
    const cleanNext: TrailForm = {
      ...nextForm,
      _id: saved._id,
      migratedLegacy: undefined,
      stages: nextForm.stages.map(st => ({ ...st, migratedLegacy: undefined })),
    };
    setForm(curr => ({
      ...curr,
      _id: saved._id,
      migratedLegacy: undefined,
      stages: curr.stages.map(st => ({ ...st, migratedLegacy: undefined })),
    }));
    setSavedSnapKey(formSnapshotKey(cleanNext));
    setConfirmRefreshOpen(false);
    if (opts?.syncTemplates) setSyncSnapSeq(v => v + 1);
    if (trail.migratedLegacy) {
      setLegacyData(null);
      setLegacyPulled(false);
      setLegacyRefreshSeq(v => v + 1);
    }
    return { ok: true };
  }

  const hasPendingChanges = useMemo(() => formSnapshotKey(form) !== savedSnapKey, [form, savedSnapKey]);

  async function runRefresh() {
    if (refreshing || saving) return;
    setConfirmRefreshOpen(false);
    setLocalError("");
    if (!onRefresh) {
      const next = form._id ? initial : emptyForm();
      setForm(next);
      setSavedSnapKey(formSnapshotKey(next));
      setPullSeq(v => v + 1);
      setLegacyRefreshSeq(v => v + 1);
      flashStatus("Refreshed ✓");
      return;
    }
    setRefreshing(true);
    try {
      const res = await onRefresh(formRef.current._id);
      if (!res.ok) {
        setLocalError(res.error || "Could not refresh latest data.");
        return;
      }
      if (res.deleted) {
        setLocalError("This trail was deleted elsewhere.");
        return;
      }
      const next = res.trail || emptyForm();
      setForm(next);
      setSavedSnapKey(formSnapshotKey(next));
      setLegacyPulled(false);
      setAutoLoadedFromTrigger(false);
      setAutoLoadedDirty(false);
      setPullSeq(v => v + 1);
      setLegacyRefreshSeq(v => v + 1);
      const first = defaultOpenBoxId(next, activeFocus);
      if (first) accordion.openOnly(first);
      flashStatus("Refreshed ✓");
    } finally {
      setRefreshing(false);
    }
  }

  function handleRefreshClick() {
    if (refreshing || saving) return;
    if (hasPendingChanges) {
      setConfirmRefreshOpen(true);
      return;
    }
    void runRefresh();
  }

  async function handleSaveStayOpen() {
    if (saving || refreshing) return;
    const res = await quickSaveWithPatch(curr => curr, { syncTemplates: true });
    if (res.ok) flashStatus("Saved ✓");
  }

  function quickSaveRootAudience(who: "client" | "admin", nextMsg: SingleMsg) {
    return quickSaveWithPatch(curr => ({
      ...curr,
      instant: { ...curr.instant, [who]: nextMsg },
    }));
  }

  function quickSaveStageAudience(stageId: number, who: "client" | "admin", nextMsg: SingleMsg) {
    return quickSaveWithPatch(curr => ({
      ...curr,
      stages: curr.stages.map(st => (
        st.id === stageId ? { ...st, instant: { ...st.instant, [who]: nextMsg } } : st
      )),
    }));
  }

  function createTimeoutStage(parentStageId: number, parentTriggers: string[], parentStopOn: string[]): number {
    const newId = nextId++;
    const rem = newReminder(parentStopOn, parentTriggers[0]);
    rem.countDaysFrom = "trigger_date";
    rem.clientSteps = [blankStep("after", 1, "days")];
    rem.adminSteps = [blankStep("after", 1, "days")];
    rem.repeatMode = "limited";
    rem.repeatForDays = 3;
    rem.repeatEveryDays = 1;
    const created: TrailStage = {
      id: newId,
      source: "previous_timeout",
      parentStageId,
      triggers: [...parentTriggers],
      onStartActions: [],
      instant: blankInstant("client"),
      reminders: [rem],
      reminder: rem,
    };
    set({ stages: [...form.stages, created] });
    accordion.openOnly(`st${created.id}-tpl-client`);
    return newId;
  }

  function makeStagePrimary(stageId: number) {
    const idx = form.stages.findIndex(st => st.id === stageId);
    if (idx < 0) return;
    const target = form.stages[idx];
    if (target.source === "previous_timeout") return;
    const demotedRoot: TrailStage = {
      id: target.id,
      source: "trigger",
      parentStageId: 0,
      triggers: [...form.triggers],
      onStartActions: [],
      instant: form.instant,
      reminders: [...form.reminders],
      reminder: form.reminders[0] || null,
      migratedLegacy: form.migratedLegacy,
    };
    const nextStages = form.stages.map((st, i) => {
      if (i === idx) return demotedRoot;
      if (st.source === "previous_timeout") {
        if ((st.parentStageId ?? 0) === 0) return { ...st, parentStageId: target.id };
        if (st.parentStageId === target.id) return { ...st, parentStageId: 0 };
      }
      return st;
    });
    const promotedRems = stageRemindersOf(target);
    set({
      triggers: [...target.triggers],
      instant: target.instant,
      reminders: [...promotedRems],
      migratedLegacy: target.migratedLegacy,
      stages: nextStages,
    });
    setPullSeq(n => n + 1);
  }

  function moveStage(stageId: number, dir: -1 | 1) {
    const triggerStages = form.stages.filter(st => st.source !== "previous_timeout");
    const tIdx = triggerStages.findIndex(st => st.id === stageId);
    if (tIdx < 0) return;
    if (dir === -1 && tIdx === 0) {
      makeStagePrimary(stageId);
      return;
    }
    const targetTrigger = triggerStages[tIdx + dir];
    if (!targetTrigger) return;
    const idxA = form.stages.findIndex(st => st.id === stageId);
    const idxB = form.stages.findIndex(st => st.id === targetTrigger.id);
    if (idxA < 0 || idxB < 0) return;
    const nextStages = [...form.stages];
    nextStages[idxA] = form.stages[idxB];
    nextStages[idxB] = form.stages[idxA];
    set({ stages: nextStages });
  }

  function moveSubStage(subStageId: number, dir: -1 | 1) {
    const sub = form.stages.find(st => st.id === subStageId && st.source === "previous_timeout");
    if (!sub) return;
    const pid = sub.parentStageId ?? 0;
    const siblings = form.stages.filter(st => st.source === "previous_timeout" && (st.parentStageId ?? 0) === pid);
    const sIdx = siblings.findIndex(st => st.id === subStageId);
    const neighbor = siblings[sIdx + dir];
    if (!neighbor) return;
    const idxA = form.stages.findIndex(st => st.id === subStageId);
    const idxB = form.stages.findIndex(st => st.id === neighbor.id);
    if (idxA < 0 || idxB < 0) return;
    const nextStages = [...form.stages];
    nextStages[idxA] = form.stages[idxB];
    nextStages[idxB] = form.stages[idxA];
    set({ stages: nextStages });
  }

  function removeStage(stageId: number) {
    const removeIds = new Set<number>([stageId]);
    let added = true;
    while (added) {
      added = false;
      for (const st of form.stages) {
        if (st.source === "previous_timeout" && !removeIds.has(st.id) && removeIds.has(st.parentStageId ?? 0)) {
          removeIds.add(st.id);
          added = true;
        }
      }
    }
    const clearDangling = (r: Reminder): Reminder => (
      r.onTimeout?.nextStageId !== null && r.onTimeout?.nextStageId !== undefined && removeIds.has(r.onTimeout.nextStageId)
        ? { ...r, onTimeout: { ...r.onTimeout, nextStageId: null } }
        : r
    );
    const nextReminders = form.reminders.map(clearDangling);
    const nextStages = form.stages
      .filter(st => !removeIds.has(st.id))
      .map(st => {
        const cleaned = stageRemindersOf(st).map(clearDangling);
        return { ...st, reminders: cleaned, reminder: cleaned[0] || null };
      });
    const stillSupportsScope = supportsScopeFor({ ...form, reminders: nextReminders, stages: nextStages });
    const hasAnyTrigger = allTrailTriggerKeys({ triggers: form.triggers, reminders: nextReminders, stages: nextStages }).length > 0;
    set({
      reminders: nextReminders,
      stages: nextStages,
      ...(!stillSupportsScope && hasAnyTrigger ? { selectedPackages: [] } : {}),
    });
  }

  function handleSaveClick() {
    const { trail, error: valError, errorBoxId } = prepareTrailForSave(form, byKey, catalogConditions);
    if (valError) {
      setLocalError(valError);
      if (errorBoxId) accordion.openOnly(errorBoxId);
      return;
    }
    setLocalError("");
    onSave(trail);
  }

  async function saveForGuard(): Promise<boolean> {
    const { trail, error: valError, errorBoxId } = prepareTrailForSave(form, byKey, catalogConditions);
    if (valError) {
      setLocalError(valError);
      if (errorBoxId) accordion.openOnly(errorBoxId);
      return false;
    }
    setLocalError("");
    const saved = await onSave(trail);
    return Boolean(saved);
  }

  const { guard: guardUnsaved, dialog: unsavedDialog } = useUnsavedGuard({
    dirty: hasPendingChanges,
    busy: saving || refreshing,
    saveLabel: "Save changes & close",
    discardLabel: "Discard & close",
    onSave: saveForGuard,
    onDiscard: onClose,
  });
  const requestClose = () => guardUnsaved(onClose);
  requestCloseRef.current = requestClose;

  const rootTrigLabel = triggersLabel(form.triggers, byKey);
  rootTrigLabelRef.current = rootTrigLabel;
  const lastStops = lastStopTriggers();
  const lastStopActiveCov = useMemo(
    () => describeTriggerCoverage(lastStops, existingTrails, form._id, form.stages, byKey).filter(c => c.activeCount > 0),
    [lastStops, existingTrails, form._id, form.stages, byKey],
  );

  const isFocused = activeFocus.mode !== "full";
  const focusStageIdx = activeFocus.mode !== "full" ? activeFocus.stageIndex : 0;
  const focusStageObj = focusStageIdx > 0 ? form.stages[focusStageIdx - 1] : null;
  const focusStageTriggers = focusStageIdx === 0 ? form.triggers : (focusStageObj?.triggers || []);
  const focusStageLabel = triggersLabel(focusStageTriggers, byKey) || rootTrigLabel;
  const focusScopeLabel = (form.triggers.length === 0 || hasPackageScope)
    ? (PACKAGE_SCOPES.find(p => p.id === form.scope)?.label || "")
    : "";

  function addFocusedStageReminder() {
    const created = newReminder([], focusStageTriggers[0]);
    if (focusStageIdx === 0) {
      updateRootReminders([...form.reminders, created]);
      accordion.openOnly(`s0-r${created.id}-client-0`);
    } else if (focusStageObj) {
      updateStage(focusStageObj.id, { reminder: created });
      accordion.openOnly(`st${focusStageObj.id}-r${created.id}-client-0`);
    }
  }

  return <div className={s.overlay}>
    <div className={s.backdrop} onClick={requestClose} />
    <div className={s.dialog} role="dialog" aria-modal="true" aria-labelledby="amsg-title">
      <header className={s.dialogHead}>
        <div>
          <h2 id="amsg-title">
            {activeFocus.mode === "template"
              ? `Edit templates — ${focusStageLabel || "Trigger"}`
              : activeFocus.mode === "reminder"
                ? `Edit reminders — ${focusStageLabel || "Trigger"}`
                : (form._id ? "Edit automated message" : "Create automated message")}
          </h2>
          <p>
            {isFocused
              ? "Editing directly inside the saved trail — other stages and rules stay untouched."
              : "Configure trigger, instant message, follow-up reminders, and next stages in one compact flow."}
          </p>
        </div>
        <div className={s.headRight}>
          {statusNotice && <span className={s.tplSavedTag}>{statusNotice}</span>}
          <button
            type="button"
            className={s.miniBtn}
            disabled={saving || refreshing}
            title="Fetch latest saved data from server (or undo unsaved edits)"
            onClick={handleRefreshClick}
          >
            {refreshing ? "Refreshing…" : "↻ Refresh"}
          </button>
          <span className={s.liveTag} data-live={isLive}>
            <span className={s.liveDot} aria-hidden="true" />
            {isLive ? "Live catalog" : "Preview catalog"}
          </span>
          <ModalCloseButton onClick={requestClose} />
        </div>
      </header>

      {confirmRefreshOpen && (
        <div className={s.focusStrip} role="alert" style={{ background: "#fff7ed", borderBottomColor: "#fed7aa" }}>
          <div className={s.focusStripInfo}>
            <strong style={{ color: "#9a3412" }}>Unsaved changes pending</strong>
            <span style={{ color: "#9a3412" }}>
              Refreshing will discard your unsaved edits and load the latest saved data.
            </span>
          </div>
          <div className={s.flowStripActions}>
            <button type="button" className={s.miniBtn} onClick={() => setConfirmRefreshOpen(false)}>Keep editing</button>
            <button type="button" className={s.miniDangerBtn} disabled={refreshing} onClick={() => { void runRefresh(); }}>
              Discard &amp; Refresh
            </button>
          </div>
        </div>
      )}

      {isFocused && (
        <div className={s.focusStrip} aria-label="Parent trail context">
          <div className={s.focusStripInfo}>
            <span>Part of Trail:</span>
            <strong>{rootTrigLabel || "Saved trail"}</strong>
            <span className={s.badge}>Stage {focusStageIdx + 1}</span>
            {focusScopeLabel && <span className={s.badge}>{focusScopeLabel}</span>}
          </div>
          <div className={s.flowStripActions}>
            <button
              type="button"
              className={s.miniBtn}
              onClick={() => setActiveFocus({ mode: "full" })}
            >
              Open full trail →
            </button>
          </div>
        </div>
      )}

      <div
        className={!isFocused ? s.dialogSplit : undefined}
        style={
          isFocused
            ? { display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }
            : ({ "--outline-width": `${outlineWidth}px` } as React.CSSProperties)
        }
      >
        {!isFocused && (
          <aside className={s.outlineRail} aria-label="Trail outline">
            <div
              className={s.outlineResizeHandle}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize trail outline"
              title="Drag to resize outline"
              onPointerDown={startOutlineResize}
            />
            <div className={s.outlineHeading}>Trail outline</div>

            <button
              type="button"
              className={s.outlineMetaBtn}
              data-active={activeOutline === "trigger"}
              onClick={() => jumpToOutline("trigger")}
            >
              <span>Applies to</span>
              <strong>
                {form.triggers.length === 0 || hasPackageScope
                  ? (focusScopeLabel || "Choose scope…")
                  : "All (No package)"}
              </strong>
            </button>

            {(() => {
              const { triggerStages, subStagesByRoot } = buildStageHierarchy(form.stages);
              const summarizeConditions = (rem: { conditions?: string[] } | null) => {
                if (!rem) return "";
                const keys = (rem.conditions || []).filter(c => c && c !== "any" && c !== "anytime");
                if (!keys.length) return "";
                const first = catalogConditions.find(c => c.key === keys[0])?.label || keys[0];
                return keys.length > 1 ? `Condition: ${first} +${keys.length - 1}` : `Condition: ${first}`;
              };
              const summarizeStops = (rem: { stopOn?: string[] } | null) => {
                if (!rem || !rem.stopOn?.length) return "";
                const first = workLabel(rem.stopOn[0], byKey).split("(")[0].trim();
                return rem.stopOn.length > 1 ? `Stops: ${first} +${rem.stopOn.length - 1}` : `Stops: ${first}`;
              };
              const summarizeAudience = (aud: string, count?: number) => {
                if (aud === "off") return "Off";
                const who = aud === "both" ? "Both" : aud === "admin" ? "Admin" : "Client";
                return count !== undefined ? `${who} · ${count}` : who;
              };
              return [
                {
                  rootId: 0,
                  prefix: "s0",
                  num: 1,
                  title: "Stage 1",
                  sub: rootTrigLabel ? rootTrigLabel.split("(")[0].trim() : "Primary stage",
                  instant: form.instant,
                  rem: form.reminders[0] || null,
                },
                ...triggerStages.map((stage, idx) => {
                  const lbl = triggersLabel(stage.triggers, byKey);
                  return {
                    rootId: stage.id,
                    prefix: `st${stage.id}`,
                    num: idx + 2,
                    title: `Stage ${idx + 2}`,
                    sub: lbl ? lbl.split("(")[0].trim() : "Follow-up stage",
                    instant: stage.instant,
                    rem: stageRemindersOf(stage)[0] || null,
                  };
                }),
              ].map((item, stageIdx) => {
                const subItems = subStagesByRoot.get(item.rootId) || [];
                const stageActive = activeOutline === item.prefix || activeOutline.startsWith(`${item.prefix}-`);
                const folded = Boolean(collapsedOutline[item.prefix]);
                const showInstClient = item.instant.audience === "client" || item.instant.audience === "both";
                const showInstAdmin = item.instant.audience === "admin" || item.instant.audience === "both";
                const showRemClient = Boolean(item.rem && (item.rem.audience === "client" || item.rem.audience === "both"));
                const showRemAdmin = Boolean(item.rem && (item.rem.audience === "admin" || item.rem.audience === "both"));

                return (
                  <div key={item.prefix}>
                    {stageIdx > 0 && <div className={s.outlineConnector} aria-hidden="true" />}
                    <div className={s.outlineCard} data-active={stageActive}>
                      <div className={s.outlineCardHead}>
                        <button
                          type="button"
                          className={s.outlineCardBtn}
                          onClick={() => jumpToOutline(item.prefix)}
                        >
                          <span className={s.outlineText}>
                            <span className={s.outlineTitle}>{item.title}</span>
                            <span className={s.outlineSub}>{item.sub}</span>
                          </span>
                        </button>
                        <button
                          type="button"
                          className={s.outlineFoldBtn}
                        aria-label={folded ? `Expand ${item.title} outline` : `Collapse ${item.title} outline`}
                        onClick={() => toggleOutlineFold(item.prefix)}
                      >
                        {folded ? "▸" : "▾"}
                      </button>
                    </div>

                    {!folded && (
                      <div className={s.outlineSubList}>
                        <button
                          type="button"
                          className={s.outlineSubLink}
                          data-active={activeOutline === `${item.prefix}-instant` || activeOutline === `${item.prefix}-tpl-client` || activeOutline === `${item.prefix}-tpl-admin`}
                          onClick={() => jumpToOutline(`${item.prefix}-instant`)}
                        >
                          <span>Instant auto message</span>
                          <span>{summarizeAudience(item.instant.audience)}</span>
                        </button>

                        <button
                          type="button"
                          className={s.outlineSubLink}
                          data-active={activeOutline === `${item.prefix}-reminder` || activeOutline === `${item.prefix}-rem-client` || activeOutline === `${item.prefix}-rem-admin`}
                          onClick={() => jumpToOutline(`${item.prefix}-reminder`)}
                        >
                          <span>Follow-up reminder</span>
                          <span>
                            {item.rem
                              ? summarizeAudience(
                                  item.rem.audience,
                                  item.rem.audience === "admin"
                                    ? item.rem.adminSteps.length
                                    : item.rem.audience === "both"
                                      ? item.rem.clientSteps.length + item.rem.adminSteps.length
                                      : item.rem.clientSteps.length,
                                )
                              : "Off"}
                          </span>
                        </button>
                        {(() => {
                          const condText = summarizeConditions(item.rem);
                          const stopText = summarizeStops(item.rem);
                          return (
                            <>
                              {condText && (
                                <button
                                  type="button"
                                  className={`${s.outlineSubLink} ${s.outlineDocNote}`}
                                  data-active={activeOutline === `${item.prefix}-condition`}
                                  onClick={() => jumpToOutline(`${item.prefix}-condition`)}
                                  title={condText}
                                >
                                  <span>{condText}</span>
                                </button>
                              )}
                              {stopText && (
                                <button
                                  type="button"
                                  className={`${s.outlineSubLink} ${s.outlineDocNote}`}
                                  data-active={activeOutline === `${item.prefix}-stop`}
                                  onClick={() => jumpToOutline(`${item.prefix}-stop`)}
                                  title={stopText}
                                >
                                  <span>{stopText}</span>
                                </button>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}
                  </div>
                  {subItems.length > 0 && (
                    <div className={s.outlineSubList}>
                      {subItems.map(sub => {
                        const subPrefix = `st${sub.stage.id}`;
                        const subActive = activeOutline === subPrefix || activeOutline.startsWith(`${subPrefix}-`);
                        const subFolded = Boolean(collapsedOutline[subPrefix]);
                        const subRem = stageRemindersOf(sub.stage)[0] || null;
                        const subInst = sub.stage.instant;
                        const subStartAction = (sub.stage.onStartActions || [])[0];
                        const subStartLabel = subStartAction
                          ? `Start: ${catalogActions.find(a => a.key === subStartAction.key)?.label || subStartAction.key}`
                          : "";
                        const subCondText = summarizeConditions(subRem);
                        const subStopText = summarizeStops(subRem);
                        const subSteps = subRem ? (subRem.clientSteps.length + subRem.adminSteps.length) : 0;
                        const subRepeat = subRem && subRem.repeatMode !== "off" ? "Repeat" : "";
                        const subSummary = [
                          subSteps > 0 ? `${subSteps} step${subSteps === 1 ? "" : "s"}` : "",
                          subRepeat,
                        ].filter(Boolean).join(" · ") || "Timeout";
                        return (
                          <div key={sub.stage.id} style={{ display: "grid", gap: "2px" }}>
                            <div style={{ display: "flex", alignItems: "center", gap: "2px" }}>
                              <button
                                type="button"
                                className={s.outlineSubBtn}
                                data-active={subActive}
                                onClick={() => jumpToOutline(subPrefix)}
                              >
                                <span>↳ {sub.label}</span>
                                <span style={{ opacity: 0.75 }}>{subSummary}</span>
                              </button>
                              <button
                                type="button"
                                className={s.outlineFoldBtn}
                                aria-label={subFolded ? `Expand ${sub.label}` : `Collapse ${sub.label}`}
                                onClick={() => toggleOutlineFold(subPrefix)}
                              >
                                {subFolded ? "▸" : "▾"}
                              </button>
                            </div>
                            {!subFolded && (
                              <div className={s.outlineSubList}>
                                {subStartLabel && (
                                  <button
                                    type="button"
                                    className={`${s.outlineSubLink} ${s.outlineDocNote}`}
                                    data-active={activeOutline === `${subPrefix}-start`}
                                    onClick={() => jumpToOutline(`${subPrefix}-start`)}
                                    title={subStartLabel}
                                  >
                                    <span>{subStartLabel}</span>
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={s.outlineSubLink}
                                  data-active={activeOutline === `${subPrefix}-instant` || activeOutline === `${subPrefix}-tpl-client` || activeOutline === `${subPrefix}-tpl-admin`}
                                  onClick={() => jumpToOutline(`${subPrefix}-instant`)}
                                >
                                  <span>Instant auto message</span>
                                  <span>{summarizeAudience(subInst.audience)}</span>
                                </button>
                                <button
                                  type="button"
                                  className={s.outlineSubLink}
                                  data-active={activeOutline === `${subPrefix}-reminder` || activeOutline === `${subPrefix}-rem-client` || activeOutline === `${subPrefix}-rem-admin`}
                                  onClick={() => jumpToOutline(`${subPrefix}-reminder`)}
                                >
                                  <span>Follow-up reminder</span>
                                  <span>
                                    {subRem
                                      ? summarizeAudience(
                                          subRem.audience,
                                          subRem.audience === "admin"
                                            ? subRem.adminSteps.length
                                            : subRem.audience === "both"
                                              ? subRem.clientSteps.length + subRem.adminSteps.length
                                              : subRem.clientSteps.length,
                                        )
                                      : "Off"}
                                  </span>
                                </button>
                                {subCondText && (
                                  <button
                                    type="button"
                                    className={`${s.outlineSubLink} ${s.outlineDocNote}`}
                                    data-active={activeOutline === `${subPrefix}-condition`}
                                    onClick={() => jumpToOutline(`${subPrefix}-condition`)}
                                    title={subCondText}
                                  >
                                    <span>{subCondText}</span>
                                  </button>
                                )}
                                {subStopText && (
                                  <button
                                    type="button"
                                    className={`${s.outlineSubLink} ${s.outlineDocNote}`}
                                    data-active={activeOutline === `${subPrefix}-stop`}
                                    onClick={() => jumpToOutline(`${subPrefix}-stop`)}
                                    title={subStopText}
                                  >
                                    <span>{subStopText}</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            });
            })()}
          </aside>
        )}

      <div className={s.dialogBody} ref={bodyRef} onScroll={handleBodyScroll}>
        {activeFocus.mode === "template" ? (
          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardTitle}>
                <span className={s.stepNum}>{focusStageIdx + 1}</span>
                <h3>Stage {focusStageIdx + 1} — Templates</h3>
              </div>
              <span className={s.cardSub}>On: {focusStageLabel}</span>
            </div>
            <InstantAutoMsgBlock
              key={`focus-tpl-s${focusStageIdx}-${activeFocus.audience || "all"}-${activeFocus.templateId || "def"}-${pullSeq}`}
              state={focusStageIdx === 0 ? form.instant : (focusStageObj?.instant || blankInstant("client"))}
              stagePrefix={focusStageIdx === 0 ? "s0" : `st${focusStageObj?.id ?? 0}`}
              stageTriggers={focusStageTriggers}
              actorTriggers={focusStageIdx === 0
                ? [
                    ...focusStageTriggers,
                    ...form.stages
                      .filter(st => st.instant?.audience && st.instant.audience !== "off")
                      .flatMap(st => st.triggers || []),
                  ]
                : focusStageTriggers}
              byKey={byKey}
              catalogConditions={catalogConditions}
              catalogActions={catalogActions}
              accordion={accordion}
              adminActionControl={focusStageIdx === 0 ? (form.adminActionControl || (form.control === "review" ? "review" : "auto")) : undefined}
              userActionControl={focusStageIdx === 0 ? (form.userActionControl || (form.control === "review" ? "review" : "auto")) : undefined}
              focusAudience={activeFocus.audience}
              focusTemplateId={activeFocus.templateId}
              saving={saving}
              syncSnapSeq={syncSnapSeq}
              onQuickSaveAudience={(who, nextMsg) => (
                focusStageIdx === 0
                  ? quickSaveRootAudience(who, nextMsg)
                  : (focusStageObj ? quickSaveStageAudience(focusStageObj.id, who, nextMsg) : Promise.resolve({ ok: false }))
              )}
              onChangeAdminControl={focusStageIdx === 0 ? (adminActionControl => set({ adminActionControl })) : undefined}
              onChangeUserControl={focusStageIdx === 0 ? (userActionControl => set({ userActionControl })) : undefined}
              onChange={instant => {
                if (focusStageIdx === 0) set({ instant });
                else if (focusStageObj) updateStage(focusStageObj.id, { instant });
              }}
            />
          </section>
        ) : activeFocus.mode === "reminder" ? (
          <section className={s.card}>
            <div className={s.cardHead}>
              <div className={s.cardTitle}>
                <span className={s.stepNum}>{focusStageIdx + 1}</span>
                <h3>Stage {focusStageIdx + 1} — Follow-up reminders</h3>
              </div>
              <span className={s.cardSub}>On: {focusStageLabel}</span>
            </div>
            {(() => {
              const stageRems = focusStageIdx === 0
                ? form.reminders
                : stageRemindersOf(focusStageObj);
              return (
                <div style={{ display: "grid", gap: "10px" }}>
                  {stageRems.map((rem, idx) => (
                    <ReminderCard
                      key={rem.id}
                      index={idx}
                      depth={focusStageIdx}
                      stagePrefix={focusStageIdx === 0 ? "s0" : `st${focusStageObj?.id ?? 0}`}
                      accordion={accordion}
                      reminder={rem}
                      stageTriggers={focusStageTriggers}
                      stageTriggersLabel={focusStageLabel}
                      folders={folders}
                      byKey={byKey}
                      triggerBadges={triggerBadges}
                      existingTrails={existingTrails}
                      currentTrailId={form._id}
                      currentStages={form.stages}
                      onChange={next => {
                        if (focusStageIdx === 0) {
                          updateRootReminders(form.reminders.map(item => item.id === rem.id ? next : item));
                        } else if (focusStageObj) {
                          const updated = stageRemindersOf(focusStageObj).map(item => item.id === rem.id ? next : item);
                          updateStage(focusStageObj.id, { reminders: updated, reminder: updated[0] || null });
                        }
                      }}
                      onRemove={() => {
                        if (focusStageIdx === 0) {
                          updateRootReminders(form.reminders.filter(item => item.id !== rem.id));
                        } else if (focusStageObj) {
                          const updated = stageRemindersOf(focusStageObj).filter(item => item.id !== rem.id);
                          updateStage(focusStageObj.id, { reminders: updated, reminder: updated[0] || null });
                        }
                      }}
                    />
                  ))}
                  {stageRems.length === 0 && (
                    <button type="button" className={s.addBtn} onClick={addFocusedStageReminder}>
                      {focusStageLabel ? `+ Add reminder on “${focusStageLabel}”` : "+ Add follow-up reminder"}
                    </button>
                  )}
                </div>
              );
            })()}
          </section>
        ) : (
        <>
        {(() => {
          const { triggerStages, subStagesByRoot } = buildStageHierarchy(form.stages);
          const renderSubStages = (rootId: number) => {
            const subs = subStagesByRoot.get(rootId) || [];
            if (!subs.length) return null;
            return subs.map(sub => {
              const st = sub.stage;
              const subWorks = st.triggers.map(k => byKey.get(k));
              const subStartActionsAvail = getApplicableSystemActions(subWorks, catalogActions, "stage_start");
              return (
                <div key={st.id} data-outline-section={`st${st.id}`} className={s.subStageSection}>
                  <div className={s.subStageHead}>
                    <div className={s.subStageTitleWrap}>
                      <span className={s.subStageTitle}>↳ {sub.label}</span>
                      <span className={s.subStageSub}>
                        {(() => {
                          const rem = stageRemindersOf(st)[0];
                          const startCount = (st.onStartActions || []).length;
                          const parts: string[] = ["Runs after timeout"];
                          if (startCount > 0) parts.push(`${startCount} start action`);
                          if (rem && rem.repeatMode !== "off") parts.push("Repeat active");
                          return parts.join(" · ");
                        })()}
                      </span>
                    </div>
                    <div className={s.subStageActions}>
                      {sub.siblingCount > 1 && (
                        <>
                          <button
                            type="button"
                            className={s.ghostBtn}
                            title="Move sub-stage up"
                            disabled={sub.siblingIndex <= 0}
                            onClick={() => moveSubStage(st.id, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className={s.ghostBtn}
                            title="Move sub-stage down"
                            disabled={sub.siblingIndex >= sub.siblingCount - 1}
                            onClick={() => moveSubStage(st.id, 1)}
                          >
                            ↓
                          </button>
                        </>
                      )}
                      <button type="button" className={s.miniDangerBtn} onClick={() => removeStage(st.id)}>Remove</button>
                    </div>
                  </div>

                  <div className={s.stageStartBox} data-outline-section={`st${st.id}-start`}>
                    <div className={s.stageStartHead}>
                      <strong>
                        On {sub.label} Start — System Action (Optional)
                        <InfoTip text="Runs automatically when this sub-stage begins after the previous stage's wait time." />
                      </strong>
                      <span className={s.stackHint}>Runs automatically the moment this sub-stage begins (e.g. Start Deactivation Countdown)</span>
                    </div>
                    <PlanPolicyControl
                      mode="selector"
                      actions={st.onStartActions}
                      availableActions={subStartActionsAvail}
                      policy={st.onStartConditionPolicy}
                      onChange={onStartConditionPolicy => updateStage(st.id, { onStartConditionPolicy })}
                      scopeLabel="stage"
                      ariaLabel="Stage start condition policy"
                    />
                    <SystemActionsEditor
                      actions={st.onStartActions || []}
                      availableActions={subStartActionsAvail}
                      emptyLabel="Select One"
                      onChange={onStartActions => updateStage(st.id, { onStartActions })}
                    />
                    <PlanPolicyControl
                      mode="warning"
                      actions={st.onStartActions}
                      availableActions={subStartActionsAvail}
                      policy={st.onStartConditionPolicy}
                      onChange={onStartConditionPolicy => updateStage(st.id, { onStartConditionPolicy })}
                      scopeLabel="stage"
                      ariaLabel="Stage start condition policy"
                    />
                  </div>

                  <TrailStageBlock
                    key={`st-${st.id}-${pullSeq}-${stagePullSeq[st.id] || 0}`}
                    stagePrefix={`st${st.id}`}
                    stageId={st.id}
                    accordion={accordion}
                    stageTriggers={st.triggers}
                    stageTriggersLabel={triggersLabel(st.triggers, byKey)}
                    depth={1}
                    showTriggerSelect={false}
                    instant={st.instant}
                    saving={saving}
                    legacyRefreshSeq={legacyRefreshSeq}
                    syncSnapSeq={syncSnapSeq}
                    stageLegacyPulled={Boolean(st.migratedLegacy)}
                    onApplyStageLegacy={payload => applyStageLegacyPull(st.id, payload)}
                    onQuickSaveAudience={(who, nextMsg) => quickSaveStageAudience(st.id, who, nextMsg)}
                    reminders={stageRemindersOf(st)}
                    folders={folders}
                    byKey={byKey}
                    catalogConditions={catalogConditions}
                    catalogActions={catalogActions}
                    triggerBadges={triggerBadges}
                    existingTrails={existingTrails}
                    currentTrailId={form._id}
                    currentStages={form.stages}
                    onCreateTimeoutStage={createTimeoutStage}
                    onDiscardTimeoutStage={removeStage}
                    onChangeTriggers={next => changeStageTriggers(st, next)}
                    onChangeInstant={instant => updateStage(st.id, { instant })}
                    onChangeReminders={rems => updateStage(st.id, { reminders: rems, reminder: rems[0] || null })}
                  />
                </div>
              );
            });
          };

          const renderScopeStrip = (stageTriggers: string[], isPrimaryStage: boolean) => {
            const stageSupportsScope = stageTriggers.length > 0 && stageTriggers.some(k => byKey.get(k)?.supportsScope);
            if (!stageSupportsScope) return null;
            return (
              <div className={s.scopeStrip} {...(isPrimaryStage ? { "data-outline-section": "trigger" } : {})}>
                <div className={s.grid2}>
                  <div className={s.stackField}>
                    <label className={s.stackLabel}>
                      Applies to
                      <InfoTip text="Choose which packages/plans this trail runs on (All, Monthly only, One-time only, or specific packages)." />
                    </label>
                    <CapsuleSelect
                      className={s.select}
                      ariaLabel="Package scope"
                      value={form.scope}
                      placeholder="Select One"
                      showSelectedTick
                      onChange={value => set({ scope: value as PackageScopeMode, selectedPackages: [] })}
                      options={[
                        ...(form.scope === "" ? [{ value: "" as const, label: "Select One", disabled: true }] : []),
                        ...PACKAGE_SCOPES.map(item => ({ value: item.id, label: item.label })),
                      ]}
                    />
                  </div>
                  {(form.scope === "monthly" || form.scope === "onetime" || form.scope === "include") && (
                    <div className={s.stackField}>
                      <label className={s.stackLabel}>
                        If an &quot;All packages&quot; trail already exists for this trigger
                        <InfoTip text="Decide whether this specific trail replaces the broader 'All packages' trail or runs alongside it." />
                      </label>
                      <CapsuleSelect
                        className={s.select}
                        ariaLabel="Universal trail override"
                        value={form.overrideUniversal !== false ? "replace" : "both"}
                        showSelectedTick
                        onChange={value => set({ overrideUniversal: value === "replace" })}
                        options={[
                          { value: "replace", label: 'Run only this specific trail (skip the "All packages" trail)' },
                          { value: "both", label: "Run both trails together" },
                        ]}
                      />
                    </div>
                  )}
                </div>

                {(form.scope === "include" || form.scope === "exclude") && (
                  <SearchableMultiSelect
                    ariaLabel="Pick packages"
                    placeholder={packages.length ? `Select packages to ${form.scope}…` : "No live packages loaded"}
                    addPlaceholder="Add another package…"
                    options={packageOptions}
                    values={form.selectedPackages}
                    onChange={selectedPackages => set({ selectedPackages })}
                  />
                )}
              </div>
            );
          };

          return (
            <>
              {/* CARD 1: Stage 1 (Template + Reminder + nested timeout sub-stages) */}
              <section className={s.card} data-outline-section="s0">
                <div className={s.cardHead}>
                  <div className={s.cardTitle}>
                    <span className={s.stepNum}>1</span>
                    <h3>Stage 1 — Messages &amp; reminder</h3>
                  </div>
                  {triggerStages.length > 0 && (
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0, marginLeft: "auto" }}>
                      <button
                        type="button"
                        className={s.ghostBtn}
                        title="Swap Stage 1 with Stage 2"
                        onClick={() => makeStagePrimary(triggerStages[0].id)}
                      >
                        ↓ Move down
                      </button>
                    </div>
                  )}
                </div>

                <TrailStageBlock
                  key={`root-${pullSeq}`}
                  stagePrefix="s0"
                  accordion={accordion}
                  stageTriggers={form.triggers}
                  stageTriggersLabel={rootTrigLabel}
                  depth={0}
                  showTriggerSelect={true}
                  instant={form.instant}
                  adminActionControl={form.adminActionControl || (form.control === "review" ? "review" : "auto")}
                  userActionControl={form.userActionControl || (form.control === "review" ? "review" : "auto")}
                  saving={saving}
                  syncSnapSeq={syncSnapSeq}
                  stageLegacyPulled={Boolean(form.migratedLegacy)}
                  onQuickSaveAudience={quickSaveRootAudience}
                  onChangeAdminControl={adminActionControl => set({ adminActionControl })}
                  onChangeUserControl={userActionControl => set({ userActionControl })}
                  reminders={form.reminders}
                  folders={folders}
                  byKey={byKey}
                  scope={form.scope}
                  triggerBadges={triggerBadges}
                  stageId={0}
                  catalogConditions={catalogConditions}
                  catalogActions={catalogActions}
                  existingTrails={existingTrails}
                  currentTrailId={form._id}
                  currentStages={form.stages}
                  triggerExtras={(
                    <>
                      {renderScopeStrip(form.triggers, true)}
                      {legacyData && (
                        <div className={s.legacyBanner} data-pulled={legacyPulled} role="status">
                          <div className={s.noticeText}>
                            <strong>
                              {legacyPulled
                                ? "Legacy templates loaded into this form"
                                : (() => {
                                    const cCount = legacyData.clientTemplates?.length || 0;
                                    const aCount = legacyData.adminTemplates?.length || 0;
                                    const totalTpl = cCount + aCount;
                                    const remCount = legacyData.reminders?.length || 0;
                                    const parts: string[] = [];
                                    if (totalTpl > 0) {
                                      const split = [cCount ? `${cCount} Client` : "", aCount ? `${aCount} Admin` : ""].filter(Boolean).join(", ");
                                      parts.push(`${totalTpl} legacy template${totalTpl === 1 ? "" : "s"} (${split})`);
                                    }
                                    if (remCount > 0) parts.push(`${remCount} reminder${remCount === 1 ? "" : "s"}`);
                                    return `${parts.join(" & ")} found for this trigger`;
                                  })()}
                            </strong>
                            <span>
                              {legacyPulled
                                ? "Review or edit below. Old system stays untouched until you click Save."
                                : "Pull existing templates & reminders into this form as-is. Old system stays safe until Save."}
                            </span>
                          </div>
                          {!legacyPulled && (
                            <button type="button" className={s.primaryBtn} onClick={applyLegacyPull}>
                              Get Legacy
                            </button>
                          )}
                        </div>
                      )}

                      {autoLoadedFromTrigger && (
                        <div className={s.legacyBanner} data-pulled={true} role="status">
                          <div className={s.noticeText}>
                            <strong>Existing trail loaded for this trigger</strong>
                            <span>You are editing the saved trail (templates, reminders &amp; settings loaded as-is).</span>
                          </div>
                          <button
                            type="button"
                            className={s.ghostBtn}
                            onClick={() => {
                              const keepTriggers = [...form.triggers];
                              setLocalError("");
                              setLegacyPulled(false);
                              setAutoLoadedFromTrigger(false);
                              setAutoLoadedDirty(false);
                              setSkipAutoLoad(true);
                              setForm({ ...emptyForm(), triggers: keepTriggers });
                              setPullSeq(v => v + 1);
                              accordion.openOnly("s0-tpl-client");
                            }}
                          >
                            Create separate instead
                          </button>
                        </div>
                      )}

                      {relatedTrails.length > 0 && (
                        <div className={s.relatedBox} role="status">
                          <div className={s.relatedHead}>
                            <strong>Already configured on this trigger ({relatedTrails.length})</strong>
                            <span>Edit an existing trail below instead of creating a duplicate, or continue for a different package scope.</span>
                          </div>
                          <div className={s.relatedList}>
                            {relatedTrails.map(match => {
                              const title = match.trail.triggers.map(k => workLabel(k, byKey)).join(" + ");
                              const tplPreview = match.templateSummaries.length
                                ? `Templates: ${match.templateSummaries.slice(0, 3).join(", ")}${match.templateSummaries.length > 3 ? ` +${match.templateSummaries.length - 3} more` : ""}`
                                : "No templates";
                              const remPreview = match.reminderCount > 0
                                ? `${match.reminderCount} reminder${match.reminderCount === 1 ? "" : "s"}`
                                : "No reminders";
                              return (
                                <div key={match.trail._id} className={s.relatedItem} data-exact={match.isExactMatch}>
                                  <div className={s.relatedMain}>
                                    <div className={s.listTitleRow}>
                                      <strong>{title}</strong>
                                      {match.isExactMatch && <span className={s.exactTag}>Exact match</span>}
                                      {match.whereLabels.map(lbl => <span key={lbl} className={s.badge}>{lbl}</span>)}
                                      {match.scopeLabel && <span className={s.badge}>{match.scopeLabel}</span>}
                                      <span className={s.liveTag} data-live={match.isOn}>
                                        <span className={s.liveDot} aria-hidden="true" />
                                        {match.isOn ? "Active" : "Paused"}
                                      </span>
                                    </div>
                                    <span className={s.relatedMeta}>{tplPreview} · {remPreview}</span>
                                  </div>
                                  <button
                                    type="button"
                                    className={match.isExactMatch ? s.primaryBtn : s.ghostBtn}
                                    onClick={() => loadExistingIntoForm(match.trail, false)}
                                  >
                                    Load &amp; Edit here
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  )}
                  onCreateTimeoutStage={createTimeoutStage}
                  onDiscardTimeoutStage={removeStage}
                  onChangeTriggers={changeRootTriggers}
                  onChangeInstant={instant => set({ instant })}
                  onChangeReminders={updateRootReminders}
                />

                {renderSubStages(0)}
              </section>

              {/* CARD 2..N: Independent Trigger Stages (each with its own nested timeout sub-stages) */}
              {triggerStages.map((stage, idx) => {
                const stageNum = idx + 2;
                const stageLabel = triggersLabel(stage.triggers, byKey);
                const stageDupWarn = describeTriggerCoverage(
                  stage.triggers,
                  existingTrails,
                  form._id,
                  [],
                  byKey,
                ).filter(c => c.activeCount > 0);
                return (
                  <div key={stage.id} data-outline-section={`st${stage.id}`} style={{ display: "grid", gap: "14px" }}>
                    <div className={s.sectionDivider} role="separator" aria-label={`Start of Stage ${idx + 2}`}>
                      <span>
                        Stage {idx + 2}{stageLabel ? ` — ${stageLabel}` : ""}
                      </span>
                    </div>
                    <section className={s.card} data-stage="followup">
                      <div className={s.cardHead}>
                        <div className={s.cardTitle}>
                          <span className={s.stepNum}>{stageNum}</span>
                          <h3>Stage {idx + 2}</h3>
                        </div>
                        <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0, marginLeft: "auto" }}>
                          <button
                            type="button"
                            className={s.ghostBtn}
                            title="Promote this stage to Stage 1 (Primary)"
                            onClick={() => makeStagePrimary(stage.id)}
                          >
                            Make Stage 1
                          </button>
                          <button
                            type="button"
                            className={s.ghostBtn}
                            title="Move stage up"
                            onClick={() => moveStage(stage.id, -1)}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            className={s.ghostBtn}
                            title="Move stage down"
                            disabled={idx === triggerStages.length - 1}
                            onClick={() => moveStage(stage.id, 1)}
                          >
                            ↓
                          </button>
                          <button type="button" className={s.miniDangerBtn} onClick={() => removeStage(stage.id)}>Remove stage</button>
                        </div>
                      </div>

                      <TrailStageBlock
                        key={`st-${stage.id}-${pullSeq}-${stagePullSeq[stage.id] || 0}`}
                        stagePrefix={`st${stage.id}`}
                        stageId={stage.id}
                        accordion={accordion}
                        stageTriggers={stage.triggers}
                        stageTriggersLabel={stageLabel}
                        depth={idx + 1}
                        showTriggerSelect={true}
                        instant={stage.instant}
                        saving={saving}
                        legacyRefreshSeq={legacyRefreshSeq}
                        syncSnapSeq={syncSnapSeq}
                        stageLegacyPulled={Boolean(stage.migratedLegacy)}
                        onApplyStageLegacy={payload => applyStageLegacyPull(stage.id, payload)}
                        onQuickSaveAudience={(who, nextMsg) => quickSaveStageAudience(stage.id, who, nextMsg)}
                        reminders={stageRemindersOf(stage)}
                        folders={folders}
                        byKey={byKey}
                        scope={form.scope}
                        catalogConditions={catalogConditions}
                        catalogActions={catalogActions}
                        triggerBadges={triggerBadges}
                        existingTrails={existingTrails}
                        currentTrailId={form._id}
                        currentStages={form.stages}
                        duplicateWarningItems={stageDupWarn}
                        onCreateTimeoutStage={createTimeoutStage}
                        onDiscardTimeoutStage={removeStage}
                        onChangeTriggers={next => changeStageTriggers(stage, next)}
                        onChangeInstant={instant => updateStage(stage.id, { instant })}
                        onChangeReminders={rems => updateStage(stage.id, { reminders: rems, reminder: rems[0] || null })}
                        triggerExtras={renderScopeStrip(stage.triggers, false)}
                      />

                      {renderSubStages(stage.id)}
                    </section>
                  </div>
                );
              })}
            </>
          );
        })()}

        {/* Bottom "+ Continue trail" Bar (fixed slot when under max depth) */}
        {form.stages.length < MAX_CHAIN_DEPTH && (
          <div className={s.continueBox} data-disabled={!primaryKey}>
            <div className={s.continueText}>
              <strong>
                + Continue trail
                <InfoTip text="Starts a new stage when a 'Stop when' event happens (e.g., send a thank-you or next-step message after payment or completion)." />
              </strong>
              <span>
                {!primaryKey
                  ? "Choose a trigger point first to add follow-up stages"
                  : "Add another Template or Reminder stage"}
              </span>
            </div>
            <div className={s.continueActions}>
              <button type="button" className={s.ghostBtn} disabled={!primaryKey} onClick={() => addStage("template")}>+ Template stage</button>
              <button type="button" className={s.ghostBtn} disabled={!primaryKey} onClick={() => addStage("reminder")}>+ Reminder stage</button>
            </div>
          </div>
        )}
        </>
        )}
      </div>
      </div>

      <footer className={s.dialogFoot}>
        <small style={(localError || error) ? { color: "var(--pn-err, #b91c1c)", fontWeight: 600 } : undefined}>
          {localError || error
            ? (localError || error)
            : primaryKey
              ? `${totalTemplates} template${totalTemplates === 1 ? "" : "s"} · ${totalReminders} reminder${totalReminders === 1 ? "" : "s"} ready to save`
              : "Choose a trigger point to save."}
        </small>
        <div className={s.footActions}>
          {statusNotice && <span className={s.tplSavedTag}>{statusNotice}</span>}
          <button type="button" className={s.ghostBtn} disabled={saving || refreshing} onClick={requestClose}>Cancel</button>
          <button
            type="button"
            className={s.ghostBtn}
            disabled={!primaryKey || !hasPendingChanges || saving || refreshing}
            onClick={() => { void handleSaveStayOpen(); }}
          >
            {saving ? "Saving…" : "Save changes"}
          </button>
          <button
            type="button"
            className={hasPendingChanges ? s.primaryBtn : s.ghostBtn}
            disabled={(hasPendingChanges && !primaryKey) || saving || refreshing}
            onClick={hasPendingChanges ? handleSaveClick : onClose}
          >
            {saving ? "Saving…" : (hasPendingChanges ? "Save changes & close" : "Close")}
          </button>
        </div>
      </footer>
    </div>
    {previewItem && (
      <MessagePreviewModal item={previewItem} onClose={() => setPreviewItem(null)} />
    )}
    {unsavedDialog}
  </div>;
}

type ListViewTab = "trails" | "templates" | "reminders" | "priority";
type SendingPriorityLevel = "high" | "normal" | "low";
type PriorityEntry = { priority: SendingPriorityLevel; order: number };

type DerivedPriorityRow = {
  rowKey: string;
  kind: "instant" | "reminder";
  title: string;
  triggerLabel: string;
  trailRootLabel: string;
  stageNum: number;
  stageIndex: number;
  audienceLabel: string;
  channels: Channel[];
  scopeLabel: string;
  isOn: boolean;
  summary: string;
  trail: TrailForm;
  focusMode: "template" | "reminder";
};

const PRIORITY_RANK: Record<SendingPriorityLevel, number> = { high: 0, normal: 1, low: 2 };

type DerivedTemplateRow = {
  rowKey: string;
  cardKey: string;
  trail: TrailForm;
  trailRootLabel: string;
  stageTriggers: string[];
  triggerKey: string;
  triggerLabel: string;
  stageNum: number;
  stageIndex: number;
  audience: "client" | "admin";
  template: TemplateItem;
  scope: PackageScopeMode;
  scopeLabel: string;
  isOn: boolean;
};

type DerivedReminderRow = {
  rowKey: string;
  cardKey: string;
  trail: TrailForm;
  trailRootLabel: string;
  stageTriggers: string[];
  triggerKey: string;
  triggerLabel: string;
  stageNum: number;
  stageIndex: number;
  reminder: Reminder;
  channels: Channel[];
  timingSummary: string;
  conditionLabel: string;
  repeatLabel: string;
  stopLabel: string;
  scope: PackageScopeMode;
  scopeLabel: string;
  isOn: boolean;
};

function channelLabel(ch: Channel) {
  if (ch === "email") return "Email";
  if (ch === "both") return "Email + WhatsApp";
  return "WhatsApp";
}

function summarizeReminderTiming(rem: Reminder): string {
  const showClient = rem.audience === "client" || rem.audience === "both";
  const steps = showClient ? rem.clientSteps : rem.adminSteps;
  if (!steps.length) return "No timing";
  const first = steps[0];
  const firstText = first.pos === "on"
    ? timingPositionLabel("on", rem.countDaysFrom)
    : `${first.amount}${first.unit === "hours" ? "h" : "d"} ${timingPositionLabel(first.pos, rem.countDaysFrom)}`;
  return steps.length > 1 ? `${firstText} (+${steps.length - 1} more)` : firstText;
}

function summarizeRepeat(rem: Reminder): string {
  const hourly = isHourlyReminder(rem);
  const win = describeRepeatWindowSlots(rem.repeatWindowStart, rem.repeatWindowEnd, rem.repeatPerDay, hourly);
  const tzShort = rem.repeatTimezone === "client_local" && rem.audience !== "admin" ? "Local" : "IST";
  if (hourly) {
    const eh = Math.min(24, Math.max(1, Math.round(rem.repeatEveryHours || 1)));
    const winText = win.slots.length === 2 ? ` [${win.slots[0]}–${win.slots[1]} ${tzShort}]` : "";
    if (rem.repeatMode === "permanent") return `Every ${eh}h${winText} until stop`;
    if (rem.repeatMode === "until_due") return `Every ${eh}h${winText} until due date`;
    if (rem.repeatMode === "limited") return `Every ${eh}h for ${rem.repeatForDays}d${winText}`;
    return "No repeat";
  }
  const winText = win.slots.length > 0 ? ` [${win.slots.join(", ")} ${tzShort}]` : "";
  if (rem.repeatMode === "permanent") return `Every ${rem.repeatEveryDays}d (${rem.repeatPerDay}x/day${winText}) until stop`;
  if (rem.repeatMode === "until_due") return `Every ${rem.repeatEveryDays}d (${rem.repeatPerDay}x/day${winText}) until due date`;
  if (rem.repeatMode === "limited") return `Every ${rem.repeatEveryDays}d for ${rem.repeatForDays}d (${rem.repeatPerDay}x/day${winText})`;
  return "No repeat";
}

const CATALOG_CACHE_TTL_MS = 5 * 60 * 1000;
const TRAILS_CACHE_TTL_MS = 60 * 1000;
const automatedCache: {
  actionsData: ActionsData | null;
  actionsAt: number;
  trails: TrailForm[] | null;
  trailsAt: number;
  libraryItems: LibraryItem[] | null;
} = { actionsData: null, actionsAt: 0, trails: null, trailsAt: 0, libraryItems: null };

function syncTrailsCache(nextTrails: TrailForm[]) {
  automatedCache.trails = nextTrails;
  automatedCache.trailsAt = Date.now();
}

function seedLibraryFromTrails(trails: TrailForm[]): LibraryItem[] {
  const out: LibraryItem[] = [];
  const seenKeys = new Set<string>();
  const pushItem = (item: LibraryItem) => {
    const cleanName = item.name.trim();
    if (!cleanName || !item.text.trim()) return;
    const key = `${item.kind}:${cleanName.toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    out.push({ ...item, name: cleanName });
  };
  const collectInstant = (inst: InstantBlockState | undefined) => {
    if (!inst) return;
    for (const aud of ["client", "admin"] as const) {
      for (const tpl of inst[aud]?.templates || []) {
        pushItem({
          id: tpl.id,
          kind: "template",
          audience: aud,
          name: tpl.name,
          channel: tpl.channel,
          subject: tpl.subject,
          text: tpl.text,
        });
      }
    }
  };
  const collectReminders = (rems: Reminder[] | undefined) => {
    for (const rem of rems || []) {
      for (const [aud, steps] of [["client", rem.clientSteps], ["admin", rem.adminSteps]] as const) {
        for (const st of steps || []) {
          const fallbackName = st.libraryName || st.subject || st.text.trim().slice(0, 42);
          pushItem({
            id: st.libraryId || newObjectIdHex(),
            kind: "reminder",
            audience: aud,
            name: fallbackName,
            channel: st.channel,
            subject: st.subject,
            text: st.text,
          });
        }
      }
    }
  };
  for (const trail of trails) {
    collectInstant(trail.instant);
    collectReminders(trail.reminders);
    for (const st of trail.stages || []) {
      collectInstant(st.instant);
      collectReminders(st.reminders);
    }
  }
  return out;
}

export function AutomatedMessagesPanel({ active }: { active: boolean }) {
  const [actionsData, setActionsData] = useState<ActionsData | null>(() => automatedCache.actionsData);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(() => Boolean(automatedCache.actionsData && automatedCache.trails));
  const [loading, setLoading] = useState(false);
  const [trails, setTrails] = useState<TrailForm[]>(() => automatedCache.trails ?? []);
  const [libraryItems, setLibraryItems] = useState<LibraryItem[]>(() => automatedCache.libraryItems ?? seedLibraryFromTrails(automatedCache.trails ?? []));
  const libraryItemsRef = useRef<LibraryItem[]>(libraryItems);
  libraryItemsRef.current = libraryItems;
  const persistLibraryRequest = useCallback(async (url: string, method: "POST" | "PUT", body?: Record<string, unknown>): Promise<{ ok: boolean; data?: unknown; error?: string }> => {
    try {
      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        return { ok: false, error: json?.error || json?.message || "Could not save to library." };
      }
      return { ok: true, data: json?.data };
    } catch {
      return { ok: false, error: "Could not reach library service." };
    }
  }, []);
  const libraryCtx = useMemo<MessageLibraryCtxValue>(() => ({
    items: libraryItems,
    upsertItem: async item => {
      const prev = libraryItemsRef.current;
      const exists = prev.some(x => x.id === item.id);
      setLibraryItems(curr => {
        const idx = curr.findIndex(x => x.id === item.id);
        const next = idx >= 0 ? curr.map((x, i) => (i === idx ? item : x)) : [...curr, item];
        automatedCache.libraryItems = next;
        return next;
      });
      let res = exists
        ? await persistLibraryRequest(`/api/auto-reply/action-rules/library/${item.id}`, "PUT", {
            name: item.name,
            audience: item.audience,
            channel: item.channel,
            subject: item.subject,
            text: item.text,
          })
        : await persistLibraryRequest("/api/auto-reply/action-rules/library", "POST", item);
      if (!res.ok && exists) {
        res = await persistLibraryRequest("/api/auto-reply/action-rules/library", "POST", item);
      }
      if (!res.ok) {
        setLibraryItems(prev);
        automatedCache.libraryItems = prev;
        return { ok: false, error: res.error };
      }
      return { ok: true };
    },
    renameItem: async (id, name, audience) => {
      const prev = libraryItemsRef.current;
      setLibraryItems(curr => {
        const next = curr.map(x => (x.id === id ? { ...x, name, ...(audience ? { audience } : {}) } : x));
        automatedCache.libraryItems = next;
        return next;
      });
      const res = await persistLibraryRequest(`/api/auto-reply/action-rules/library/${id}`, "PUT", {
        name,
        ...(audience ? { audience } : {}),
      });
      if (!res.ok) {
        setLibraryItems(prev);
        automatedCache.libraryItems = prev;
        return { ok: false, error: res.error };
      }
      return { ok: true };
    },
    deleteItem: async id => {
      const prev = libraryItemsRef.current;
      setLibraryItems(curr => {
        const next = curr.filter(x => x.id !== id);
        automatedCache.libraryItems = next;
        return next;
      });
      const res = await persistLibraryRequest(`/api/auto-reply/action-rules/library/${id}/delete`, "POST");
      if (!res.ok) {
        setLibraryItems(prev);
        automatedCache.libraryItems = prev;
        return { ok: false, error: res.error };
      }
      return { ok: true };
    },
  }), [libraryItems, persistLibraryRequest]);
  const [legacyTriggers, setLegacyTriggers] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ trail: TrailForm; focus: EditFocus } | null>(null);
  const [expandedTplCards, setExpandedTplCards] = useState<Record<string, boolean>>({});
  const [expandedRemCards, setExpandedRemCards] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [pendingDeleteTrail, setPendingDeleteTrail] = useState<{ trail: TrailForm; title: string } | null>(null);
  const [panelError, setPanelError] = useState("");
  const [reloadSeq, setReloadSeq] = useState(0);
  const lastReloadSeqRef = useRef(0);
  const [syncState, setSyncState] = useState<{
    open: boolean;
    busy: boolean;
    error: string;
    selectedKeys: Record<string, boolean>;
    report: {
      dryRun: boolean;
      checkedOrders: number;
      checkedInvoices: number;
      matchedCount: number;
      scheduledCount: number;
      alreadyScheduledCount: number;
      byTrigger: Array<{ action: string; label: string; matched: number; scheduled: number; alreadyScheduled: number }>;
      items?: Array<{ entityType: string; entityId: string; clientName: string; projectName: string; action: string; label: string; status: string }>;
    } | null;
  }>({ open: false, busy: false, error: "", selectedKeys: {}, report: null });

  const syncItemKey = (item: { entityType: string; entityId: string; action: string }) =>
    `${item.entityType}:${item.entityId}:${item.action}`;

  async function runSyncActive(dryRun: boolean) {
    const selectedKeys = dryRun
      ? undefined
      : (syncState.report?.items || []).map(syncItemKey).filter(k => Boolean(syncState.selectedKeys[k]));
    setSyncState(curr => ({ ...curr, open: true, busy: true, error: "", ...(dryRun ? { selectedKeys: {} } : {}) }));
    try {
      const res = await fetch("/api/auto-reply/action-rules/sync-active", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(dryRun ? { dryRun } : { dryRun, selectedKeys }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not sync active orders.");
      setSyncState(curr => ({ open: true, busy: false, error: "", selectedKeys: dryRun ? {} : curr.selectedKeys, report: json?.data || null }));
    } catch (err) {
      setSyncState(curr => ({
        ...curr,
        busy: false,
        error: err instanceof Error ? err.message : "Could not sync active orders.",
      }));
    }
  }

  // 4 View Tabs + Filters (derived SSOT from saved trails)
  const [viewTab, setViewTab] = useState<ListViewTab>("trails");
  const [priorityMap, setPriorityMap] = useState<Record<string, PriorityEntry>>({});
  const [filterQuery, setFilterQuery] = useState("");
  const [filterTrigger, setFilterTrigger] = useState("");
  const [filterScope, setFilterScope] = useState<"" | PackageScopeMode>("");
  const [filterAudience, setFilterAudience] = useState<"" | "client" | "admin">("");
  const [filterChannel, setFilterChannel] = useState<"" | Channel>("");
  const [filterStatus, setFilterStatus] = useState<"" | "active" | "paused">("");

  const load = useCallback(async (signal: AbortSignal) => {
    const manualRefresh = reloadSeq !== lastReloadSeqRef.current;
    lastReloadSeqRef.current = reloadSeq;
    const now = Date.now();
    const needCatalog = manualRefresh || !automatedCache.actionsData || (now - automatedCache.actionsAt) >= CATALOG_CACHE_TTL_MS;
    const needTrails = manualRefresh || !automatedCache.trails || (now - automatedCache.trailsAt) >= TRAILS_CACHE_TTL_MS;

    if (!needCatalog && !needTrails) {
      if (automatedCache.actionsData) setActionsData(automatedCache.actionsData);
      if (automatedCache.trails) setTrails(automatedCache.trails);
      setHasLoadedOnce(true);
      return;
    }

    setLoading(true);
    try {
      const [actionsRes, trailsRes, libRes] = await Promise.all([
        needCatalog ? fetch("/api/auto-reply/actions?view=catalog", { signal, cache: "no-store" }) : Promise.resolve(null),
        needTrails ? fetch("/api/auto-reply/action-rules/trails", { signal, cache: "no-store" }) : Promise.resolve(null),
        needTrails ? fetch("/api/auto-reply/action-rules/library", { signal, cache: "no-store" }) : Promise.resolve(null),
      ]);
      const [actionsJson, trailsJson, libJson] = await Promise.all([
        actionsRes ? actionsRes.json().catch(() => null) : Promise.resolve(null),
        trailsRes ? trailsRes.json().catch(() => null) : Promise.resolve(null),
        libRes ? libRes.json().catch(() => null) : Promise.resolve(null),
      ]);
      if (!signal.aborted) {
        if (actionsRes?.ok && actionsJson?.data) {
          const nextCatalog = actionsJson.data as ActionsData;
          automatedCache.actionsData = nextCatalog;
          automatedCache.actionsAt = Date.now();
          setActionsData(nextCatalog);
        }
        if (trailsRes?.ok && Array.isArray(trailsJson?.data)) {
          const nextTrails = trailsJson.data.map(normalizeTrail);
          syncTrailsCache(nextTrails);
          setTrails(nextTrails);
          setPanelError("");
        } else if (trailsRes && !trailsRes.ok) {
          setPanelError(trailsJson?.error || "Could not load saved automated messages.");
        }
        if (libRes?.ok && Array.isArray(libJson?.data)) {
          const nextLib = libJson.data as LibraryItem[];
          automatedCache.libraryItems = nextLib;
          setLibraryItems(nextLib);
        }
        setHasLoadedOnce(true);
      }
    } catch {
      // Graceful fallback if offline
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [reloadSeq]);

  useCommunicationRefresh(load, active, 0, String(reloadSeq), "");

  const catalog = useMemo(() => buildWorkCatalog(actionsData), [actionsData]);

  // Trigger dropdown T / R / L badges derived SSOT from saved Trails + unmigrated legacy summary
  const triggerBadges = useMemo(() => {
    const map = new Map<string, TriggerBadgeInfo>();
    const mark = (key: string, field: "hasTemplate" | "hasReminder" | "hasLegacy") => {
      if (!key) return;
      const prev = map.get(key) || { hasTemplate: false, hasReminder: false, hasLegacy: false };
      prev[field] = true;
      map.set(key, prev);
    };
    for (const trail of trails) {
      if (hasInstantContent(trail.instant)) {
        for (const k of trail.triggers) mark(k, "hasTemplate");
      }
      for (const rem of trail.reminders) {
        const eff = rem.startTrigger && rem.startTrigger !== "__main__" ? [rem.startTrigger] : trail.triggers;
        for (const k of eff) mark(k, "hasReminder");
      }
      for (const st of trail.stages) {
        if (hasInstantContent(st.instant)) {
          for (const k of st.triggers) mark(k, "hasTemplate");
        }
        for (const rem of stageRemindersOf(st)) {
          const eff = rem.startTrigger && rem.startTrigger !== "__main__" ? [rem.startTrigger] : st.triggers;
          for (const k of eff) mark(k, "hasReminder");
        }
      }
    }
    for (const k of legacyTriggers) mark(k, "hasLegacy");
    return map;
  }, [trails, legacyTriggers]);

  // Derived Templates list (SSOT from trails)
  const allTemplateRows = useMemo<DerivedTemplateRow[]>(() => {
    const out: DerivedTemplateRow[] = [];
    for (const trail of trails) {
      const isOn = trail.enabled !== false;
      const hasScope = allTrailTriggerKeys(trail).some(k => catalog.byKey.get(k)?.supportsScope);
      const scopeLabel = hasScope ? (PACKAGE_SCOPES.find(p => p.id === trail.scope)?.label || "") : "";
      const trailRootLabel = trail.triggers.map(k => workLabel(k, catalog.byKey)).join(" + ") || "Saved trail";
      const collectStage = (triggers: string[], inst: InstantBlockState, stageNum: number) => {
        if (inst.audience === "off") return;
        const primaryTrig = triggers[0] || "";
        const trigLabel = triggers.map(k => workLabel(k, catalog.byKey)).join(" + ") || "Unspecified trigger";
        const cardKey = `${trail._id || "t"}::s${stageNum}`;
        const pushWho = (who: "client" | "admin", msg: SingleMsg) => {
          const list = msg.templates?.length ? msg.templates : [];
          for (const tpl of list) {
            if (!tpl.text.trim()) continue;
            out.push({
              rowKey: `${trail._id || "t"}-s${stageNum}-${who}-${tpl.id}`,
              cardKey,
              trail,
              trailRootLabel,
              stageTriggers: triggers,
              triggerKey: primaryTrig,
              triggerLabel: trigLabel,
              stageNum,
              stageIndex: stageNum - 1,
              audience: who,
              template: tpl,
              scope: trail.scope || "all",
              scopeLabel,
              isOn,
            });
          }
        };
        if (inst.audience === "client" || inst.audience === "both") pushWho("client", inst.client);
        if (inst.audience === "admin" || inst.audience === "both") pushWho("admin", inst.admin);
      };
      collectStage(trail.triggers, trail.instant, 1);
      trail.stages.forEach((st, idx) => collectStage(st.triggers, st.instant, idx + 2));
    }
    return out;
  }, [trails, catalog.byKey]);

  // Derived Reminders list (SSOT from trails)
  const allReminderRows = useMemo<DerivedReminderRow[]>(() => {
    const out: DerivedReminderRow[] = [];
    for (const trail of trails) {
      const isOn = trail.enabled !== false;
      const hasScope = allTrailTriggerKeys(trail).some(k => catalog.byKey.get(k)?.supportsScope);
      const scopeLabel = hasScope ? (PACKAGE_SCOPES.find(p => p.id === trail.scope)?.label || "") : "";
      const trailRootLabel = trail.triggers.map(k => workLabel(k, catalog.byKey)).join(" + ") || "Saved trail";
      const pushRem = (rem: Reminder, stageTriggers: string[], stageNum: number, idx: number) => {
        const effTrigs = rem.startTrigger && rem.startTrigger !== "__main__" ? [rem.startTrigger] : stageTriggers;
        const primaryTrig = effTrigs[0] || "";
        const trigLabel = effTrigs.map(k => workLabel(k, catalog.byKey)).join(" + ") || "Unspecified trigger";
        const chSet = new Set<Channel>();
        if (rem.audience === "client" || rem.audience === "both") rem.clientSteps.forEach(st => chSet.add(st.channel));
        if (rem.audience === "admin" || rem.audience === "both") rem.adminSteps.forEach(st => chSet.add(st.channel));
        const condList = normalizeConditionsList(rem.conditions, rem.condition).filter(k => k !== "any");
        const condLabel = condList
          .map(k => (CONDITIONS.find(c => c.id === k)?.label || k))
          .join(" + ");
        out.push({
          rowKey: `${trail._id || "t"}-s${stageNum}-r${rem.id}-${idx}`,
          cardKey: `${trail._id || "t"}::s${stageNum}::${primaryTrig}`,
          trail,
          trailRootLabel,
          stageTriggers: effTrigs,
          triggerKey: primaryTrig,
          triggerLabel: trigLabel,
          stageNum,
          stageIndex: stageNum - 1,
          reminder: rem,
          channels: [...chSet],
          timingSummary: summarizeReminderTiming(rem),
          conditionLabel: condLabel,
          repeatLabel: summarizeRepeat(rem),
          stopLabel: rem.stopOn.length ? rem.stopOn.map(k => workLabel(k, catalog.byKey)).join(", ") : "",
          scope: trail.scope || "all",
          scopeLabel,
          isOn,
        });
      };
      trail.reminders.forEach((rem, idx) => pushRem(rem, trail.triggers, 1, idx));
      trail.stages.forEach((st, idx) => {
        stageRemindersOf(st).forEach((rem, rIdx) => pushRem(rem, st.triggers, idx + 2, rIdx));
      });
    }
    return out;
  }, [trails, catalog.byKey]);

  // Distinct Trigger options present in saved trails for the filter dropdown
  const filterTriggerOptions = useMemo(() => {
    const keys = new Set<string>();
    for (const trail of trails) {
      for (const k of allTrailTriggerKeys(trail)) keys.add(k);
    }
    return [...keys].map(k => ({ key: k, label: workLabel(k, catalog.byKey) })).sort((a, b) => a.label.localeCompare(b.label));
  }, [trails, catalog.byKey]);

  const normalizedQuery = filterQuery.trim().toLowerCase();
  const matchesSearch = useCallback((triggerKeys: string[], extraTexts: (string | undefined)[] = []) => {
    if (!normalizedQuery) return true;
    for (const key of triggerKeys) {
      if (key.toLowerCase().includes(normalizedQuery)) return true;
      if (workLabel(key, catalog.byKey).toLowerCase().includes(normalizedQuery)) return true;
    }
    return extraTexts.some(txt => Boolean(txt && txt.toLowerCase().includes(normalizedQuery)));
  }, [normalizedQuery, catalog.byKey]);

  const hasActiveFilter = Boolean(normalizedQuery || filterTrigger || filterScope || filterAudience || filterChannel || filterStatus);
  function clearFilters() {
    setFilterQuery("");
    setFilterTrigger("");
    setFilterScope("");
    setFilterAudience("");
    setFilterChannel("");
    setFilterStatus("");
  }

  const filteredTrails = useMemo(() => trails.filter(trail => {
    const isOn = trail.enabled !== false;
    if (filterStatus === "active" && !isOn) return false;
    if (filterStatus === "paused" && isOn) return false;
    if (filterScope && trail.scope !== filterScope) return false;
    const trailTriggers = allTrailTriggerKeys(trail);
    if (filterTrigger && !trailTriggers.includes(filterTrigger)) return false;
    if (normalizedQuery && !matchesSearch(trailTriggers, [buildTrailCardSummary(trail, catalog.byKey).title])) return false;
    if (filterAudience) {
      const matchesInstant = (inst: InstantBlockState) => inst.audience === filterAudience || inst.audience === "both";
      const matchesRem = (rem: Reminder) => rem.audience === filterAudience || rem.audience === "both";
      const ok = matchesInstant(trail.instant)
        || trail.reminders.some(matchesRem)
        || trail.stages.some(st => matchesInstant(st.instant) || stageRemindersOf(st).some(matchesRem));
      if (!ok) return false;
    }
    if (filterChannel) {
      const hasTplCh = (msg: SingleMsg) => (msg.templates || []).some(t => t.text.trim() && t.channel === filterChannel);
      const hasInstCh = (inst: InstantBlockState) => inst.audience !== "off"
        && (((inst.audience === "client" || inst.audience === "both") && hasTplCh(inst.client))
          || ((inst.audience === "admin" || inst.audience === "both") && hasTplCh(inst.admin)));
      const hasRemCh = (rem: Reminder) => ((rem.audience === "client" || rem.audience === "both") && rem.clientSteps.some(st => st.channel === filterChannel))
        || ((rem.audience === "admin" || rem.audience === "both") && rem.adminSteps.some(st => st.channel === filterChannel));
      const ok = hasInstCh(trail.instant)
        || trail.reminders.some(hasRemCh)
        || trail.stages.some(st => hasInstCh(st.instant) || stageRemindersOf(st).some(hasRemCh));
      if (!ok) return false;
    }
    return true;
  }), [trails, filterTrigger, filterScope, filterAudience, filterChannel, filterStatus, normalizedQuery, matchesSearch, catalog.byKey]);

  const filteredTemplates = useMemo(() => allTemplateRows.filter(row => {
    if (filterStatus === "active" && !row.isOn) return false;
    if (filterStatus === "paused" && row.isOn) return false;
    if (filterScope && row.scope !== filterScope) return false;
    if (filterTrigger && !row.stageTriggers.includes(filterTrigger)) return false;
    if (normalizedQuery && !matchesSearch(row.stageTriggers, [row.triggerLabel, row.trailRootLabel, row.template.name, row.template.subject])) return false;
    if (filterAudience && row.audience !== filterAudience) return false;
    if (filterChannel && row.template.channel !== filterChannel) return false;
    return true;
  }), [allTemplateRows, filterTrigger, filterScope, filterAudience, filterChannel, filterStatus, normalizedQuery, matchesSearch]);

  const filteredReminders = useMemo(() => allReminderRows.filter(row => {
    if (filterStatus === "active" && !row.isOn) return false;
    if (filterStatus === "paused" && row.isOn) return false;
    if (filterScope && row.scope !== filterScope) return false;
    if (filterTrigger && !row.stageTriggers.includes(filterTrigger)) return false;
    if (normalizedQuery && !matchesSearch(row.stageTriggers, [row.triggerLabel, row.trailRootLabel, row.timingSummary])) return false;
    if (filterAudience && row.reminder.audience !== filterAudience && row.reminder.audience !== "both") return false;
    if (filterChannel && !row.channels.includes(filterChannel)) return false;
    return true;
  }), [allReminderRows, filterTrigger, filterScope, filterAudience, filterChannel, filterStatus, normalizedQuery, matchesSearch]);

  // Derived Sending Priority list (auto-sending Default Instant Templates + Reminders)
  const filteredPriorityRows = useMemo<DerivedPriorityRow[]>(() => {
    const rows: DerivedPriorityRow[] = [];
    for (const row of filteredTemplates) {
      if (!row.template.isDefault) continue;
      rows.push({
        rowKey: `tpl:${row.rowKey}`,
        kind: "instant",
        title: row.template.name || "Default template",
        triggerLabel: row.triggerLabel,
        trailRootLabel: row.trailRootLabel,
        stageNum: row.stageNum,
        stageIndex: row.stageIndex,
        audienceLabel: row.audience === "admin" ? "Admin" : "Client",
        channels: [row.template.channel],
        scopeLabel: row.scopeLabel,
        isOn: row.isOn,
        summary: row.template.subject ? `${row.template.subject} — ${row.template.text}` : row.template.text,
        trail: row.trail,
        focusMode: "template",
      });
    }
    for (const row of filteredReminders) {
      rows.push({
        rowKey: `rem:${row.rowKey}`,
        kind: "reminder",
        title: row.timingSummary,
        triggerLabel: row.triggerLabel,
        trailRootLabel: row.trailRootLabel,
        stageNum: row.stageNum,
        stageIndex: row.stageIndex,
        audienceLabel: audienceShort(row.reminder.audience),
        channels: row.channels,
        scopeLabel: row.scopeLabel,
        isOn: row.isOn,
        summary: [row.repeatLabel, row.conditionLabel ? `Only when: ${row.conditionLabel}` : "", row.stopLabel ? `Stop: ${row.stopLabel}` : ""].filter(Boolean).join(" · "),
        trail: row.trail,
        focusMode: "reminder",
      });
    }
    return rows
      .map((item, idx) => ({ item, idx, entry: priorityMap[item.rowKey] }))
      .sort((a, b) => {
        const pa = PRIORITY_RANK[a.entry?.priority || "normal"];
        const pb = PRIORITY_RANK[b.entry?.priority || "normal"];
        if (pa !== pb) return pa - pb;
        const oa = a.entry?.order ?? a.idx + 1;
        const ob = b.entry?.order ?? b.idx + 1;
        if (oa !== ob) return oa - ob;
        return a.idx - b.idx;
      })
      .map(x => x.item);
  }, [filteredTemplates, filteredReminders, priorityMap]);

  function setRowPriority(rowKey: string, priority: SendingPriorityLevel) {
    setPriorityMap(curr => {
      const idx = filteredPriorityRows.findIndex(r => r.rowKey === rowKey);
      const existing = curr[rowKey];
      return { ...curr, [rowKey]: { priority, order: existing?.order ?? (idx >= 0 ? idx + 1 : 999) } };
    });
  }

  function movePriorityRow(rowKey: string, dir: -1 | 1) {
    const idx = filteredPriorityRows.findIndex(r => r.rowKey === rowKey);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= filteredPriorityRows.length) return;
    const otherKey = filteredPriorityRows[swapIdx].rowKey;
    setPriorityMap(curr => {
      const next = { ...curr };
      filteredPriorityRows.forEach((r, i) => {
        if (!next[r.rowKey]) next[r.rowKey] = { priority: "normal", order: i + 1 };
      });
      const a = next[rowKey];
      const b = next[otherKey];
      next[rowKey] = { ...a, order: b.order };
      next[otherKey] = { ...b, order: a.order };
      return next;
    });
  }

  const templateCards = useMemo(() => {
    const map = new Map<string, {
      cardKey: string;
      triggerLabel: string;
      trail: TrailForm;
      trailRootLabel: string;
      stageNum: number;
      stageIndex: number;
      scopeLabel: string;
      isOn: boolean;
      rows: DerivedTemplateRow[];
    }>();
    for (const row of filteredTemplates) {
      const entry = map.get(row.cardKey) || {
        cardKey: row.cardKey,
        triggerLabel: row.triggerLabel,
        trail: row.trail,
        trailRootLabel: row.trailRootLabel,
        stageNum: row.stageNum,
        stageIndex: row.stageIndex,
        scopeLabel: row.scopeLabel,
        isOn: row.isOn,
        rows: [],
      };
      entry.rows.push(row);
      map.set(row.cardKey, entry);
    }
    return [...map.values()].sort((a, b) => a.triggerLabel.localeCompare(b.triggerLabel));
  }, [filteredTemplates]);

  const reminderCards = useMemo(() => {
    const map = new Map<string, {
      cardKey: string;
      triggerLabel: string;
      trail: TrailForm;
      trailRootLabel: string;
      stageNum: number;
      stageIndex: number;
      scopeLabel: string;
      isOn: boolean;
      rows: DerivedReminderRow[];
    }>();
    for (const row of filteredReminders) {
      const entry = map.get(row.cardKey) || {
        cardKey: row.cardKey,
        triggerLabel: row.triggerLabel,
        trail: row.trail,
        trailRootLabel: row.trailRootLabel,
        stageNum: row.stageNum,
        stageIndex: row.stageIndex,
        scopeLabel: row.scopeLabel,
        isOn: row.isOn,
        rows: [],
      };
      entry.rows.push(row);
      map.set(row.cardKey, entry);
    }
    return [...map.values()].sort((a, b) => a.triggerLabel.localeCompare(b.triggerLabel));
  }, [filteredReminders]);

  async function refreshTrailData(trailId?: string): Promise<{ ok: boolean; trail?: TrailForm | null; deleted?: boolean; error?: string }> {
    try {
      const [trailsRes, libRes] = await Promise.all([
        fetch("/api/auto-reply/action-rules/trails", { cache: "no-store" }),
        fetch("/api/auto-reply/action-rules/library", { cache: "no-store" }),
      ]);
      const [trailsJson, libJson] = await Promise.all([
        trailsRes.json().catch(() => null),
        libRes.json().catch(() => null),
      ]);
      if (!trailsRes.ok) {
        return { ok: false, error: trailsJson?.error || "Could not refresh latest trails." };
      }
      const nextTrails = Array.isArray(trailsJson?.data) ? trailsJson.data.map(normalizeTrail) : [];
      syncTrailsCache(nextTrails);
      setTrails(nextTrails);
      if (libRes.ok && Array.isArray(libJson?.data)) {
        const nextLib = libJson.data as LibraryItem[];
        automatedCache.libraryItems = nextLib;
        setLibraryItems(nextLib);
      }
      if (trailId) {
        const found = nextTrails.find((t: TrailForm) => t._id === trailId) || null;
        if (!found) return { ok: true, deleted: true, trail: null };
        return { ok: true, trail: found };
      }
      return { ok: true, trail: null };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : "Could not refresh latest data." };
    }
  }

  async function saveTrail(form: TrailForm, opts?: { keepOpen?: boolean }): Promise<TrailForm | null> {
    setSaving(true);
    setSaveError("");
    try {
      const isEdit = Boolean(form._id);
      const url = isEdit ? `/api/auto-reply/action-rules/trails/${form._id}` : "/api/auto-reply/action-rules/trails";
      const response = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.data) {
        throw new Error(result?.error || "Could not save automated message.");
      }
      const saved = normalizeTrail(result.data);
      setTrails(curr => {
        const next = isEdit ? curr.map(t => t._id === saved._id ? saved : t) : [saved, ...curr];
        syncTrailsCache(next);
        return next;
      });
      if (!opts?.keepOpen) setEditing(null);
      setPanelError("");
      return saved;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Could not save automated message.");
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function toggleEnabled(trail: TrailForm) {
    if (!trail._id) return;
    setBusyId(trail._id);
    setPanelError("");
    try {
      const response = await fetch(`/api/auto-reply/action-rules/trails/${trail._id}/enabled`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !trail.enabled }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.data) throw new Error(result?.error || "Could not update status.");
      const updated = normalizeTrail(result.data);
      setTrails(curr => {
        const next = curr.map(t => t._id === updated._id ? updated : t);
        syncTrailsCache(next);
        return next;
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : "Could not update status.");
    } finally {
      setBusyId(null);
    }
  }

  async function removeTrail(trail: TrailForm) {
    if (!trail._id) return;
    setBusyId(trail._id);
    setPanelError("");
    try {
      const response = await fetch(`/api/auto-reply/action-rules/trails/${trail._id}/delete`, {
        method: "POST",
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) throw new Error(result?.error || "Could not delete automated message.");
      setTrails(curr => {
        const next = curr.filter(t => t._id !== trail._id);
        syncTrailsCache(next);
        return next;
      });
    } catch (err) {
      setPanelError(err instanceof Error ? err.message : "Could not delete automated message.");
    } finally {
      setBusyId(null);
    }
  }

  if (!active && !editing) return null;

  return <MessageLibraryContext.Provider value={libraryCtx}>
  <section className={s.panel} aria-label="Automated message system">
    <div className={s.toolbar}>
      <div className={s.toolbarText}>
        <p>Create end-to-end trails in one form and manage Trails, Templates, and Reminders cleanly below.</p>
        <span className={s.liveTag} data-live={catalog.isLive}>
          <span className={s.liveDot} aria-hidden="true" />
          {!hasLoadedOnce && loading ? "Loading…" : loading && catalog.isLive ? `Syncing… · ${catalog.byKey.size} works` : catalog.isLive ? `${catalog.byKey.size} works · ${catalog.packages.length} packages` : "Fallback catalog"}
        </span>
      </div>
      <div className={s.listActions}>
        <button
          type="button"
          className={s.ghostBtn}
          disabled={loading}
          title="Reloads the trails list on screen only. Does not scan or link old orders."
          onClick={() => setReloadSeq(v => v + 1)}
        >
          {loading ? "Refreshing…" : "Refresh ⓘ"}
        </button>
        <button
          type="button"
          className={s.ghostBtn}
          disabled={!hasLoadedOnce || syncState.busy || trails.length === 0}
          title="Scans active projects, monthly plans, and open bills and links them to your enabled reminders (preview first, zero background load)."
          onClick={() => void runSyncActive(true)}
        >
          {syncState.busy ? "Scanning…" : "Sync active orders ⓘ"}
        </button>
        <button type="button" className={s.primaryBtn} disabled={!hasLoadedOnce && loading} onClick={() => { setSaveError(""); setEditing({ trail: emptyForm(), focus: { mode: "full" } }); }}>
          + Create automated msg
        </button>
      </div>
    </div>

    {panelError && <p className={s.whenHint} style={{ color: "var(--pn-err, #b91c1c)", fontWeight: 600 }}>{panelError}</p>}

    {!hasLoadedOnce ? (
      <Loader label="Loading automated messages…" />
    ) : (
      <>
    {/* 3 View Tabs + Filters (SSOT derived from saved Trails) */}
    <div className={s.viewBar}>
      <div className={s.viewTabs} role="tablist" aria-label="Automated message views">
        <button type="button" role="tab" aria-selected={viewTab === "trails"} className={s.viewTab} data-active={viewTab === "trails"} onClick={() => setViewTab("trails")}>
          <span>Trails</span>
          <span className={s.tabCount}>{filteredTrails.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={viewTab === "templates"} className={s.viewTab} data-active={viewTab === "templates"} onClick={() => setViewTab("templates")}>
          <span>Templates</span>
          <span className={s.tabCount}>{filteredTemplates.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={viewTab === "reminders"} className={s.viewTab} data-active={viewTab === "reminders"} onClick={() => setViewTab("reminders")}>
          <span>Reminders</span>
          <span className={s.tabCount}>{filteredReminders.length}</span>
        </button>
        <button type="button" role="tab" aria-selected={viewTab === "priority"} className={s.viewTab} data-active={viewTab === "priority"} onClick={() => setViewTab("priority")}>
          <span>Sending Priority</span>
          <span className={s.tabCount}>{filteredPriorityRows.length}</span>
        </button>
      </div>
    </div>

    {trails.length > 0 && (
      <div className={s.filterBar} aria-label="Filter automated messages">
        <div className={s.filterSearchWrap}>
          <input
            type="search"
            className={`${s.textInput} ${s.filterSearchInput}`}
            value={filterQuery}
            onChange={e => setFilterQuery(e.target.value)}
            placeholder="Search by trigger point or trail name..."
            aria-label="Search automated messages by trigger point or trail name"
          />
          {filterQuery && (
            <button type="button" className={s.filterSearchClear} onClick={() => setFilterQuery("")} aria-label="Clear search">
              ×
            </button>
          )}
        </div>
        <CapsuleSelect className={s.filterSelect} ariaLabel="Filter by trigger point" value={filterTrigger} onChange={setFilterTrigger} options={[{ value: "", label: "All trigger points" }, ...filterTriggerOptions.map(opt => ({ value: opt.key, label: opt.label }))]} />
        <CapsuleSelect className={s.filterSelect} ariaLabel="Filter by package scope" value={filterScope} onChange={value => setFilterScope(value as "" | PackageScopeMode)} options={[{ value: "", label: "All package scopes" }, ...PACKAGE_SCOPES.map(item => ({ value: item.id, label: item.label }))]} />
        <CapsuleSelect className={s.filterSelect} ariaLabel="Filter by audience" value={filterAudience} onChange={value => setFilterAudience(value as "" | "client" | "admin")} options={[{ value: "", label: "All audiences" }, { value: "client", label: "Client" }, { value: "admin", label: "Admin / Team" }]} />
        <CapsuleSelect className={s.filterSelect} ariaLabel="Filter by channel" value={filterChannel} onChange={value => setFilterChannel(value as "" | Channel)} options={[{ value: "", label: "All channels" }, { value: "whatsapp", label: "WhatsApp" }, { value: "email", label: "Email" }, { value: "both", label: "Email + WhatsApp" }]} />
        <CapsuleSelect className={s.filterSelect} ariaLabel="Filter by status" value={filterStatus} onChange={value => setFilterStatus(value as "" | "active" | "paused")} options={[{ value: "", label: "All statuses" }, { value: "active", label: "Active" }, { value: "paused", label: "Paused" }]} />
        {hasActiveFilter && (
          <button type="button" className={s.miniBtn} onClick={clearFilters}>Clear filters</button>
        )}
      </div>
    )}

    {trails.length === 0 ? (
      <div className={s.empty}>
        <strong>No automated messages yet</strong>
        <span>Click “+ Create automated msg” to create your first automated message trail.</span>
      </div>
    ) : viewTab === "trails" ? (
      filteredTrails.length === 0 ? (
        <div className={s.empty}>
          <strong>No matching trails</strong>
          <span>Try clearing or adjusting your filters above.</span>
        </div>
      ) : (
        <div className={s.list}>
          {filteredTrails.map(trail => {
            const { title, badges } = buildTrailCardSummary(trail, catalog.byKey);
            const isOn = trail.enabled !== false;
            const busy = busyId === trail._id;
            return (
              <article key={trail._id} className={s.listRow}>
                <div className={s.listMain}>
                  <div className={s.listTitleRow}>
                    <strong>{title}</strong>
                    <span className={s.liveTag} data-live={isOn}>
                      <span className={s.liveDot} aria-hidden="true" />
                      {isOn ? "Active" : "Paused"}
                    </span>
                  </div>
                  {badges.length > 0 ? (
                    <div className={s.listBadgeRow}>
                      {badges.map(b => <span key={b} className={s.badge}>{b}</span>)}
                    </div>
                  ) : (
                    <p className={s.listSummary}>Trigger only (no message or reminder added yet)</p>
                  )}
                </div>
                <div className={s.listActions}>
                  <button type="button" className={s.ghostBtn} disabled={busy} onClick={() => void toggleEnabled(trail)}>
                    {isOn ? "Pause" : "Activate"}
                  </button>
                  <button type="button" className={s.ghostBtn} disabled={busy} onClick={() => { setSaveError(""); setEditing({ trail, focus: { mode: "full" } }); }}>
                    Edit
                  </button>
                  <DeleteIconButton
                    disabled={busy}
                    title={`Delete ${title}`}
                    ariaLabel={`Delete ${title}`}
                    onClick={() => setPendingDeleteTrail({ trail, title })}
                  />
                </div>
              </article>
            );
          })}
        </div>
      )
    ) : viewTab === "templates" ? (
      templateCards.length === 0 ? (
        <div className={s.empty}>
          <strong>No matching templates</strong>
          <span>Templates inside your saved trails appear here organized by Trigger Point.</span>
        </div>
      ) : (
        <div className={s.list}>
          {templateCards.map(card => {
            const expanded = Boolean(expandedTplCards[card.cardKey]);
            const clientCount = card.rows.filter(r => r.audience === "client").length;
            const adminCount = card.rows.filter(r => r.audience === "admin").length;
            const splitParts = [
              clientCount ? `${clientCount} Client` : "",
              adminCount ? `${adminCount} Admin` : "",
            ].filter(Boolean).join(", ");
            return (
              <article key={card.cardKey} className={s.triggerCard}>
                <div className={s.triggerCardHead}>
                  <div className={s.listMain}>
                    <div className={s.listTitleRow}>
                      <strong>{card.triggerLabel}</strong>
                      <span className={s.badge}>
                        {card.rows.length} template{card.rows.length === 1 ? "" : "s"}{splitParts ? ` (${splitParts})` : ""}
                      </span>
                      {card.scopeLabel && <span className={s.badge}>{card.scopeLabel}</span>}
                      {card.stageNum > 1 && (
                        <span className={s.badge}>From: {card.trailRootLabel} · Stage {card.stageNum}</span>
                      )}
                      <span className={s.liveTag} data-live={card.isOn}>
                        <span className={s.liveDot} aria-hidden="true" />
                        {card.isOn ? "Active" : "Paused"}
                      </span>
                    </div>
                    <p className={s.listSummary}>
                      {card.rows.slice(0, 3).map(r => `${r.template.name}${r.template.isDefault ? " ★" : ""} (${r.audience === "admin" ? "Admin" : "Client"})`).join(" · ")}
                      {card.rows.length > 3 ? ` · +${card.rows.length - 3} more` : ""}
                    </p>
                  </div>
                  <div className={s.listActions}>
                    <button
                      type="button"
                      className={s.miniBtn}
                      aria-expanded={expanded}
                      onClick={() => setExpandedTplCards(curr => ({ ...curr, [card.cardKey]: !curr[card.cardKey] }))}
                    >
                      {expanded ? "▴ Hide" : "▾ Details"}
                    </button>
                    <button
                      type="button"
                      className={s.ghostBtn}
                      onClick={() => {
                        setSaveError("");
                        setEditing({ trail: card.trail, focus: { mode: "template", stageIndex: card.stageIndex } });
                      }}
                    >
                      Edit
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className={s.triggerCardBody}>
                    {card.rows.map(row => (
                      <div key={row.rowKey} className={s.subItemRow}>
                        <div className={s.listMain}>
                          <div className={s.listTitleRow}>
                            <strong>{row.template.name}</strong>
                            {row.template.isDefault && <span className={s.defaultBadge}>★ Default</span>}
                            <span className={s.badge}>{row.audience === "admin" ? "Admin" : "Client"}</span>
                            <span className={s.badge}>{channelLabel(row.template.channel)}</span>
                          </div>
                          <p className={s.listSummary}>
                            {row.template.subject ? `${row.template.subject} — ` : ""}{row.template.text}
                          </p>
                        </div>
                        <div className={s.listActions}>
                          <button
                            type="button"
                            className={s.miniBtn}
                            onClick={() => {
                              setSaveError("");
                              setEditing({
                                trail: row.trail,
                                focus: {
                                  mode: "template",
                                  stageIndex: row.stageIndex,
                                  audience: row.audience,
                                  templateId: row.template.id,
                                },
                              });
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )
    ) : viewTab === "reminders" ? (
      reminderCards.length === 0 ? (
        <div className={s.empty}>
          <strong>No matching reminders</strong>
          <span>Follow-up reminders inside your saved trails appear here organized by Trigger Point.</span>
        </div>
      ) : (
        <div className={s.list}>
          {reminderCards.map(card => {
            const expanded = Boolean(expandedRemCards[card.cardKey]);
            const firstRow = card.rows[0];
            return (
              <article key={card.cardKey} className={s.triggerCard}>
                <div className={s.triggerCardHead}>
                  <div className={s.listMain}>
                    <div className={s.listTitleRow}>
                      <strong>{card.triggerLabel}</strong>
                      <span className={s.badge}>
                        {card.rows.length} reminder{card.rows.length === 1 ? "" : "s"}
                      </span>
                      {card.scopeLabel && <span className={s.badge}>{card.scopeLabel}</span>}
                      {card.stageNum > 1 && (
                        <span className={s.badge}>From: {card.trailRootLabel} · Stage {card.stageNum}</span>
                      )}
                      <span className={s.liveTag} data-live={card.isOn}>
                        <span className={s.liveDot} aria-hidden="true" />
                        {card.isOn ? "Active" : "Paused"}
                      </span>
                    </div>
                    <p className={s.listSummary}>
                      {[
                        firstRow.timingSummary,
                        audienceShort(firstRow.reminder.audience),
                        firstRow.stopLabel ? `Stop: ${firstRow.stopLabel}` : "",
                        card.rows.length > 1 ? `+${card.rows.length - 1} more` : "",
                      ].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <div className={s.listActions}>
                    <button
                      type="button"
                      className={s.miniBtn}
                      aria-expanded={expanded}
                      onClick={() => setExpandedRemCards(curr => ({ ...curr, [card.cardKey]: !curr[card.cardKey] }))}
                    >
                      {expanded ? "▴ Hide" : "▾ Details"}
                    </button>
                    <button
                      type="button"
                      className={s.ghostBtn}
                      onClick={() => {
                        setSaveError("");
                        setEditing({ trail: card.trail, focus: { mode: "reminder", stageIndex: card.stageIndex } });
                      }}
                    >
                      Edit
                    </button>
                  </div>
                </div>
                {expanded && (
                  <div className={s.triggerCardBody}>
                    {card.rows.map(row => (
                      <div key={row.rowKey} className={s.subItemRow}>
                        <div className={s.listMain}>
                          <div className={s.listTitleRow}>
                            <strong>{row.timingSummary}</strong>
                            <span className={s.badge}>{audienceShort(row.reminder.audience)}</span>
                            {row.channels.map(ch => <span key={ch} className={s.badge}>{channelLabel(ch)}</span>)}
                          </div>
                          <p className={s.listSummary}>
                            {[row.repeatLabel, row.conditionLabel ? `Only when: ${row.conditionLabel}` : "", row.stopLabel ? `Stop: ${row.stopLabel}` : ""].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                        <div className={s.listActions}>
                          <button
                            type="button"
                            className={s.miniBtn}
                            onClick={() => {
                              setSaveError("");
                              setEditing({ trail: row.trail, focus: { mode: "reminder", stageIndex: row.stageIndex } });
                            }}
                          >
                            Edit
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )
    ) : (
      filteredPriorityRows.length === 0 ? (
        <div className={s.empty}>
          <strong>No matching auto-sending messages</strong>
          <span>Default Instant templates and follow-up reminders from your saved trails appear here for sending priority.</span>
        </div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>#</th>
                <th>Message / Template</th>
                <th>Type</th>
                <th>Trigger Point</th>
                <th>Audience</th>
                <th>Channel</th>
                <th>Package Scope</th>
                <th>Status</th>
                <th>Priority</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredPriorityRows.map((row, idx) => {
                const prio: SendingPriorityLevel = priorityMap[row.rowKey]?.priority || "normal";
                const prevPrio = idx > 0 ? (priorityMap[filteredPriorityRows[idx - 1].rowKey]?.priority || "normal") : null;
                const nextPrio = idx < filteredPriorityRows.length - 1 ? (priorityMap[filteredPriorityRows[idx + 1].rowKey]?.priority || "normal") : null;
                return (
                  <tr key={row.rowKey}>
                    <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>{idx + 1}</td>
                    <td>
                      <strong style={{ color: "var(--pn-text)" }}>{row.title}</strong>
                      {row.stageNum > 1 && (
                        <div style={{ fontSize: "var(--fs-label)", color: "var(--pn-muted)" }}>
                          From: {row.trailRootLabel} · Stage {row.stageNum}
                        </div>
                      )}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{row.kind === "instant" ? "Instant" : "Reminder"}</td>
                    <td>{row.triggerLabel}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{row.audienceLabel}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{row.channels.map(channelLabel).join(", ")}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{row.scopeLabel || "All"}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <span className={`status ${row.isOn ? "status-live" : "status-draft"}`}>
                        {row.isOn ? "Active" : "Paused"}
                      </span>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <CapsuleSelect
                        ariaLabel={`Priority for ${row.title}`}
                        value={prio}
                        onChange={val => setRowPriority(row.rowKey, val as SendingPriorityLevel)}
                        options={[
                          { value: "high", label: "High" },
                          { value: "normal", label: "Normal" },
                          { value: "low", label: "Low" },
                        ]}
                      />
                    </td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
                        <button
                          type="button"
                          className="admin-action"
                          disabled={idx === 0 || prevPrio !== prio}
                          onClick={() => movePriorityRow(row.rowKey, -1)}
                          aria-label={`Move ${row.title} up`}
                          title="Move up"
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          className="admin-action"
                          disabled={idx === filteredPriorityRows.length - 1 || nextPrio !== prio}
                          onClick={() => movePriorityRow(row.rowKey, 1)}
                          aria-label={`Move ${row.title} down`}
                          title="Move down"
                        >
                          ↓
                        </button>
                        <button
                          type="button"
                          className="admin-action"
                          onClick={() => {
                            setSaveError("");
                            setEditing({ trail: row.trail, focus: { mode: row.focusMode, stageIndex: row.stageIndex } });
                          }}
                        >
                          Edit
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )
    )}

    {syncState.open && (
      <div className={s.overlay}>
        <div className={s.backdrop} onClick={() => { if (!syncState.busy) setSyncState(curr => ({ ...curr, open: false })); }} />
        <div className={s.dialog} style={{ maxWidth: 680 }} role="dialog" aria-modal="true" aria-labelledby="sync-active-title">
          <header className={s.dialogHead}>
            <div>
              <h3 id="sync-active-title" className={s.dialogTitle}>
                {syncState.report && !syncState.report.dryRun ? "Active Orders Sync Report" : "Sync Active Orders & Bills"}
              </h3>
              <p className={s.dialogSub}>
                {syncState.report && !syncState.report.dryRun
                  ? "Reminders scheduled for active projects, monthly plans, and open bills."
                  : "Preview active projects, monthly plans, and open bills matching your enabled reminders."}
              </p>
            </div>
            <button type="button" className={s.closeBtn} disabled={syncState.busy} onClick={() => setSyncState(curr => ({ ...curr, open: false }))} aria-label="Close">×</button>
          </header>
          <div className={s.dialogBody} style={{ padding: 20, display: "grid", gap: 14, maxHeight: "65vh", overflowY: "auto" }}>
            {syncState.busy && !syncState.report ? (
              <p className={s.whenHint}>Scanning active orders and open bills…</p>
            ) : syncState.error ? (
              <p className={s.whenHint} style={{ color: "var(--pn-err, #b91c1c)", fontWeight: 600 }}>{syncState.error}</p>
            ) : syncState.report ? (
              <>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 10 }}>
                  <div className={s.card} style={{ padding: 10 }}>
                    <div className={s.stackLabel}>Orders Checked</div>
                    <strong style={{ fontSize: 18 }}>{syncState.report.checkedOrders}</strong>
                  </div>
                  <div className={s.card} style={{ padding: 10 }}>
                    <div className={s.stackLabel}>Bills Checked</div>
                    <strong style={{ fontSize: 18 }}>{syncState.report.checkedInvoices}</strong>
                  </div>
                  <div className={s.card} style={{ padding: 10 }}>
                    <div className={s.stackLabel}>{syncState.report.dryRun ? "Ready to Sync" : "Newly Scheduled"}</div>
                    <strong style={{ fontSize: 18 }}>{syncState.report.dryRun ? syncState.report.matchedCount : syncState.report.scheduledCount}</strong>
                  </div>
                  <div className={s.card} style={{ padding: 10 }}>
                    <div className={s.stackLabel}>Already Active</div>
                    <strong style={{ fontSize: 18 }}>{syncState.report.alreadyScheduledCount}</strong>
                  </div>
                </div>
                {syncState.report.byTrigger.length > 0 ? (
                  <div className="admin-table-wrap">
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>Trigger Point</th>
                          <th>{syncState.report.dryRun ? "Matched" : "Scheduled"}</th>
                          <th>Already Active</th>
                        </tr>
                      </thead>
                      <tbody>
                        {syncState.report.byTrigger.map(row => (
                          <tr key={row.action}>
                            <td><strong>{row.label}</strong></td>
                            <td>{syncState.report?.dryRun ? row.matched : row.scheduled}</td>
                            <td>{row.alreadyScheduled}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className={s.whenHint}>
                    {syncState.report.dryRun
                      ? "No new active orders or open bills need syncing right now."
                      : "Sync finished — no new reminders were needed."}
                  </p>
                )}
                {Array.isArray(syncState.report.items) && syncState.report.items.length > 0 && (() => {
                  const items = syncState.report!.items!;
                  const isPreview = Boolean(syncState.report?.dryRun);
                  const allKeys = items.map(syncItemKey);
                  const allChecked = allKeys.length > 0 && allKeys.every(k => Boolean(syncState.selectedKeys[k]));
                  return (
                    <div className="admin-table-wrap" style={{ maxHeight: 240, overflowY: "auto" }}>
                      <table className="admin-table">
                        <thead>
                          <tr>
                            {isPreview && (
                              <th style={{ width: 34, textAlign: "center" }}>
                                <input
                                  type="checkbox"
                                  checked={allChecked}
                                  disabled={syncState.busy}
                                  aria-label="Select all"
                                  onChange={e => {
                                    const next: Record<string, boolean> = {};
                                    if (e.target.checked) {
                                      for (const k of allKeys) next[k] = true;
                                    }
                                    setSyncState(curr => ({ ...curr, selectedKeys: next }));
                                  }}
                                />
                              </th>
                            )}
                            <th>Client</th>
                            <th>Project / Bill</th>
                            <th>Trigger Point</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {items.map((item, idx) => {
                            const key = syncItemKey(item);
                            const checked = Boolean(syncState.selectedKeys[key]);
                            return (
                              <tr key={`${key}:${idx}`}>
                                {isPreview && (
                                  <td style={{ textAlign: "center" }}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      disabled={syncState.busy}
                                      aria-label={`Select ${item.clientName}`}
                                      onChange={e => {
                                        const isChecked = e.target.checked;
                                        setSyncState(curr => ({
                                          ...curr,
                                          selectedKeys: { ...curr.selectedKeys, [key]: isChecked },
                                        }));
                                      }}
                                    />
                                  </td>
                                )}
                                <td><strong>{item.clientName}</strong></td>
                                <td>{item.projectName}</td>
                                <td>{item.label}</td>
                                <td>{item.status === "scheduled" ? "Linked" : "Pending sync"}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  );
                })()}
              </>
            ) : null}
          </div>
          <footer className={s.dialogFoot}>
            <button type="button" className={s.ghostBtn} disabled={syncState.busy} onClick={() => setSyncState(curr => ({ ...curr, open: false }))}>
              {syncState.report && !syncState.report.dryRun ? "Close" : "Cancel"}
            </button>
            {syncState.report?.dryRun && syncState.report.matchedCount > 0 && (() => {
              const selectedCount = (syncState.report?.items || []).map(syncItemKey).filter(k => Boolean(syncState.selectedKeys[k])).length;
              return (
                <button
                  type="button"
                  className={s.primaryBtn}
                  disabled={syncState.busy || selectedCount === 0}
                  onClick={() => void runSyncActive(false)}
                >
                  {syncState.busy ? "Syncing…" : `Sync selected (${selectedCount})`}
                </button>
              );
            })()}
          </footer>
        </div>
      </div>
    )}
      </>
    )}

    <ConfirmDialog
      open={Boolean(pendingDeleteTrail)}
      title="Delete trail?"
      message={pendingDeleteTrail ? <>Are you sure you want to permanently delete <strong>&ldquo;{pendingDeleteTrail.title}&rdquo;</strong>? Its stages and scheduled runs will be removed. Your saved templates and saved reminders in the library will NOT be deleted.</> : ""}
      confirmLabel="Delete permanently"
      busyLabel="Deleting…"
      busy={Boolean(busyId)}
      onCancel={() => setPendingDeleteTrail(null)}
      onConfirm={async () => {
        if (!pendingDeleteTrail) return;
        const target = pendingDeleteTrail.trail;
        await removeTrail(target);
        setPendingDeleteTrail(null);
      }}
    />

    {editing && (
      <FormDialog
        key={`${editing.trail._id || "new"}-${editing.focus.mode}-${editing.focus.mode !== "full" ? editing.focus.stageIndex : "all"}`}
        initial={editing.trail}
        initialFocus={editing.focus}
        existingTrails={trails}
        triggerBadges={triggerBadges}
        folders={catalog.folders}
        byKey={catalog.byKey}
        packages={catalog.packages}
        catalogConditions={catalog.conditions}
        catalogActions={catalog.systemActions}
        isLive={catalog.isLive}
        saving={saving}
        error={saveError}
        onClose={() => { if (!saving) { setSaveError(""); setEditing(null); } }}
        onSave={(form, opts) => saveTrail(form, opts)}
        onRefresh={refreshTrailData}
      />
    )}
  </section>
  </MessageLibraryContext.Provider>;
}
