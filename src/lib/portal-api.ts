import "server-only";

/**
 * A portal backend call that failed; `status` is the HTTP status the website should answer with. `code` and
 * `details` are the backend's own words for what a page should ask next (e.g. package_already_bought).
 */
export class PortalApiError extends Error {
  constructor(message: string, public status = 503, public code?: string, public details?: unknown) { super(message); }
  /** The JSON a website route answers with: the message, plus the backend's code and details when it gave them. */
  toJSON() { return { error: this.message, ...(this.code ? { code: this.code } : {}), ...(this.details ? { details: this.details } : {}) }; }
}

/**
 * Calls the portal backend (PORTAL_API_URL) and unwraps its `{ success, data, message }` reply.
 * `label` names the service in errors, e.g. "Email review" → "Email review service is unavailable…".
 * Authorization (cookie or signed assertion) is the caller's job.
 */
export async function portalApiRequest<T>(
  label: string,
  path: string,
  method = "GET",
  headers: Record<string, string> = {},
  body?: unknown,
  options?: { revalidate?: number | false; tags?: string[]; timeoutMs?: number },
): Promise<T> {
  const base = process.env.PORTAL_API_URL?.replace(/\/$/, "");
  if (!base) throw new PortalApiError(`${label} service is not configured.`);
  const useRevalidate = method === "GET" && options?.revalidate !== undefined;
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers: { "Content-Type": "application/json", ...headers },
      ...(useRevalidate
        ? {
            ...(options.revalidate === false ? { cache: "force-cache" as const } : {}),
            next: { revalidate: options.revalidate, ...(options.tags?.length ? { tags: options.tags } : {}) },
          }
        : { cache: "no-store" as const }),
      signal: AbortSignal.timeout(options?.timeoutMs ?? 25000),
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  } catch (err) {
    const isTimeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new PortalApiError(
      isTimeout ? `${label} request timed out. Please try again.` : `${label} service is unavailable. Please try again.`,
      isTimeout ? 504 : 503,
    );
  }
  const result = await response.json().catch(() => null);
  if (!response.ok || !result?.success) throw new PortalApiError(result?.message || `${label} request failed.`, response.status >= 400 ? response.status : 502,
    typeof result?.code === "string" ? result.code : undefined, result?.details ?? undefined);
  return result.data as T;
}
