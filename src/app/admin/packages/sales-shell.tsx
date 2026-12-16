"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/link";
import { AdminHeader } from "@/components/admin-header";
import { getAdminCache, isAdminCacheValid, setAdminCache } from "@/lib/admin-cache";
import { OFFER_SECTIONS, offerSection } from "@/lib/admin-offers";
import type { Offer, OfferListing } from "@/lib/offers";
import { packagePagePath, type PackagePage } from "@/lib/package-pages";
import type { SalesCatalogue } from "@/lib/sales-packages";
import type { PlanCatalogue } from "@/lib/service-plans";
import { AddOnsManager } from "../add-ons/add-ons-manager";
import { OffersManager } from "../offers/offers-manager";
import offersStyles from "../offers/offers-manager.module.css";
import { PlansManager } from "../plans/plans-manager";
import { PackagesManager } from "./packages-manager";
import { salesHref, salesSectionOf } from "./sales-sections";

export const SALES_CATALOGUE_CACHE_KEY = "sales:catalogue";
export const SALES_PLANS_CACHE_KEY = "sales:plans";

export function SalesShell({
  initialCatalogue,
  initialPages,
  initialOffers,
  initialTerms,
  initialListing,
  initialPlanCatalogue,
  portalUrl,
}: {
  initialCatalogue: SalesCatalogue;
  initialPages: PackagePage[];
  initialOffers: Offer[];
  initialTerms: string[];
  initialListing: OfferListing;
  initialPlanCatalogue: PlanCatalogue | null;
  portalUrl: string;
}) {
  const searchParams = useSearchParams();
  const section = salesSectionOf(searchParams?.get("section"));
  const packageId = searchParams?.get("package") ?? undefined;
  const planId = searchParams?.get("plan") ?? undefined;
  const offerSlug = searchParams?.get("offer") ?? undefined;
  const offerSec = offerSection(searchParams?.get("offerSection") ?? undefined);

  if (!getAdminCache<SalesCatalogue>(SALES_CATALOGUE_CACHE_KEY)) {
    setAdminCache(SALES_CATALOGUE_CACHE_KEY, initialCatalogue, { domain: "sales" });
  }
  if (initialPlanCatalogue && !getAdminCache<PlanCatalogue>(SALES_PLANS_CACHE_KEY)) {
    setAdminCache(SALES_PLANS_CACHE_KEY, initialPlanCatalogue, { domain: "sales" });
  }

  const [catalogue, setCatalogue] = useState<SalesCatalogue>(
    () => getAdminCache<SalesCatalogue>(SALES_CATALOGUE_CACHE_KEY)?.data ?? initialCatalogue,
  );
  const [planCatalogue, setPlanCatalogue] = useState<PlanCatalogue | null>(
    () => getAdminCache<PlanCatalogue>(SALES_PLANS_CACHE_KEY)?.data ?? initialPlanCatalogue,
  );
  const [plansLoading, setPlansLoading] = useState(false);
  const [plansError, setPlansError] = useState("");
  const [catalogueLoading, setCatalogueLoading] = useState(false);
  const [catalogueError, setCatalogueError] = useState("");

  const activeCatalogue = (isAdminCacheValid(SALES_CATALOGUE_CACHE_KEY)
    ? getAdminCache<SalesCatalogue>(SALES_CATALOGUE_CACHE_KEY)?.data
    : null) ?? catalogue;
  const activePlanCatalogue = (isAdminCacheValid(SALES_PLANS_CACHE_KEY)
    ? getAdminCache<PlanCatalogue>(SALES_PLANS_CACHE_KEY)?.data
    : null) ?? planCatalogue;

  useEffect(() => {
    if (section !== "plans" || isAdminCacheValid(SALES_PLANS_CACHE_KEY)) return;
    let cancelled = false;
    setPlansLoading(true);
    setPlansError("");
    fetch("/api/plans", { cache: "no-store" })
      .then(async response => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || "Could not load plans.");
        }
        return response.json() as Promise<PlanCatalogue>;
      })
      .then(data => {
        if (cancelled) return;
        setAdminCache(SALES_PLANS_CACHE_KEY, data, { domain: "sales" });
        setPlanCatalogue(data);
      })
      .catch(error => {
        if (cancelled) return;
        setPlansError(error instanceof Error ? error.message : "Could not load plans.");
      })
      .finally(() => {
        if (!cancelled) setPlansLoading(false);
      });
    return () => { cancelled = true; };
  }, [section]);

  useEffect(() => {
    if (section === "plans" || isAdminCacheValid(SALES_CATALOGUE_CACHE_KEY)) return;
    let cancelled = false;
    setCatalogueLoading(true);
    setCatalogueError("");
    fetch("/api/packages", { cache: "no-store" })
      .then(async response => {
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.error || "Could not refresh packages.");
        }
        return response.json() as Promise<SalesCatalogue>;
      })
      .then(data => {
        if (cancelled) return;
        setAdminCache(SALES_CATALOGUE_CACHE_KEY, data, { domain: "sales" });
        setCatalogue(data);
      })
      .catch(error => {
        if (cancelled) return;
        setCatalogueError(error instanceof Error ? error.message : "Could not refresh packages.");
      })
      .finally(() => {
        if (!cancelled) setCatalogueLoading(false);
      });
    return () => { cancelled = true; };
  }, [section]);

  const softNavigate = (href: string) => {
    window.history.pushState(null, "", href);
  };

  if (section === "plans") {
    return (
      <main className="admin-main">
        <AdminHeader
          eyebrow="PLANS"
          title="Manage plans"
          description="Repeat or ongoing work your clients buy in the portal: what each plan includes, how it is priced and which category it belongs to. Prices are always worked out by the portal."
        />
        {plansError ? (
          <p role="alert" className="form-error">{plansError}</p>
        ) : plansLoading || !activePlanCatalogue ? (
          <p className="admin-subtitle">Loading plans...</p>
        ) : (
          <PlansManager
            key={`${planId || "list"}:${offerSlug || ""}`}
            initial={activePlanCatalogue}
            initialOffers={initialOffers}
            initialUniversalTerms={initialTerms}
            openPlanId={planId}
            openOfferSlug={offerSlug}
          />
        )}
      </main>
    );
  }

  if (section === "add-ons") {
    return (
      <main className="admin-main">
        <AdminHeader
          eyebrow="ADD-ONS"
          title="Manage add-ons"
          description="Additional features and upgrades used by custom projects and automatic packages (category + add-ons). Changes to prices apply to new projects and packages; saved packages keep their frozen prices until refreshed."
        />
        {catalogueError ? (
          <p role="alert" className="form-error">{catalogueError}</p>
        ) : catalogueLoading ? (
          <p className="admin-subtitle">Refreshing add-ons...</p>
        ) : (
          <AddOnsManager initial={activeCatalogue} />
        )}
      </main>
    );
  }

  if (section === "offers") {
    const activeOffers = activeCatalogue.offers ?? initialOffers;
    return (
      <main className="admin-main">
        <AdminHeader
          eyebrow="OFFERS"
          title="Offer overview"
          description="All offers are created and edited directly inside their Package or Service Plan. Use this page for a quick overview and global settings."
          action={<Link className="admin-button" href="/offers" target="_blank" rel="noreferrer">View public offers ↗</Link>}
        />
        <nav className={offersStyles.tabs} aria-label="Offer management sections">
          {OFFER_SECTIONS.map(item => {
            const href = salesHref("offers", { offerSection: item.id });
            return (
              <a
                key={item.id}
                href={href}
                aria-current={offerSec === item.id ? "page" : undefined}
                onClick={event => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  softNavigate(href);
                }}
              >
                {item.label}
              </a>
            );
          })}
        </nav>
        <div className={offersStyles.actions}>
          <button type="button" className="admin-action" onClick={() => softNavigate(salesHref(null))}>Manage packages →</button>
          <button type="button" className="admin-action" onClick={() => softNavigate(salesHref("plans"))}>Manage service plans →</button>
        </div>
        <p className="admin-subtitle">{OFFER_SECTIONS.find(item => item.id === offerSec)!.description}</p>
        {catalogueError ? (
          <p role="alert" className="form-error">{catalogueError}</p>
        ) : catalogueLoading ? (
          <p className="admin-subtitle">Refreshing offers...</p>
        ) : (
          <OffersManager
            key={offerSec}
            section={offerSec}
            initialOffers={activeOffers}
            initialTerms={initialTerms}
            initialListing={initialListing}
            packages={activeCatalogue.packages}
            plans={activeCatalogue.plans ?? []}
            portalUrl={portalUrl}
          />
        )}
      </main>
    );
  }

  return (
    <main className="admin-main">
      <AdminHeader
        eyebrow="PACKAGES & OFFERS"
        title="Manage packages and offers"
        description="Each package has its own page. Add an offer to a package to show 3 prices and a countdown; without one the page shows 2 prices."
        action={initialPages[0] ? <Link className="admin-button" href={packagePagePath(initialPages[0].slug)} target="_blank" rel="noreferrer">Open customer page ↗</Link> : undefined}
      />
      {catalogueError ? (
        <p role="alert" className="form-error">{catalogueError}</p>
      ) : catalogueLoading ? (
        <p className="admin-subtitle">Refreshing packages...</p>
      ) : (
        <PackagesManager
          key={`${packageId || "list"}:${offerSlug || ""}`}
          initial={activeCatalogue}
          initialPages={initialPages}
          initialOffers={activeCatalogue.offers ?? initialOffers}
          universalTerms={initialTerms}
          openPackageId={packageId}
          openOfferSlug={offerSlug}
        />
      )}
    </main>
  );
}
