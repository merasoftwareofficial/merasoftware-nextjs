import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { PageHero } from "@/components/page-hero";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";
import { MyOffers } from "@/components/offer-reservations";
import { AccountNavigation } from "@/components/account-navigation";
import accountStyles from "@/components/account-navigation.module.css";
export const dynamic = "force-dynamic";
export const metadata = { title: "My offers", robots: { index: false, follow: false } };
export default async function Page() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/account/offers");
  return (
    <>
      <SiteHeader />
      <main className={accountStyles.page}>
        <PageHero eyebrow="YOUR ACCOUNT" title="My offers." text="Your reserved offers and their payment deadlines. Expired offers stay in your history." />
        <section className="content-section section-soft"><div className="container">
          <AccountNavigation username={user.username} active="/account/offers" />
          <MyOffers key={user._id} serverNow={new Date().toISOString()} />
        </div></section>
      </main>
      <SiteFooter />
    </>
  );
}
