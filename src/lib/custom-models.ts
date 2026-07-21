import { getProviderModels } from "@/lib/ai-providers";

export type SelectableModel = {
  id: string;
  label: string;
  thinking?: boolean;
  custom?: boolean;
};

export function parseCustomModels(raw: string | string[] | null | undefined): string[] {
  if (Array.isArray(raw)) {
    return dedupeModels(raw);
  }

  if (raw == null || !String(raw).trim()) {
    return [];
  }

  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) {
      return [];
    }
    return dedupeModels(parsed);
  } catch {
    return [];
  }
}

export function serializeCustomModels(models: string[]): string {
  return JSON.stringify(dedupeModels(models));
}

function dedupeModels(models: unknown[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const item of models) {
    const id = String(item || "").trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    result.push(id);
  }

  return result;
}

function getBuiltInModelIds(provider: string | null | undefined): Set<string> {
  return new Set<string>(getProviderModels(provider).map((item) => item.id));
}

/** Keep only models that are not already in the built-in provider list. */
export function rememberCustomModel(
  provider: string | null | undefined,
  existingCustomModels: string | string[] | null | undefined,
  modelId: string
): string[] {
  const model = String(modelId || "").trim();
  const builtInIds = getBuiltInModelIds(provider);
  const current = parseCustomModels(existingCustomModels).filter(
    (id) => !builtInIds.has(id)
  );

  if (!model || builtInIds.has(model)) {
    return current;
  }

  if (current.includes(model)) {
    return current;
  }

  return [...current, model];
}

export function getSelectableModels(
  provider: string | null | undefined,
  customModels?: string | string[] | null
): SelectableModel[] {
  const builtIn = getProviderModels(provider).map((item) => ({
    id: item.id,
    label: item.label,
    thinking: "thinking" in item ? Boolean(item.thinking) : undefined,
  }));
  const builtInIds = new Set<string>(builtIn.map((item) => item.id));
  const customs = parseCustomModels(customModels)
    .filter((id) => !builtInIds.has(id))
    .map((id) => ({
      id,
      label: id,
      custom: true as const,
    }));

  return [...builtIn, ...customs];
}

export function isUnknownModel(
  provider: string | null | undefined,
  customModels: string | string[] | null | undefined,
  modelId: string
) {
  const model = String(modelId || "").trim();
  if (!model) return false;
  return !getSelectableModels(provider, customModels).some((item) => item.id === model);
}
