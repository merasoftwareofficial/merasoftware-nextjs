"use client";

import { useEffect } from "react";
import { accountHref, type AccountSectionId } from "@/app/account/account-sections";
import { InlineLoader, useNavigate } from "@/components/loading/navigation";

export function AccountRouteRedirect({ section }: { section: AccountSectionId }) {
  const router = useNavigate();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const extra: Record<string, string | undefined> = {};
    const fresh = params.get("new");
    if (section === "purchases" && fresh && /^[a-f\d]{24}$/i.test(fresh)) {
      extra.new = fresh;
    }
    router.replace(accountHref(section, extra));
  }, [router, section]);

  return (
    <main>
      <section className="content-section section-soft">
        <div className="container">
          <p className="admin-empty" role="status">
            <InlineLoader />
            Opening your account…
          </p>
        </div>
      </section>
    </main>
  );
}
