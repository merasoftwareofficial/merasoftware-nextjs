/**
 * POST /api/reactions   toggle Helpful or Insightful on a post
 *
 * Rewritten in B4 onto the repo layer. It used to import firebase-admin and
 * Mongoose directly and threw on every call.
 *
 * The reaction row is the record; the counter on the blog is a cached total
 * moved by blogRepo.incr(), which floors at zero. Adding one alerts the
 * admins once per person, post and reaction (notify-queue.ts).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { errorResponse } from "@/lib/api";
import { getSessionUser, requireUser } from "@/lib/auth";
import { isReadable } from "@/lib/blog-rules";
import { queueStaffAlert, reactionRef } from "@/lib/notify-queue";
import { invalidatePublicPath } from "@/lib/public-cache";
import { blogRepo, reactionRepo } from "@/lib/repo";

const schema = z.object({
  blogId: z.string().min(1),
  reaction: z.enum(["helpful", "insightful"]),
});

const COUNTER = { helpful: "helpfulCount", insightful: "insightfulCount" } as const;

export async function GET(request: Request) {
  try {
    const blogId = new URL(request.url).searchParams.get("blogId");
    if (!blogId) return NextResponse.json({ error: "A blogId is required." }, { status: 400 });

    const user = await getSessionUser();
    if (!user) return NextResponse.json({ helpful: false, insightful: false });

    const mine = await reactionRepo.listByUser(user._id, [blogId]);
    return NextResponse.json({
      helpful: mine.some(row => row.reaction === "helpful"),
      insightful: mine.some(row => row.reaction === "insightful"),
    });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const { blogId, reaction } = schema.parse(await request.json());

    // Independent reads, so they go together; the write order below is unchanged.
    const [blog, existing] = await Promise.all([
      blogRepo.findById(blogId),
      reactionRepo.find(user._id, blogId, reaction),
    ]);
    if (!blog || !isReadable(blog, user)) {
      return NextResponse.json({ error: "Post not found." }, { status: 404 });
    }

    let count: number | null;
    if (existing) {
      await reactionRepo.remove(existing._id);
      count = await blogRepo.incr(blogId, COUNTER[reaction], -1);
    } else {
      await reactionRepo.create({ userId: user._id, targetId: blogId, reaction });
      count = await blogRepo.incr(blogId, COUNTER[reaction], 1);
      await queueStaffAlert("reaction", reactionRef(blogId, user._id, reaction));
    }

    // incr() returns the new total, so no second read of the post.
    invalidatePublicPath(`/blog/${blog.slug}`);
    return NextResponse.json({ active: !existing, count: count ?? 0 });
  } catch (error) {
    return errorResponse(error);
  }
}
