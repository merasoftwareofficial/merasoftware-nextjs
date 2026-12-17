import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { errorResponse } from "@/lib/api";
import { getSession } from "@/lib/auth";
import { PORTAL_COOKIE } from "@/lib/portal";

export const dynamic = "force-dynamic";

const NO_STORE = { headers: { "Cache-Control": "private, no-store" } };

export async function GET() {
  try {
    const token = (await cookies()).get(PORTAL_COOKIE)?.value;
    if (!token) return NextResponse.json({ error: "Sign in to continue." }, { status: 401, ...NO_STORE });

    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Sign in to continue." }, { status: 401, ...NO_STORE });

    const user = session.user;
    return NextResponse.json(
      {
        user: {
          _id: user._id,
          username: user.username,
          displayName: user.displayName,
          email: user.email,
          role: user.role,
          bio: user.bio,
          createdAt: user.createdAt,
        },
        isClient: session.portalRoles.includes("customer"),
      },
      NO_STORE,
    );
  } catch (error) {
    return errorResponse(error);
  }
}
