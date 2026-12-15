/**
 * POST /api/admin/revalidate   on-demand manual purge of all public website caches
 *
 * Useful after editing prices/packages directly in the portal or when a
 * future-scheduled offer goes live.
 */

import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { requireRole } from "@/lib/auth";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { invalidatePublicPages } from "@/lib/public-cache";
import { invalidateBackendOffersCache, invalidateSalesCatalogueCache } from "@/lib/sales-catalogue-server";

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    await requireRole("editor");
    invalidateSalesCatalogueCache();
    invalidatePublicPages();
    void invalidateBackendOffersCache();
    return NextResponse.json({ refreshed: true, at: new Date().toISOString() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
