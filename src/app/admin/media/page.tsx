import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { contentHref } from "../content/content-sections";

export default async function Media({ searchParams }: { searchParams: Promise<{ asset?: string }> }) {
  await requireStaffPage("/admin/media", "editor");
  const { asset } = await searchParams;
  redirect(contentHref("media", { asset }));
}
