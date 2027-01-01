"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

const BOT_RE = /bot|crawler|spider|slurp|bingpreview|lighthouse|pagespeed|headlesschrome|phantomjs/i;
const CTA_HREF_RE = /\/(offers?|packages?|plans|contact|services|work|subscribe)\b|wa\.me|whatsapp|tel:|mailto:/i;

function isSkippedRoute(pathname: string) {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/preview" ||
    pathname.startsWith("/preview/") ||
    pathname.startsWith("/api/") ||
    pathname === "/login" ||
    pathname.startsWith("/account")
  );
}

function isPreviewHost(hostname: string) {
  return /-preview\.merasoftware\.com$/i.test(hostname);
}

function cleanLabel(text: string, fallback: string) {
  const normalized = text.replace(/\s+/g, " ").replace(/[→↗↓]+/g, "").trim();
  return (normalized || fallback).slice(0, 48);
}

export function WebsiteVisitTracker({ backendUrl }: { backendUrl: string }) {
  const pathname = usePathname() || "/";
  const activePageRef = useRef<{ path: string; enteredAt: number } | null>(null);
  const pagesRef = useRef<Map<string, { path: string; views: number; staySec: number }>>(new Map());
  const sectionsRef = useRef<Set<string>>(new Set());
  const clicksRef = useRef<Map<string, { label: string; pagePath: string; section: string; count: number }>>(new Map());
  const metaRef = useRef<{ referrer: string; utmSource: string; timezone: string } | null>(null);
  const sendingRef = useRef(false);

  // Record route entry / exit duration in memory without touching the server.
  useEffect(() => {
    if (!backendUrl || typeof window === "undefined") return;
    if (navigator.webdriver || BOT_RE.test(navigator.userAgent) || isPreviewHost(window.location.hostname)) return;

    if (!metaRef.current) {
      let utmSource = "";
      try {
        utmSource = new URLSearchParams(window.location.search).get("utm_source") || "";
      } catch {
        utmSource = "";
      }
      metaRef.current = {
        referrer: document.referrer || "",
        utmSource,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "",
      };
    }

    const now = Date.now();
    const prev = activePageRef.current;
    if (prev && prev.path !== pathname) {
      const elapsed = Math.max(0, Math.min(1800, Math.round((now - prev.enteredAt) / 1000)));
      const entry = pagesRef.current.get(prev.path) || { path: prev.path, views: 1, staySec: 0 };
      entry.staySec += elapsed;
      pagesRef.current.set(prev.path, entry);
      activePageRef.current = null;
    }

    if (isSkippedRoute(pathname)) return;

    const existing = pagesRef.current.get(pathname) || { path: pathname, views: 0, staySec: 0 };
    existing.views += 1;
    pagesRef.current.set(pathname, existing);
    activePageRef.current = { path: pathname, enteredAt: now };
  }, [backendUrl, pathname]);

  // Observe the 7 homepage sections when viewing "/".
  useEffect(() => {
    if (!backendUrl || pathname !== "/" || typeof window === "undefined" || typeof IntersectionObserver === "undefined") return;
    if (navigator.webdriver || BOT_RE.test(navigator.userAgent) || isPreviewHost(window.location.hostname)) return;

    const nodes = Array.from(document.querySelectorAll<HTMLElement>("[data-visit-section]"));
    if (nodes.length === 0) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const key = entry.target.getAttribute("data-visit-section");
          if (key) {
            sectionsRef.current.add(key);
            observer.unobserve(entry.target);
          }
        }
      },
      { threshold: 0.35 },
    );
    nodes.forEach((node) => observer.observe(node));
    return () => observer.disconnect();
  }, [backendUrl, pathname]);

  // Capture key CTA clicks + flush one batched keepalive request when leaving/hiding tab.
  useEffect(() => {
    if (!backendUrl || typeof window === "undefined") return;
    if (navigator.webdriver || BOT_RE.test(navigator.userAgent) || isPreviewHost(window.location.hostname)) return;

    const handleClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const actionable = target?.closest<HTMLElement>("a, button");
      if (!actionable || isSkippedRoute(window.location.pathname)) return;

      const href = actionable.getAttribute("href") || "";
      const isCta =
        CTA_HREF_RE.test(href) ||
        actionable.classList.contains("button") ||
        actionable.classList.contains("text-link") ||
        actionable.classList.contains("home-offers-sub-btn");
      if (!isCta) return;

      const section = actionable.closest<HTMLElement>("[data-visit-section]")?.getAttribute("data-visit-section") || "";
      const fallback = href.includes("wa.me") || href.includes("whatsapp") ? "WhatsApp" : href || "CTA Button";
      const label = cleanLabel(actionable.innerText || actionable.getAttribute("aria-label") || "", fallback);
      const pagePath = window.location.pathname || "/";
      const key = `${pagePath}|${section}|${label}`;
      const existing = clicksRef.current.get(key) || { label, pagePath, section, count: 0 };
      existing.count += 1;
      clicksRef.current.set(key, existing);
    };

    const flush = () => {
      if (sendingRef.current) return;
      const active = activePageRef.current;
      if (active) {
        const now = Date.now();
        const elapsed = Math.max(0, Math.min(1800, Math.round((now - active.enteredAt) / 1000)));
        const entry = pagesRef.current.get(active.path) || { path: active.path, views: 1, staySec: 0 };
        entry.staySec += elapsed;
        pagesRef.current.set(active.path, entry);
        active.enteredAt = now;
      }

      const pages = [...pagesRef.current.values()];
      const sections = [...sectionsRef.current.values()];
      const clicks = [...clicksRef.current.values()];
      if (pages.length === 0 && sections.length === 0 && clicks.length === 0) return;

      pagesRef.current.clear();
      sectionsRef.current.clear();
      clicksRef.current.clear();
      sendingRef.current = true;

      const payload = {
        pages,
        sections,
        clicks,
        referrer: metaRef.current?.referrer || "",
        utmSource: metaRef.current?.utmSource || "",
        timezone: metaRef.current?.timezone || "",
      };

      // Uses keepalive: true so NavigationProgress request gate stays completely silent.
      void fetch(`${backendUrl}/api/website-visits/collect`, {
        method: "POST",
        keepalive: true,
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
        .catch(() => {})
        .finally(() => {
          sendingRef.current = false;
        });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flush();
    };

    document.addEventListener("click", handleClick, { capture: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("click", handleClick, { capture: true });
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", flush);
    };
  }, [backendUrl]);

  return null;
}
