import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { purchasesFrom, type PortalOrder } from "@/lib/my-purchases";
import { PORTAL_COOKIE, portalAddresses } from "@/lib/portal";
import { PortalApiError, portalApiRequest } from "@/lib/portal-api";
import type { OfferReservation } from "@/lib/offer-reservations";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "private, no-store" } };

export async function GET(request: Request) {
  try {
    const token = (await cookies()).get(PORTAL_COOKIE)?.value;
    if (!token) return NextResponse.json({ error: "Sign in to continue." }, { status: 401, ...NO_STORE });

    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Sign in to continue." }, { status: 401, ...NO_STORE });

    const user = session.user;
    const isClient = session.portalRoles.includes("customer");
    const includeLive = new URL(request.url).searchParams.get("include") === "live";

    const base = {
      user: {
        _id: user._id,
        username: user.username,
        displayName: user.displayName,
        email: user.email,
        role: user.role,
        bio: user.bio,
        createdAt: user.createdAt,
      },
      isClient,
    };

    if (!includeLive) {
      return NextResponse.json(base, NO_STORE);
    }

    const portalUrl = portalAddresses().portalUrl;
    const cookieHeader = { Cookie: `${PORTAL_COOKIE}=${token}` };

    const [ordersResult, offersResult] = await Promise.allSettled([
      isClient
        ? portalApiRequest<PortalOrder[]>("My purchases", "/api/get-order", "GET", cookieHeader)
        : Promise.resolve<PortalOrder[]>([]),
      portalApiRequest<{ reservations?: OfferReservation[]; serverNow?: string }>(
        "Offer reservations",
        "/api/offer-reservations",
        "GET",
        cookieHeader,
      ),
    ]);

    let purchases: ReturnType<typeof purchasesFrom> | undefined;
    let purchasesError: string | undefined;
    if (isClient) {
      if (ordersResult.status === "fulfilled") {
        purchases = purchasesFrom(Array.isArray(ordersResult.value) ? ordersResult.value : [], portalUrl);
      } else {
        const err = ordersResult.reason;
        purchasesError = err instanceof PortalApiError ? err.message : "Could not load your purchases";
      }
    }

    let reservations: OfferReservation[] | undefined;
    let serverNow: string | undefined;
    let offersError: string | undefined;
    if (offersResult.status === "fulfilled") {
      reservations = Array.isArray(offersResult.value?.reservations) ? offersResult.value.reservations : [];
      serverNow = offersResult.value?.serverNow || new Date().toISOString();
    } else {
      const err = offersResult.reason;
      offersError = err instanceof PortalApiError ? err.message : "Could not load offers";
    }

    return NextResponse.json(
      {
        ...base,
        ...(purchases !== undefined ? { purchases } : {}),
        ...(purchasesError ? { purchasesError } : {}),
        ...(reservations !== undefined ? { reservations, serverNow } : {}),
        ...(offersError ? { offersError } : {}),
      },
      NO_STORE,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
