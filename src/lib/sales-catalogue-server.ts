import "server-only";
import { revalidateTag, unstable_cache } from "next/cache";
import { cookies } from "next/headers";
import { AuthError, requirePortalAdmin } from "@/lib/auth";
import type { SalesCatalogue } from "./sales-packages";

export const SALES_CATALOGUE_TAG = "sales-catalogue";
export const ADMIN_SALES_CATALOGUE_TAG = "admin-sales-catalogue";

export function invalidateSalesCatalogueCache() {
  try {
    revalidateTag(SALES_CATALOGUE_TAG, { expire: 0 });
    revalidateTag(ADMIN_SALES_CATALOGUE_TAG, { expire: 0 });
  } catch { /* Outside Next.js request context (e.g. unit tests). */ }
}

/** Notify the portal backend to drop its in-memory `/api/offers/live` cache after an offer or page change. */
export async function invalidateBackendOffersCache() {
  const origin = process.env.PORTAL_API_URL?.replace(/\/$/, "");
  const secret = process.env.PORTFOLIO_INTEGRATION_SECRET ?? "";
  if (!origin || secret.length < 32) return;
  try {
    await fetch(`${origin}/api/integration/website-offers/invalidate`, {
      method: "POST", cache: "no-store", redirect: "error",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(3_000),
    });
  } catch { /* Safe best-effort: backend also has a bounded TTL fallback. */ }
}

export async function requireSalesAdmin() {
  await requirePortalAdmin("manage prices and packages");
}
const fetchAdminSalesCatalogueCached = unstable_cache(
  async (origin: string, token: string, path: string): Promise<SalesCatalogue | unknown> => {
    const response = await fetch(`${origin.replace(/\/$/, "")}/api/admin/${path}`, {
      method: "GET",
      headers: { "Content-Type": "application/json", cookie: `token=${token}` },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(20000),
    });
    const result = await response.json();
    if (!response.ok || !result.success) throw new AuthError(result.message || "The portal is unavailable. Please try again.", response.status >= 400 ? response.status : 503);
    return result.data;
  },
  ["admin-sales-backend"],
  { revalidate: false, tags: [ADMIN_SALES_CATALOGUE_TAG] },
);

export async function salesBackend(admin: boolean, body?: unknown, path = "sales-packages"): Promise<SalesCatalogue | unknown> {
  const origin = process.env.PORTAL_API_URL;
  if (!origin) throw new AuthError("Portal API is not configured.", 503);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (admin) {
    await requireSalesAdmin();
    const token = (await cookies()).get("token")?.value ?? "";
    if (!body && (path === "sales-packages" || path === "plan-catalogue")) {
      return await fetchAdminSalesCatalogueCached(origin, token, path);
    }
    headers.cookie = `token=${token}`;
  } else {
    const secret = process.env.PORTFOLIO_INTEGRATION_SECRET ?? "";
    if (secret.length < 32) throw new AuthError("Sales integration is not configured.", 503);
    headers.Authorization = `Bearer ${secret}`;
  }
  const publicCached = !admin && !body;
  const response = await fetch(`${origin.replace(/\/$/, "")}/api/${admin ? "admin" : "integration"}/${path}`, {
    method: body ? "PATCH" : "GET",
    headers,
    ...(publicCached ? { cache: "force-cache" as const, next: { revalidate: false as const, tags: [SALES_CATALOGUE_TAG] } } : { cache: "no-store" as const }),
    redirect: "error",
    signal: AbortSignal.timeout(20000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok || !result.success) throw new AuthError(result.message || "The portal is unavailable. Please try again.", response.status >= 400 ? response.status : 503);
  if (admin && body) invalidateSalesCatalogueCache();
  return result.data;
}
const fetchPublicQuoteCached = unstable_cache(
  async (path: string, bodyJson: string): Promise<unknown> => salesBackend(false, JSON.parse(bodyJson), path),
  ["public-sales-quote"],
  { revalidate: false, tags: [SALES_CATALOGUE_TAG] },
);

export async function readCachedPublicQuote<T>(path: string, body: unknown): Promise<T> {
  return await fetchPublicQuoteCached(path, JSON.stringify(body)) as T;
}

export async function readSalesCatalogue(admin = false) { return await salesBackend(admin) as SalesCatalogue; }

// The portal's add-on service (Additional Features / Upgrades) routes are plain POST / DELETE on /api, not PATCH under
// /api/admin, so they need their own forwarder. Only these three fixed routes can be called; the portal owns every rule
// (admin check, "cannot delete a bought service") and the admin's own cookie is the credential, as everywhere else here.
const ADD_ON_ROUTES = { create: ["POST", "upload-product"], update: ["POST", "update-product"], remove: ["DELETE", "delete-product"], removeEverywhere: ["PATCH", "admin/sales-packages/addon-remove"] } as const;
export async function portalAddOnRequest(action: keyof typeof ADD_ON_ROUTES, body: Record<string, unknown>): Promise<unknown> {
  const origin = process.env.PORTAL_API_URL;
  if (!origin) throw new AuthError("Portal API is not configured.", 503);
  await requireSalesAdmin();
  const [method, path] = ADD_ON_ROUTES[action];
  const response = await fetch(`${origin.replace(/\/$/, "")}/api/${path}`, {
    method, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20000), body: JSON.stringify(body),
    headers: { "Content-Type": "application/json", cookie: `token=${(await cookies()).get("token")?.value ?? ""}` },
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !result.success) throw new AuthError(result.message || "The portal is unavailable. Please try again.", response.status >= 400 ? response.status : 503);
  invalidateSalesCatalogueCache();
  return result.data;
}
