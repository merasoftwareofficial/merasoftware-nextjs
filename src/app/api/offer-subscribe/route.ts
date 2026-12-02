import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/api";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { salesBackend } from "@/lib/sales-catalogue-server";

export const dynamic = "force-dynamic";

const offerSubscribeSchema = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(100),
  email: z.string().trim().email("Please enter a valid email address.").max(160),
  countryCode: z.string().trim().min(1).max(10).default("+91"),
  phone: z.string().trim().min(5, "Please enter a valid mobile number.").max(20),
  website: z.string().optional().default(""),
});

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const parsed = offerSubscribeSchema.safeParse(await request.json().catch(() => null));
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
