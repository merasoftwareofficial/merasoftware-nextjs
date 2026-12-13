import { AdminHeader } from "@/components/admin-layout";
import { atLeast, requireStaffPage } from "@/lib/auth";
import { findMediaUsage } from "@/lib/media-usage";
import { MediaUploader } from "./media-uploader";
import { mediaRepo } from "@/lib/repo";

export default async function Media({ searchParams }: { searchParams: Promise<{ asset?: string }> }) {
  const user = await requireStaffPage("/admin/media", "editor");
  // "Fix →" on /admin/seo opens one image's alt text editor.
  const [{ asset: focusId }, assets] = await Promise.all([searchParams, mediaRepo.list()]);
  const usage = await findMediaUsage(assets);
  const items = assets.map(asset => ({ asset, uses: usage.get(asset._id) ?? [] }));

  return (
    <main className="admin-main">
      <AdminHeader
        eyebrow="CLOUDINARY MEDIA"
        title="Media library"
        description="Upload images, animated GIFs and MP4 videos to Cloudinary. A file in use shows where it is used and cannot be deleted until it is removed from there."
      />
      <MediaUploader items={items} canDelete={atLeast(user.role, "admin")} focusId={focusId} />
    </main>
  );
}
