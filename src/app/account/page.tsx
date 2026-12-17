import { redirect } from "next/navigation";
import Link from "@/components/link";
import { AccountNavigation, AccountOverview } from "@/components/account-navigation";
import { AccountSignOutButton } from "@/components/account-signout-button";
import styles from "@/components/account-navigation.module.css";
import { PageHero } from "@/components/page-hero";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { getSessionUser } from "@/lib/auth";
import { portalAddresses } from "@/lib/portal";

export const dynamic = "force-dynamic";
export const metadata = { title: "My Account", robots: { index: false, follow: false } };

export default async function Account() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/account");
  const { apiUrl } = portalAddresses();
  const staff = user.role !== "member";

  return (
    <>
      <SiteHeader />
      <main className={styles.page}>
        <PageHero eyebrow="YOUR ACCOUNT" title="My Account." text="Your profile, posts, offers and preferences in one place." />
        <section className="content-section section-soft"><div className="container">
          <AccountNavigation username={user.username} active="/account" hideOnMobile />
          {staff ? (
            <div className={`${styles.actions} ${styles.mobileOnly}`}>
              <Link className={styles.outlineButton} href="/admin">
                Control Panel <span aria-hidden="true">→</span>
              </Link>
            </div>
          ) : null}
          <AccountOverview username={user.username} />
          <div className={styles.mobileSignOutWrap}>
            <AccountSignOutButton portalApiUrl={apiUrl} className={styles.signOutButton} />
          </div>
        </div></section>
      </main>
      <SiteFooter />
    </>
  );
}
