import { NextResponse } from "next/server";

import { checkTailoringRequired } from "@/lib/tailoring-screen";
import { getUserIdFromBearer, unauthorizedResponse } from "@/lib/v1-auth";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const userId = await getUserIdFromBearer(request);
  if (!userId) {
    return unauthorizedResponse();
  }

  try {
    const body = await request.json();
    const jobDescription = String(body?.jobDescription || "").trim();

    if (!jobDescription) {
      return NextResponse.json(
        { error: "Job description is required." },
        { status: 400 }
      );
    }

    const result = await checkTailoringRequired({
      userId,
      jobDescription,
      templateId: body?.templateId ? Number(body.templateId) : null,
      screeningModel: String(body?.screeningModel || "").trim() || undefined,
      screeningAiConfigId: body?.screeningAiConfigId
        ? Number(body.screeningAiConfigId)
        : null,
    });

    return NextResponse.json({ data: result });
  } catch (error) {
    if (error instanceof Error && error.message === "Selected template not found.") {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    if (
      error instanceof Error &&
      (error.message === "Template not configured." ||
        error.message === "AI provider API key not configured.")
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const message =
      error instanceof Error ? error.message : "Screening failed.";
    return NextResponse.json(
      { error: "Screening failed.", details: [message] },
      { status: 500 }
    );
  }
}
