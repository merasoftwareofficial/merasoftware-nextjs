import { NextResponse } from "next/server";
import { z } from "zod";
import { websiteAssertionHeaders } from "@/lib/email-control-server";
import { PortalApiError, portalApiRequest } from "@/lib/portal-api";

const postSchema = z.object({ token: z.string().trim().min(10).max(2000) }).strict();

export async function GET(request: Request) {
  try {
    const token = new URL(request.url).searchParams.get("token")?.trim() || "";
    if (!token) return NextResponse.json({ error: "Missing subscribe token." }, { status: 400 });
    const path = `/offer-subscribe-link?token=${encodeURIComponent(token)}`;
    const headers = await websiteAssertionHeaders(path, "GET", undefined, { access: "intake" });
    const data = await portalApiRequest<{ name: string; phone: string; email: string; alreadySubscribed: boolean }>(
      "Offer subscribe link",
      `/api/broadcast${path}`,
      "GET",
      headers
    );
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PortalApiError) return NextResponse.json(error.toJSON(), { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Invalid subscribe link." }, { status: 400 });
  }
}

export async function POST(request: Request) {
  try {
    const parsed = postSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid subscribe link." }, { status: 400 });
    const body = { token: parsed.data.token };
    const headers = await websiteAssertionHeaders("/offer-subscribe-link", "POST", body, { access: "intake" });
    const data = await portalApiRequest<{ subscribed: boolean; name: string; phone: string }>(
      "Offer subscribe link",
      "/api/broadcast/offer-subscribe-link",
      "POST",
      headers,
      body
    );
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PortalApiError) return NextResponse.json(error.toJSON(), { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not subscribe." }, { status: 400 });
  }
}
