import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { canDelete, canEdit } from "@/lib/blog-rules";
import { blogRepo } from "@/lib/repo";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const rows = await blogRepo.listCards({ authorId: user._id });
    const posts = rows.map(post => ({
      _id: post._id,
      slug: post.slug,
      title: post.title,
      excerpt: post.excerpt,
      type: post.type,
      status: post.status,
      updatedAt: post.updatedAt,
      reviewNote: post.reviewNote,
      authorId: post.authorId,
      canEdit: canEdit(user, post),
      canDelete: canDelete(user, post) && post.status === "draft",
    }));
    return NextResponse.json({ posts }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return errorResponse(error);
  }
}
