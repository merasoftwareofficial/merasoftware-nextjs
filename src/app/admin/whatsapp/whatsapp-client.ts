"use client";
import { useCallback, useEffect, useState } from "react";
import { getAdminCache, isAdminCacheValid, setAdminCache } from "@/lib/admin-cache";
import type { WhatsappStatus } from "@/lib/whatsapp-types";

export async function whatsappApi<T>(path: string, method = "GET", signal?: AbortSignal, body?: unknown): Promise<T> {
  const response = await fetch(`/api/whatsapp/${path}`, {
    method, signal, cache: "no-store",
    ...(body !== undefined ? { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } } : {}),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Could not complete the WhatsApp request.");
  return result.data as T;
}

export const message = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;

const TRANSITIONAL_POLL_MS = 5_000;
const WHATSAPP_STATUS_CACHE_KEY = "whatsapp:status";

/**
 * Shared WhatsApp status loader and transitional poller for admin panels.
 * Uses SSOT admin-cache (`whatsapp:status`) so switching tabs does not re-fetch.
 * Polls every 5s only while an active handshake/transition is in progress
 * (`qr`, `connecting`, `reconnectRequested`, `unlinkRequested`); otherwise manual refresh().
 */
export function useWhatsappStatus({
  active,
  allowQrFastPoll = false,
  errorFallback = "Could not load WhatsApp status.",
}: {
  active: boolean;
  allowQrFastPoll?: boolean;
  errorFallback?: string;
}) {
  const [status, setStatus] = useState<WhatsappStatus | null>(
    () => getAdminCache<WhatsappStatus>(WHATSAPP_STATUS_CACHE_KEY)?.data ?? null,
  );
  const [statusError, setStatusError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const activeStatus = (isAdminCacheValid(WHATSAPP_STATUS_CACHE_KEY)
    ? getAdminCache<WhatsappStatus>(WHATSAPP_STATUS_CACHE_KEY)?.data
    : null) ?? status;

  const loadStatus = useCallback((signal?: AbortSignal) => {
    setRefreshing(true);
    return whatsappApi<WhatsappStatus>("status", "GET", signal)
      .then((data) => {
        if (signal?.aborted) return;
        setAdminCache(WHATSAPP_STATUS_CACHE_KEY, data, { domain: "whatsapp" });
        setStatus(data);
        setStatusError(null);
      })
      .catch((error) => { if (!signal?.aborted) setStatusError(message(error, errorFallback)); })
      .finally(() => { if (!signal?.aborted) setRefreshing(false); });
  }, [errorFallback]);

  const transitional = Boolean(
    allowQrFastPoll && activeStatus && (
      activeStatus.connection === "qr" ||
      activeStatus.connection === "connecting" ||
      activeStatus.reconnectRequested ||
      activeStatus.unlinkRequested
    ),
  );

  useEffect(() => {
    if (!active || isAdminCacheValid(WHATSAPP_STATUS_CACHE_KEY)) return;
    const controller = new AbortController();
    const first = setTimeout(() => { void loadStatus(controller.signal); }, 0);
    return () => { controller.abort(); clearTimeout(first); };
  }, [active, loadStatus]);

  useEffect(() => {
    if (!active || !transitional) return;
    const controller = new AbortController();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void loadStatus(controller.signal); }, TRANSITIONAL_POLL_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [active, loadStatus, transitional]);

  const refresh = useCallback(() => { void loadStatus(); }, [loadStatus]);

  return { status: activeStatus, statusError, refreshing, refresh, loadStatus };
}
