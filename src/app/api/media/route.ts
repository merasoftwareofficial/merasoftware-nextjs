import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { requireRole } from "@/lib/auth";
import { findMediaUsage } from "@/lib/media-usage";
import { mediaRepo } from "@/lib/repo";

/** Read-only list for the image chooser; moderators may pick, only editors upload or inspect usage. */
export async function GET(request: Request) {
  try {
    if (new URL(request.url).searchParams.get("usage") === "1") {
      await requireRole("editor");
      const assets = await mediaRepo.list();
      const usage = await findMediaUsage(assets);
      return NextResponse.json(assets.map(asset => ({ asset, uses: usage.get(asset._id) ?? [] })), { headers: { "Cache-Control": "no-store" } });
    }
    await requireRole("moderator");
    return NextResponse.json(await mediaRepo.list());
  } catch (error) {
    return errorResponse(error);
  }
}
