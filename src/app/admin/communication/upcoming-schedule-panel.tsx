"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useConfirmDialog } from "@/components/admin-confirm-dialog";
import { CapsuleSelect } from "@/components/capsule-select";
import { VisualText } from "@/components/visual-text-editor";
import { Loader } from "@/app/admin/email-control/loader";
import { invalidateAdminCacheDomain, setAdminCache } from "@/lib/admin-cache";
import { useCommunicationRefresh } from "@/lib/communication-live";
import { formatIndiaDateTime } from "@/lib/date-time";
import s from "./automated-message.module.css";

type RangeMode = "1d" | "2d" | "all" | "active_triggers";
type ChannelFilter = "" | "whatsapp" | "email" | "both";
type FrequencyFilter = "" | "daily" | "once";

type ScheduledUserItem = {
  id: string;
  source: string;
  status: string;
  reason?: string;
  audience?: "customer" | "admin";
  userName: string;
  phone: string;
  projectOrPackage: string;
  isDaily: boolean;
  scheduleLabel: string;
  nextSendAt: string;
  channel: "whatsapp" | "email" | "both";
  messagePreview: string;
};

type TriggerGroup = {
  triggerKey: string;
  triggerLabel: string;
  trailName: string;
  users: ScheduledUserItem[];
};

type ScheduleReply = {
  window: RangeMode;
  generatedAt: string;
  groups: TriggerGroup[];
};

const CHANNEL_LABEL: Record<ScheduledUserItem["channel"], string> = {
  whatsapp: "WhatsApp",
  email: "Email",
  both: "WhatsApp + Email",
};

export function UpcomingSchedulePanel({ active, onCountChange }: { active: boolean; onCountChange?: (count: number) => void }) {
  const [rangeMode, setRangeMode] = useState<RangeMode>("2d");
  const [data, setData] = useState<ScheduleReply | null>(null);
  const [error, setError] = useState("");
  const [forceSeq, setForceSeq] = useState(0);
  const [triggerFilter, setTriggerFilter] = useState("");
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>("");
  const [freqFilter, setFreqFilter] = useState<FrequencyFilter>("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [cancellingId, setCancellingId] = useState("");
  const { confirm, dialog: confirmDialog } = useConfirmDialog();

  const cacheKey = `comm:upcoming:${rangeMode}`;

  const load = useCallback(async (signal: AbortSignal) => {
    setError("");
    try {
      const response = await fetch(`/api/auto-reply/reminder-schedule?window=${rangeMode}`, { signal, cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not load upcoming schedule.");
      if (!signal.aborted) {
        const reply = result.data as ScheduleReply;
        let earliestMs: number | null = null;
        for (const g of reply?.groups ?? []) {
          for (const u of g.users) {
            const ms = Date.parse(u.nextSendAt);
            if (Number.isFinite(ms) && (earliestMs === null || ms < earliestMs)) earliestMs = ms;
          }
        }
        setAdminCache(cacheKey, reply, { domain: "schedule", validUntil: earliestMs });
        setData(reply);
        setError("");
      }
    } catch (failure) {
      if (!signal.aborted) {
        setError(failure instanceof Error ? failure.message : "Could not load upcoming schedule.");
      }
    }
  }, [rangeMode, cacheKey]);

  const handleCached = useCallback((cached: ScheduleReply) => {
    setData(cached);
    setError("");
  }, []);

  const handleInvalidate = useCallback(() => {
    setData(null);
  }, []);

  useCommunicationRefresh<ScheduleReply>(load, active, 0, rangeMode, "", {
    cacheKey,
    domain: "schedule",
    listenDomains: ["schedule", "trails"],
    onCached: handleCached,
    onInvalidate: handleInvalidate,
    forceSeq,
  });

  const rawGroups = useMemo(() => data?.groups ?? [], [data]);

  useEffect(() => {
    if (data && onCountChange) onCountChange(rawGroups.length);
  }, [data, rawGroups.length, onCountChange]);

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rawGroups
      .filter(group => !triggerFilter || group.triggerKey === triggerFilter)
      .map(group => {
        const users = group.users.filter(u => {
          if (channelFilter && u.channel !== channelFilter) return false;
          if (freqFilter === "daily" && !u.isDaily) return false;
          if (freqFilter === "once" && u.isDaily) return false;
          if (q) {
            const hay = `${u.userName} ${u.phone} ${u.projectOrPackage} ${group.triggerLabel} ${u.messagePreview}`.toLowerCase();
            if (!hay.includes(q)) return false;
          }
          return true;
        });
        return { ...group, users };
      })
      .filter(group => group.users.length >= 1);
  }, [rawGroups, triggerFilter, channelFilter, freqFilter, query]);

  const stats = useMemo(() => {
    let totalUsers = 0;
    let dailyUsers = 0;
    let earliest: ScheduledUserItem | null = null;
    for (const g of visibleGroups) {
      for (const u of g.users) {
        totalUsers += 1;
        if (u.isDaily) dailyUsers += 1;
        if (!earliest || Date.parse(u.nextSendAt) < Date.parse(earliest.nextSendAt)) earliest = u;
      }
    }
    return {
      activeTriggers: visibleGroups.length,
      totalUsers,
      dailyUsers,
      nextSend: earliest ? formatIndiaDateTime(earliest.nextSendAt) : "None",
    };
  }, [visibleGroups]);

  const hasFilters = Boolean(triggerFilter || channelFilter || freqFilter || query.trim());
  const ready = data?.window === rangeMode;

  function toggleGroup(key: string) {
    setExpanded(curr => ({ ...curr, [key]: !curr[key] }));
  }

  async function stopRun(user: ScheduledUserItem) {
    if (!(await confirm({
      title: "Stop scheduled follow-up?",
      message: `Stop upcoming scheduled message for ${user.userName}? This also stops future repeat steps for this occurrence.`,
      confirmLabel: "Stop message",
    }))) return;
    setCancellingId(user.id);
    setError("");
    try {
      const response = await fetch(`/api/auto-reply/action-rules/runs/${user.id}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not stop scheduled message.");
      invalidateAdminCacheDomain("schedule", "followups");
      setForceSeq(v => v + 1);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not stop scheduled message.");
    } finally {
      setCancellingId("");
    }
  }

  return (
    <div className={s.schedWrap}>
      {/* Range & Active Triggers Switcher */}
      <div className={s.schedTopBar}>
        <div className={s.schedRangeGroup} role="group" aria-label="Schedule window">
          {(
            [
              ["1d", "1 Day (Today)"],
              ["2d", "2 Days (48h)"],
              ["all", "All Upcoming"],
              ["active_triggers", "Active Trigger Points (≥1 User)"],
            ] as [RangeMode, string][]
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={s.schedRangeBtn}
              data-active={rangeMode === id}
              onClick={() => setRangeMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <button type="button" className="admin-action" onClick={() => setForceSeq(v => v + 1)}>
          Refresh
        </button>
      </div>

      {/* Summary Strip */}
      <div className={s.schedSummary}>
        <div className={s.schedStat}>
          <span>Active Trigger Points</span>
          <strong>{ready ? stats.activeTriggers : "—"}</strong>
        </div>
        <div className={s.schedStat}>
          <span>Scheduled Users</span>
          <strong>{ready ? stats.totalUsers : "—"}</strong>
        </div>
        <div className={s.schedStat}>
          <span>Daily Repeat Users</span>
          <strong>{ready ? stats.dailyUsers : "—"}</strong>
        </div>
        <div className={s.schedStat}>
          <span>Next Scheduled Send</span>
          <strong>{ready ? stats.nextSend : "—"}</strong>
        </div>
      </div>

      {/* Filters */}
      <div className={s.filterBar} aria-label="Filter upcoming schedule">
        <div className={s.filterSearchWrap}>
          <input
            type="search"
            className={`${s.textInput} ${s.filterSearchInput}`}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder="Search user, phone, project, or trigger…"
            aria-label="Search upcoming scheduled messages"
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
          ariaLabel="Trigger Point"
          value={triggerFilter}
          onChange={setTriggerFilter}
          options={[
            { value: "", label: "All Trigger Points" },
            ...rawGroups.map(t => ({ value: t.triggerKey, label: t.triggerLabel })),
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
        <CapsuleSelect
          className={s.filterSelect}
          ariaLabel="Schedule Type"
          value={freqFilter}
          onChange={val => setFreqFilter(val as FrequencyFilter)}
          options={[
            { value: "", label: "All Frequencies" },
            { value: "daily", label: "Daily Repeat Only" },
            { value: "once", label: "One-time Only" },
          ]}
        />
        {hasFilters && (
          <button
            type="button"
            className="admin-action"
            onClick={() => {
              setTriggerFilter("");
              setChannelFilter("");
              setFreqFilter("");
              setQuery("");
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {error && <div className={s.error} role="alert">{error}</div>}

      {!ready ? (
        !error && <Loader label="Loading active trigger schedule…" />
      ) : visibleGroups.length === 0 ? (
        <div className={s.empty}>
          <strong>No active trigger points in this window</strong>
          <span>Try switching to All Upcoming or clearing active filters.</span>
        </div>
      ) : (
        <div className={s.schedGroups}>
          {visibleGroups.map(group => {
            const isOpen = !!expanded[group.triggerKey];
            const dailyCount = group.users.filter(u => u.isDaily).length;
            const earliest = [...group.users].sort((a, b) => Date.parse(a.nextSendAt) - Date.parse(b.nextSendAt))[0];
            return (
              <section key={group.triggerKey} className={s.schedCard}>
                <button
                  type="button"
                  className={s.schedCardHead}
                  aria-expanded={isOpen}
                  onClick={() => toggleGroup(group.triggerKey)}
                >
                  <div className={s.schedCardTitleWrap}>
                    <span className={s.schedChevron} aria-hidden="true">{isOpen ? "▾" : "▸"}</span>
                    <div>
                      <strong className={s.schedCardTitle}>{group.triggerLabel}</strong>
                      <span className={s.schedCardSub}>{group.trailName}</span>
                    </div>
                  </div>
                  <div className={s.schedCardMeta}>
                    <span className={s.schedCountPill}>{group.users.length} {group.users.length === 1 ? "user" : "users"}</span>
                    {dailyCount > 0 && (
                      <span className={s.schedDailyPill}>{dailyCount} daily</span>
                    )}
                    <span className={s.schedNextLabel}>Next: {earliest ? formatIndiaDateTime(earliest.nextSendAt) : "—"}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="admin-table-wrap" style={{ borderTop: "1px solid var(--pn-line)" }}>
                    <table className="admin-table">
                      <thead>
                        <tr>
                          <th>User</th>
                          <th>Project / Package</th>
                          <th>Schedule</th>
                          <th>Next Message (IST)</th>
                          <th>Channel</th>
                          <th>Message Preview</th>
                          <th style={{ textAlign: "right" }}>Status / Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.users.map(u => (
                          <tr key={u.id}>
                            <td>
                              <strong style={{ color: "var(--pn-text)" }}>{u.userName}</strong>
                              <div className={s.schedSubText}>{u.phone}</div>
                            </td>
                            <td>{u.projectOrPackage}</td>
                            <td style={{ whiteSpace: "nowrap" }}>
                              <span className={`status ${u.isDaily ? "status-live" : "status-draft"}`}>
                                {u.isDaily ? "Daily" : "One-time"}
                              </span>
                              <div className={s.schedSubText}>{u.scheduleLabel}</div>
                            </td>
                            <td style={{ whiteSpace: "nowrap", fontWeight: 600 }}>
                              {formatIndiaDateTime(u.nextSendAt)}
                            </td>
                            <td style={{ whiteSpace: "nowrap" }}>{CHANNEL_LABEL[u.channel] || u.channel}</td>
                            <td className={s.schedPreviewCell}>
                              {u.messagePreview && u.messagePreview !== "—" ? <VisualText value={u.messagePreview} /> : "—"}
                            </td>
                            <td style={{ textAlign: "right", whiteSpace: "nowrap" }}>
                              {u.status === "scheduled" && u.source === "action" ? (
                                <button
                                  type="button"
                                  className="admin-action"
                                  disabled={cancellingId === u.id}
                                  onClick={() => stopRun(u)}
                                >
                                  {cancellingId === u.id ? "Stopping…" : "Stop"}
                                </button>
                              ) : (
                                <div style={{ display: "grid", gap: 4, justifyItems: "end" }}>
                                  <span className="status status-draft">{u.status}</span>
                                  {u.reason && <span className={s.schedSubText} style={{ whiteSpace: "normal", maxWidth: 220, textAlign: "right" }}>{u.reason}</span>}
                                </div>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            );
          })}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
