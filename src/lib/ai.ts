import OpenAI from "openai";

import {
  getModelId,
  getProviderBaseUrl,
  isOpenAiCompatibleProvider,
  normalizeAiProvider,
  usesMaxCompletionTokens,
} from "@/lib/ai-providers";

// Leave headroom for DB/GitHub work on Vercel Hobby (300s function cap).
const DEFAULT_TIMEOUT_MS = 240_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
// Kimi thinking tokens count against the completion budget. Resume prompts are
// large, so keep plenty of room for reasoning + full LaTeX content.
const KIMI_DEFAULT_MAX_OUTPUT_TOKENS = 65536;
const ANTHROPIC_OVERLOAD_MAX_ATTEMPTS = 3;

export function isAnthropicPromptCacheEnabled() {
  const value = String(process.env.AI_PROMPT_CACHE || "")
    .trim()
    .toLowerCase();
  return value === "true" || value === "1" || value === "yes";
}

export function formatAiProviderError(raw: string) {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return "Generation failed.";

  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { type?: string; message?: string; code?: string };
      message?: string;
    };
    const err = parsed.error ?? parsed;
    const type = String(
      ("type" in err && err.type) || ("code" in err && err.code) || ""
    ).toLowerCase();
    const message = String(
      ("message" in err && err.message) || parsed.message || trimmed
    );

    if (type === "overloaded_error" || /overloaded/i.test(message)) {
      return "Claude is temporarily overloaded. Wait a moment and retry, or switch to gpt-4o-mini / gpt-4.1-mini.";
    }

    if (/max_tokens.*max_completion_tokens|max_completion_tokens.*max_tokens/i.test(message)) {
      return message;
    }

    return message;
  } catch {
    if (/overloaded_error|"Overloaded"/i.test(trimmed)) {
      return "Claude is temporarily overloaded. Wait a moment and retry, or switch to gpt-4o-mini / gpt-4.1-mini.";
    }
    return trimmed;
  }
}

function getAnthropicCacheControl() {
  const ttl = String(process.env.AI_PROMPT_CACHE_TTL || "").trim();
  if (ttl === "1h") {
    return { type: "ephemeral", ttl: "1h" };
  }
  return { type: "ephemeral" };
}

function getTimeoutMs() {
  const parsed = Number(process.env.AI_REQUEST_TIMEOUT_MS);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_TIMEOUT_MS;
}

export function getMaxOutputTokens(options?: {
  override?: number;
  provider?: string | null;
}) {
  const override = options?.override;
  if (override != null && Number.isFinite(override) && override > 0) {
    return override;
  }

  const parsed = Number(process.env.AI_MAX_OUTPUT_TOKENS);
  const hasGlobal = Number.isFinite(parsed) && parsed > 0;

  if (normalizeAiProvider(options?.provider) === "kimi") {
    const kimiParsed = Number(process.env.KIMI_MAX_OUTPUT_TOKENS);
    if (Number.isFinite(kimiParsed) && kimiParsed > 0) {
      return kimiParsed;
    }
    // Thinking tokens share the completion budget. A low global
    // AI_MAX_OUTPUT_TOKENS (e.g. 6144/8192) returns empty resumes.
    if (hasGlobal && parsed >= KIMI_DEFAULT_MAX_OUTPUT_TOKENS) {
      return parsed;
    }
    return KIMI_DEFAULT_MAX_OUTPUT_TOKENS;
  }

  if (hasGlobal) {
    return parsed;
  }

  return DEFAULT_MAX_OUTPUT_TOKENS;
}

function buildKimiExtraParams(provider: string | null | undefined, model: string) {
  if (normalizeAiProvider(provider) !== "kimi") {
    return {};
  }

  const modelId = getModelId(model);
  const extra: Record<string, unknown> = {};

  if (modelId.startsWith("kimi-k3")) {
    // K3 always thinks; default API effort is "max" which routinely exceeds
    // Vercel Hobby's 300s function limit on full resume prompts.
    extra.reasoning_effort =
      String(process.env.KIMI_REASONING_EFFORT || "low").trim() || "low";
  }

  // K2.5 / K2.6 support disabling thinking. K2.7 Code requires thinking when set.
  if (
    modelId.startsWith("kimi-k2.5") ||
    modelId.startsWith("kimi-k2.6")
  ) {
    extra.thinking = { type: "disabled" };
  }

  return extra;
}

function extractOpenAiCompatibleText(
  message:
    | OpenAI.Chat.Completions.ChatCompletionMessage
    | { content?: string | null; reasoning_content?: string }
    | undefined,
  maxCompletionTokens?: number
) {
  const content = message?.content;
  if (typeof content === "string" && content.trim()) {
    return content;
  }

  const reasoning = (message as { reasoning_content?: string } | undefined)
    ?.reasoning_content;
  if (typeof reasoning === "string" && reasoning.trim() && !content) {
    const budget =
      maxCompletionTokens != null ? ` (budget ${maxCompletionTokens})` : "";
    throw new Error(
      `Kimi used the entire token budget on reasoning and returned no resume content${budget}. Try kimi-k2.7-code-highspeed, or set KIMI_MAX_OUTPUT_TOKENS=65536+ in Vercel.`
    );
  }

  return typeof content === "string" ? content : "";
}

function timeoutSignal() {
  return AbortSignal.timeout(getTimeoutMs());
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAnthropicOverloaded(body: string) {
  try {
    const parsed = JSON.parse(body) as { error?: { type?: string } };
    return parsed.error?.type === "overloaded_error";
  } catch {
    return /overloaded_error|"Overloaded"/i.test(body);
  }
}

function normalizeAiRequestError(error: unknown) {
  if (error instanceof OpenAI.APIError) {
    throw new Error(formatAiProviderError(error.message));
  }
  if (error instanceof Error) {
    throw new Error(formatAiProviderError(error.message));
  }
  throw error;
}

export function createAiClient(options: {
  apiKey: string;
  provider?: string | null;
  baseUrl?: string | null;
}) {
  return new OpenAI({
    apiKey: options.apiKey,
    baseURL: getProviderBaseUrl(options.provider, options.baseUrl),
    timeout: getTimeoutMs(),
  });
}

type PromptParts = {
  cachedPrefix: string;
  dynamicSuffix: string;
};

type GenerateTextOptions = {
  apiKey: string;
  model: string;
  provider?: string | null;
  baseUrl?: string | null;
  prompt: string;
  promptParts?: PromptParts;
  maxTokens?: number;
  json?: boolean;
};

function extractGeminiText(data: unknown) {
  const candidates = (data as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> })
    .candidates;
  return candidates?.[0]?.content?.parts?.map((part) => part.text || "").join("") || "";
}

function extractAnthropicText(data: unknown) {
  const content = (data as { content?: Array<{ type?: string; text?: string }> }).content;
  return content?.map((part) => part.text || "").join("") || "";
}

function buildAnthropicBody(options: GenerateTextOptions) {
  const usePromptCaching = Boolean(options.promptParts);
  const maxTokens = options.maxTokens || 8192;

  if (usePromptCaching) {
    return {
      model: options.model,
      max_tokens: maxTokens,
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: options.promptParts!.cachedPrefix,
              cache_control: getAnthropicCacheControl(),
            },
            {
              type: "text",
              text: options.promptParts!.dynamicSuffix,
            },
          ],
        },
      ],
    };
  }

  return {
    model: options.model,
    max_tokens: maxTokens,
    messages: [{ role: "user", content: options.prompt }],
  };
}

async function generateWithGemini(options: GenerateTextOptions) {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    options.model
  )}:generateContent?key=${encodeURIComponent(options.apiKey)}`;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: timeoutSignal(),
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: options.prompt }] }],
      generationConfig: {
        maxOutputTokens: options.maxTokens,
        responseMimeType: options.json ? "application/json" : undefined,
      },
    }),
  });

  if (!response.ok) {
    throw new Error(formatAiProviderError(await response.text()));
  }

  return extractGeminiText(await response.json());
}

async function generateWithAnthropic(options: GenerateTextOptions) {
  let lastBody = "";

  for (let attempt = 1; attempt <= ANTHROPIC_OVERLOAD_MAX_ATTEMPTS; attempt += 1) {
    const response = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": options.apiKey,
        "anthropic-version": "2023-06-01",
      },
      signal: timeoutSignal(),
      body: JSON.stringify(buildAnthropicBody(options)),
    });

    if (response.ok) {
      return extractAnthropicText(await response.json());
    }

    lastBody = await response.text();
    if (isAnthropicOverloaded(lastBody) && attempt < ANTHROPIC_OVERLOAD_MAX_ATTEMPTS) {
      await sleep(1500 * attempt);
      continue;
    }

    throw new Error(formatAiProviderError(lastBody));
  }

  throw new Error(formatAiProviderError(lastBody));
}

async function generateWithKimi(options: GenerateTextOptions) {
  const baseUrl =
    getProviderBaseUrl(options.provider, options.baseUrl)?.replace(/\/$/, "") ||
    "https://api.moonshot.ai/v1";
  const limit = options.maxTokens || KIMI_DEFAULT_MAX_OUTPUT_TOKENS;
  const body = {
    model: options.model,
    messages: [{ role: "user", content: options.prompt }],
    max_completion_tokens: limit,
    ...(options.json ? { response_format: { type: "json_object" } } : {}),
    ...buildKimiExtraParams(options.provider, options.model),
  };

  const response = await fetch(`${baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${options.apiKey}`,
    },
    signal: timeoutSignal(),
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    throw new Error(formatAiProviderError(await response.text()));
  }

  const payload = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string | null; reasoning_content?: string };
    }>;
  };

  return extractOpenAiCompatibleText(payload.choices?.[0]?.message, limit);
}

async function generateWithOpenAiCompatible(options: GenerateTextOptions) {
  if (normalizeAiProvider(options.provider) === "kimi") {
    try {
      return await generateWithKimi(options);
    } catch (error) {
      normalizeAiRequestError(error);
      return "";
    }
  }

  const client = createAiClient(options);
  const limit = options.maxTokens;
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [
    { role: "user", content: options.prompt },
  ];
  const baseParams = {
    model: options.model,
    messages,
    ...(options.json ? { response_format: { type: "json_object" as const } } : {}),
  };

  try {
    const response = usesMaxCompletionTokens(options.model)
      ? await client.chat.completions.create({
          ...baseParams,
          max_completion_tokens: limit,
        } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming)
      : await client.chat.completions.create({
          ...baseParams,
          max_tokens: limit,
        } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming);

    return extractOpenAiCompatibleText(response.choices[0]?.message, limit);
  } catch (error) {
    normalizeAiRequestError(error);
    return "";
  }
}

export async function generateText(options: GenerateTextOptions) {
  const provider = normalizeAiProvider(options.provider);

  if (provider === "gemini") {
    return generateWithGemini(options);
  }

  if (provider === "anthropic") {
    return generateWithAnthropic(options);
  }

  if (isOpenAiCompatibleProvider(provider)) {
    return generateWithOpenAiCompatible(options);
  }

  throw new Error(`Unsupported AI provider: ${provider}`);
}

export async function generateJsonObject<T>(options: GenerateTextOptions) {
  const raw = await generateText({ ...options, json: true });
  return JSON.parse(raw) as T;
}

export async function testAiConnection(options: Omit<GenerateTextOptions, "prompt">) {
  await generateText({
    ...options,
    prompt: "Reply with ok.",
    maxTokens: 8,
  });
}

export function isAiProviderOverloadError(message: string) {
  return /temporarily overloaded|overloaded/i.test(message);
}
