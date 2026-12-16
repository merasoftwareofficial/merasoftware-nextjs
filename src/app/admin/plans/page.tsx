import { redirect } from "next/navigation";
import { requireStaffPage } from "@/lib/auth";
import { salesHref } from "../packages/sales-sections";

export const metadata = { title: "Plans — Admin" };

export default async function AdminPlans({ searchParams }: { searchParams: Promise<{ plan?: string; offer?: string }> }) {
  await requireStaffPage("/admin/plans", "admin");
  const query = await searchParams;
  redirect(salesHref("plans", { plan: query.plan, offer: query.offer }));
}
