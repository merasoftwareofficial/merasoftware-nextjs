import Link from "@/components/link";

/** Shared step-by-step back link used on section pages (/packages/[slug], /plans, /offers) to return to the hub. */
export function BackStepLink({ href, label }: { href: string; label: string }) {
  return (
    <div className="back-step-bar">
      <Link className="back-step-link" href={href}>
        <span aria-hidden="true">←</span> Back to {label}
      </Link>
    </div>
  );
}
