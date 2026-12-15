"use client";

import { useEffect, useState } from "react";
import { Comments } from "@/components/blog/comments";
import { Reactions } from "@/components/blog/reactions";
import type { Comment } from "@/lib/repo";

const SESSION_CACHE_KEY = "ms_header_session_v1";
const SESSION_CHANGED_EVENT = "ms:session-changed";

function hasCachedUser(): boolean {
  try {
    const raw = localStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { user?: unknown };
    return Boolean(parsed?.user);
  } catch {
    return false;
  }
}

type ViewerState = {
  signedIn: boolean;
  viewerId: string | null;
  canModerate: boolean;
  canDeleteAny: boolean;
  helpful: boolean;
  insightful: boolean;
  saved: boolean;
  comments: Comment[];
  liked: string[];
};

type Props = {
  blogId: string;
  slug: string;
  helpfulCount: number;
  insightfulCount: number;
  initialComments: Comment[];
  accepting: boolean;
  moderated: boolean;
  /** Non-null only for dynamically rendered non-public/draft/members posts. */
  serverViewer?: ViewerState;
};

/**
 * Renders public Reactions and Comments immediately from ISR HTML, and hydrates
 * personal state (saved, reactions, liked comments, moderator controls) from
 * /api/blogs/[id]/viewer-state ONLY when the visitor is signed in.
 */
export function BlogEngagement({
  blogId,
  slug,
  helpfulCount,
  insightfulCount,
  initialComments,
  accepting,
  moderated,
  serverViewer,
}: Props) {
  const [viewer, setViewer] = useState<ViewerState>(
    serverViewer ?? {
      signedIn: false,
      viewerId: null,
      canModerate: false,
      canDeleteAny: false,
      helpful: false,
      insightful: false,
      saved: false,
      comments: initialComments,
      liked: [],
    },
  );
  const [hydratedKey, setHydratedKey] = useState(0);

  useEffect(() => {
    if (serverViewer) return;
    let active = true;
    let controller: AbortController | null = null;

    const load = () => {
      if (!hasCachedUser()) {
        setViewer(current =>
          current.signedIn
            ? {
                signedIn: false,
                viewerId: null,
                canModerate: false,
                canDeleteAny: false,
                helpful: false,
                insightful: false,
                saved: false,
                comments: initialComments,
                liked: [],
              }
            : current,
        );
        return;
      }
      controller?.abort();
      controller = new AbortController();
      fetch(`/api/blogs/${blogId}/viewer-state`, { cache: "no-store", signal: controller.signal })
        .then(res => (res.ok ? res.json() : null))
        .then((data: Partial<ViewerState> | null) => {
          if (!active || !data?.signedIn) return;
          setViewer({
            signedIn: true,
            viewerId: data.viewerId ?? null,
            canModerate: Boolean(data.canModerate),
            canDeleteAny: Boolean(data.canDeleteAny),
            helpful: Boolean(data.helpful),
            insightful: Boolean(data.insightful),
            saved: Boolean(data.saved),
            comments: Array.isArray(data.comments) ? data.comments : initialComments,
            liked: Array.isArray(data.liked) ? data.liked : [],
          });
          setHydratedKey(k => k + 1);
        })
        .catch(() => undefined);
    };

    load();
    window.addEventListener(SESSION_CHANGED_EVENT, load);
    return () => {
      active = false;
      controller?.abort();
      window.removeEventListener(SESSION_CHANGED_EVENT, load);
    };
  }, [blogId, initialComments, serverViewer]);

  return (
    <>
      <Reactions
        key={`r-${hydratedKey}`}
        blogId={blogId}
        slug={slug}
        signedIn={viewer.signedIn}
        helpfulCount={helpfulCount}
        insightfulCount={insightfulCount}
        initialHelpful={viewer.helpful}
        initialInsightful={viewer.insightful}
        initialSaved={viewer.saved}
      />
      <Comments
        key={`c-${hydratedKey}`}
        blogId={blogId}
        slug={slug}
        comments={viewer.comments}
        liked={viewer.liked}
        viewerId={viewer.viewerId}
        canModerate={viewer.canModerate}
        canDeleteAny={viewer.canDeleteAny}
        accepting={accepting}
        moderated={moderated}
      />
    </>
  );
}
