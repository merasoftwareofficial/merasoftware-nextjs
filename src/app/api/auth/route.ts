/**
 * Session endpoint: GET returns the current user.
 *
 * Signing in, signing up and signing out go to the client portal from the
 * browser (src/app/login/login-form.tsx, src/components/session-menu.tsx).
 */

import { cookies } from "next/headers";
import { NextResponse } from "next/server";

const PORTAL_COOKIE = "token";
const SESSION_HINT_COOKIE = "ms_logged_in";

export async function GET() {
  // Fast path for guests/bots: return before loading auth/mongoose modules when no session cookie exists.
  const token = (await cookies()).get(PORTAL_COOKIE)?.value;
  if (!token) {
    const res = NextResponse.json({ user: null, portal: null }, { headers: { "Cache-Control": "private, no-store" } });
    res.cookies.delete(SESSION_HINT_COOKIE);
    return res;
  }

  const [{ getSession }, { portalAddresses, portalEntryFor }] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/portal"),
  ]);
  const session = await getSession();
  if (!session) {
    const res = NextResponse.json({ user: null, portal: null }, { headers: { "Cache-Control": "private, no-store" } });
    res.cookies.delete(SESSION_HINT_COOKIE);
    return res;
  }
  const { portalUrl } = portalAddresses();
  const user = session.user;
  const isClient = session.portalRoles.includes("customer");
  const badge = user.role !== "admin" && isClient ? "customer" : user.role;
  const res = NextResponse.json({
    user: badge ? { displayName: user.displayName, username: user.username, role: user.role, badge, isClient } : null,
    portal: portalEntryFor(session.portalActiveRole, portalUrl),
  }, { headers: { "Cache-Control": "private, no-store" } });
  if (badge) res.cookies.set(SESSION_HINT_COOKIE, "1", { path: "/", sameSite: "lax", httpOnly: false });
  else res.cookies.delete(SESSION_HINT_COOKIE);
  return res;
}
