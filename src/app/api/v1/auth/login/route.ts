import { NextResponse } from "next/server";

import { issueV1Token, verifyUserCredentials } from "@/lib/v1-auth";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const email = String(body?.email || "");
    const password = String(body?.password || "");

    const userId = await verifyUserCredentials(email, password);
    if (!userId) {
      return NextResponse.json(
        { error: "Invalid email or password." },
        { status: 401 }
      );
    }

    const { token, expiresAt } = issueV1Token(userId);
    return NextResponse.json({
      data: {
        token,
        expiresAt,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Login failed.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
