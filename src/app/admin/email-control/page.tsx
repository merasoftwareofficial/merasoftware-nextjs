import { redirect } from "next/navigation";

// Email Control now lives in Communication → Message Review & History.
export default async function EmailControlPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab } = await searchParams;
  redirect(`/admin/communication?panel=email-review${tab === "portal" ? "&app=portal" : ""}`);
}
