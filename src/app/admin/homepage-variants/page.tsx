import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { contentHref } from "../content/content-sections";

export const metadata: Metadata = { title: "Homepage variants", robots: { index: false, follow: false } };

export default async function HomepageVariants() {
  await requireStaffPage("/admin/homepage-variants", "editor");
  redirect(contentHref("variants"));
}
