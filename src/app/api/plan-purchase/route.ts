import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { PORTAL_COOKIE } from "@/lib/portal";
import { portalApiRequest, PortalApiError } from "@/lib/portal-api";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { errorResponse } from "@/lib/api";
export const dynamic = "force-dynamic";

// Buying a service plan on /plans/[plan]: a pass-through to the portal backend's SSOT
// (controller/order/customerCreateServicePlanOrder.js → helpers/servicePlanPurchase.js).
// GET reads wallet balance and UPI payee; POST prices, creates the plan order + invoice + payment.
async function handle(request: Request, method: "GET" | "POST") {
  try {
    if (method === "POST") requireSameOrigin(request);
    await requireUser();
    const token = (await cookies()).get(PORTAL_COOKIE)?.value;
    const cookieHeader = { Cookie: `${PORTAL_COOKIE}=${token}` };
    if (method === "GET") {
      const data = await portalApiRequest("Plan payment info", "/api/package-starts/payment-info", "GET", cookieHeader);
      return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
    }
    const input = await request.json().catch(() => null);
    if (!input || typeof input !== "object") {
      return NextResponse.json({ error: "Choose the plan options again." }, { status: 400 });
    }
    const body = {
      planId: input.planId,
      purchase: input.purchase,
      tenureMonths: input.tenureMonths,
      files: input.files,
      updates: input.updates,
      releaseMode: input.releaseMode,
      quoteKey: input.quoteKey,
      purchaseKey: input.purchaseKey,
      countryCode: input.countryCode,
      phone: input.phone,
      paymentDetails: {
        transactionId: `SVC${Date.now()}${Math.floor(Math.random() * 10000)}`,
        ...(input.upiTransactionId ? { upiTransactionId: input.upiTransactionId } : {}),
      },
    };
    const data = await portalApiRequest<{
      orderId: string;
      invoiceId?: string | null;
      finalPrice: number;
      walletPaid?: number;
      upiPending?: number;
      paymentPending?: boolean;
      repeated?: boolean;
    }>("Plan purchase", "/api/customer/service-plan-order", "POST", cookieHeader, body);
    const upiPending = Number(data.upiPending || 0);
    return NextResponse.json({
      orderId: String(data.orderId),
      approved: !(upiPending > 0) && !data.paymentPending,
      walletPaid: Number(data.walletPaid || 0),
      upiPending,
      reused: Boolean(data.repeated),
      plan: true,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PortalApiError) return NextResponse.json(error.toJSON(), { status: error.status });
    return errorResponse(error);
  }
}

export const GET = (request: Request) => handle(request, "GET");
export const POST = (request: Request) => handle(request, "POST");
