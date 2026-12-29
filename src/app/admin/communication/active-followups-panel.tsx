"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CapsuleSelect } from "@/components/capsule-select";
import { VisualText } from "@/components/visual-text-editor";
import { Loader } from "@/app/admin/email-control/loader";
import { setAdminCache } from "@/lib/admin-cache";
import { useCommunicationRefresh } from "@/lib/communication-live";
import { formatIndiaDateTime } from "@/lib/date-time";
import s from "./automated-message.module.css";

type ChannelFilter = "" | "whatsapp" | "email" | "both";
type TargetFilter = "" | "client" | "lead";

type ActiveFollowUpItem = {
  id: string;
  targetType: "client" | "lead";
  name: string;
  phone: string;
  projectOrPackage: string;
  channel: "whatsapp" | "email" | "both";
  repeatLabel: string;
  nextSendAt: string;
  sentCount: number;
  maxCount: number | null;
  stopConditions: string[];
  includeStopFooter: boolean;
  messagePreview: string;
};

const CHANNEL_LABEL: Record<ActiveFollowUpItem["channel"], string> = {
  whatsapp: "WhatsApp",
  email: "Email",
  both: "WhatsApp + Email",
};

export function ActiveFollowupsPanel({ active, onCountChange }: { active: boolean; onCountChange?: (count: number) => void }) {
  const [rows, setRows] = useState<ActiveFollowUpItem[] | null>(null);
  const [error, setError] = useState("");
  const [forceSeq, setForceSeq] = useState(0);
  const [query, setQuery] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("");
  const [targetFilter, setTargetFilter] = useState<TargetFilter>("");

  const load = useCallback(async (signal: AbortSignal) => {
    setError("");
    try {
      const response = await fetch("/api/auto-reply/active-followups", { signal, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load active follow-ups.");
      if (!signal.aborted) {
        const nextRows = (result.data?.rows || []) as ActiveFollowUpItem[];
        let earliestMs: number | null = null;
        for (const item of nextRows) {
          const ms = Date.parse(item.nextSendAt);
          if (Number.isFinite(ms) && (earliestMs === null || ms < earliestMs)) earliestMs = ms;
        }
        setAdminCache("comm:followups", nextRows, { domain: "followups", validUntil: earliestMs });
        setRows(nextRows);
      }
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure instanceof Error ? failure.message : "Could not load active follow-ups.");
      }
    }
  }, []);

  const handleCached = useCallback((cached: ActiveFollowUpItem[]) => {
    setRows(cached);
    setError("");
  }, []);

  const handleInvalidate = useCallback(() => {
    setRows(null);
  }, []);

  useCommunicationRefresh<ActiveFollowUpItem[]>(load, active, 0, "", "", {
    cacheKey: "comm:followups",
    domain: "followups",
    listenDomains: ["followups", "schedule"],
    onCached: handleCached,
    onInvalidate: handleInvalidate,
    forceSeq,
  });

  useEffect(() => {
    if (rows && onCountChange) onCountChange(rows.length);
  }, [rows, onCountChange]);

  const visibleRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (rows || []).filter(item => {
      if (channelFilter && item.channel !== channelFilter) return false;
      if (targetFilter && item.targetType !== targetFilter) return false;
      if (q) {
        const hay = `${item.name} ${item.phone} ${item.projectOrPackage} ${item.messagePreview}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [rows, query, channelFilter, targetFilter]);

  const hasFilters = Boolean(query.trim() || channelFilter || targetFilter);

  return (
    <div className={s.schedWrap}>
      <div className={s.schedTopBar}>
        <div>
          <strong style={{ color: "var(--pn-text)", fontSize: "var(--fs-ui)" }}>Active Manual &amp; Lead Follow-ups</strong>
          <div className={s.schedSubText}>
            Live database view of all single-client and lead repeat follow-ups currently scheduled.
          </div>
        </div>
        <button type="button" className="admin-action" onClick={() => setForceSeq(v => v + 1)}>
          Refresh
        </button>
      </div>

      <div className={s.filterBar} aria-label="Filter active follow-ups">
        <div className={s.filterSearchWrap}>
          <input
            type="search"
            className={`${s.textInput} ${s.filterSearchInput}`}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search client, lead, phone, or project…"
            aria-label="Search active follow-ups"
          />
          {query && (
            <button
              type="button"
              className={s.filterSearchClear}
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              ×
            </button>
          )}
        </div>
        <CapsuleSelect
          className={s.filterSelect}
          ariaLabel="Target Type"
          value={targetFilter}
          onChange={val => setTargetFilter(val as TargetFilter)}
          options={[
            { value: "", label: "Clients & Leads" },
            { value: "client", label: "Clients Only" },
            { value: "lead", label: "Leads Only" },
          ]}
        />
        <CapsuleSelect
          className={s.filterSelect}
          ariaLabel="Channel"
          value={channelFilter}
          onChange={val => setChannelFilter(val as ChannelFilter)}
          options={[
            { value: "", label: "All Channels" },
            { value: "whatsapp", label: "WhatsApp" },
            { value: "email", label: "Email" },
            { value: "both", label: "WhatsApp + Email" },
          ]}
        />
        {hasFilters && (
          <button
            type="button"
            className="admin-action"
            onClick={() => {
              setQuery("");
              setChannelFilter("");
              setTargetFilter("");
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {error && <div className={s.error} role="alert">{error}</div>}

      {rows === null ? (
        !error && <Loader label="Loading active follow-ups…" />
      ) : visibleRows.length === 0 ? (
        <div className={s.empty}>
          <strong>No active manual follow-ups</strong>
          <span>Start a repeat follow-up from any Client Workspace or Lead Detail page to see it tracked here.</span>
        </div>
      ) : (
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Client / Lead</th>
                <th>Linked Project / Order</th>
                <th>Repeat &amp; Next Send (IST)</th>
                <th>Sent</th>
                <th>Stop Conditions</th>
                <th>Message Preview</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(item => (
                <tr key={item.id}>
                  <td>
                    <strong style={{ color: "var(--pn-text)" }}>{item.name}</strong>
                    <div className={s.schedSubText}>
                      {item.targetType === "client" ? "Client" : "Lead"} · {item.phone}
                    </div>
                  </td>
                  <td>
                    <div>{item.projectOrPackage}</div>
                    <div className={s.schedSubText}>
                      {CHANNEL_LABEL[item.channel] || item.channel} {item.includeStopFooter ? "· Stop footer ON" : ""}
                    </div>
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <div style={{ fontWeight: 600 }}>{formatIndiaDateTime(item.nextSendAt)}</div>
                    <div className={s.schedSubText}>{item.repeatLabel}</div>
                  </td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <span className="status status-live">
                      {item.maxCount ? `${item.sentCount} / ${item.maxCount}` : `${item.sentCount} (Until stopped)`}
                    </span>
                  </td>
                  <td>
                    <div className={s.schedSubText} style={{ maxWidth: 220 }}>
                      {item.stopConditions.length ? item.stopConditions.join(" · ") : "Manual stop only"}
                    </div>
                  </td>
                  <td className={s.schedPreviewCell}>
                    {item.messagePreview && item.messagePreview !== "—" ? <VisualText value={item.messagePreview} /> : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
