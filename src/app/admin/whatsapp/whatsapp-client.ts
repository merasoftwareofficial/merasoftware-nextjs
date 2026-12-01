"use client";
import { useCallback, useEffect, useState } from "react";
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

/**
 * Shared WhatsApp status loader and transitional poller for admin panels.
 * Polls every 5s only while an active handshake/transition is in progress
 * (`qr`, `connecting`, `reconnectRequested`, `unlinkRequested`); otherwise 0 background polling
 * (refreshes on mount, tab visibility change, and manual refresh()).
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
  const [status, setStatus] = useState<WhatsappStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const loadStatus = useCallback((signal?: AbortSignal) => {
    setRefreshing(true);
    return whatsappApi<WhatsappStatus>("status", "GET", signal)
      .then((data) => { if (!signal?.aborted) { setStatus(data); setStatusError(null); } })
      .catch((error) => { if (!signal?.aborted) setStatusError(message(error, errorFallback)); })
      .finally(() => { if (!signal?.aborted) setRefreshing(false); });
  }, [errorFallback]);

  const transitional = Boolean(
    allowQrFastPoll && status && (
      status.connection === "qr" ||
      status.connection === "connecting" ||
      status.reconnectRequested ||
      status.unlinkRequested
    ),
  );

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const refreshVisible = () => { if (document.visibilityState === "visible") void loadStatus(controller.signal); };
    const first = setTimeout(refreshVisible, 0);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => { controller.abort(); clearTimeout(first); document.removeEventListener("visibilitychange", refreshVisible); };
  }, [active, loadStatus]);

  useEffect(() => {
    if (!active || !transitional) return;
    const controller = new AbortController();
    const timer = setInterval(() => { if (document.visibilityState === "visible") void loadStatus(controller.signal); }, TRANSITIONAL_POLL_MS);
    return () => { controller.abort(); clearInterval(timer); };
  }, [active, loadStatus, transitional]);

  const refresh = useCallback(() => { void loadStatus(); }, [loadStatus]);

  return { status, statusError, refreshing, refresh, loadStatus };
}
