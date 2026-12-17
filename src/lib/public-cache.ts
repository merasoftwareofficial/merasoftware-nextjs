import "server-only";
import { revalidatePath } from "next/cache";

const CORE_PUBLIC_PATHS = [
  "/",
  "/about",
  "/contact",
  "/terms",
  "/services",
  "/offers",
  "/plans",
  "/work",
  "/blog",
  "/community",
  "/discussions",
  "/subscribe",
  "/sitemap.xml",
] as const;

/**
 * Purges Vercel's ISR/route cache for public marketing and listing pages after an admin save.
 * Safe no-op when called outside a Next.js request context (e.g. unit tests).
 */
export function invalidatePublicPages(...extraPaths: string[]) {
  try {
    for (const path of CORE_PUBLIC_PATHS) revalidatePath(path);
    for (const path of extraPaths) if (path) revalidatePath(path);
    revalidatePath("/services/[slug]", "page");
    revalidatePath("/offers/[slug]", "page");
    revalidatePath("/packages/[slug]", "page");
    revalidatePath("/package/[id]", "page");
    revalidatePath("/package/[id]/customize", "page");
    revalidatePath("/plans/[plan]", "page");
    revalidatePath("/work/[slug]", "page");
    revalidatePath("/blog/[slug]", "page");
    revalidatePath("/topics/[slug]", "page");
    revalidatePath("/members/[username]", "page");
  } catch { /* Outside Next.js request context (e.g. unit tests). */ }
}

/** Purges a single public path (e.g. one blog post after a comment or reaction) without touching other pages. */
export function invalidatePublicPath(path: string) {
  try {
    if (path) revalidatePath(path);
  } catch { /* Outside Next.js request context (e.g. unit tests). */ }
}
