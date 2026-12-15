import { formatIndiaDate } from "@/lib/date-time";
import { PostListing } from "@/components/blog/post-listing";
import { PageHero } from "@/components/page-hero";
import { loadPageVisuals } from "@/lib/section-visuals";
import { SiteFooter } from "@/components/site-footer";
import { SiteHeader } from "@/components/site-header";
import { NotifyStrip } from "@/components/subscribe/notify-strip";
import { robotsFor } from "@/lib/indexability";
import { listingIndexable } from "@/lib/indexable-posts";
import { blogRepo, viewRepo } from "@/lib/repo";
import { getCachedSettings } from "@/lib/cached-settings";
import { breadcrumbLd, jsonLd, organisationLd } from "@/lib/structured-data";
import { dayKey } from "@/lib/view-rules";

export const revalidate = false;

/** Indexed while it lists an indexable article. */
export async function generateMetadata() {
  return {
    title: "Insights",
    description: "Clear thinking about websites, search and growth from Mera Software.",
    robots: robotsFor(await listingIndexable("official")),
  };
}

function when(value?: string) {
  if (!value) return "";
  return formatIndiaDate(value, { day: "numeric", month: "long", year: "numeric" });
}

export default async function BlogPage() {
  const [visuals, posts, { organization }] = await Promise.all([
    loadPageVisuals("blog"),
    blogRepo.listCards({ type: "official", status: "published", visibility: "public" }),
    getCachedSettings(),
  ]);

  // Most-read articles of the last 7 days (today and the six before), drawn from
  // the same list so nothing hidden can surface.
  let popular: { _id: string; slug: string; title: string; category?: string }[] = [];
  if (posts.length) {
    const week = await viewRepo.sumSince(dayKey(6), posts.map(post => post._id));
    popular = posts
      .filter(post => (week[post._id] ?? 0) > 0)
      .sort((a, b) => week[b._id] - week[a._id])
      .slice(0, 3)
      .map(post => ({ _id: post._id, slug: post.slug, title: post.title, category: post.category }));
  }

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
      <script type="application/ld+json" dangerouslySetInnerHTML={jsonLd(organisationLd(organization))} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={jsonLd(
          breadcrumbLd([
            ["Home", "/"],
            ["Insights", "/blog"],
          ]),
        )}
      />
      <SiteHeader />
      <main>
        <PageHero
          eyebrow="INSIGHTS"
          title="Simple guides for your business online."
          text="Understand business profiles, websites, social media and digital tools. Practical advice for business owners, including those just getting started."
          visual={visuals["blog.hero"]}
        />
        <section className="content-section section-soft">
          <div className="container">
            <PostListing posts={items} popular={popular} variant="blog" />
          </div>
        </section>
        <NotifyStrip />
      </main>
      <SiteFooter />
    </>
  );
}
