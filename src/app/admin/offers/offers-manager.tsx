"use client";

import { useState } from "react";
import Link from "@/components/link";
import { CapsuleSelect } from "@/components/capsule-select";
import { useServerTime } from "@/components/use-server-time";
import { useUnsavedGuard } from "@/components/unsaved-guard";
import { invalidateAdminCacheDomain } from "@/lib/admin-cache";
import { offerIsRunning, offerState, type OfferState } from "@/lib/admin-offers";
import { formatIndiaDateTime } from "@/lib/date-time";
import type { Offer, OfferListing } from "@/lib/offers";
import type { QuotedPackage, SalesCatalogue } from "@/lib/sales-packages";
import { OfferTargetsModal, type OfferTargetsModalOffer } from "./targets/offer-targets-modal";
import s from "./offers-manager.module.css";

function Lines({ label, value, change }: { label: string; value: string[]; change: (value: string[]) => void }) {
  return (
    <label className="admin-field">
      <span>{label}</span>
      <textarea aria-label={label} rows={6} value={value.join("\n")} onChange={event => change(event.target.value.split("\n"))} />
      <small>One item per line.</small>
    </label>
  );
}

const cleanLines = (value: string[]) => value.map(item => item.trim()).filter(Boolean);

/**
 * Clean Offer Overview + Global Settings (Universal T&C and Public Listing).
 * Package offers are created/edited inside Packages; Service-plan offers inside Plans.
 */
export function OffersManager({
  initialOffers,
  initialTerms,
  initialListing,
  section,
  packages = [],
  plans = [],
  portalUrl = "",
}: {
  initialOffers: Offer[];
  initialTerms: string[];
  initialListing: OfferListing;
  section: string;
  packages?: QuotedPackage[];
  plans?: NonNullable<SalesCatalogue["plans"]>;
  portalUrl?: string;
}) {
  const [filter, setFilter] = useState<"all" | OfferState>("all");
  const [targetOffer, setTargetOffer] = useState<OfferTargetsModalOffer | null>(null);
  const now = useServerTime();
  const [terms, setTerms] = useState(initialTerms);
  const [savedTerms, setSavedTerms] = useState(initialTerms);
  const [listing, setListing] = useState(initialListing);
  const [savedListing, setSavedListing] = useState(initialListing);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const dirty =
    section === "terms"
      ? JSON.stringify(terms) !== JSON.stringify(savedTerms)
      : section === "listing"
        ? JSON.stringify(listing) !== JSON.stringify(savedListing)
        : false;

  async function save(payload: object, done: (data: unknown) => void): Promise<boolean> {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/offers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save.");
      done(result);
      invalidateAdminCacheDomain("sales");
      setMessage("Saved.");
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const { dialog: unsavedDialog } = useUnsavedGuard({
    dirty,
    busy,
    saveLabel: section === "terms" ? "Save universal T&C" : "Save listing",
    discardLabel: "Discard changes",
    onSave: () =>
      section === "terms"
        ? save({ kind: "terms", terms: cleanLines(terms) }, data => {
            setTerms(data as string[]);
            setSavedTerms(data as string[]);
          })
        : save({ kind: "listing", listing }, data => {
            setListing(data as OfferListing);
            setSavedListing(data as OfferListing);
          }),
    onDiscard: () => {
      if (section === "terms") setTerms(savedTerms);
      else if (section === "listing") setListing(savedListing);
      setError("");
    },
  });

  const notices = (
    <>
      {error && <p role="alert" className="form-error">{error}</p>}
      {message && <p role="status">{message}</p>}
    </>
  );

  if (section === "terms") {
    return (
      <>
        <form
          className="admin-form"
          onSubmit={event => {
            event.preventDefault();
            void save({ kind: "terms", terms: cleanLines(terms) }, data => {
              setTerms(data as string[]);
              setSavedTerms(data as string[]);
            });
          }}
        >
          <p>Used by packages and offers that have &ldquo;Include Universal Terms &amp; Conditions&rdquo; enabled.</p>
          <Lines label="Universal terms" value={terms} change={setTerms} />
          {notices}
          <button className="admin-button" disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save universal T&C"}
          </button>
        </form>
        {unsavedDialog}
      </>
    );
  }

  if (section === "listing") {
    return (
      <>
        <form
          className="admin-form"
          onSubmit={event => {
            event.preventDefault();
            void save({ kind: "listing", listing }, data => {
              setListing(data as OfferListing);
              setSavedListing(data as OfferListing);
            });
          }}
        >
          <label className="admin-field">
            <span>Page heading</span>
            <input required maxLength={120} value={listing.title} onChange={e => setListing({ ...listing, title: e.target.value })} />
          </label>
          <label className="admin-field">
            <span>Message when no offers are published</span>
            <input required maxLength={300} value={listing.emptyMessage} onChange={e => setListing({ ...listing, emptyMessage: e.target.value })} />
          </label>
          <label className="admin-check">
            <input type="checkbox" checked={listing.showAnnouncementBar ?? true} onChange={e => setListing({ ...listing, showAnnouncementBar: e.target.checked })} />
            <span>Show top announcement bar across the website</span>
          </label>
          <label className="admin-field">
            <span>Custom announcement bar message (optional)</span>
            <input maxLength={180} placeholder="Leave blank to show the live offer title automatically" value={listing.announcementText ?? ""} onChange={e => setListing({ ...listing, announcementText: e.target.value })} />
          </label>
          <label className="admin-check">
            <input type="checkbox" checked={listing.showOnHomepage ?? true} onChange={e => setListing({ ...listing, showOnHomepage: e.target.checked })} />
            <span>Show Offers section on the homepage</span>
          </label>
          <p>Offer cards update automatically from live package offers.</p>
          {notices}
          <button className="admin-button" disabled={busy || !dirty}>
            {busy ? "Saving…" : "Save listing"}
          </button>
        </form>
        {unsavedDialog}
      </>
    );
  }

  const filtered = initialOffers.filter(offer => filter === "all" || offerState(offer, now) === filter);
  const editDestination = (offer: Offer) => {
    const offerParam = `offer=${encodeURIComponent(offer.slug)}`;
    if (offer.packageId) return `/admin/packages?package=${encodeURIComponent(offer.packageId)}&${offerParam}`;
    const linkedPkg = packages.find(pkg => pkg.offerSlug === offer.slug);
    if (linkedPkg) return `/admin/packages?package=${encodeURIComponent(linkedPkg.id)}&${offerParam}`;
    if (offer.targets?.includes("service_plans") && offer.planIds?.length) {
      return `/admin/packages?section=plans&plan=${encodeURIComponent(offer.planIds[0])}&${offerParam}`;
    }
    return "/admin/packages";
  };

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div className={s.actions} style={{ alignItems: "center" }}>
        <span>Filter offers</span>
        <CapsuleSelect
          ariaLabel="Filter offers"
          value={filter}
          onChange={value => setFilter(value as typeof filter)}
          options={[
            { value: "all", label: "All" },
            { value: "active", label: "Active" },
            { value: "expired", label: "Expired" },
            { value: "draft", label: "Draft" },
            { value: "archived", label: "Archived" },
          ]}
        />
      </div>
      {!filtered.length ? (
        <div className="admin-panel"><p>No offers match this filter.</p></div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Offer Name</th>
                <th>Belongs To</th>
                <th>Price / Rule</th>
                <th>Status</th>
                <th>Expires (IST)</th>
                <th style={{ textAlign: "right" }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(offer => {
                const state = offerState(offer, now);
                const pkg = offer.packageId
                  ? packages.find(item => item.id === offer.packageId)
                  : packages.find(item => item.offerSlug === offer.slug);
                const plan = offer.targets?.includes("service_plans") && offer.planIds?.length
                  ? plans.find(item => item._id === offer.planIds![0])
                  : undefined;
                const belongsTo = pkg ? `Package: ${pkg.name}` : plan ? `Plan: ${plan.serviceName}` : offer.targets?.includes("service_plans") ? "Service Plan" : "Legacy";
                const statusClass = state === "active" ? "status status-live" : "status status-draft";
                return (
                  <tr key={offer.slug}>
                    <td>
                      <strong style={{ color: "var(--pn-text)" }}>{offer.title}</strong>
                      <div style={{ fontSize: "var(--fs-meta)", color: "var(--pn-muted)", marginTop: 2 }}>/offer/{offer.slug}</div>
                    </td>
                    <td>{belongsTo}</td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      {offer.targets?.includes("service_plans") && !offer.packageId
                        ? (offer.paymentPolicy?.mode ?? "pay_later")
                        : `₹${offer.offerPrice.toLocaleString("en-IN")}`}
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>
                      <span className={statusClass}>{state}</span>
                    </td>
                    <td style={{ whiteSpace: "nowrap" }}>{formatIndiaDateTime(offer.endsAt)}</td>
                    <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                      <div style={{ display: "inline-flex", gap: 12, alignItems: "center" }}>
                        <button
                          type="button"
                          className="admin-action"
                          style={{ background: "none", border: 0, padding: 0, cursor: "pointer", font: "inherit" }}
                          onClick={() => {
                            const running = offerIsRunning(offer);
                            setTargetOffer({
                              slug: offer.slug,
                              title: offer.title,
                              running,
                              ended: offer.status === "published" && !running,
                            });
                          }}
                        >
                          Target Audience
                        </button>
                        <Link className="admin-action" href={editDestination(offer)}>Edit →</Link>
                        {offer.status === "published" && pkg && (
                          <Link className="admin-action" href={`/package/${encodeURIComponent(pkg.id)}`} target="_blank" rel="noreferrer">View ↗</Link>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {notices}
      <OfferTargetsModal offer={targetOffer} portalUrl={portalUrl} onClose={() => setTargetOffer(null)} />
    </div>
  );
}
