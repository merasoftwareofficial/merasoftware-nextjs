"use client";

import Link from "@/components/link";
import { useNavigate } from "@/components/loading/navigation";
import { useHeaderSession, userInitials } from "@/lib/header-session";
import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties } from "react";

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function MobileBottomNav({}: { portalApiUrl?: string }) {
  const pathname = usePathname();
  const router = useNavigate();
  const { mounted, session } = useHeaderSession();
  const [switchOrigin, setSwitchOrigin] = useState<{ x: number; y: number } | null>(null);

  const signInHref = pathname && pathname !== "/" && pathname !== "/login"
    ? `/login?next=${encodeURIComponent(pathname)}`
    : "/login";

  useEffect(() => {
    const resetSwitch = () => setSwitchOrigin(null);
    window.addEventListener("pageshow", resetSwitch);
    return () => window.removeEventListener("pageshow", resetSwitch);
  }, []);

  const { user, portal } = session;

  const homeActive = pathname === "/";
  const packagesActive = matchesPrefix(pathname, ["/packages", "/package", "/plans", "/offers", "/offer"]);
  const communityActive = matchesPrefix(pathname, ["/community", "/blog", "/discussions", "/topics"]);
  const accountActive = matchesPrefix(pathname, ["/account", "/login", "/subscribe"]);

  return (
    <>
      {switchOrigin ? (
        <div
          className="mobile-switch-veil"
          aria-hidden="true"
          style={{ "--switch-x": `${switchOrigin.x}px`, "--switch-y": `${switchOrigin.y}px` } as CSSProperties}
        />
      ) : null}

      {mounted && user && portal ? (
        <a
          className={`mobile-portal-float${switchOrigin ? " is-switching" : ""}`}
          href={portal.href}
          aria-label={`Open ${portal.label}`}
          title={portal.label}
          onClick={event => {
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            event.preventDefault();
            if (switchOrigin) return;
            const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
            if (reduced) {
              window.location.assign(portal.href);
              return;
            }
            const rect = event.currentTarget.getBoundingClientRect();
            setSwitchOrigin({ x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) });
            window.setTimeout(() => window.location.assign(portal.href), 340);
          }}
        >
          <span>Portal</span>
          <span aria-hidden="true">↗</span>
        </a>
      ) : null}

      <nav className="mobile-bottom-nav" aria-label="Mobile navigation">
        <Link className={`mobile-nav-item${homeActive ? " is-active" : ""}`} href="/" aria-current={homeActive ? "page" : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 10.5 12 3l9 7.5" />
            <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5" />
          </svg>
          <span>Home</span>
        </Link>

        <Link className={`mobile-nav-item${packagesActive ? " is-active" : ""}`} href="/packages" aria-current={packagesActive ? "page" : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2 3 7l9 5 9-5-9-5Z" />
            <path d="m3 12 9 5 9-5" />
            <path d="m3 17 9 5 9-5" />
          </svg>
          <span>Packages</span>
        </Link>

        <Link className={`mobile-nav-item${communityActive ? " is-active" : ""}`} href="/community" aria-current={communityActive ? "page" : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
          <span>Community</span>
        </Link>

        {mounted && user ? (
          <Link
            className={`mobile-nav-item mobile-nav-account${accountActive ? " is-active" : ""}`}
            href="/account"
            aria-current={accountActive ? "page" : undefined}
            onClick={event => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              if (pathname === "/account") {
                event.preventDefault();
                if (window.location.search) window.history.pushState(null, "", "/account");
              }
            }}
          >
            <span className="mobile-avatar" aria-hidden="true">{userInitials(user.displayName)}</span>
            <span>Account</span>
          </Link>
        ) : (
          <Link
            className={`mobile-nav-item${accountActive ? " is-active" : ""}`}
            href={signInHref}
            aria-current={pathname === "/login" ? "page" : undefined}
            onClick={event => {
              if (pathname && pathname !== "/" && pathname !== "/login" && window.location.search) {
                event.preventDefault();
                router.push(`/login?next=${encodeURIComponent(`${pathname}${window.location.search}`)}`);
              }
            }}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="8" r="4" />
              <path d="M20 21a8 8 0 0 0-16 0" />
            </svg>
            <span>Sign in</span>
          </Link>
        )}
      </nav>
    </>
  );
}
