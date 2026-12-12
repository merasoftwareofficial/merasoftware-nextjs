/**
 * The Communication sections shown as sub-tabs in the admin sidebar. Each one
 * opens a panel of the Communication page (?panel=…). The sidebar and the page
 * both read this list, so they cannot disagree about which section is open.
 */
export const COMMUNICATION_SECTIONS = [
  { id: "automated-messages", label: "Automated message system", panel: "automated-messages" },
  { id: "offer-campaigns", label: "Campaigns", panel: "offer-campaigns" },
  { id: "review", label: "Review & delivery", panel: "email-review" },
  { id: "whatsapp-queue", label: "Message queue & history", panel: "whatsapp-queue" },
  { id: "auto-reply", label: "Auto Reply", panel: "auto-reply" },
  { id: "final-message", label: "Final Messages", panel: "final-message" },
  { id: "reservation", label: "Reservations", panel: "reservation" },
  { id: "settings", label: "Settings", panel: "whatsapp-connection" },
] as const;

export type CommunicationSectionId = (typeof COMMUNICATION_SECTIONS)[number]["id"];

/** Which section a panel belongs to; null for the overview (no panel) and unknown panels. */
export function communicationSectionOf(panel: string | null, tab: string | null): CommunicationSectionId | null {
  if (panel === "automated-messages") return "automated-messages";
  if (panel === "offer-campaigns") return "offer-campaigns";
  if (panel === "email-review" || panel === "reminder-history") return "review";
  if (panel === "whatsapp-queue") return tab === "rules" ? "settings" : "whatsapp-queue";
  if (panel === "auto-reply") return "auto-reply";
  if (panel === "final-message") return "final-message";
  if (panel === "reservation") return "reservation";
  if (panel === "whatsapp-connection" || panel === "whatsapp-rules") return "settings";
  return null;
}
