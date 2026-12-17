import { redirect } from "next/navigation";
import Link from "@/components/link";
import { AccountNavigation } from "@/components/account-navigation";
import accountStyles from "@/components/account-navigation.module.css";
import { PageHero } from "@/components/page-hero";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { getSessionUser } from "@/lib/auth";
import { formatIndiaDate } from "@/lib/date-time";

export const dynamic = "force-dynamic";
export const metadata = { title: "My profile", robots: { index: false, follow: false } };

export default async function AccountProfilePage() {
  const user = await getSessionUser();
  if (!user) redirect("/login?next=/account/profile");

  const memberSince = user.createdAt
    ? formatIndiaDate(user.createdAt, { day: "numeric", month: "short", year: "numeric" })
    : null;

  return (
    <>
      <SiteHeader />
      <main className={accountStyles.page}>
        <PageHero
          eyebrow="YOUR ACCOUNT"
          title="My profile."
          text="Your account details and public community profile."
        />
        <section className="content-section section-soft"><div className="container">
          <AccountNavigation username={user.username} active="/account/profile" />
          <div className={accountStyles.grid}>
            <div className={accountStyles.card}>
              <h2>{user.displayName}</h2>
              <p>@{user.username}</p>
            </div>
            {user.email ? (
              <div className={accountStyles.card}>
                <h2>Email</h2>
                <p>{user.email}</p>
              </div>
            ) : null}
            <div className={accountStyles.card}>
              <h2>Role</h2>
              <p style={{ textTransform: "capitalize" }}>{user.role}</p>
            </div>
            {memberSince ? (
              <div className={accountStyles.card}>
                <h2>Member since</h2>
                <p>{memberSince}</p>
              </div>
            ) : null}
            {user.bio ? (
              <div className={accountStyles.card}>
                <h2>Bio</h2>
                <p>{user.bio}</p>
              </div>
            ) : null}
            <Link className={accountStyles.card} href={`/members/${user.username}`}>
              <h2>Public profile <span aria-hidden="true">↗</span></h2>
              <p>See how your profile and published posts appear to visitors.</p>
            </Link>
          </div>
        </div></section>
      </main>
      <SiteFooter />
    </>
  );
}
