import type { Metadata } from "next";
import Script from "next/script";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import { NavigationProgress } from "@/components/loading/navigation";
import { WebsiteVisitTracker } from "@/components/website-visit-tracker";
import { BRAND_ICONS } from "@/lib/brand";
import { SITE_DESCRIPTION, SITE_NAME, SITE_TITLE, SITE_URL } from "@/lib/structured-data";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const instrumentSerif = Instrument_Serif({
  variable: "--font-serif",
  weight: "400",
  style: ["normal", "italic"],
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: { default: SITE_TITLE, template: `%s | ${SITE_NAME}` },
  description: SITE_DESCRIPTION,
  // Pages without a share image of their own get the generated one (app/og/route.tsx).
  openGraph: { title: SITE_TITLE, description: SITE_DESCRIPTION, type: "website", siteName: SITE_NAME, images: [{ url: "/og", width: 1200, height: 630, alt: SITE_TITLE }] },
  twitter: { card: "summary_large_image" },
  // Home-screen icon and standalone mode on iPhone, where push works only once the site is added to the home screen.
  icons: { apple: BRAND_ICONS.appleTouch },
  appleWebApp: { capable: true, title: SITE_NAME, statusBarStyle: "default" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  const visitBackendUrl = (process.env.NEXT_PUBLIC_PORTAL_API_URL || process.env.PORTAL_API_URL || "").replace(/\/$/, "");
  return (
    <html
      lang="en-IN"
      className={`${geistSans.variable} ${geistMono.variable} ${instrumentSerif.variable} h-full antialiased`}
      // globals.css scrolls smoothly (html{scroll-behavior:smooth}). This tells Next.js so it turns smooth
      // scrolling off while changing pages; without it a page opened from the top of another ended at its footer.
      data-scroll-behavior="smooth"
    >
      <head>
        <Script
          src="https://www.googletagmanager.com/gtag/js?id=G-VDLVCHHP71"
          strategy="afterInteractive"
        />
        <Script id="google-analytics" strategy="afterInteractive">
          {`
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', 'G-VDLVCHHP71');
          `}
        </Script>
      </head>
      <body className="min-h-full flex flex-col">
        {/* One page loader for every page and panel tab; see src/components/loading. */}
        <NavigationProgress />
        <WebsiteVisitTracker backendUrl={visitBackendUrl} />
        {children}
      </body>
    </html>
  );
}
