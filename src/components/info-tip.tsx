"use client";

import s from "./info-tip.module.css";

/**
 * Compact hover/focus info balloon for admin form headings and fields.
 * Prevents label-click propagation so tapping the icon on touch devices
 * reveals the explanation instead of stealing focus to the field input.
 */
export function InfoTip({ text, align = "left" }: { text: string; align?: "left" | "right" }) {
  return (
    <span className={`${s.wrap} ${align === "right" ? s.right : ""}`}>
      <button
        type="button"
        className={s.trigger}
        aria-label={text}
        onClick={event => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        i
      </button>
      <span role="tooltip" className={s.balloon}>
        {text}
      </span>
    </span>
  );
}
