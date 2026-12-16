import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { salesHref } from "../packages/sales-sections";

export const metadata = { title: "Add-ons — Admin" };

export default async function AdminAddOns() {
  await requireStaffPage("/admin/add-ons", "admin");
  redirect(salesHref("add-ons"));
}
