import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { requirePortfolioIntegration } from "@/lib/portfolio/integration-auth";
import { invalidatePublicPages } from "@/lib/public-cache";
import { invalidateSalesCatalogueCache } from "@/lib/sales-catalogue-server";

export async function POST(request: Request) {
  try {
    requirePortfolioIntegration(request);
    invalidateSalesCatalogueCache();
    invalidatePublicPages();
    return NextResponse.json({ refreshed: true, at: new Date().toISOString() }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
