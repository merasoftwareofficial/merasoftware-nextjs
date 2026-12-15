import { cookies } from "next/headers";
import { NextResponse } from "next/server";

const PORTAL_COOKIE = "token";
const HEADERS = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  // Fast path for guests/bots: return before loading auth/mongoose modules when no session cookie exists.
  const token = (await cookies()).get(PORTAL_COOKIE)?.value;
  if (!token) return NextResponse.json({ mine: {} }, { headers: HEADERS });

  const rawIds = new URL(request.url).searchParams.get("ids") ?? "";
  const ids = [...new Set(rawIds.split(",").map(id => id.trim()).filter(Boolean))].slice(0, 50);
  if (ids.length === 0) return NextResponse.json({ mine: {} }, { headers: HEADERS });

  const [{ getSessionUser }, { portfolioRepo }, { errorResponse }] = await Promise.all([
    import("@/lib/auth"),
    import("@/lib/portfolio/repo"),
    import("@/lib/api"),
  ]);
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ mine: {} }, { headers: HEADERS });
    const mine = await portfolioRepo.userReactions(ids, user._id);
    return NextResponse.json({ mine }, { headers: HEADERS });
  } catch (error) {
    return errorResponse(error);
  }
}
