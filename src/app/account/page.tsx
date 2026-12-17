import { Suspense } from "react";
import { AccountShell } from "@/components/account-shell";
import styles from "@/components/account-navigation.module.css";
import { InlineLoader } from "@/components/loading/navigation";
import { PageHero } from "@/components/page-hero";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { portalAddresses } from "@/lib/portal";

export const revalidate = false;
export const metadata = { title: "My Account", robots: { index: false, follow: false } };

function AccountFallback() {
  return (
    <main className={styles.page}>
      <PageHero
        eyebrow="YOUR ACCOUNT"
        title="My Account."
        text="Your profile, posts, offers and preferences in one place."
      />
      <section className="content-section section-soft">
        <div className="container">
          <p className="admin-empty" role="status">
            <InlineLoader />
            Loading your account…
          </p>
        </div>
      </section>
    </main>
  );
}

export default async function Account() {
  const { apiUrl } = portalAddresses();

  return (
    <>
      <SiteHeader />
      <Suspense fallback={<AccountFallback />}>
        <AccountShell portalApiUrl={apiUrl} />
      </Suspense>
      <SiteFooter />
    </>
  );
}
