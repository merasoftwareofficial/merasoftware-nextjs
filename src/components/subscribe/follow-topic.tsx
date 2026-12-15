import { FollowButton } from "@/components/subscribe/follow-button";
import { pushPublicKey } from "@/lib/push";
import { categoryRepo } from "@/lib/repo";
import { topicMatches } from "@/lib/topic-slug";

/**
 * The follow button for one category, by its name (a post's category) or a
 * /topics slug. Nothing for a tag, an archived category, or no category.
 *
 * Like SubscribeBox: in production it shows only while push is configured;
 * outside production it always shows, so the design can be seen locally
 * without keys (owner decision, 2 Oct 2026).
 *
 * Kept cookie-free on the server so blog and topic pages stay CDN-cached;
 * FollowButton hydrates saved topics client-side only when push is already on.
 */
export async function FollowTopic({ name, slug, prompt = false }: { name?: string; slug?: string; prompt?: boolean }) {
  const pushKey = pushPublicKey();
  if (!pushKey && process.env.NODE_ENV === "production") return null;
  if (!name && !slug) return null;

  const categories = await categoryRepo.list();
  const category = categories.find(item => !item.archived && (name ? item.name === name : topicMatches(item.name, slug!)));
  if (!category) return null;

  return (
    <FollowButton
      category={{ _id: category._id, name: category.name }}
      initial={{ categories: [], offers: false }}
      pushKey={pushKey}
      prompt={prompt}
    />
  );
}
