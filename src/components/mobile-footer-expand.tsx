"use client";

import { useState, type ReactNode } from "react";

/**
 * Keeps the mobile footer compact (CTA + brand + social) until the visitor
 * taps the expand bar to reveal Services, Packages, Company, and Contact.
 * On desktop (> 768px) CSS uses `display: contents` so the 5-column grid is untouched.
 */
export function MobileFooterExpand({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="footer-expand-wrap" data-expanded={open ? "true" : "false"}>
      <button
        type="button"
        className="footer-expand-bar"
        aria-expanded={open}
        aria-label={open ? "Collapse footer" : "Expand footer"}
        onClick={() => setOpen(value => !value)}
      >
        <span className="footer-expand-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
        <span className="footer-expand-line" aria-hidden="true" />
      </button>
      <div className="footer-expand-grid">{children}</div>
    </div>
  );
}
