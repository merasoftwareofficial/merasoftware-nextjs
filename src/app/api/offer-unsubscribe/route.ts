import { NextResponse } from "next/server";
import { z } from "zod";
import { websiteAssertionHeaders } from "@/lib/email-control-server";
import { PortalApiError, portalApiRequest } from "@/lib/portal-api";

const schema = z.object({ token: z.string().trim().min(10).max(2000) }).strict();

export async function POST(request: Request) {
  try {
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Invalid unsubscribe link." }, { status: 400 });
    const body = { token: parsed.data.token };
    const headers = await websiteAssertionHeaders("/offer-unsubscribe", "POST", body, { access: "intake" });
    const data = await portalApiRequest<{ unsubscribedCount: number; alreadyUnsubscribed: number; found: boolean }>(
      "Offer unsubscribe",
      "/api/broadcast/offer-unsubscribe",
      "POST",
      headers,
      body
    );
    return NextResponse.json(data);
  } catch (error) {
    if (error instanceof PortalApiError) return NextResponse.json(error.toJSON(), { status: error.status });
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not unsubscribe." }, { status: 400 });
  }
}
