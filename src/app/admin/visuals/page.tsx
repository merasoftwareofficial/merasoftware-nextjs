import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { contentHref } from "../content/content-sections";

export default async function VisualsPage({ searchParams }: { searchParams: Promise<{ slot?: string }> }) {
  await requireStaffPage("/admin/visuals", "editor");
  const { slot } = await searchParams;
  redirect(contentHref("visuals", { slot }));
}
