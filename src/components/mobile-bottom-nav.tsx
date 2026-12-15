"use client";

import Link from "@/components/link";
import { useNavigate, useTask } from "@/components/loading/navigation";
import { signOutHeaderSession, useHeaderSession, userInitials } from "@/lib/header-session";
import { usePathname } from "next/navigation";
import { useEffect, useId, useState, type CSSProperties } from "react";

function matchesPrefix(pathname: string, prefixes: string[]): boolean {
  return prefixes.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

export function MobileBottomNav({ portalApiUrl }: { portalApiUrl: string }) {
  const pathname = usePathname();
  const router = useNavigate();
  const { busy, track } = useTask();
  const { mounted, session, setSession } = useHeaderSession();
  const [sheetOpen, setSheetOpen] = useState(false);
  const [openedOn, setOpenedOn] = useState("");
  const [switchOrigin, setSwitchOrigin] = useState<{ x: number; y: number } | null>(null);
  const sheetId = useId();

  const shown = sheetOpen && openedOn === pathname;

  useEffect(() => {
    const resetSwitch = () => setSwitchOrigin(null);
    window.addEventListener("pageshow", resetSwitch);
    return () => window.removeEventListener("pageshow", resetSwitch);
  }, []);

  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSheetOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown]);

  const { user, portal } = session;
  const staff = Boolean(user && user.role !== "member");
  const customer = Boolean(user && user.badge === "customer");

  const homeActive = pathname === "/";
  const packagesActive = matchesPrefix(pathname, ["/packages", "/package", "/plans", "/offers", "/offer"]);
  const communityActive = matchesPrefix(pathname, ["/community", "/blog", "/discussions", "/topics"]);
  const aboutActive = matchesPrefix(pathname, ["/about", "/work", "/contact"]);
  const accountActive = matchesPrefix(pathname, ["/account", "/login", "/subscribe"]);

  const signOut = () =>
    track(async () => {
      const signedOut = await signOutHeaderSession(portalApiUrl);
      setSession(signedOut);
      setSheetOpen(false);
      router.push("/");
      router.refresh();
    });

  return (
    <>
      {switchOrigin ? (
        <div
          className="mobile-switch-veil"
          aria-hidden="true"
          style={{ "--switch-x": `${switchOrigin.x}px`, "--switch-y": `${switchOrigin.y}px` } as CSSProperties}
        />
      ) : null}

      {mounted && user && portal && !shown ? (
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

      {shown && user ? (
        <div className="mobile-sheet-backdrop" onClick={() => setSheetOpen(false)}>
          <div
            className="mobile-account-sheet"
            id={sheetId}
            role="dialog"
            aria-modal="true"
            aria-label="Account options"
            onClick={event => event.stopPropagation()}
          >
            <div className="mobile-sheet-handle" aria-hidden="true" />
            <div className="mobile-account-head">
              <span className="mobile-avatar-lg" aria-hidden="true">{userInitials(user.displayName)}</span>
              <div className="mobile-account-meta">
                <strong>{user.displayName}</strong>
                <span>@{user.username}</span>
              </div>
              <span className="mobile-account-badge">{user.badge}</span>
              <button
                type="button"
                className="mobile-sheet-close"
                aria-label="Close account menu"
                onClick={() => setSheetOpen(false)}
              >
                ✕
              </button>
            </div>

            <div className="mobile-account-list">
              {portal ? (
                <div className="mobile-account-group">
                  <p className="mobile-account-label">Portal</p>
                  <a
                    className="mobile-account-item mobile-account-portal"
                    href={portal.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setSheetOpen(false)}
                  >
                    <span>{portal.label}</span>
                    <span aria-hidden="true">↗</span>
                  </a>
                </div>
              ) : null}

              <div className="mobile-account-group">
                <p className="mobile-account-label">My Account &amp; Sections</p>
                <Link className="mobile-account-item" href="/account" onClick={() => setSheetOpen(false)}>
                  <span>Account Overview</span>
                  <span aria-hidden="true">→</span>
                </Link>
                {customer ? (
                  <Link className="mobile-account-item" href="/account/purchases" onClick={() => setSheetOpen(false)}>
                    <span>My Purchases</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                ) : null}
                <Link className="mobile-account-item" href="/account/offers" onClick={() => setSheetOpen(false)}>
                  <span>My Offers</span>
                  <span aria-hidden="true">→</span>
                </Link>
                <Link className="mobile-account-item" href="/account/posts" onClick={() => setSheetOpen(false)}>
                  <span>My Posts</span>
                  <span aria-hidden="true">→</span>
                </Link>
                <Link className="mobile-account-item" href="/account/saved" onClick={() => setSheetOpen(false)}>
                  <span>Saved Posts</span>
                  <span aria-hidden="true">→</span>
                </Link>
                <Link className="mobile-account-item" href="/subscribe/manage" onClick={() => setSheetOpen(false)}>
                  <span>Notification Preferences</span>
                  <span aria-hidden="true">→</span>
                </Link>
                {staff ? (
                  <Link className="mobile-account-item" href="/admin" onClick={() => setSheetOpen(false)}>
                    <span>Control Panel</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                ) : null}
              </div>

              <button
                type="button"
                className="mobile-account-signout"
                onClick={signOut}
                disabled={busy}
              >
                {busy ? "Signing out…" : "Sign out"}
              </button>
            </div>
          </div>
        </div>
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

        <Link className={`mobile-nav-item${aboutActive ? " is-active" : ""}`} href="/about" aria-current={aboutActive ? "page" : undefined}>
          <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10" />
            <path d="M12 16v-4" />
            <path d="M12 8h.01" />
          </svg>
          <span>About</span>
        </Link>

        {mounted && user ? (
          <button
            type="button"
            className={`mobile-nav-item mobile-nav-account${accountActive || shown ? " is-active" : ""}`}
            aria-expanded={shown}
            aria-controls={shown ? sheetId : undefined}
            onClick={() => {
              setOpenedOn(pathname);
              setSheetOpen(value => (openedOn === pathname ? !value : true));
            }}
          >
            <span className="mobile-avatar" aria-hidden="true">{userInitials(user.displayName)}</span>
            <span>Account</span>
          </button>
        ) : (
          <Link className={`mobile-nav-item${accountActive ? " is-active" : ""}`} href="/login" aria-current={pathname === "/login" ? "page" : undefined}>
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
