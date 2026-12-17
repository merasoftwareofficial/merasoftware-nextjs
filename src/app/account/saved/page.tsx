import { AccountRouteRedirect } from "@/components/account-route-redirect";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";

export const revalidate = false;
export const metadata = { title: "Saved Posts", robots: { index: false, follow: false } };

export default function Saved() {
  return (
    <>
      <SiteHeader />
      <AccountRouteRedirect section="saved" />
      <SiteFooter />
    </>
  );
}
