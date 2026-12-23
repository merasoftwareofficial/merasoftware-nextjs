import type {
  ActionPackageOption,
  ActionsData,
  ConditionCatalogItem,
  SystemActionCatalogItem,
  TriggerGroup,
} from "./action-rule-helpers";

/**
 * Unified options & live read-only catalog builder for the Automated message system UI.
 * Loads real Trigger Points / Works and real Packages from GET /api/auto-reply/actions.
 */

export type Unit = "days" | "hours";
export type Channel = "whatsapp" | "email" | "both";
export type TimingPos = "before" | "on" | "after";
export type TimingMode = "manual" | "package";
export type PackageTimingKind = "monthly_billing" | "onetime_inactivity";
export type PackageStage = "pre_due" | "on_due" | "grace" | "pre_deactivation" | "on_deactivation";
export type BaseDate = "trigger_date" | "due_date" | "grace_end_date" | "expiry_date" | "deadline_date" | "deactivation_date";
export type InstantAudience = "off" | "client" | "admin" | "both";
export type ReminderAudience = "client" | "admin" | "both";
export type MessageMode = "separate" | "universal";
export type RepeatMode = "off" | "permanent" | "limited" | "until_due";
export type PackageScopeMode = "all" | "monthly" | "onetime" | "include" | "exclude";

export const MAX_CHAIN_DEPTH = 6;

export type WorkItem = {
  key: string;
  label: string;
  folder: string;
  when: string;
  entityType: string;
  supportsScope: boolean;
  supportsPackageRules: boolean;
  packageTimingKind?: PackageTimingKind | null;
  supportsProgress: boolean;
  supportsLimit: boolean;
  defaultStopOn: string[];
  conditions: string[];
  baseDates?: BaseDate[];
  systemActions?: string[] | null;
  actors?: ("admin" | "user")[];
};

export type WorkFolder = {
  folder: string;
  items: WorkItem[];
};

function triggerToWork(t: TriggerGroup): WorkItem {
  return {
    key: t.triggerKey,
    label: t.label,
    folder: t.folder || "Other works",
    when: t.when || "",
    entityType: t.entityType || "none",
    supportsScope: Boolean(t.supportsScope),
    supportsPackageRules: Boolean(t.supportsPackageRules),
    packageTimingKind: t.packageTimingKind || null,
    supportsProgress: Boolean(t.supportsProgress),
    supportsLimit: Boolean(t.supportsLimit),
    defaultStopOn: Array.isArray(t.defaultStopOn) ? t.defaultStopOn : [],
    conditions: Array.isArray(t.conditions) && t.conditions.length
      ? t.conditions.map(c => c.key)
      : ["anytime"],
    baseDates: Array.isArray(t.baseDates) && t.baseDates.length
      ? (t.baseDates.filter((d): d is BaseDate => ["trigger_date", "due_date", "grace_end_date", "expiry_date", "deadline_date", "deactivation_date"].includes(d)))
      : ["trigger_date"],
    systemActions: Array.isArray(t.systemActions) ? t.systemActions : null,
    actors: Array.isArray(t.actors) && t.actors.length ? t.actors : ["admin", "user"],
  };
}

export function buildWorkCatalog(data: ActionsData | null): {
  folders: WorkFolder[];
  byKey: Map<string, WorkItem>;
  packages: ActionPackageOption[];
  conditions: ConditionCatalogItem[];
  systemActions: SystemActionCatalogItem[];
  isLive: boolean;
} {
  const isLive = Boolean(data?.triggers && data.triggers.length > 0);
  const raw: WorkItem[] = isLive ? data!.triggers!.map(triggerToWork) : [];
  const byKey = new Map<string, WorkItem>();
  for (const item of raw) byKey.set(item.key, item);
  if (isLive && !byKey.has("installment.due")) {
    const instItem: WorkItem = {
      key: "installment.due",
      label: "Balance / Installment Payment Due",
      folder: "Payments & Invoices",
      when: "When a project's balance installment due date starts (on Day 1 or at a progress % milestone).",
      entityType: "order",
      supportsScope: true,
      supportsPackageRules: true,
      supportsProgress: true,
      supportsLimit: false,
      defaultStopOn: ["payment.received", "order.upi_pending"],
      conditions: ["anytime", "unpaid", "installment_due", "has_grace_period", "within_grace_period"],
      baseDates: ["due_date", "deactivation_date", "trigger_date"],
      systemActions: ["stage.continue", "reminders.stop_all", "lead.create", "lead.change_stage", "lead.add_note"],
      actors: ["admin", "user"],
    };
    raw.push(instItem);
    byKey.set(instItem.key, instItem);
  }

  const folderMap = new Map<string, WorkItem[]>();
  const preferredOrder = data?.folders?.length ? data.folders : [];
  for (const name of preferredOrder) folderMap.set(name, []);
  for (const item of raw) {
    const list = folderMap.get(item.folder) ?? [];
    list.push(item);
    folderMap.set(item.folder, list);
  }

  const folders: WorkFolder[] = [];
  for (const [folder, items] of folderMap.entries()) {
    if (items.length > 0) folders.push({ folder, items });
  }

  const conditions: ConditionCatalogItem[] = Array.isArray(data?.conditions) && data.conditions.length > 0
    ? data.conditions
    : CONDITIONS.map(c => ({
        key: c.id,
        ruleKey: c.id === "any" ? "anytime" : c.id,
        label: c.label,
        group: "General",
        entityTypes: c.id === "any" ? ["*"] : ["invoice", "order"],
        usableIn: ["reminder", "escalation"] as ("reminder" | "escalation")[],
        ...("value" in c && c.value ? { valueConfig: { min: 0, max: c.max, defaultVal: c.defaultVal } } : {}),
      }));

  const systemActions: SystemActionCatalogItem[] = Array.isArray(data?.systemActions)
    ? data.systemActions
    : [];

  return {
    folders,
    byKey,
    packages: data?.packages ?? [],
    conditions,
    systemActions,
    isLive,
  };
}

const DEACTIVATION_DATE_TRIGGERS = new Set([
  "plan.started",
  "project.created",
  "payment.received",
  "project.step_updated",
  "installment.due",
]);

export function getApplicableBaseDates(
  workOrList: WorkItem | (WorkItem | undefined)[] | null | undefined,
  scope?: PackageScopeMode | "",
): { id: BaseDate; label: string }[] {
  const list = Array.isArray(workOrList)
    ? workOrList.filter((w): w is WorkItem => Boolean(w))
    : (workOrList ? [workOrList] : []);
  if (!list.length) return BASE_DATES;
  const byId = new Map(BASE_DATES.map(item => [item.id, item]));
  const ordered: BaseDate[] = [];
  for (const w of list) {
    for (const d of w.baseDates || ["trigger_date"]) {
      if (!ordered.includes(d) && byId.has(d)) ordered.push(d);
    }
    if (scope !== "monthly" && DEACTIVATION_DATE_TRIGGERS.has(w.key) && !ordered.includes("deactivation_date")) {
      ordered.push("deactivation_date");
    }
  }
  if (scope === "monthly") {
    const idx = ordered.indexOf("deactivation_date");
    if (idx >= 0) ordered.splice(idx, 1);
  }
  if (!ordered.includes("trigger_date")) ordered.push("trigger_date");
  return ordered.map(id => byId.get(id)!);
}

export function getApplicableConditions(
  workOrList: WorkItem | (WorkItem | undefined)[] | null | undefined,
  catalogConditions: ConditionCatalogItem[],
  mode: "reminder" | "escalation" = "reminder",
): ConditionCatalogItem[] {
  const list = Array.isArray(workOrList)
    ? workOrList.filter((w): w is WorkItem => Boolean(w))
    : (workOrList ? [workOrList] : []);
  const entityTypes = new Set(list.map(w => w.entityType || "none"));
  const hasProgress = list.some(w => w.supportsProgress);
  const hasLimit = list.some(w => w.supportsLimit);
  const triggerCondKeys = new Set<string>(["anytime", "any"]);
  for (const w of list) {
    for (const c of w.conditions || []) triggerCondKeys.add(c);
  }

  return catalogConditions.filter(item => {
    if (!item.usableIn.includes(mode)) return false;
    if (item.key === "not_stopped") return mode === "escalation";
    if (item.requiresFeature === "progress") return hasProgress;
    if (item.requiresFeature === "limit") return hasLimit;
    if (item.key === "any" || item.ruleKey === "anytime" || item.key === "skip_stop_keyword") return true;
    if (list.length > 0 && !triggerCondKeys.has(item.ruleKey || item.key) && !triggerCondKeys.has(item.key)) {
      return false;
    }
    if (item.entityTypes.includes("*")) return true;
    return item.entityTypes.some(et => entityTypes.has(et));
  });
}

const PAYMENT_AUTO_PAUSE_TRIGGERS = new Set(["invoice.created", "order.upi_pending", "plan.payment_rejected"]);
const MONTHLY_ONLY_SYSTEM_ACTIONS = new Set([
  "plan.pause",
  "plan.expire",
  "plan.deactivation_countdown",
  "plan.stop_renewal",
]);

export function getApplicableSystemActions(
  workOrList: WorkItem | (WorkItem | undefined)[] | null | undefined,
  catalogActions: SystemActionCatalogItem[],
  mode: "escalation" | "stage_start" = "escalation",
  scope?: PackageScopeMode | "",
): SystemActionCatalogItem[] {
  const list = Array.isArray(workOrList)
    ? workOrList.filter((w): w is WorkItem => Boolean(w))
    : (workOrList ? [workOrList] : []);
  const entityTypes = new Set(list.map(w => w.entityType || "none"));
  const isPaymentOnlyTrigger = list.length > 0 && list.every(w => PAYMENT_AUTO_PAUSE_TRIGGERS.has(w.key));
  const hasExplicitActionList = list.length > 0 && list.every(w => Array.isArray(w.systemActions) && w.systemActions.length > 0);
  const allowedActionKeys = new Set<string>();
  if (hasExplicitActionList) {
    for (const w of list) {
      for (const a of w.systemActions || []) allowedActionKeys.add(a);
    }
  }

  return catalogActions.filter(item => {
    if (!item.usableIn.includes(mode)) return false;
    // Unpaid plans auto-pause via core billing; hide redundant plan.pause on payment triggers.
    if (isPaymentOnlyTrigger && item.key === "plan.pause") return false;
    // One-time projects do not use monthly plan pause/expire/renewal-stop actions.
    if (scope === "onetime" && MONTHLY_ONLY_SYSTEM_ACTIONS.has(item.key)) return false;
    if (hasExplicitActionList) return allowedActionKeys.has(item.key);
    if (item.entityTypes.includes("*")) return true;
    return item.entityTypes.some(et => entityTypes.has(et));
  });
}

export const PACKAGE_SCOPES: { id: PackageScopeMode; label: string }[] = [
  { id: "all", label: "All packages & plans" },
  { id: "monthly", label: "Monthly packages & recurring plans" },
  { id: "onetime", label: "One-time packages & plans" },
  { id: "include", label: "Include specific packages / plans…" },
  { id: "exclude", label: "Exclude specific packages / plans…" },
];

export const BASE_DATES: { id: BaseDate; label: string }[] = [
  { id: "trigger_date", label: "Start trigger date" },
  { id: "due_date", label: "Invoice / Payment due date" },
  { id: "grace_end_date", label: "Grace end date (Pause / Expiry)" },
  { id: "expiry_date", label: "Package / Plan expiry date" },
  { id: "deadline_date", label: "Project deadline" },
  { id: "deactivation_date", label: "Auto-Deactivation Date" },
];

export const CONDITIONS = [
  { id: "any", label: "No extra condition (always run)" },
  { id: "skip_stop_keyword", label: "Skip if user sent stop keyword" },
  { id: "unpaid", label: "Payment is still unpaid" },
  { id: "pending_approval", label: "UPI submitted — waiting for admin approval" },
  { id: "installment_due", label: "Installment is due" },
  { id: "has_grace_period", label: "Package has a grace period" },
  { id: "within_grace_period", label: "Only while grace period is active" },
  { id: "upload_pending", label: "Client data upload is pending" },
  { id: "progress_min", label: "Project progress is at least (%)", value: true, defaultVal: 50, max: 100 },
  { id: "limit_min", label: "Portal upload limit remaining is at least", value: true, defaultVal: 1, max: 1000 },
  { id: "limit_max", label: "Portal upload limit remaining is at most", value: true, defaultVal: 2, max: 1000 },
] as const;

export const PLACEHOLDERS: { token: string; label: string; description: string; example: string }[] = [
  { token: "{{name}}", label: "Client name", description: "Inserts the client's name (falls back to 'Customer' if missing).", example: "Rahul Sharma" },
  { token: "{{package}}", label: "Package / Plan / Project", description: "Inserts the name of the client's package, monthly plan, or project (falls back to 'Package' if missing).", example: "Monthly Growth Plan" },
  { token: "{{invoiceAmount}}", label: "Invoice amount", description: "Inserts the current invoice or installment amount in ₹ (unpaid due balance before payment; full invoice amount when payment is received).", example: "₹4,999" },
  { token: "{{packageTotal}}", label: "Package total", description: "Inserts the full total price of the package or project order in ₹ (falls back to invoice amount if no order total).", example: "₹14,999" },
  { token: "{{paidAmount}}", label: "Paid amount", description: "Inserts the total amount the client has paid so far on this order or invoice in ₹.", example: "₹5,000" },
  { token: "{{remainingAmount}}", label: "Remaining amount", description: "Inserts remaining unpaid balance in ₹ (while unpaid: balance left after paying this invoice; once paid: total minus paid amount).", example: "₹9,999" },
  { token: "{{paymentType}}", label: "Payment type", description: "Labels which payment this is (Advance 1st Installment, 2nd/3rd Installment, Plan Payment, Cycle Renewal, or Full Payment).", example: "Advance (1st Installment)" },
  { token: "{{dueDate}}", label: "Due date", description: "Inserts the due date (IST) for the open installment, open invoice, or monthly plan's next billing cycle.", example: "15 Dec 2026" },
  { token: "{{graceEndDate}}", label: "Grace end date", description: "Inserts the last date (IST) of the grace period (due date + package grace days) before overdue action or deactivation.", example: "20 Dec 2026" },
  { token: "{{graceDays}}", label: "Grace days", description: "Inserts the total number of grace period days configured for the package/order (number only).", example: "5" },
  { token: "{{progress}}", label: "Progress %", description: "Inserts the current project completion percentage with '%'.", example: "65%" },
  { token: "{{nodeTitle}}", label: "Node title", description: "Inserts the title entered in the Admin Portal's 'Node title' box when adding or updating a progress node.", example: "Homepage & Navigation Ready" },
  { token: "{{developerComment}}", label: "Developer comment (auto-hides if blank)", description: "Inserts the developer's manual note with the bold heading 'Important message from your developer:' and its exact formatting. If the developer leaves the comment box blank, this entire section (heading + space) hides automatically.", example: "**Important message from your developer:**\nDesktop & mobile hero section is ready for your review." },
  { token: "{{remainingLimit}}", label: "Upload limit left", description: "Inserts how many monthly update/upload credits are remaining in the current cycle.", example: "3" },
  { token: "{{workStatus}}", label: "Work status (Progress / Limit)", description: "Inserts a readable summary of project progress % and remaining monthly updates (or active/paused/expired plan status).", example: "65% completed with 3 updates remaining" },
  { token: "{{rejectionReason}}", label: "Rejection reason", description: "Inserts the reason entered by admin when a payment, UPI submission, or request was rejected.", example: "Invalid UTR / Screenshot unclear" },
  { token: "{{deactivationDays}}", label: "Deactivation days left", description: "Inserts the number of days left (number only) before active deactivation countdown or inactivity auto-deactivation ends.", example: "3" },
  { token: "{{deactivationDate}}", label: "Deactivation date", description: "Inserts the exact date (IST) when auto-deactivation or deactivation countdown will end.", example: "18 Dec 2026" },
  { token: "{{startDate}}", label: "Project / Plan start date", description: "Inserts the date (IST) when the project, package, or current plan cycle started.", example: "1 Nov 2026" },
  { token: "{{inactiveDays}}", label: "Days since project start (number)", description: "Inserts the number of days passed since the project or plan started (number only, without 'days').", example: "45" },
  { token: "{{remainingDays}}", label: "Remaining days", description: "Inserts remaining days (with 'day'/'days' unit) until deactivation end, open due date (or grace cutoff if overdue), or plan end date.", example: "3 days" },
  { token: "{{elapsedDays}}", label: "Elapsed days", description: "Inserts days passed (with 'day'/'days' unit) since due date if overdue, otherwise since current cycle start, approval, or creation.", example: "2 days" },
  { token: "{{invoiceLink}}", label: "Invoice link", description: "Inserts a direct portal link to the invoice details page (falls back to plan/project details link if no invoice).", example: "https://.../invoice-detail/..." },
  { token: "{{portalLink}}", label: "Portal link", description: "Inserts the direct link to the main client portal home page.", example: "https://.../portal" },
  { token: "{{projectLink}}", label: "Project link", description: "Inserts a direct portal link to the client's project (/project-details/...) or monthly plan (/plan-details/...) details page.", example: "https://.../project-details/..." },
  { token: "{{upgradeLink}}", label: "Upgrade link", description: "Inserts a direct portal link to the specific complimentary upgrade details and upload page (/project-details/.../upgrades/...).", example: "https://.../project-details/.../upgrades/..." },
  { token: "{{workType}}", label: "Upgrade work type", description: "Inserts the complimentary upgrade work type (UI, Backend, or UI & Backend).", example: "UI & Backend" },
  { token: "{{services}}", label: "Upgrade services", description: "Inserts the bulleted list of services or changes included in the complimentary upgrade.", example: "• Faster loading\n• New header" },
  { token: "{{duration}}", label: "Duration", description: "Inserts the billing duration for plans or the total time taken to complete a complimentary upgrade.", example: "2h 15m" },
  { token: "{{checkoutLink}}", label: "Resume checkout link", description: "Inserts a direct link back to the user's exact selected Package or Service Plan so they can complete their unfinished payment.", example: "https://.../package/starter/customize?pay=full" },
  { token: "{{clientCredentials}}", label: "Client Credentials", description: "Inserts the client's formatted Mera Software Website login (if available) plus all saved credentials (platform, username, password, URL, note).", example: "1. Website — Username: ... Password: ..." },
];

export function formatPlaceholdersReference(): string {
  const header = [
    `Automated Message System — Available Variables (${PLACEHOLDERS.length})`,
    "Use exact {{variableName}} syntax in Email Subject or Message Text. Empty values are omitted cleanly.",
  ].join("\n");
  const rows = PLACEHOLDERS.map(
    (ph, idx) =>
      `${idx + 1}. ${ph.token} — ${ph.label}\n   Working: ${ph.description}\n   Example: ${ph.example}`,
  );
  return `${header}\n\n${rows.join("\n\n")}`;
}

const DUE_DATE_TRIGGERS = new Set(["invoice.created"]);
const FAST_REVIEW_TRIGGERS = new Set([
  "order.upi_pending",
  "comment.posted",
  "package.start_requested",
  "reservation.start_requested",
]);

export function defaultReminderTiming(triggerOrWork?: string | WorkItem | null): {
  countDaysFrom: BaseDate;
  pos: TimingPos;
  amount: number;
  unit: Unit;
} {
  const triggerKey = typeof triggerOrWork === "string" ? triggerOrWork : triggerOrWork?.key;
  const primaryBase = typeof triggerOrWork === "object" && triggerOrWork?.baseDates?.length
    ? triggerOrWork.baseDates[0]
    : undefined;
  if (triggerKey === "reservation.created" || triggerKey === "reservation.extended") {
    return { countDaysFrom: primaryBase && primaryBase !== "trigger_date" ? primaryBase : "due_date", pos: "before", amount: 1, unit: "days" };
  }
  if (primaryBase && primaryBase !== "trigger_date") {
    return { countDaysFrom: primaryBase, pos: "before", amount: 3, unit: "days" };
  }
  if (triggerKey && DUE_DATE_TRIGGERS.has(triggerKey)) {
    return { countDaysFrom: "due_date", pos: "before", amount: 3, unit: "days" };
  }
  if (triggerKey && FAST_REVIEW_TRIGGERS.has(triggerKey)) {
    return { countDaysFrom: "trigger_date", pos: "after", amount: 2, unit: "hours" };
  }
  return { countDaysFrom: "trigger_date", pos: "after", amount: 1, unit: "days" };
}

export function timingPositionLabel(pos: TimingPos, baseDate: BaseDate): string {
  if (baseDate === "trigger_date") {
    if (pos === "on") return "immediately (on trigger)";
    return pos === "after" ? "after trigger" : "before trigger";
  }
  const target = baseDate === "grace_end_date"
    ? "grace end date"
    : baseDate === "expiry_date"
      ? "expiry date"
      : baseDate === "deadline_date"
        ? "project deadline"
        : baseDate === "deactivation_date"
          ? "auto-deactivation date"
          : "due date";
  if (pos === "before") return `before ${target}`;
  if (pos === "on") return `on ${target}`;
  return `after ${target}`;
}
