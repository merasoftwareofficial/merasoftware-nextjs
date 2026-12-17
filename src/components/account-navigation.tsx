import Link from "@/components/link";
import { accountHref, accountNavItems } from "@/app/account/account-sections";
import { getSession } from "@/lib/auth";
import styles from "./account-navigation.module.css";

const isClient = async () => Boolean((await getSession())?.portalRoles.includes("customer"));

export async function AccountNavigation({ active, hideOnMobile = false }: { username?: string; active: string; hideOnMobile?: boolean }) {
  const items = accountNavItems(await isClient());
  return (
    <>
      <nav className={styles.navigation} aria-label="My Account">
        {items.map(item => {
          const href = accountHref(item.id);
          const current = active === href || (item.id === "notifications" && active === "/subscribe/manage");
          return (
            <Link key={item.id} href={href} aria-current={current ? "page" : undefined}>
              {item.label}
            </Link>
          );
        })}
      </nav>
      {!hideOnMobile ? (
        <div className={`back-step-bar ${styles.mobileBackBar}`}>
          <Link className="back-step-link" href="/account">
            <span aria-hidden="true">←</span> Back to Account
          </Link>
        </div>
      ) : null}
    </>
  );
}
