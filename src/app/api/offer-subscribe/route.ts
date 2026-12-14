import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { portalApiRequest } from "@/lib/portal-api";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { salesBackend } from "@/lib/sales-catalogue-server";

export const dynamic = "force-dynamic";

const accountSubscribeSchema = z.object({ mode: z.literal("account") }).strict();

const offerSubscribeSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Please enter your name (at least 2 characters).")
    .max(100, "Name is too long.")
    .refine(v => /\p{L}.*\p{L}/u.test(v) && !/\d/.test(v), "Please enter a valid name."),
  email: z.union([z.literal(""), z.string().trim().email("Please enter a valid email address.").max(160)]).optional().default(""),
  countryCode: z.string().trim().min(1).max(10).default("+91"),
  phone: z.string().trim().min(5, "Please enter a valid WhatsApp number.").max(20),
  website: z.string().optional().default(""),
});

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const raw = await request.json().catch(() => null);
    if (accountSubscribeSchema.safeParse(raw).success) {
      const session = await getSession();
      const token = (await cookies()).get("token")?.value;
      if (!session || !token) {
        return NextResponse.json({ error: "Sign in to continue.", needsAuth: true }, { status: 401 });
      }
      const data = await portalApiRequest<{ subscribed: boolean; needsPhone?: boolean; phone?: string }>(
        "Offer subscribe",
        "/api/broadcast/offer-subscribe-me",
        "POST",
        { Cookie: `token=${token}` },
        {}
      );
      return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
    }

    const parsed = offerSubscribeSchema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0]?.message || "Please check your details and try again.";
      return NextResponse.json({ error: first }, { status: 400 });
    }
    const { website, ...payload } = parsed.data;
    if (website) return NextResponse.json({ subscribed: true });

    await salesBackend(false, payload, "offer-subscribe");
    return NextResponse.json({ subscribed: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
