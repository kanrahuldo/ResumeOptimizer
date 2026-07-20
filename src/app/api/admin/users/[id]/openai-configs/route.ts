import { NextResponse } from "next/server";
import { and, eq, desc, sql } from "drizzle-orm";

import { db } from "@/db";
import { openaiConfigs } from "@/db/schema";
import { requireAdmin } from "@/lib/admin";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import {
  parseCustomModels,
  rememberCustomModel,
  serializeCustomModels,
} from "@/lib/custom-models";

type Params = {
  params: Promise<{ id: string }>;
};

export const runtime = "nodejs";

function hydrateConfig(record: typeof openaiConfigs.$inferSelect, apiKeyOverride?: string) {
  const { apiKey, customModels, ...rest } = record;
  return {
    ...rest,
    apiKey:
      apiKeyOverride !== undefined
        ? apiKeyOverride
        : apiKey
        ? decryptSecret(apiKey)
        : "",
    customModels: parseCustomModels(customModels),
  };
}

export async function GET(_request: Request, { params }: Params) {
  const guard = await requireAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  const { id } = await params;
  const userId = String(id);

  const data = await db
    .select()
    .from(openaiConfigs)
    .where(eq(openaiConfigs.userId, userId))
    .orderBy(desc(openaiConfigs.updatedAt));

  return NextResponse.json({ data: data.map((row) => hydrateConfig(row)) });
}

export async function POST(request: Request, { params }: Params) {
  const guard = await requireAdmin();
  if (!guard.ok) {
    return NextResponse.json({ error: guard.message }, { status: guard.status });
  }

  const { id } = await params;
  const userId = String(id);

  const body = await request.json();
  const name = String(body?.name || "").trim();
  const apiKey = String(body?.apiKey || "").trim();
  const model = String(body?.model || "").trim();
  const provider = String(body?.provider || "openai").trim();
  const baseUrl = String(body?.baseUrl || "").trim();
  const customModels = serializeCustomModels(
    rememberCustomModel(provider, body?.customModels, model)
  );

  if (!name || !apiKey || !model) {
    return NextResponse.json(
      { error: "Name, API key, and model are required." },
      { status: 400 }
    );
  }

  const [countRow] = await db
    .select({ count: sql<number>`count(*)` })
    .from(openaiConfigs)
    .where(eq(openaiConfigs.userId, userId));
  const shouldBeDefault = Boolean(body?.isDefault) || Number(countRow?.count || 0) === 0;

  const [record] = await db
    .insert(openaiConfigs)
    .values({
      userId,
      name,
      provider,
      apiKey: encryptSecret(apiKey),
      model,
      customModels,
      baseUrl: baseUrl || null,
      isDefault: shouldBeDefault,
    })
    .returning();

  if (record?.isDefault) {
    await db
      .update(openaiConfigs)
      .set({ isDefault: false })
      .where(eq(openaiConfigs.userId, userId));
    await db
      .update(openaiConfigs)
      .set({ isDefault: true })
      .where(and(eq(openaiConfigs.id, record.id), eq(openaiConfigs.userId, userId)));
  }

  return NextResponse.json({
    data: hydrateConfig(record, apiKey),
  });
}
