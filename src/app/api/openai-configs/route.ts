import { NextResponse } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";

import { db, ensureSchemaReady } from "@/db";
import { openaiConfigs } from "@/db/schema";
import { getProviderModels } from "@/lib/ai-providers";
import { getUserId } from "@/lib/auth";
import { decryptSecret, encryptSecret } from "@/lib/crypto";
import {
  parseCustomModels,
  rememberCustomModel,
  serializeCustomModels,
} from "@/lib/custom-models";

function hydrateConfig(record: typeof openaiConfigs.$inferSelect) {
  const { apiKey, customModels, ...rest } = record;
  return {
    ...rest,
    apiKey: apiKey ? decryptSecret(apiKey) : "",
    customModels: parseCustomModels(customModels),
  };
}

export async function GET() {
  const userId = await getUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  await ensureSchemaReady();

  const data = await db
    .select()
    .from(openaiConfigs)
    .where(eq(openaiConfigs.userId, userId))
    .orderBy(desc(openaiConfigs.updatedAt));

  return NextResponse.json({ data: data.map(hydrateConfig) });
}

export async function POST(request: Request) {
  const userId = await getUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  await ensureSchemaReady();

  const body = await request.json();
  const name = String(body?.name || "").trim();
  const apiKey = String(body?.apiKey || "").trim();
  const provider = String(body?.provider || "openai").trim();
  const model = String(body?.model || getProviderModels(provider)[0]?.id || "gpt-4o-mini").trim();
  const baseUrl = String(body?.baseUrl || "").trim();
  const customModels = serializeCustomModels(
    rememberCustomModel(provider, body?.customModels, model)
  );

  if (!name || !apiKey) {
    return NextResponse.json(
      { error: "Name and API key are required." },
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

  return NextResponse.json({ data: hydrateConfig(record) });
}
