import { CommunicationLiveProvider } from '@/lib/communication-live';
import { redirect } from "next/navigation";
import { getSession, requireStaffPage } from "@/lib/auth";
import { resolvedOffers } from "@/lib/offers";
import { settingsRepo } from "@/lib/repo";
import { CommunicationHub, type HubState } from "./communication-hub";

// One control panel for every message the site sends: four boxes (WhatsApp Connection, WhatsApp Queue,
// Email Templates, Email Review), each opening its own side panel in the browser — no server render per
// click. Email and WhatsApp share one template per action: WhatsApp sends the email's own text once the
// email is sent (backend helpers/whatsappQueue.js); every WhatsApp waits in the queue.
// ?panel=…&tab=…&app=… opens a panel directly. Old links (/admin/email-control, /admin/whatsapp, the old
// left menu's ?view=… and the first card layout's ?panel=…) redirect to the panel that now holds them.
const OLD_LINKS: Record<string, string> = {
  "view:website-actions": "panel=automated-messages", "view:portal-actions": "panel=automated-messages",
  "view:whatsapp-rules": "panel=whatsapp-queue&tab=rules", "view:whatsapp-number": "panel=whatsapp-connection",
  "view:whatsapp-queue": "panel=whatsapp-queue", "view:whatsapp-history": "panel=whatsapp-queue&tab=history",
  "view:website-history": "panel=email-review", "view:portal-history": "panel=email-review&app=portal",
  "panel:queue": "panel=whatsapp-queue", "panel:whatsapp": "panel=whatsapp-connection",
  "panel:whatsapp-history": "panel=whatsapp-queue&tab=history&show=not-sent", "panel:review": "panel=email-review",
  "panel:broadcast": "panel=offer-campaigns",
};

export const metadata = { title: "Communication — Admin" };
export default async function CommunicationPage({ searchParams }: { searchParams: Promise<{ view?: string; panel?: string; tab?: string; app?: string; show?: string; event?: string }> }) {
  const [, query] = await Promise.all([requireStaffPage("/admin/communication", "admin"), searchParams]);
  const session = await getSession();
  const portalAdmin = !!session?.portalRoles.includes("admin");
  if (query.panel === "bandwidth") redirect("/admin/bandwidth");
  if (query.panel === "reminders") redirect("/admin/communication?panel=automated-messages");
  const old = query.view !== undefined ? `view:${query.view}` : query.panel !== undefined ? `panel:${query.panel}` : "";
  if (query.view !== undefined || Object.hasOwn(OLD_LINKS, old)) redirect(`/admin/communication${OLD_LINKS[old] ? `?${OLD_LINKS[old]}` : ""}`);
  const initial: HubState = { panel: query.panel ?? null, tab: query.tab ?? null, app: query.app ?? null, show: query.show ?? null, event: query.event ?? null };
  let feedUrl: string | null = null;
  if (portalAdmin && process.env.PORTAL_API_URL) {
    try {
      const base = new URL(process.env.PORTAL_API_URL);
      if (base.protocol === 'https:' || base.protocol === 'http:') feedUrl = `${base.origin}/api/portal-updates`;
    } catch { /* current proxy error UI/fallback remains authoritative */ }
  }
  let initialOffers: Array<{ slug: string; title: string; status: string; mainPrice: number; offerPrice: number; badge?: string; endsAt?: string; packageId?: string; packageIds?: string[] }> = [];
  try {
    const settings = await settingsRepo.get();
    const nowMs = Date.now();
    initialOffers = resolvedOffers(settings.offers)
      .filter(offer => offer.status === "published" && (!offer.endsAt || Date.parse(offer.endsAt) > nowMs))
      .map(offer => ({
        slug: offer.slug,
        title: offer.title,
        status: offer.status,
        mainPrice: offer.mainPrice,
        offerPrice: offer.offerPrice,
        badge: offer.badge,
        endsAt: offer.endsAt,
        packageId: offer.packageId,
        packageIds: offer.packageIds,
      }));
  } catch { /* fallback sample offers in preview panel */ }
  return <main className="admin-main">
    <CommunicationLiveProvider url={feedUrl}><CommunicationHub portalAdmin={portalAdmin} initial={initial} portalUrl={(process.env.PORTAL_URL || "").replace(/\/$/, "")} initialOffers={initialOffers} /></CommunicationLiveProvider>
  </main>;
}
