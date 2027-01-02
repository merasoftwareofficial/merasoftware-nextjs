// Replies of the portal backend's /api/whatsapp-control (backend routes/whatsappControl.js).
export type WhatsappQueueStatus = "pending" | "paused" | "sending" | "sent" | "failed" | "skipped" | "expired" | "cancelled";
export type WhatsappConnection = "disconnected" | "connecting" | "qr" | "connected" | "logged-out";

export type WhatsappStatus = {
  enabled: boolean;
  workerRunning: boolean;
  connection: WhatsappConnection;
  qr: string | null;
  phone: string | null;
  paused: boolean;
  unlinkRequested: boolean;
  reconnectRequested?: boolean;
  sentToday: number; // shown only; there is no daily limit
  minGapSec: number;
  maxAgeHours: number;
  quietNow: boolean;
  quietTo: number;
  nextSendAt: string | null;
  lastSentAt: string | null;
  lastError: string | null;
  messageCap: { total_quota?: number; used_quota?: number } | null;
  counts: Record<WhatsappQueueStatus, number>;
};

export type WhatsappMessage = {
  _id: string;
  channel?: "whatsapp" | "email";
  to?: string;
  email?: string;
  recipientName?: string | null;
  businessName?: string | null;
  event?: string;
  application?: "website" | "portal";
  subject?: string;
  text: string;
  media?: { kind: "image" | "video"; url: string };
  status: WhatsappQueueStatus;
  attempts: number;
  lastError?: string | null;
  sentAt?: string;
  createdAt: string;
  canRetry: boolean;
};

export type WhatsappQueuePage = { rows: WhatsappMessage[]; total: number; page: number; pages: number };

// GET queue/upcoming (backend whatsapp/src/schedule.js): the waiting messages in the order they will go.
export type WhatsappStopped = "off" | "not-running" | "paused" | "offline";
export type WhatsappUpcomingRow = Omit<WhatsappMessage, "canRetry" | "sentAt"> & {
  position: number;
  nextAttemptAt: string;
  eta: string | null; // when it should leave; null while sending is stopped or when it will expire
  willExpire: boolean;
};
export type WhatsappUpcoming = {
  rows: WhatsappUpcomingRow[];
  total: number;
  stopped: WhatsappStopped | null;
  paused?: boolean;
  now: string; // the backend's clock, so the countdown does not depend on this computer's clock
  quietUntil: string | null;
  sentToday: number;
};

// Sending rules (ban safety), backend whatsapp/src/settings.js.
export type WhatsappSettings = {
  minGapSec: number; jitterSec: number;
  typing: boolean; typingMinSec: number; typingMaxSec: number;
  quietHours: boolean; quietFrom: number; quietTo: number;
  retryDelayMin: number; maxAttempts: number; maxAgeHours: number;
};
export type WhatsappNumberSetting = { [K in keyof WhatsappSettings]: WhatsappSettings[K] extends number ? K : never }[keyof WhatsappSettings];
export type WhatsappSettingsReply = {
  settings: WhatsappSettings;
  recommended: WhatsappSettings;
  limits: Record<WhatsappNumberSetting, [number, number]>;
  warnings: string[];
};
