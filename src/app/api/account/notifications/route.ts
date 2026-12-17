import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { mailConfigured } from "@/lib/mailer";
import { emailState, NOTIFY_COOKIE, topicChoices } from "@/lib/notify-rules";
import { pushPublicKey } from "@/lib/push";
import { categoryRepo } from "@/lib/repo";
import { ownSubscriber } from "@/lib/subscription-actions";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const cookie = (await cookies()).get(NOTIFY_COOKIE)?.value;
    const [subscriber, categories] = await Promise.all([ownSubscriber(null, user, cookie), categoryRepo.list()]);
    const pushKey = pushPublicKey();
    const mailOn = mailConfigured();
    const preview = !pushKey && !mailOn && process.env.NODE_ENV !== "production";

    return NextResponse.json(
      {
        subscriber: subscriber
          ? {
              email: subscriber.email ?? null,
              emailStatus: emailState(subscriber),
              categories: subscriber.categories,
              offers: subscriber.offers,
            }
          : null,
        topics: topicChoices(categories),
        pushKey,
        mailOn,
        preview,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
