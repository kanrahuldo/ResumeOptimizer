import { NextResponse } from "next/server";

import {
  renderLatexPreviewPdf,
  sanitizePreviewName,
} from "@/lib/latex-preview";
import {
  generateResumeRun,
  getGenerationErrorDetails,
  isGenerationTimeout,
} from "@/lib/resume-generation";
import { checkTailoringRequired } from "@/lib/tailoring-screen";
import { getUserIdFromBearer, unauthorizedResponse } from "@/lib/v1-auth";

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request) {
  const userId = await getUserIdFromBearer(request);
  if (!userId) {
    return unauthorizedResponse();
  }

  try {
    const body = await request.json();
    const jobDescription = String(body?.jobDescription || "").trim();
    const checkTailoring = Boolean(body?.checkTailoring);

    if (!jobDescription) {
      return NextResponse.json(
        { error: "Job description is required." },
        { status: 400 }
      );
    }

    if (checkTailoring) {
      const screening = await checkTailoringRequired({
        userId,
        jobDescription,
        templateId: body?.templateId ? Number(body.templateId) : null,
        screeningModel: String(body?.screeningModel || "").trim() || undefined,
        screeningAiConfigId: body?.screeningAiConfigId
          ? Number(body.screeningAiConfigId)
          : null,
      });

      if (!screening.tailoringRequired) {
        return NextResponse.json({
          data: {
            tailoringRequired: false,
            missingMustHaveSkills: screening.missingMustHaveSkills,
          },
        });
      }
    }

    const result = await generateResumeRun({
      userId,
      jobDescription,
      request,
      templateId: body?.templateId ? Number(body.templateId) : null,
      promptId: body?.promptId ? Number(body.promptId) : null,
      aiConfigId: body?.aiConfigId ? Number(body.aiConfigId) : null,
      model: String(body?.model || "").trim() || undefined,
      jobTitle: String(body?.jobTitle || "").trim() || undefined,
      company: String(body?.company || "").trim() || undefined,
      externalJobId: String(body?.externalJobId || "").trim() || undefined,
    });

    const pdf = await renderLatexPreviewPdf(result.latex);
    const safeName = sanitizePreviewName(result.filenameBase);

    return new NextResponse(pdf, {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}.pdf"`,
        "Cache-Control": "no-store",
        "X-Tailoring-Required": checkTailoring ? "true" : "false",
        "X-Run-Id": String(result.runId),
        "X-Latex-Url": result.outputUrl,
        "X-Overleaf-Url": result.overleafUrl,
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === "Validation failed.") {
      return NextResponse.json(
        {
          error: "Validation failed.",
          details: getGenerationErrorDetails(error),
        },
        { status: 422 }
      );
    }

    if (
      error instanceof Error &&
      (error.message === "Selected template not found." ||
        error.message === "Selected prompt not found." ||
        error.message === "Selected AI profile not found.")
    ) {
      return NextResponse.json({ error: error.message }, { status: 404 });
    }

    if (
      error instanceof Error &&
      (error.message === "Template not configured." ||
        error.message === "Prompt profile not configured." ||
        error.message === "AI provider API key not configured.")
    ) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }

    const message = error instanceof Error ? error.message : "PDF generation failed.";
    const isTimeout = isGenerationTimeout(error);

    return NextResponse.json(
      {
        error: isTimeout
          ? "The AI provider took too long to respond. Try a faster model or retry in a moment."
          : "PDF generation failed.",
        details: isTimeout ? undefined : [message],
      },
      { status: isTimeout ? 504 : 500 }
    );
  }
}
