import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/api";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { requireSalesAdmin, salesBackend } from "@/lib/sales-catalogue-server";

const packageIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
const syncSchema = z.object({
  packageId: packageIdSchema,
  orderIds: z.array(z.string().min(1)).max(500),
  fields: z.array(z.enum(["preDueReminderDays", "graceReminderDays"])).min(1).optional(),
}).strict();

export async function GET(request: Request) {
  try {
    await requireSalesAdmin();
    const { searchParams } = new URL(request.url);
    const parsed = packageIdSchema.safeParse((searchParams.get("packageId") || "").trim());
    if (!parsed.success) return NextResponse.json({ error: "Choose a valid package." }, { status: 400 });
    const data = await salesBackend(true, undefined, `sales-packages/sync-orders?packageId=${encodeURIComponent(parsed.data)}`);
    return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function PATCH(request: Request) {
  try {
    requireSameOrigin(request);
    await requireSalesAdmin();
    const input = syncSchema.safeParse(await request.json());
    if (!input.success) return NextResponse.json({ error: "Select valid active orders to sync." }, { status: 400 });
    const data = await salesBackend(true, input.data, "sales-packages/sync-orders");
    return NextResponse.json(data);
  } catch (error) {
    return errorResponse(error);
  }
}
