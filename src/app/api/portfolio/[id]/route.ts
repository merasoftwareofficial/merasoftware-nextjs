import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { errorResponse } from "@/lib/api";
import { requireSameOrigin } from "@/lib/portfolio/integration-auth";
import { editorialSchema, webUrl } from "@/lib/portfolio/rules";
import { portfolioRepo } from "@/lib/portfolio/repo";
import { savePortalProjectLink } from "@/lib/portfolio/portal-link";
import { sameUrl } from "@/lib/portfolio/types";
import { mediaRepo } from "@/lib/repo";
import { invalidatePublicPages } from "@/lib/public-cache";
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireRole("editor");
    const entry = await portfolioRepo.find((await context.params).id);
    return NextResponse.json(entry ? { entry } : { error: "Project not found." }, { status: entry ? 200 : 404, headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return errorResponse(error); }
}
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireRole("editor"); requireSameOrigin(request);
    const { id } = await context.params;
    const data = editorialSchema.parse(await request.json());
    const before = await portfolioRepo.find(id);
    if (!before) return NextResponse.json({ error: "Project not found." }, { status: 404 });
    const duplicate = await portfolioRepo.findBySlug(data.slug);
    if (duplicate && duplicate._id !== id) return NextResponse.json({ error: "That URL slug is already used." }, { status: 409 });
    for (const image of [...(data.cover ? [data.cover] : []), ...data.gallery]) {
      const asset = await mediaRepo.findById(image.assetId);
      if (!asset || asset.kind === "video" || asset.url !== image.url) throw new Error("Choose an image from the Media Library.");
    }
    if (data.status === "published" && (!data.summary || !data.cover || !data.category)) throw new Error("Add a summary, category and cover image before publishing.");
    // A project's live URL is the portal's: save it there first (after every website check
    // passed), so the client portal, screenshots and this page all use one value.
    let portalUpdated = false;
    if (before.source.type === "project" && !sameUrl(data.liveUrl, before.source.url)) {
      if (!before.source.available) throw new Error("The portal project is unavailable, so its website URL cannot be changed.");
      data.liveUrl = await savePortalProjectLink(id, data.liveUrl.trim(), before.source.captureAllowed);
      await portfolioRepo.applyPortalUrl(id, data.liveUrl);
      portalUpdated = true;
    }
    const entry = await portfolioRepo.update(id, data);
    if (!entry) return NextResponse.json({ error: "Source is unavailable or this service belongs to another project." }, { status: 409 });
    invalidatePublicPages(`/work/${entry.slug}`, before.slug !== entry.slug ? `/work/${before.slug}` : "");
    return NextResponse.json({ entry, portalUpdated });
  } catch (error) { return errorResponse(error); }
}
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    await requireRole("editor"); requireSameOrigin(request);
    const { id } = await context.params;
    const url = webUrl.refine(Boolean, "Enter a website URL first.").parse((await request.json()).url);
    const entry = await portfolioRepo.queueCapture(id, url);
    const base = process.env.PORTAL_API_URL?.replace(/\/$/, "");
    const secret = process.env.PORTFOLIO_INTEGRATION_SECRET || "";
    if (base && secret.length >= 32) {
      await fetch(`${base}/api/portfolio-integration/sync?capture=1`, {
        method: "POST", cache: "no-store", redirect: "error",
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined);
    }
    return NextResponse.json({ entry });
  } catch (error) { return errorResponse(error); }
}
