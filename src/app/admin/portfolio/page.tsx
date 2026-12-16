import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { contentHref } from "../content/content-sections";

export default async function Portfolio() {
  await requireStaffPage("/admin/portfolio", "editor");
  redirect(contentHref("portfolio"));
}
