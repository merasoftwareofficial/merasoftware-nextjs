"use client";

import Link from "@/components/link";
import { useNavigate, useTask } from "@/components/loading/navigation";
import {
  notifySessionChanged,
  primeHeaderSession,
  signOutHeaderSession,
  useHeaderSession,
  type PortalEntry,
  type SessionUser,
} from "@/lib/header-session";
import { usePathname } from "next/navigation";
import { useId, useRef, useState } from "react";

export { notifySessionChanged, primeHeaderSession };

export function SessionMenu({
  user: initialUser = null,
  portal: initialPortal = null,
  portalApiUrl,
}: {
  user?: SessionUser | null;
  portal?: PortalEntry | null;
  portalApiUrl: string;
}) {
  const router = useNavigate();
  const { busy, track } = useTask();
  const [open, setOpen] = useState(false);
  const { mounted, session, setSession } = useHeaderSession(initialUser, initialPortal);
  const dropdownId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  // Pointer that started the last click. A mouse opens the menu by hovering,
  // so its click must not toggle it shut; touch and keyboard still toggle.
  const lastPointer = useRef("");

  const { user, portal } = session;

  const pathname = usePathname();
  const signInHref = pathname && pathname !== "/" && pathname !== "/login"
    ? `/login?next=${encodeURIComponent(pathname)}`
    : "/login";

  if (!mounted) {
    return <span className="session-link session-loading" aria-hidden="true" />;
  }

  if (!user) {
    return (
      <Link
        className="session-link"
        href={signInHref}
        onClick={event => {
          if (pathname && pathname !== "/" && pathname !== "/login" && window.location.search) {
            event.preventDefault();
            router.push(`/login?next=${encodeURIComponent(`${pathname}${window.location.search}`)}`);
          }
        }}
      >
        Sign in
      </Link>
    );
  }

  const signOut = () =>
    track(async () => {
      const signedOut = await signOutHeaderSession(portalApiUrl);
      setSession(signedOut);
      setOpen(false);
      router.push("/");
      router.refresh();
    });

  const staff = user.role !== "member";

  return (
    <div
      className="session-menu"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={event => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
      onPointerEnter={event => {
        if (event.pointerType === "mouse") setOpen(true);
      }}
      onPointerLeave={event => {
        if (event.pointerType === "mouse") setOpen(false);
      }}
    >
      <button
        type="button"
        className="session-trigger"
        ref={triggerRef}
        aria-controls={open ? dropdownId : undefined}
        aria-expanded={open}
        onPointerDown={event => {
          lastPointer.current = event.pointerType;
        }}
        onClick={() => {
          const mouse = lastPointer.current === "mouse";
          lastPointer.current = "";
          setOpen(value => (mouse ? true : !value));
        }}
      >
        <b>{user.displayName}</b>
        <small>{user.badge}</small>
      </button>
      {open ? (
        <div className="session-dropdown" id={dropdownId}>
          {portal ? (
            <>
              <p className="session-group">Portal</p>
              {/* A full page load: the portal is another app on the same shared cookie. */}
              <a
                href={portal.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
              >
                {portal.label}
              </a>
              <p className="session-group">Website</p>
            </>
          ) : null}
          <Link href="/account" onClick={() => setOpen(false)}>
            My Account
          </Link>
          {staff ? (
            <Link href="/admin" onClick={() => setOpen(false)}>
              Control Panel
            </Link>
          ) : null}
          <button type="button" onClick={signOut} disabled={busy}>
            Sign out
          </button>
        </div>
      ) : null}
    </div>
  );
}
