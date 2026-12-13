"use client";

import { Suspense, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import Link from "@/components/link";
import { SearchBox } from "@/components/blog/search-box";
import { cloudinaryImageUrl } from "@/lib/cloudinary-url";

export interface ListingPostItem {
  _id: string;
  slug: string;
  title: string;
  excerpt: string;
  category?: string;
  tags: string[];
  authorName: string;
  publishedLabel: string;
  featuredImage?: { url: string; alt: string };
}

export interface PopularPostItem {
  _id: string;
  slug: string;
  title: string;
  category?: string;
}

type Variant = "blog" | "community";

function matchesTerm(post: ListingPostItem, lower: string) {
  return (
    post.title.toLowerCase().includes(lower) ||
    post.excerpt.toLowerCase().includes(lower) ||
    (post.category ?? "").toLowerCase().includes(lower) ||
    post.authorName.toLowerCase().includes(lower) ||
    post.tags.some(tag => tag.toLowerCase().includes(lower))
  );
}

function PostListingView({
  posts,
  popular = [],
  variant,
  term,
  headerSlot,
}: {
  posts: ListingPostItem[];
  popular?: PopularPostItem[];
  variant: Variant;
  term: string;
  headerSlot?: ReactNode;
}) {
  const isBlog = variant === "blog";
  const action = isBlog ? "/blog" : "/community";
  const placeholder = isBlog ? "Search articles" : "Search community posts";
  const lower = term.toLowerCase();
  const visible = lower ? posts.filter(post => matchesTerm(post, lower)) : posts;

  return (
    <>
      <Suspense fallback={null}>
        <SearchBox action={action} placeholder={placeholder} />
      </Suspense>

      {isBlog && !term && popular.length > 0 ? (
        <section className="popular-week" aria-labelledby="popular-week-title">
          <p className="eyebrow" id="popular-week-title">
            <i /> POPULAR THIS WEEK
          </p>
          <ol>
            {popular.map(post => (
              <li key={post._id}>
                <Link href={`/blog/${post.slug}`}>
                  <b>{post.title}</b>
                  <span>{post.category ?? "Insights"}</span>
                </Link>
              </li>
            ))}
          </ol>
        </section>
      ) : null}

      {term ? (
        <p className="search-summary">
          {visible.length === 0
            ? `Nothing found for “${term}”.`
            : `${visible.length} ${
                isBlog
                  ? visible.length === 1 ? "article" : "articles"
                  : visible.length === 1 ? "post" : "posts"
              } for “${term}”.`}
        </p>
      ) : null}

      {headerSlot}

      {visible.length === 0 ? (
        <div className="admin-empty" style={isBlog ? undefined : { marginTop: 40 }}>
          <b>
            {term
              ? isBlog ? "No articles match that search." : "No community articles match that search."
              : isBlog ? "No articles published yet." : "No community articles yet."}
          </b>
          <br />
          {term ? (
            <>
              Try a different word, or{" "}
              <Link className="text-link" href={action}>
                {isBlog ? "see every article" : "see every post"} <span>→</span>
              </Link>
            </>
          ) : isBlog ? (
            "New articles will appear here as soon as they are published."
          ) : (
            "Members can submit an article for review; approved posts appear here."
          )}
        </div>
      ) : (
        <div className="post-grid" style={isBlog ? undefined : { marginTop: 32 }}>
          {visible.map(post => (
            <Link className="post-card" href={`/blog/${post.slug}`} key={post._id}>
              {post.featuredImage?.url ? (
                // Remote image hosts are not configured for next/image yet.
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  className="post-art post-art-image"
                  src={cloudinaryImageUrl(post.featuredImage.url, 800)}
                  alt={post.featuredImage.alt}
                  loading="lazy"
                />
              ) : (
                <div className="post-art">
                  {(post.category ?? (isBlog ? "MERA SOFTWARE" : "COMMUNITY")).toUpperCase()}
                  <br />
                  <br />
                  {isBlog ? "MERA SOFTWARE" : "MERA"}
                  <br />
                  {isBlog ? "INSIGHTS" : "COMMUNITY"}
                </div>
              )}
              <div className="post-copy">
                <span>{post.category ?? (isBlog ? "Insights" : "Community")}</span>
                <h3>{post.title}</h3>
                <p>{post.excerpt}</p>
                <div className="post-meta">
                  <span>{post.publishedLabel}</span>
                  <span>{post.authorName}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

function PostListingInner(props: {
  posts: ListingPostItem[];
  popular?: PopularPostItem[];
  variant: Variant;
  headerSlot?: ReactNode;
}) {
  const params = useSearchParams();
  const term = params.get("q")?.trim() ?? "";
  return <PostListingView {...props} term={term} />;
}

export function PostListing(props: {
  posts: ListingPostItem[];
  popular?: PopularPostItem[];
  variant: Variant;
  headerSlot?: ReactNode;
}) {
  return (
    <Suspense fallback={<PostListingView {...props} term="" />}>
      <PostListingInner {...props} />
    </Suspense>
  );
}
