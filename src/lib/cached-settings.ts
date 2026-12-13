import "server-only";
import { cache } from "react";
import { settingsRepo } from "@/lib/repo";

/**
 * Request-scoped memoised site settings read for Server Components (header, footer, SEO, visuals, pages).
 * Mutation routes must continue using `settingsRepo.get()` directly so they never read stale data after a write.
 */
export const getCachedSettings = cache(() => settingsRepo.get());
