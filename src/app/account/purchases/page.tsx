import { AccountRouteRedirect } from "@/components/account-route-redirect";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

export const revalidate = false;
export const metadata = { title: "My purchases", robots: { index: false, follow: false } };

export default function Page() {
  return (
    <>
      <SiteHeader />
      <AccountRouteRedirect section="purchases" />
      <SiteFooter />
    </>
  );
}
