import { formatIndiaDate } from "@/lib/date-time";
import Link from "@/components/link";
import { PostListing } from "@/components/blog/post-listing";
import { PageHero } from "@/components/page-hero";
import { loadPageVisuals } from "@/lib/section-visuals";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { robotsFor } from "@/lib/indexability";
import { listingIndexable } from "@/lib/indexable-posts";
import { blogRepo } from "@/lib/repo";

export const revalidate = false;

/** Indexed while it lists an indexable post. */
export async function generateMetadata() {
  return {
    title: "Community",
    description: "Practical articles written by Mera Software members and approved by our moderators.",
    robots: robotsFor(await listingIndexable("community")),
  };
}

function when(value?: string) {
  if (!value) return "";
  return formatIndiaDate(value, { day: "numeric", month: "long", year: "numeric" });
}

/**
 * Approved member articles. Only published public community posts appear, and unlisted
 * ones are reachable by link but never listed — the same rule /blog follows.
 */
export default async function Community() {
  const [visuals, posts] = await Promise.all([
    loadPageVisuals("community"),
    blogRepo.listCards({ type: "community", status: "published", visibility: "public" }),
  ]);

  const items = posts.map(post => ({
    _id: post._id,
    slug: post.slug,
    title: post.title,
    excerpt: post.excerpt,
    category: post.category,
    tags: post.tags,
    authorName: post.authorName,
    publishedLabel: when(post.publishedAt),
    featuredImage: post.featuredImage?.url ? { url: post.featuredImage.url, alt: post.featuredImage.alt } : undefined,
  }));

  return (
    <>
      <SiteHeader />
      <main>
        <PageHero
          eyebrow="MERA COMMUNITY"
          title="Learn from other business owners."
          text="Read and share practical experiences about taking a business online, using digital tools and reaching customers. Posts are reviewed before publication."
          visual={visuals["community.hero"]}
        />
        <section className="content-section section-soft">
          <div className="container">
            <div className="hub-quick-row" aria-label="Community sections">
              <Link className="hub-quick-box" href="/blog">
                <strong>Blog &amp; Insights</strong>
                <span>Official guides &amp; updates →</span>
              </Link>
              <Link className="hub-quick-box" href="/discussions">
                <strong>Discussions</strong>
                <span>Browse community topics →</span>
              </Link>
              <Link className="hub-quick-box" href="/community/write">
                <strong>Write a Post</strong>
                <span>Share your experience →</span>
              </Link>
            </div>
            <PostListing
              posts={items}
              variant="community"
              headerSlot={
                <div className="section-top">
                  <p className="eyebrow">
                    <i /> COMMUNITY ARTICLES
                  </p>
                  <Link className="button button-dark" href="/community/write">
                    Write a post <span>→</span>
                  </Link>
                </div>
              }
            />
          </div>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
