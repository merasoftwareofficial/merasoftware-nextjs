"use client";

import { useNavigate, useTask } from "@/components/loading/navigation";
import { signOutHeaderSession } from "@/lib/header-session";

export function AccountSignOutButton({ portalApiUrl, className = "button button-outline" }: { portalApiUrl: string; className?: string }) {
  const router = useNavigate();
  const { busy, track } = useTask();

  const signOut = () =>
    track(async () => {
      await signOutHeaderSession(portalApiUrl);
      router.push("/");
      router.refresh();
    });

  return (
    <button
      type="button"
      className={className}
      onClick={signOut}
      disabled={busy}
    >
      {busy ? "Signing out…" : "Sign out"}
    </button>
  );
}
