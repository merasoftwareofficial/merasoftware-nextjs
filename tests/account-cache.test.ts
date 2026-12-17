import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
  accountHref,
  accountNavItems,
  accountOverviewCards,
  accountSectionOf,
} from "../src/app/account/account-sections";
import {
  ACCOUNT_OFFERS_KEY,
  ACCOUNT_PURCHASES_KEY,
  ACCOUNT_SESSION_KEY,
  clearAccountCache,
  ensureAccountCacheOwner,
  getAccountCache,
  invalidateAccountSection,
  loadAccountOffers,
  loadAccountOverview,
  loadAccountPosts,
  loadAccountPurchases,
} from "../src/lib/account-cache";
import { clearClientCache, getClientCache, isClientCacheValid, setClientCache } from "../src/lib/client-cache";

describe("account-sections SSOT", () => {
  it("normalizes unknown sections to overview and builds clean URLs", () => {
    assert.equal(accountSectionOf(null), "overview");
    assert.equal(accountSectionOf("unknown"), "overview");
    assert.equal(accountSectionOf("offers"), "offers");
    assert.equal(accountHref("overview"), "/account");
    assert.equal(accountHref("purchases"), "/account?section=purchases");
    assert.equal(accountHref("purchases", { new: "abc" }), "/account?section=purchases&new=abc");
  });

  it("hides My purchases for non-customers", () => {
    assert.equal(accountNavItems(false).some(item => item.id === "purchases"), false);
    assert.equal(accountOverviewCards(false).some(item => item.id === "purchases"), false);
    assert.equal(accountNavItems(true).some(item => item.id === "purchases"), true);
    assert.equal(accountOverviewCards(true).some(item => item.id === "purchases"), true);
  });
});

describe("account-cache SSOT", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    clearClientCache();
    ensureAccountCacheOwner(null);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    clearClientCache();
  });

  it("caches session, purchases, and offers independently with zero repeat fetches", async () => {
    let overviewCalls = 0;
    let purchaseCalls = 0;
    let offerCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/account/overview")) {
        overviewCalls++;
        return new Response(
          JSON.stringify({
            user: { _id: "u1", username: "sandeep", displayName: "Sandeep", email: "s@example.com", role: "member" },
            isClient: true,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/my-purchases")) {
        purchaseCalls++;
        return new Response(
          JSON.stringify({
            purchases: [{ id: "o1", kind: "plan", name: "SEO", status: "Active", code: "plan_active", tone: "active", boughtAt: null, href: "/p" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      offerCalls++;
      return new Response(
        JSON.stringify({ reservations: [], serverNow: "2026-12-18T00:00:00.000Z" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const overview = await loadAccountOverview();
    const purchases = await loadAccountPurchases();
    const offers = await loadAccountOffers();

    const overviewAgain = await loadAccountOverview();
    const purchasesAgain = await loadAccountPurchases();
    const offersAgain = await loadAccountOffers();

    assert.equal(overview.user.username, "sandeep");
    assert.equal(overviewAgain.user.username, "sandeep");
    assert.equal(purchases.length, 1);
    assert.equal(purchasesAgain.length, 1);
    assert.equal(offers.reservations.length, 0);
    assert.equal(offersAgain.reservations.length, 0);
    assert.equal(overviewCalls, 1);
    assert.equal(purchaseCalls, 1);
    assert.equal(offerCalls, 1);
  });

  it("invalidates only the mutated section without flashing stale entries", async () => {
    let postCalls = 0;
    globalThis.fetch = (async () => {
      postCalls++;
      return new Response(
        JSON.stringify({
          posts: [{ _id: `p${postCalls}`, slug: "hello", title: "Hello", excerpt: "Excerpt", type: "community", status: "draft", authorId: "u1", canEdit: true, canDelete: true }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    setClientCache(ACCOUNT_SESSION_KEY, { user: { _id: "u1", username: "u1", displayName: "U1", email: "u1@example.com", role: "member" }, isClient: false });
    const first = await loadAccountPosts();
    assert.equal(first[0]._id, "p1");
    assert.equal(postCalls, 1);

    // Cached second call does not hit network.
    const cached = await loadAccountPosts();
    assert.equal(cached[0]._id, "p1");
    assert.equal(postCalls, 1);

    // Invalidating posts marks posts dirty while leaving session valid.
    invalidateAccountSection("posts");
    assert.equal(isClientCacheValid(ACCOUNT_SESSION_KEY), true);
    const refreshed = await loadAccountPosts();
    assert.equal(refreshed[0]._id, "p2");
    assert.equal(postCalls, 2);
  });

  it("clears all account keys on user switch while leaving admin cache intact", () => {
    setClientCache("sales:catalogue", { ok: true }, { domain: "sales" });
    ensureAccountCacheOwner("alice");
    setClientCache(ACCOUNT_PURCHASES_KEY, [{ id: "1" }]);
    setClientCache(ACCOUNT_OFFERS_KEY, { reservations: [], serverNow: "2026-12-18T00:00:00.000Z" });

    assert.ok(getAccountCache(ACCOUNT_PURCHASES_KEY));
    ensureAccountCacheOwner("bob");

    assert.equal(getAccountCache(ACCOUNT_PURCHASES_KEY), null);
    assert.equal(getAccountCache(ACCOUNT_OFFERS_KEY), null);
    assert.deepEqual(getClientCache("sales:catalogue")?.data, { ok: true });

    clearAccountCache();
    assert.deepEqual(getClientCache("sales:catalogue")?.data, { ok: true });
  });
});
