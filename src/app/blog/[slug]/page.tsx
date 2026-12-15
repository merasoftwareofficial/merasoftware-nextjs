import { formatIndiaDate } from "@/lib/date-time";
import Link from "@/components/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { cache } from "react";
import { BlogEngagement } from "@/components/blog/engagement";
import { ArticleReader } from "@/components/blog/article-reader";
import { ShareBar } from "@/components/blog/share-bar";
import { TrackedLink } from "@/components/blog/tracked-link";
import { ViewBeacon } from "@/components/blog/view-beacon";
import { RichContent, readingTime } from "@/components/editor/rich-content";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { FollowTopic } from "@/components/subscribe/follow-topic";
import { getSessionUser } from "@/lib/auth";
import { getCachedSettings } from "@/lib/cached-settings";
import { cloudinaryImageUrl } from "@/lib/cloudinary-url";
import { isReadable } from "@/lib/blog-rules";
import {
  canDeleteAnyComment,
  canModerateComment,
  commentsAccepted,
  effectiveMode,
  visibleStatuses,
  VOTER_COOKIE,
  voterKey,
} from "@/lib/comment-rules";
import { blogRepo, commentLikeRepo, commentRepo, reactionRepo, savedRepo, settingsRepo, userRepo } from "@/lib/repo";
import { shareButtons, shareUrl, shareVisible } from "@/lib/share-rules";
import { topicPath } from "@/lib/topic-slug";
import { articleLd, breadcrumbLd, faqLd, jsonLd, ogImageUrl, SITE_NAME, SITE_URL } from "@/lib/structured-data";
import { formatViews, viewsVisible } from "@/lib/view-rules";

export const revalidate = false;
export function generateStaticParams() { return []; }

type Params = { params: Promise<{ slug: string }> };

/** The metadata and the page both need the post; cache() makes it one read per request. */
const getPost = cache((slug: string) => blogRepo.findBySlug(slug));

export async function generateMetadata({ params }: Params) {
  const { slug } = await params;
  const post = await getPost(slug);
  if (!post) return { title: "Article" };

  // A post is its own canonical unless the editor says it first appeared elsewhere.
  const canonical = post.seo?.canonical || `${SITE_URL}/blog/${post.slug}`;
  // Without a featured image, the generated one (app/og/route.tsx) keeps shares from showing no picture.
  const image = post.featuredImage?.url
    ? { url: post.featuredImage.url, alt: post.featuredImage.alt || post.title }
    : { url: ogImageUrl(post.seo?.title || post.title, post.category), width: 1200, height: 630, alt: post.title };

  return {
    title: post.seo?.title || post.title,
    description: post.seo?.description || post.excerpt,
    alternates: { canonical },
    // Members-only, private and unlisted posts must never be indexed, and a
    // community post stays out of the index until a moderator allows it.
    robots: post.noIndex || post.visibility !== "public" ? { index: false, follow: false } : undefined,
    openGraph: {
      title: post.seo?.title || post.title,
      description: post.seo?.description || post.excerpt,
      type: "article",
      url: canonical,
      siteName: SITE_NAME,
      publishedTime: post.publishedAt,
      authors: [post.authorName],
      images: [image],
    },
    twitter: { card: "summary_large_image", title: post.seo?.title || post.title, description: post.seo?.description || post.excerpt, images: [image.url] },
  };
}

function when(value?: string) {
  if (!value) return "";
  return formatIndiaDate(value, { day: "numeric", month: "long", year: "numeric" });
}

export default async function Article({ params }: Params) {
  const { slug } = await params;
  const post = await getPost(slug);

  if (!post) notFound();

  const isPublicPublished = post.status === "published" && post.visibility === "public";
  // Only non-public or unpublished posts read session cookies on the server;
  // public published posts stay CDN-cached with 0 Fluid CPU for guests and crawlers.
  const viewer = isPublicPublished ? null : await getSessionUser();

  if (!isPublicPublished && !isReadable(post, viewer)) {
    // Members-only content asks for a login; everything else is simply hidden.
    if (post.visibility === "members" && post.status === "published") {
      return (
        <>
          <SiteHeader />
          <main className="article">
            <article className="article-inner">
              <p className="eyebrow">
                <i /> MEMBERS ONLY
              </p>
              <h1>{post.title}</h1>
              <p className="lead">{post.excerpt}</p>
              <div className="admin-empty">
                This article is for signed-in members.{" "}
                <Link className="text-link" href={`/login?next=/blog/${post.slug}`}>
                  Sign in to read it <span>→</span>
                </Link>
              </div>
            </article>
          </main>
          <SiteFooter />
        </>
      );
    }
    notFound();
  }

  const [author, candidates, settings, comments] = await Promise.all([
    userRepo.findById(post.authorId),
    blogRepo.listCards({ type: post.type, status: "published", visibility: "public", limit: 30 }),
    getCachedSettings(),
    commentRepo.listByBlog(post._id, isPublicPublished ? ["visible"] : visibleStatuses(viewer, post)),
  ]);

  let serverViewer:
    | {
        signedIn: boolean;
        viewerId: string | null;
        canModerate: boolean;
        canDeleteAny: boolean;
        helpful: boolean;
        insightful: boolean;
        saved: boolean;
        comments: typeof comments;
        liked: string[];
      }
    | undefined;

  if (!isPublicPublished) {
    const [myReactions, savedRow, cookieStore] = await Promise.all([
      viewer ? reactionRepo.listByUser(viewer._id, [post._id]) : Promise.resolve([]),
      viewer ? savedRepo.find(viewer._id, post._id) : Promise.resolve(null),
      cookies(),
    ]);
    const voter = voterKey(viewer, cookieStore.get(VOTER_COOKIE)?.value);
    const likedComments = voter && comments.length ? await commentLikeRepo.likedBy(voter, comments.map(comment => comment._id)) : [];
    serverViewer = {
      signedIn: !!viewer,
      viewerId: viewer?._id ?? null,
      canModerate: canModerateComment(viewer),
      canDeleteAny: canDeleteAnyComment(viewer),
      helpful: myReactions.some(row => row.reaction === "helpful"),
      insightful: myReactions.some(row => row.reaction === "insightful"),
      saved: !!savedRow,
      comments,
      liked: likedComments,
    };
  }

  // Related posts stay within the same kind of content: an official article
  // suggests articles, a community post suggests community work.
  //
  // Ranked rather than filtered, because a category match alone left posts
  // with no category showing nothing. A shared category is the strongest
  // signal, then each shared tag, then recency as the tie-break. Anything
  // scoring zero is only used to fill the row when there is nothing better.
  // Among equal scores the more-read post comes first, then the newer one.
  // noIndex stays a check here: posts saved before the field existed lack it,
  // and a `noIndex: false` query would drop them.
  const pool = candidates.filter(item => item._id !== post._id && !item.noIndex);

  const score = (item: (typeof pool)[number]) => {
    let value = 0;
    if (post.category && item.category === post.category) value += 3;
    value += item.tags.filter(tag => post.tags.includes(tag)).length;
    return value;
  };

  const related = pool
    .map(item => ({ item, value: score(item) }))
    .sort((a, b) => b.value - a.value || (b.item.viewCount ?? 0) - (a.item.viewCount ?? 0))
    .slice(0, 3)
    .map(entry => entry.item);

  // Structured data only where the page is genuinely public and indexable.
  // Describing a noindex or members-only post to a crawler contradicts what it
  // is allowed to show, and a staff preview of an unpublished post is not an
  // article the web has.
  const indexable = post.status === "published" && post.visibility === "public" && !post.noIndex;
  const section = post.type === "official" ? ["Insights", "/blog"] : post.type === "discussion" ? ["Discussions", "/discussions"] : ["Community", "/community"];

  return (
    <>
      {indexable ? (
        <>
          <script type="application/ld+json" dangerouslySetInnerHTML={jsonLd(articleLd(post, author, settings.organization))} />
          {faqLd(post) ? <script type="application/ld+json" dangerouslySetInnerHTML={jsonLd(faqLd(post)!)} /> : null}
          <script
            type="application/ld+json"
            dangerouslySetInnerHTML={jsonLd(
              breadcrumbLd([
                ["Home", "/"],
                [section[0], section[1]],
                [post.title, `/blog/${post.slug}`],
              ]),
            )}
          />
        </>
      ) : null}
      <SiteHeader />
      <main className="article">
        <article className="article-inner">
          {/* The whole article, read one screen at a time in a card (article-reader.tsx). */}
          <ArticleReader blogId={post._id} crumb={`${post.category ?? (post.type === "official" ? "Insights" : post.type)} · ${readingTime(post.content)}`} title={post.title}>
            <header className="reader-intro">
              <div className="eyebrow-row">
                <p className="eyebrow">
                  <i /> {post.category?.toUpperCase() ?? (post.type === "official" ? "INSIGHTS" : post.type.toUpperCase())}
                </p>
                {post.status === "published" ? <FollowTopic name={post.category} prompt /> : null}
              </div>
              <h1 className={post.titleSize === "medium" ? "title-medium" : undefined}>{post.title}</h1>
              <p className="article-meta">
                {when(post.publishedAt)} · {readingTime(post.content)} ·{" "}
                {author ? (
                  <Link className="text-link" href={`/members/${author.username}`}>
                    {post.authorName}
                  </Link>
                ) : (
                  post.authorName
                )}
                {post.status === "published" && viewsVisible(post, settings) ? ` · ${formatViews(post.viewCount ?? 0)}` : null}
              </p>
              {post.status !== "published" ? (
                <p className="preview-flag">Preview — this post is {post.status} and not public yet.</p>
              ) : null}
              <p className="lead">{post.excerpt}</p>
              {post.featuredImage?.url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img className="article-image" src={cloudinaryImageUrl(post.featuredImage.url, 1400)} alt={post.featuredImage.alt} />
              ) : null}
            </header>
            <RichContent content={post.content} contents={post.contents ?? "auto"} faqs={post.faqs} />
          </ArticleReader>
          {post.status === "published" ? <ViewBeacon blogId={post._id} /> : null}
          {/* Without scripts the card cannot turn pages, so it shows the whole article instead. */}
          <noscript>
            <style dangerouslySetInnerHTML={{ __html: ".reader{height:auto!important}.reader-arrow,.reader-pageno,.reader-progress,.reader-dots,.reader-end{display:none!important}" }} />
          </noscript>

          {post.tags.length ? (
            <div className="article-tags">
              {post.tags.map(tag => (
                <Link key={tag} href={topicPath(tag)}>
                  #{tag}
                </Link>
              ))}
            </div>
          ) : null}

          {shareVisible(post, settings) ? (
            <ShareBar blogId={post._id} title={post.title} url={shareUrl(post)} buttons={shareButtons(post, settings)} />
          ) : null}

          <BlogEngagement
            blogId={post._id}
            slug={post.slug}
            helpfulCount={post.helpfulCount}
            insightfulCount={post.insightfulCount}
            initialComments={comments}
            accepting={commentsAccepted(post, settings)}
            moderated={effectiveMode(post, settings) === "moderated"}
            serverViewer={serverViewer}
          />
        </article>

        {related.length ? (
          <section className="content-section section-soft"><div className="container">
            <div className="section-top">
              <p className="eyebrow">
                <i /> RELATED READING
              </p>
            </div>
            <div className="post-grid" style={{ marginTop: 32 }}>
              {related.map(item => (
                <TrackedLink className="post-card" from={post._id} to={item._id} placement="related" href={`/blog/${item.slug}`} key={item._id}>
                  <div className="post-copy">
                    <span>{item.category ?? "Insights"}</span>
                    <h3>{item.title}</h3>
                    <p>{item.excerpt}</p>
                  </div>
                </TrackedLink>
              ))}
            </div>
          </div></section>
        ) : null}
      </main>
      <SiteFooter />
    </>
  );
}
