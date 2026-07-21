import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";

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

type Params = {
  params: Promise<{ id: string }>;
};

function hydrateConfig(record: typeof openaiConfigs.$inferSelect) {
  const { apiKey, customModels, ...rest } = record;
  return {
    ...rest,
    apiKey: apiKey ? decryptSecret(apiKey) : "",
    customModels: parseCustomModels(customModels),
  };
}

export async function PATCH(request: Request, { params }: Params) {
  const { id } = await params;
  const configId = Number(id);
  if (!Number.isInteger(configId)) {
    return NextResponse.json({ error: "Invalid config id." }, { status: 400 });
  }

  const userId = await getUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  await ensureSchemaReady();

  const body = await request.json();
  const name = String(body?.name || "").trim();
  const apiKey = String(body?.apiKey || "").trim();
  const provider = String(body?.provider || "openai").trim();
  const baseUrl = String(body?.baseUrl || "").trim();

  if (!name) {
    return NextResponse.json(
      { error: "Name is required." },
      { status: 400 }
    );
  }

  const [existing] = await db
    .select()
    .from(openaiConfigs)
    .where(and(eq(openaiConfigs.id, configId), eq(openaiConfigs.userId, userId)))
    .limit(1);

  if (!existing) {
    return NextResponse.json({ error: "Config not found." }, { status: 404 });
  }

  const model = String(
    body?.model || getProviderModels(provider)[0]?.id || existing.model || "gpt-4o-mini"
  ).trim();

  const customModels = serializeCustomModels(
    rememberCustomModel(
      provider,
      body?.customModels ?? existing.customModels,
      model
    )
  );

  const [updated] = await db
    .update(openaiConfigs)
    .set({
      name,
      provider,
      apiKey: apiKey ? encryptSecret(apiKey) : existing.apiKey,
      model,
      customModels,
      baseUrl: baseUrl || null,
      updatedAt: new Date(),
    })
    .where(and(eq(openaiConfigs.id, configId), eq(openaiConfigs.userId, userId)))
    .returning();

  return NextResponse.json({ data: hydrateConfig(updated) });
}

export async function DELETE(_request: Request, { params }: Params) {
  const { id } = await params;
  const configId = Number(id);
  if (!Number.isInteger(configId)) {
    return NextResponse.json({ error: "Invalid config id." }, { status: 400 });
  }

  const userId = await getUserId();
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const [deleted] = await db
    .delete(openaiConfigs)
    .where(and(eq(openaiConfigs.id, configId), eq(openaiConfigs.userId, userId)))
    .returning();

  if (!deleted) {
    return NextResponse.json({ error: "Config not found." }, { status: 404 });
  }

  return NextResponse.json({ data: hydrateConfig(deleted) });
}
