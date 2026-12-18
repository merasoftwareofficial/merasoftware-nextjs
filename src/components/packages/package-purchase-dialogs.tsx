"use client";

/**
 * The two questions of a package purchase on the customize page (components/packages/package-builder.tsx), built
 * like the package terms popup (package-terms-button.tsx) so they look the same:
 * - AlreadyBoughtDialog: this package's project is still running (backend helpers/packagePurchase.js); the customer
 *   opens it in the portal, or says yes to a second purchase (owner decision 11 Nov 2026).
 * - PurchasedDialog: the payment is in; the customer goes to the project in the portal (on their own, or by itself
 *   after a short countdown) or stays on the website.
 */

import { useEffect, useId, useRef, useState } from "react";
import type { ActivePackageProject } from "@/lib/offer-reservations";
import d from "@/components/campaign/public-interaction/variant.module.css";
import s from "@/components/plans/plans.module.css";

const REDIRECT_SECONDS = 8;
// A monthly package runs as a plan: its page is the portal plan page (src/docs/monthlypackage.md).
export const projectHref = (portalUrl: string, orderId: string, plan = false) => `${portalUrl}/${plan ? "plan-details" : "order-detail"}/${orderId}`;
const dateWords = (value: string | null) => (value ? new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");

function useModal(open: boolean) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return ref;
}

export function AlreadyBoughtDialog({ project, portalUrl, onBuyAnother, onClose }: {
  project: ActivePackageProject | null; portalUrl: string; onBuyAnother: () => void; onClose: () => void;
}) {
  const ref = useModal(Boolean(project));
  const titleId = useId();
  return (
    <dialog className={d.termsDialog} ref={ref} aria-labelledby={titleId} onClose={onClose} onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      {project && <div className={d.dialogContent}>
        <div className={d.dialogHeader}><h2 id={titleId}>You already bought this package</h2><button type="button" aria-label="Close" onClick={onClose}>×</button></div>
        <p>You bought <b>{project.name}</b>{project.boughtAt ? ` on ${dateWords(project.boughtAt)}` : ""}. {project.approved ? "Your project is running in your client portal." : "Your payment is being checked by our team."}</p>
        <p>Paying again creates a <b>second project</b> and charges you again.</p>
        <div className={s.actions}>
          <a className={s.button} href={projectHref(portalUrl, project.orderId, project.plan)}>{project.plan ? "Open my plan" : "Open my project"}</a>
          <button type="button" className={s.payQuiet} onClick={onBuyAnother}>Yes, buy another one</button>
        </div>
      </div>}
    </dialog>
  );
}

export function PurchasedDialog({ orderId, approved, plan = false, portalUrl, onStay }: { orderId: string | null; approved: boolean; plan?: boolean; portalUrl: string; onStay: () => void }) {
  const thing = plan ? "plan" : "project";
  const ref = useModal(Boolean(orderId));
  const titleId = useId();
  const [left, setLeft] = useState(REDIRECT_SECONDS);
  const [staying, setStaying] = useState(false);
  useEffect(() => {
    // One purchase per page (the pay button stays off after it), so the countdown starts once, from REDIRECT_SECONDS.
    if (!orderId || staying) return;
    const timer = setInterval(() => setLeft(value => value - 1), 1000);
    return () => clearInterval(timer);
  }, [orderId, staying]);
  useEffect(() => { if (orderId && !staying && left <= 0) window.location.assign(projectHref(portalUrl, orderId, plan)); }, [left, orderId, staying, portalUrl, plan]);
  const stay = () => { setStaying(true); onStay(); };
  const progressWidth = `${(Math.max(left, 0) / REDIRECT_SECONDS) * 100}%`;
  const message = plan
    ? (approved ? "Your plan is active in your client portal." : "Your plan is created. It starts once our team confirms your UPI payment.")
    : (approved ? "Your project is created in your client portal. Your work will start within 4 to 24 hours." : "Your project is created. Once our team confirms your UPI payment, your work will start within 4 to 24 hours.");
  return (
    <dialog className={s.successDialog} ref={ref} aria-labelledby={titleId} onClose={stay}>
      {orderId && <div role="status">
        <div className={s.successHero} aria-hidden="true">
          <span className={`${s.successSparkle} ${s.successSparkle1}`} />
          <span className={`${s.successSparkle} ${s.successSparkle2}`} />
          <span className={`${s.successSparkle} ${s.successSparkle3}`} />
          <span className={`${s.successSparkle} ${s.successSparkle4}`} />
          <span className={`${s.successSparkle} ${s.successSparkle5}`} />
          <div className={s.successIconWrap}>
            <div className={s.successHalo} />
            <div className={s.successCircle}>
              <svg width="38" height="38" viewBox="0 0 36 36" fill="none">
                <path className={s.successTick} d="M9 18.5L15.2 24.7L27.5 11.5" stroke="#ffffff" strokeWidth="3.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
          </div>
        </div>
        <div className={s.successBody}>
          <div className={s.successBadge}><span className={s.successDot} aria-hidden="true" />{approved ? "Payment Received" : "Payment Submitted"}</div>
          <h2 id={titleId} className={s.successTitle}>{approved ? "Payment Successful" : "Payment Successfully Submitted"}</h2>
          <p className={s.successDesc}>{message}</p>
          {!staying && (
            <div className={s.successTimerBox}>
              <p className={s.successTimerText}>Taking you to your {thing} in <span>{Math.max(left, 0)}</span> second{left === 1 ? "" : "s"}…</p>
              <div className={s.successTrack}><div className={s.successFill} style={{ width: progressWidth }} /></div>
            </div>
          )}
          <div className={s.successActions}>
            <a className={s.button} href={projectHref(portalUrl, orderId, plan)}>Go to my {thing} →</a>
            <button type="button" className={s.successStay} onClick={stay}>Stay on the website</button>
          </div>
        </div>
      </div>}
    </dialog>
  );
}
