/**
 * GET /api/blogs/[id]/viewer-state   viewer-specific engagement state for a cached blog page
 *
 * Called on the client ONLY when the reader is signed in (so guests and crawlers
 * hit 0 Fluid CPU on cached /blog/[slug] pages).
 */

import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";

const PORTAL_COOKIE = "token";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const store = await cookies();
    if (!store.get(PORTAL_COOKIE)?.value) {
      return NextResponse.json({ signedIn: false }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const [
      { getSessionUser },
      { isReadable },
      { canDeleteAnyComment, canModerateComment, visibleStatuses, VOTER_COOKIE, voterKey },
      { blogRepo, commentLikeRepo, commentRepo, reactionRepo, savedRepo },
    ] = await Promise.all([
      import("@/lib/auth"),
      import("@/lib/blog-rules"),
      import("@/lib/comment-rules"),
      import("@/lib/repo"),
    ]);

    const { id } = await params;
    const [viewer, post] = await Promise.all([getSessionUser(), blogRepo.findById(id)]);
    if (!viewer || !post || !isReadable(post, viewer)) {
      return NextResponse.json({ signedIn: false }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const [comments, myReactions, savedRow] = await Promise.all([
      commentRepo.listByBlog(post._id, visibleStatuses(viewer, post)),
      reactionRepo.listByUser(viewer._id, [post._id]),
      savedRepo.find(viewer._id, post._id),
    ]);
    const voter = voterKey(viewer, store.get(VOTER_COOKIE)?.value);
    const liked = voter && comments.length ? await commentLikeRepo.likedBy(voter, comments.map(c => c._id)) : [];

    return NextResponse.json(
      {
        signedIn: true,
        viewerId: viewer._id,
        canModerate: canModerateComment(viewer),
        canDeleteAny: canDeleteAnyComment(viewer),
        helpful: myReactions.some(row => row.reaction === "helpful"),
        insightful: myReactions.some(row => row.reaction === "insightful"),
        saved: !!savedRow,
        comments,
        liked,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
