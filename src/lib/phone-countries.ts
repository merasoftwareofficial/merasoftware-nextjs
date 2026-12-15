import "server-only";
import { portalApiRequest } from "@/lib/portal-api";
import { SALES_CATALOGUE_TAG } from "@/lib/sales-catalogue-server";
import type { PhoneCountry } from "@/components/phone-field";

// The portal backend owns the list and validates numbers (backend helpers/phoneNumber.js).
// If it cannot be reached, India stays available so the form still renders.
const FALLBACK: PhoneCountry[] = [{ code: "+91", label: "India", digits: 10 }];

export async function phoneCountries(): Promise<PhoneCountry[]> {
  try {
    const rows = await portalApiRequest<PhoneCountry[]>("Phone countries", "/api/phone-countries", "GET", {}, undefined, { revalidate: false, tags: [SALES_CATALOGUE_TAG], timeoutMs: 5000 });
    return rows?.length ? rows : FALLBACK;
  } catch {
    return FALLBACK;
  }
}
