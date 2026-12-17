"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import Link from "@/components/link";
import { DeleteDraft } from "@/app/account/posts/delete-draft";
import {
  accountHref,
  accountNavItems,
  accountOverviewCards,
  accountSectionMeta,
  accountSectionOf,
} from "@/app/account/account-sections";
import { AccountSignOutButton } from "@/components/account-signout-button";
import styles from "@/components/account-navigation.module.css";
import { InlineLoader, useNavigate } from "@/components/loading/navigation";
import { AccountLiveLine, MyPurchases } from "@/components/my-purchases";
import { MyOffers } from "@/components/offer-reservations";
import { PageHero } from "@/components/page-hero";
import { PreferencesForm } from "@/components/subscribe/preferences-form";
import { SubscribeForm } from "@/components/subscribe/subscribe-form";
import {
  ACCOUNT_NOTIFICATIONS_KEY,
  ACCOUNT_POSTS_KEY,
  ACCOUNT_SAVED_KEY,
  ACCOUNT_SESSION_KEY,
  clearAccountCache,
  ensureAccountCacheOwner,
  getAccountCache,
  invalidateAccountSection,
  loadAccountNotifications,
  loadAccountOverview,
  loadAccountPosts,
  loadAccountSaved,
  type AccountNotificationsPayload,
  type AccountPostItem,
  type AccountSavedItem,
  type AccountSessionPayload,
} from "@/lib/account-cache";
import { getClientCacheVersion, subscribeClientCache } from "@/lib/client-cache";
import { formatIndiaDate } from "@/lib/date-time";
import { notifySessionChanged, primeHeaderSession, useHeaderSession } from "@/lib/header-session";
import type { BlogStatus } from "@/lib/repo/types";
import { useSearchParams } from "next/navigation";

const STATUS_LABEL: Record<BlogStatus, string> = {
  draft: "Draft",
  pending: "Waiting for review",
  published: "Published",
  scheduled: "Scheduled",
  rejected: "Rejected",
  archived: "Archived",
};

const serverVersion = () => 0;

function postEditHref(post: AccountPostItem) {
  return post.type === "official" ? `/admin/blog/${post.slug}/edit` : `/community/write?edit=${post.slug}`;
}

export function AccountShell({ portalApiUrl }: { portalApiUrl: string }) {
  useSyncExternalStore(subscribeClientCache, getClientCacheVersion, serverVersion);
  const searchParams = useSearchParams();
  const router = useNavigate();
  const { mounted, session } = useHeaderSession();

  const rawSection = searchParams?.get("section");
  const section = accountSectionOf(rawSection);
  const freshOrder = searchParams?.get("new");
  const newOrderId = freshOrder && /^[a-f\d]{24}$/i.test(freshOrder) ? freshOrder : undefined;

  const meta = accountSectionMeta(section);
  const sessionCached = getAccountCache<AccountSessionPayload>(ACCOUNT_SESSION_KEY);
  const postsCached = getAccountCache<AccountPostItem[]>(ACCOUNT_POSTS_KEY);
  const savedCached = getAccountCache<AccountSavedItem[]>(ACCOUNT_SAVED_KEY);
  const notificationsCached = getAccountCache<AccountNotificationsPayload>(ACCOUNT_NOTIFICATIONS_KEY);

  const [sessionError, setSessionError] = useState("");
  const [postsError, setPostsError] = useState("");
  const [savedError, setSavedError] = useState("");
  const [notificationsError, setNotificationsError] = useState("");
  const authProbeRef = useRef(false);

  const handleAuthError = useCallback(() => {
    clearAccountCache();
    notifySessionChanged();
    const current = typeof window !== "undefined" ? `${window.location.pathname}${window.location.search}` : "/account";
    router.replace(`/login?next=${encodeURIComponent(current)}`);
  }, [router]);

  const softNavigate = useCallback((event: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (`${window.location.pathname}${window.location.search}` === href) return;
    window.history.pushState(null, "", href);
  }, []);

  // Verify session once if client cache shows guest (handles cross-subdomain portal login).
  useEffect(() => {
    if (!mounted) return;
    ensureAccountCacheOwner(session.user?.username ?? null);
    if (session.user) {
      authProbeRef.current = false;
      return;
    }
    if (authProbeRef.current) return;
    authProbeRef.current = true;
    let active = true;
    void primeHeaderSession().then(verified => {
      if (!active) return;
      if (!verified?.user) {
        const current = `${window.location.pathname}${window.location.search}`;
        router.replace(`/login?next=${encodeURIComponent(current || "/account")}`);
      }
    });
    return () => { active = false; };
  }, [mounted, session.user, router]);

  // Load account session (and live overview lines when opening overview cold).
  useEffect(() => {
    if (!mounted || !session.user || sessionCached) return;
    const includeLive = section === "overview";
    let active = true;
    void loadAccountOverview({ includeLive }).then(
      () => { if (active) setSessionError(""); },
      err => {
        if (!active) return;
        if (err instanceof Error && err.name === "AccountAuthError") {
          handleAuthError();
          return;
        }
        setSessionError(err instanceof Error ? err.message : "Could not load your account.");
      },
    );
    return () => { active = false; };
  }, [mounted, session.user, section, sessionCached, handleAuthError]);

  // Non-customers cannot open My purchases.
  useEffect(() => {
    if (section === "purchases" && sessionCached && !sessionCached.isClient) {
      window.history.replaceState(null, "", "/account");
    }
  }, [section, sessionCached]);

  const reloadPosts = useCallback(async (force = false) => {
    try {
      await loadAccountPosts(force);
      setPostsError("");
    } catch (err) {
      if (err instanceof Error && err.name === "AccountAuthError") {
        handleAuthError();
        return;
      }
      setPostsError(err instanceof Error ? err.message : "Could not load your posts");
    }
  }, [handleAuthError]);

  const reloadSaved = useCallback(async (force = false) => {
    try {
      await loadAccountSaved(force);
      setSavedError("");
    } catch (err) {
      if (err instanceof Error && err.name === "AccountAuthError") {
        handleAuthError();
        return;
      }
      setSavedError(err instanceof Error ? err.message : "Could not load saved posts");
    }
  }, [handleAuthError]);

  const reloadNotifications = useCallback(async (force = false) => {
    try {
      await loadAccountNotifications(force);
      setNotificationsError("");
    } catch (err) {
      if (err instanceof Error && err.name === "AccountAuthError") {
        handleAuthError();
        return;
      }
      setNotificationsError(err instanceof Error ? err.message : "Could not load notification preferences");
    }
  }, [handleAuthError]);

  // Load section data lazily when opened and not yet cached.
  useEffect(() => {
    if (!mounted || !session.user || !sessionCached) return;
    let active = true;
    if (section === "posts" && !postsCached) {
      void loadAccountPosts(false).then(
        () => { if (active) setPostsError(""); },
        err => {
          if (!active) return;
          if (err instanceof Error && err.name === "AccountAuthError") handleAuthError();
          else setPostsError(err instanceof Error ? err.message : "Could not load your posts");
        },
      );
    } else if (section === "saved" && !savedCached) {
      void loadAccountSaved(false).then(
        () => { if (active) setSavedError(""); },
        err => {
          if (!active) return;
          if (err instanceof Error && err.name === "AccountAuthError") handleAuthError();
          else setSavedError(err instanceof Error ? err.message : "Could not load saved posts");
        },
      );
    } else if (section === "notifications" && !notificationsCached) {
      void loadAccountNotifications(false).then(
        () => { if (active) setNotificationsError(""); },
        err => {
          if (!active) return;
          if (err instanceof Error && err.name === "AccountAuthError") handleAuthError();
          else setNotificationsError(err instanceof Error ? err.message : "Could not load notification preferences");
        },
      );
    }
    return () => { active = false; };
  }, [mounted, session.user, sessionCached, section, postsCached, savedCached, notificationsCached, handleAuthError]);

  const user = sessionCached?.user ?? null;
  const isClient = Boolean(sessionCached?.isClient);
  const staff = Boolean(user && user.role !== "member");

  return (
    <main className={styles.page}>
      <PageHero eyebrow={meta.hero.eyebrow} title={meta.hero.title} text={meta.hero.text} />
      <section className="content-section section-soft">
        <div className="container">
          {!mounted || !session.user || (!user && !sessionError) ? (
            <p className="admin-empty" role="status">
              <InlineLoader />
              Loading your account…
            </p>
          ) : sessionError && !user ? (
            <p role="alert" className="admin-empty">
              {sessionError}{" "}
              <button
                type="button"
                className="text-link"
                onClick={() => {
                  setSessionError("");
                  void loadAccountOverview({ includeLive: section === "overview", force: true }).catch(err => {
                    if (err instanceof Error && err.name === "AccountAuthError") handleAuthError();
                    else setSessionError(err instanceof Error ? err.message : "Could not load your account.");
                  });
                }}
              >
                Retry
              </button>
            </p>
          ) : user ? (
            <>
              <nav className={styles.navigation} aria-label="My Account">
                {accountNavItems(isClient).map(item => {
                  const href = accountHref(item.id);
                  return (
                    <Link
                      key={item.id}
                      href={href}
                      aria-current={section === item.id ? "page" : undefined}
                      onClick={event => softNavigate(event, href)}
                    >
                      {item.label}
                    </Link>
                  );
                })}
              </nav>

              {section !== "overview" ? (
                <div className={`back-step-bar ${styles.mobileBackBar}`}>
                  <Link
                    className="back-step-link"
                    href="/account"
                    onClick={event => softNavigate(event, "/account")}
                  >
                    <span aria-hidden="true">←</span> Back to Account
                  </Link>
                </div>
              ) : null}

              {section === "overview" ? (
                <>
                  {staff ? (
                    <div className={`${styles.actions} ${styles.mobileOnly}`}>
                      <Link className={styles.outlineButton} href="/admin">
                        Control Panel <span aria-hidden="true">→</span>
                      </Link>
                    </div>
                  ) : null}

                  <div className={styles.grid}>
                    {accountOverviewCards(isClient).map(item => {
                      const href = accountHref(item.id);
                      return (
                        <Link
                          className={styles.card}
                          key={item.id}
                          href={href}
                          onClick={event => softNavigate(event, href)}
                        >
                          <h2>
                            <span>{item.label}</span>
                            <span className={styles.cardArrow} aria-hidden="true">→</span>
                          </h2>
                          <p>{item.description}</p>
                          {item.liveKind ? <AccountLiveLine kind={item.liveKind} /> : null}
                        </Link>
                      );
                    })}
                  </div>

                  <div className={styles.mobileSignOutWrap}>
                    <AccountSignOutButton
                      portalApiUrl={portalApiUrl}
                      className={styles.signOutButton}
                    />
                  </div>
                </>
              ) : null}

              {section === "purchases" && isClient ? (
                <MyPurchases newOrderId={newOrderId} onAuthError={handleAuthError} />
              ) : null}

              {section === "profile" ? (
                <div className={styles.grid}>
                  <div className={styles.card}>
                    <h2>{user.displayName}</h2>
                    <p>@{user.username}</p>
                  </div>
                  {user.email ? (
                    <div className={styles.card}>
                      <h2>Email</h2>
                      <p>{user.email}</p>
                    </div>
                  ) : null}
                  <div className={styles.card}>
                    <h2>Role</h2>
                    <p style={{ textTransform: "capitalize" }}>{user.role}</p>
                  </div>
                  {user.createdAt ? (
                    <div className={styles.card}>
                      <h2>Member since</h2>
                      <p>{formatIndiaDate(user.createdAt, { day: "numeric", month: "short", year: "numeric" })}</p>
                    </div>
                  ) : null}
                  {user.bio ? (
                    <div className={styles.card}>
                      <h2>Bio</h2>
                      <p>{user.bio}</p>
                    </div>
                  ) : null}
                  <Link className={styles.card} href={`/members/${user.username}`}>
                    <h2>
                      <span>Public profile</span>
                      <span className={styles.cardArrow} aria-hidden="true">↗</span>
                    </h2>
                    <p>See how your profile and published posts appear to visitors.</p>
                  </Link>
                </div>
              ) : null}

              {section === "posts" ? (
                <>
                  <div className={styles.actions}>
                    <Link className="button button-dark" href="/community/write">
                      Write a post <span aria-hidden="true">→</span>
                    </Link>
                  </div>
                  {postsError ? (
                    <p role="alert" className="admin-empty">
                      {postsError}{" "}
                      <button type="button" className="text-link" onClick={() => void reloadPosts(true)}>
                        Retry
                      </button>
                    </p>
                  ) : !postsCached ? (
                    <p className="admin-empty" role="status">
                      <InlineLoader />
                      Loading your posts…
                    </p>
                  ) : postsCached.length === 0 ? (
                    <div className="admin-empty">
                      <b>No posts yet.</b>
                      <br />
                      Write for the community and your drafts and submissions will appear here.
                    </div>
                  ) : (
                    <div className="my-posts">
                      {postsCached.map(post => (
                        <article className="my-post" key={post._id}>
                          <div className="my-post-meta">
                            <span className={`status ${post.status === "published" ? "status-live" : "status-draft"}`}>
                              {STATUS_LABEL[post.status]}
                            </span>
                            <small>
                              {post.type} · updated{" "}
                              {post.updatedAt
                                ? formatIndiaDate(post.updatedAt, { day: "numeric", month: "short", year: "numeric" })
                                : ""}
                            </small>
                          </div>
                          <h3>{post.title}</h3>
                          <p>{post.excerpt}</p>
                          {post.reviewNote && post.status !== "published" ? (
                            <p className="my-post-note">
                              <b>Moderator note:</b> {post.reviewNote}
                            </p>
                          ) : null}
                          <div className="my-post-actions">
                            {post.status === "published" ? (
                              <Link className="text-link" href={`/blog/${post.slug}`}>
                                View <span>→</span>
                              </Link>
                            ) : null}
                            {post.canEdit ? (
                              <Link className="text-link" href={postEditHref(post)}>
                                Edit <span>→</span>
                              </Link>
                            ) : null}
                            {post.canDelete ? (
                              <DeleteDraft
                                id={post._id}
                                onDeleted={() => {
                                  invalidateAccountSection("posts");
                                  void reloadPosts(true);
                                }}
                              />
                            ) : null}
                          </div>
                        </article>
                      ))}
                    </div>
                  )}
                </>
              ) : null}

              {section === "offers" ? <MyOffers onAuthError={handleAuthError} /> : null}

              {section === "saved" ? (
                savedError ? (
                  <p role="alert" className="admin-empty">
                    {savedError}{" "}
                    <button type="button" className="text-link" onClick={() => void reloadSaved(true)}>
                      Retry
                    </button>
                  </p>
                ) : !savedCached ? (
                  <p className="admin-empty" role="status">
                    <InlineLoader />
                    Loading saved posts…
                  </p>
                ) : savedCached.length === 0 ? (
                  <div className="admin-empty">
                    <b>Nothing saved yet.</b>
                    <br />
                    Use the Save button on any article and it will wait for you here.{" "}
                    <Link className="text-link" href="/blog">
                      Browse the blog <span>→</span>
                    </Link>
                  </div>
                ) : (
                  <div className="post-grid">
                    {savedCached.map(post => (
                      <Link className="post-card" href={`/blog/${post.slug}`} key={post._id}>
                        <div className="post-copy">
                          <span>{post.category ?? "Insights"}</span>
                          <h3>{post.title}</h3>
                          <p>{post.excerpt}</p>
                        </div>
                      </Link>
                    ))}
                  </div>
                )
              ) : null}

              {section === "notifications" ? (
                notificationsError ? (
                  <p role="alert" className="admin-empty">
                    {notificationsError}{" "}
                    <button type="button" className="text-link" onClick={() => void reloadNotifications(true)}>
                      Retry
                    </button>
                  </p>
                ) : !notificationsCached ? (
                  <p className="admin-empty" role="status">
                    <InlineLoader />
                    Loading notification settings…
                  </p>
                ) : notificationsCached.subscriber ? (
                  <PreferencesForm
                    key={`${notificationsCached.subscriber.emailStatus}:${notificationsCached.subscriber.categories.join(",")}:${notificationsCached.subscriber.offers}`}
                    topics={notificationsCached.topics}
                    email={notificationsCached.subscriber.email}
                    emailStatus={notificationsCached.subscriber.emailStatus}
                    categories={notificationsCached.subscriber.categories}
                    offers={notificationsCached.subscriber.offers}
                    pushKey={notificationsCached.pushKey}
                    onChanged={() => {
                      invalidateAccountSection("notifications");
                      void reloadNotifications(true);
                    }}
                  />
                ) : notificationsCached.pushKey || notificationsCached.mailOn || notificationsCached.preview ? (
                  <section className="subscribe-box subscribe-compact" aria-labelledby="subscribe-title">
                    <div className="subscribe-head">
                      <div>
                        <h2 id="subscribe-title">You have no notifications yet</h2>
                        <p className="subscribe-lead">
                          {notificationsCached.pushKey || notificationsCached.preview
                            ? "Pick the topics you like. We notify you only when a post on those goes live."
                            : "Choose topics for your email request. Our team reviews requests before sending a confirmation link."}
                        </p>
                      </div>
                    </div>
                    <SubscribeForm
                      topics={notificationsCached.topics}
                      email={user.email}
                      pushKey={notificationsCached.pushKey}
                      mailOn={notificationsCached.mailOn}
                      preview={notificationsCached.preview}
                      open
                      onChanged={() => {
                        invalidateAccountSection("notifications");
                        void reloadNotifications(true);
                      }}
                    />
                  </section>
                ) : (
                  <div className="admin-empty">
                    <b>Notifications are not available yet.</b>
                  </div>
                )
              ) : null}
            </>
          ) : null}
        </div>
      </section>
    </main>
  );
}
