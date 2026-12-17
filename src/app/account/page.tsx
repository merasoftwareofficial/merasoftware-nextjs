import { Suspense } from "react";
import Link from "@/components/link";
import { accountHref, accountNavItems, accountOverviewCards } from "@/app/account/account-sections";
import { AccountShell } from "@/components/account-shell";
import styles from "@/components/account-navigation.module.css";
import { PageHero } from "@/components/page-hero";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { portalAddresses } from "@/lib/portal";

export const revalidate = false;
export const metadata = { title: "My Account", robots: { index: false, follow: false } };

function AccountFallback() {
  const navItems = accountNavItems(false);
  const cards = accountOverviewCards(false);
  return (
    <main className={styles.page}>
      <PageHero
        eyebrow="YOUR ACCOUNT"
        title="My Account."
        text="Your profile, posts, offers and preferences in one place."
      />
      <section className="content-section section-soft">
        <div className="container">
          <nav className={styles.navigation} aria-label="My Account">
            {navItems.map(item => (
              <Link
                key={item.id}
                href={accountHref(item.id)}
                aria-current={item.id === "overview" ? "page" : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className={styles.grid}>
            {cards.map(item => (
              <Link className={styles.card} key={item.id} href={accountHref(item.id)}>
                <h2>
                  <span>{item.label}</span>
                  <span className={styles.cardArrow} aria-hidden="true">→</span>
                </h2>
                <p>{item.description}</p>
              </Link>
            ))}
          </div>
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
