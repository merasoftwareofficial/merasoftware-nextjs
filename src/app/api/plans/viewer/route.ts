import { cookies } from "next/headers";
import { NextResponse } from "next/server";

const PORTAL_COOKIE = "token";

export async function GET() {
  const token = (await cookies()).get(PORTAL_COOKIE)?.value;
  if (!token) {
    return NextResponse.json({ viewer: "visitor", buyerBlocked: null }, { headers: { "Cache-Control": "private, no-store" } });
  }

  const [{ buyerAccountNotice, getSession }, { portalAddresses }] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/portal"),
  ]);
  const session = await getSession();
  if (!session) {
    return NextResponse.json({ viewer: "visitor", buyerBlocked: null }, { headers: { "Cache-Control": "private, no-store" } });
  }

  let portalUrl = "";
  try { portalUrl = portalAddresses().portalUrl; } catch { /* Clients then ask the team instead. */ }
  const viewer = session.portalRoles.includes("customer") && portalUrl ? "client" : "member";
  const buyerBlocked = buyerAccountNotice(session);
  return NextResponse.json({ viewer, buyerBlocked }, { headers: { "Cache-Control": "private, no-store" } });
}
