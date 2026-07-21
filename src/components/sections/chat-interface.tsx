"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ChevronDown, Copy, RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  fetchOpenAiConfigs,
  fetchPrompts,
  fetchTemplates,
  OpenAiConfigRecord,
  PromptRecord,
  TemplateRecord,
} from "@/lib/api";
import {
  getProviderLabel,
} from "@/lib/ai-providers";
import {
  getSelectableModels,
  isUnknownModel,
  rememberCustomModel,
} from "@/lib/custom-models";
import { useToast } from "@/components/ui/toast";

type ChatMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  isPending?: boolean;
  overleafUrl?: string;
};

type GenerateResponse = {
  data: {
    overleafUrl: string;
  };
  error?: string;
  details?: string[];
};

const defaultWelcome: ChatMessage = {
  id: "welcome",
  role: "assistant",
  content:
    "Paste a job description to generate a tailored LaTeX resume. I will return an Overleaf link when it is ready.",
};

const GENERATE_TIMEOUT_MS = 305_000;
const MAX_STORED_MESSAGES = 20;
const MAX_STORED_MESSAGE_CHARS = 12_000;

function toMessageContent(value: unknown) {
  if (typeof value === "string") return value;
  if (value == null) return "";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function trimMessageContent(value: unknown) {
  const content = toMessageContent(value);
  return content.length > MAX_STORED_MESSAGE_CHARS
    ? `${content.slice(0, MAX_STORED_MESSAGE_CHARS)}\n\n[Message truncated for browser storage.]`
    : content;
}

function sanitizeStoredMessages(value: unknown): ChatMessage[] {
  if (!Array.isArray(value)) return [];

  return value
    .slice(-MAX_STORED_MESSAGES)
    .map((item, index) => {
      const record = item as Partial<ChatMessage>;
      const role =
        record.role === "user" || record.role === "assistant" || record.role === "system"
          ? record.role
          : "assistant";
      const wasPending = Boolean(record.isPending);

      return {
        id: typeof record.id === "string" ? record.id : `stored-${index}`,
        role,
        content: wasPending
          ? "Previous generation was interrupted. Please retry."
          : trimMessageContent(record.content),
        isPending: false,
        overleafUrl:
          typeof record.overleafUrl === "string" ? record.overleafUrl : undefined,
      };
    })
    .filter((message) => message.content || message.overleafUrl);
}

function formatErrorDetails(details: unknown) {
  if (!Array.isArray(details)) return "";
  return details.map((item) => trimMessageContent(item)).filter(Boolean).join("\n");
}

function optionalStoredNumber(value: unknown) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) && numberValue > 0 ? numberValue : undefined;
}

function storedComposerHeight(value: unknown) {
  const numberValue = Number(value);
  return Number.isFinite(numberValue)
    ? Math.max(200, Math.min(900, numberValue))
    : 400;
}

function getDefaultModelForProfile(config?: OpenAiConfigRecord) {
  if (!config) return "";
  return (
    config.model ||
    getSelectableModels(config.provider, config.customModels)[0]?.id ||
    ""
  );
}

function isCustomProfileModel(config: OpenAiConfigRecord, modelId: string) {
  return isUnknownModel(config.provider, config.customModels, modelId);
}

async function readGenerateResponse(response: Response): Promise<GenerateResponse> {
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    return (await response.json()) as GenerateResponse;
  }

  const text = await response.text();
  return {
    data: {
      overleafUrl: "",
    },
    error: text || "Generation failed.",
  };
}

function ChatBubble({
  message,
  onCopy,
  onRegenerate,
}: {
  message: ChatMessage;
  onCopy: (content: string) => void;
  onRegenerate: (content: string) => void;
}) {
  const isUser = message.role === "user";
  const isSystem = message.role === "system";
  const content = trimMessageContent(message.content);

  return (
    <div
      className={`flex w-full ${isUser ? "justify-end" : "justify-start"}`}
    >
      <div
        className={`relative max-w-[82%] rounded-3xl px-4 py-3 text-sm shadow-sm md:text-base ${
          isSystem
            ? "bg-[#1a1f3b] text-slate-300"
            : isUser
            ? "bg-indigo-500 text-white rounded-br-none"
            : "bg-[#151a36] text-slate-100 rounded-bl-none"
        }`}
      >
        {message.isPending ? (
          <div className="typing-dots">
            <span />
            <span />
            <span />
          </div>
        ) : (
          <div className="space-y-2 flex gap-1">
            <p className="whitespace-pre-line mb-0">{content}</p>
            {message.overleafUrl && (
              <a
                className="inline-flex items-center gap-2 text-teal-300 underline-offset-4 hover:underline"
                href={message.overleafUrl}
                target="_blank"
                rel="noreferrer"
              >
                view.
              </a>
            )}
            {isUser && (
              <div className="z-50 flex absolute bottom-[-24px] left-2 items-center gap-4 transition">
                <button
                  type="button"
                  onClick={() => onCopy(content)}
                  className="inline-flex items-center gap-1 text-xs text-slate-200 hover:text-white cursor-pointer"
                  aria-label="Copy job description"
                  title="Copy"
                >
                  <Copy className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => onRegenerate(content)}
                  className="inline-flex items-center gap-1 text-xs text-slate-200 hover:text-white cursor-pointer"
                  aria-label="Regenerate with this job description"
                  title="Regenerate"
                >
                  <RefreshCw className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function ChatInterface() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);
  const previousAiConfigIdRef = useRef<number | undefined>(undefined);
  const { push } = useToast();
  const storageKey = "resume-optimizer-chat";
  const [jobDescription, setJobDescription] = useState("");
  const [templates, setTemplates] = useState<TemplateRecord[]>([]);
  const [prompts, setPrompts] = useState<PromptRecord[]>([]);
  const [aiConfigs, setAiConfigs] = useState<OpenAiConfigRecord[]>([]);
  const [templateId, setTemplateId] = useState<number | undefined>(undefined);
  const [promptId, setPromptId] = useState<number | undefined>(undefined);
  const [aiConfigId, setAiConfigId] = useState<number | undefined>(undefined);
  const [model, setModel] = useState("");
  const [isCustomModel, setIsCustomModel] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [isBusy, setIsBusy] = useState(false);
  const [composerHeight, setComposerHeight] = useState(400);
  const [isHydrated, setIsHydrated] = useState(false);
  const [isNearBottom, setIsNearBottom] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const stored = window.sessionStorage.getItem(storageKey);
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as {
          jobDescription?: string;
          messages?: ChatMessage[];
          templateId?: number;
          promptId?: number;
          aiConfigId?: number;
          model?: string;
          isCustomModel?: boolean;
          composerHeight?: number;
        };
        if (parsed.jobDescription) setJobDescription(trimMessageContent(parsed.jobDescription));
        const storedMessages = sanitizeStoredMessages(parsed.messages);
        if (storedMessages.length) {
          setMessages(storedMessages);
        } else {
          setMessages([defaultWelcome]);
        }
        setTemplateId(optionalStoredNumber(parsed.templateId));
        setPromptId(optionalStoredNumber(parsed.promptId));
        setAiConfigId(optionalStoredNumber(parsed.aiConfigId));
        if (parsed.model) setModel(trimMessageContent(parsed.model));
        setIsCustomModel(Boolean(parsed.isCustomModel));
        setComposerHeight(storedComposerHeight(parsed.composerHeight));
      } catch {
        setMessages([defaultWelcome]);
      }
    } else {
      setMessages([defaultWelcome]);
    }
    setIsHydrated(true);

    const handleBeforeUnload = () => {
      window.sessionStorage.removeItem(storageKey);
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  useEffect(() => {
    if (!isHydrated || typeof window === "undefined") return;
    const payload = {
      jobDescription,
      messages: sanitizeStoredMessages(messages),
      templateId,
      promptId,
      aiConfigId,
      model,
      isCustomModel,
      composerHeight,
    };
    try {
      window.sessionStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      try {
        window.sessionStorage.setItem(
          storageKey,
          JSON.stringify({
            jobDescription: trimMessageContent(jobDescription),
            messages: [defaultWelcome],
            templateId,
            promptId,
            aiConfigId,
            model,
            isCustomModel,
            composerHeight,
          })
        );
      } catch {
        window.sessionStorage.removeItem(storageKey);
      }
    }
  }, [isHydrated, jobDescription, messages, templateId, promptId, aiConfigId, model, isCustomModel, composerHeight]);

  const scrollToBottom = (behavior: ScrollBehavior = "smooth") => {
    messagesEndRef.current?.scrollIntoView({ behavior, block: "end" });
  };

  useEffect(() => {
    const container = scrollRef.current;
    if (!container) return;

    const onScroll = () => {
      const threshold = 120;
      const distance =
        container.scrollHeight - container.scrollTop - container.clientHeight;
      setIsNearBottom(distance < threshold);
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => container.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (isNearBottom) {
      scrollToBottom("smooth");
    }
  }, [messages, isNearBottom]);

  useEffect(() => {
    const load = async () => {
      try {
        const [templatesResponse, promptsResponse, aiConfigsResponse] = await Promise.all([
          fetchTemplates(),
          fetchPrompts(),
          fetchOpenAiConfigs(),
        ]);
        setTemplates(templatesResponse.data);
        setPrompts(promptsResponse.data);
        setAiConfigs(aiConfigsResponse.data);
        const defaultTemplate = templatesResponse.data.find(
          (template) => template.isDefault
        );
        const defaultPrompt = promptsResponse.data.find(
          (prompt) => prompt.isDefault
        );
        const defaultAiConfig = aiConfigsResponse.data.find(
          (config) => config.isDefault
        ) || aiConfigsResponse.data[0];
        setTemplateId((prev) => prev ?? defaultTemplate?.id);
        setPromptId((prev) => prev ?? defaultPrompt?.id);
        setAiConfigId((prev) => prev ?? defaultAiConfig?.id);
        setModel((prev) => {
          if (prev) return prev;
          return getDefaultModelForProfile(defaultAiConfig);
        });
      } catch (error) {
        push({
          title:
            error instanceof Error
              ? error.message
              : "Failed to load templates, prompts, or AI profiles.",
          variant: "error",
        });
      }
    };
    load();
  }, [push]);

  const selectedAiConfig = useMemo(
    () => aiConfigs.find((config) => config.id === aiConfigId),
    [aiConfigs, aiConfigId]
  );
  const selectedProviderModels = useMemo(
    () =>
      selectedAiConfig
        ? getSelectableModels(
            selectedAiConfig.provider,
            selectedAiConfig.customModels
          )
        : [],
    [selectedAiConfig]
  );
  const selectedModelValue = isCustomModel
    ? "__custom"
    : selectedProviderModels.some((item) => item.id === model)
    ? model
    : model
    ? "__custom"
    : "";

  useEffect(() => {
    if (!selectedAiConfig) {
      if (!aiConfigId) {
        setModel("");
        setIsCustomModel(false);
      }
      return;
    }

    const previousId = previousAiConfigIdRef.current;
    previousAiConfigIdRef.current = aiConfigId;

    if (previousId !== undefined && previousId !== aiConfigId) {
      const defaultModel = getDefaultModelForProfile(selectedAiConfig);
      setModel(defaultModel);
      setIsCustomModel(isCustomProfileModel(selectedAiConfig, defaultModel));
    }
  }, [aiConfigId, selectedAiConfig]);

  const helperText = useMemo(() => {
    if (!templates.length || !prompts.length) {
      return "Add at least one template and prompt in Settings before generating.";
    }
    if (!aiConfigs.length) {
      return "Add at least one AI profile in Settings before generating.";
    }
    if (!model.trim()) {
      return "Choose an AI model before generating.";
    }
    return "Press Enter to send. Shift + Enter for a new line.";
  }, [templates.length, prompts.length, aiConfigs.length, model]);

  const handleGenerate = async (overrideText?: string) => {
    const nextText = String(overrideText ?? jobDescription ?? "");
    if (!nextText.trim() || isBusy || inFlightRef.current) return;
    if (!selectedAiConfig || !model.trim()) {
      push({
        title: "Choose an AI profile and model before generating.",
        variant: "error",
      });
      return;
    }

    const userMessage: ChatMessage = {
      id: `user-${Date.now()}`,
      role: "user",
      content: nextText.trim(),
    };

    const pendingMessage: ChatMessage = {
      id: `pending-${Date.now()}`,
      role: "assistant",
      content: "",
      isPending: true,
    };

    setMessages((prev) => [...prev, userMessage, pendingMessage]);
    inFlightRef.current = true;
    setIsBusy(true);
    if (!overrideText) {
      setJobDescription("");
    }

    if (selectedAiConfig) {
      const nextCustomModels = rememberCustomModel(
        selectedAiConfig.provider,
        selectedAiConfig.customModels,
        model.trim()
      );
      setAiConfigs((prev) =>
        prev.map((config) =>
          config.id === selectedAiConfig.id
            ? { ...config, customModels: nextCustomModels }
            : config
        )
      );
      if (
        !isUnknownModel(
          selectedAiConfig.provider,
          nextCustomModels,
          model.trim()
        )
      ) {
        setIsCustomModel(false);
      }
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(() => controller.abort(), GENERATE_TIMEOUT_MS);

    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          jobDescription: userMessage.content,
          templateId,
          promptId,
          aiConfigId,
          model: model.trim(),
        }),
      });
      const json = await readGenerateResponse(response);

      if (!response.ok) {
        push({
          title: json.error || "Generation failed.",
          variant: "error",
        });
        setMessages((prev) =>
          prev.map((message) =>
            message.id === pendingMessage.id
              ? {
                  ...message,
                  isPending: false,
                  content:
                    formatErrorDetails(json.details) ||
                    trimMessageContent(json.error) ||
                    "Generation failed.",
                }
              : message
          )
        );
        return;
      }

      push({ title: "Resume generated successfully.", variant: "success" });
      setMessages((prev) =>
        prev.map((message) =>
          message.id === pendingMessage.id
            ? {
                ...message,
                isPending: false,
                content: "Your resume is ready to",
                overleafUrl: json.data.overleafUrl,
              }
            : message
        )
      );
    } catch (error) {
      const errorMessage =
        error instanceof DOMException && error.name === "AbortError"
          ? "The request took too long and was stopped. Try a faster model or retry in a moment."
          : error instanceof Error
          ? error.message
          : "Generation failed.";
      push({ title: errorMessage, variant: "error" });
      setMessages((prev) =>
        prev.map((message) =>
          message.id === pendingMessage.id
            ? {
                ...message,
                isPending: false,
                content: errorMessage,
              }
            : message
        )
      );
    } finally {
      window.clearTimeout(timeoutId);
      inFlightRef.current = false;
      setIsBusy(false);
    }
  };

  const handleResizeStart = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startY = event.clientY;
    const startHeight = composerHeight;
    const containerHeight =
      containerRef.current?.getBoundingClientRect().height ?? 0;

    const minHeight = 200;
    const maxHeight = Math.max(220, containerHeight - 180);

    const onMove = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientY - startY;
      const next = Math.max(
        minHeight,
        Math.min(maxHeight, startHeight - delta)
      );
      setComposerHeight(next);
    };

    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <div
      ref={containerRef}
      className="relative flex h-[calc(100vh-120px)] flex-col rounded-[32px] border border-[#2a2f55] bg-[#0f1228]/90 p-4 md:p-6 !pr-0"
    >
      <div
        ref={scrollRef}
        className="relative flex-1 space-y-4 overflow-y-auto pb-4 pr-4 md:pr-6"
      >
        {messages.map((message) => (
          <ChatBubble
            key={message.id}
            message={message}
            onCopy={(content) => {
              navigator.clipboard.writeText(content).then(
                () => push({ title: "Copied to clipboard.", variant: "success" }),
                () => push({ title: "Copy failed.", variant: "error" })
              );
            }}
            onRegenerate={(content) => handleGenerate(content)}
          />
        ))}
        <div ref={messagesEndRef} />
      </div>
      {!isNearBottom && (
        <button
          type="button"
          onClick={() => scrollToBottom("smooth")}
          className="absolute left-1/2 z-10 flex h-10 w-10 -translate-x-1/2 items-center justify-center rounded-full border border-[#2a2f55] bg-[#111633]/75 text-slate-200 shadow-lg transition hover:bg-[#111633]/90 cursor-pointer"
          style={{ bottom: composerHeight + 70 }}
          aria-label="Jump to latest"
          title="Jump to latest"
        >
          <ChevronDown className="h-5 w-5" />
        </button>
      )}
      <div className="mt-auto flex flex-col gap-3 border-t border-[#2a2f55] pt-4 pr-4 md:pr-6">
        <div
          className="relative -mt-4 mb-2 h-4 cursor-row-resize"
          onPointerDown={handleResizeStart}
          aria-label="Resize composer"
          title="Drag to resize"
        >
          <div className="absolute left-1/2 top-1/2 h-[2px] w-14 -translate-x-1/2 -translate-y-1/2 rounded-full bg-indigo-400/40" />
        </div>
        <div
          className="flex flex-col gap-3 lg:flex-row lg:items-stretch"
          style={{ height: composerHeight }}
        >
          <div className="flex h-full flex-1 flex-col gap-2 lg:px-4 !pl-0 lg:w-[85%]">
            <Textarea
              className="min-h-[96px] flex-1 border-[#2a2f55] bg-[#10142f] text-slate-100 placeholder:text-slate-500 focus-visible:ring-indigo-400/60"
              placeholder="Paste job description here..."
              value={jobDescription}
              onChange={(event) => setJobDescription(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  handleGenerate();
                }
              }}
            />
            <span className="text-xs text-slate-400">
              {isBusy ? "Generating..." : helperText}
            </span>
          </div>
          <div className="flex h-full flex-col gap-3 lg:w-[15%]">
            <div className="flex">
              <Button
                onClick={() => handleGenerate()}
                disabled={isBusy || !jobDescription.trim() || !selectedAiConfig || !model.trim()}
                className="w-full"
              >
                Generate
              </Button>
            </div>
            <div className="flex flex-col gap-3">
              <label className="space-y-1 text-xs text-slate-300">
                <div className="mb-1">Template</div>
                <div className="relative">
                  <select
                    className="h-10 w-full truncate min-w-[170px] appearance-none rounded-xl border border-[#2a2f55] bg-[#111633] px-3 pr-9 text-sm text-slate-100"
                    value={templateId ?? ""}
                    onChange={(event) =>
                      setTemplateId(
                        event.target.value
                          ? Number(event.target.value)
                          : undefined
                      )
                    }
                  >
                    <option value="">Select template</option>
                    {templates.map((template) => (
                      <option key={template.id} value={template.id}>
                        {template.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                </div>
              </label>
              <label className="space-y-1 text-xs text-slate-300">
                <div className="mb-1">Prompt</div>
                <div className="relative">
                  <select
                    className="h-10 w-full truncate min-w-[170px] appearance-none rounded-xl border border-[#2a2f55] bg-[#111633] px-3 pr-9 text-sm text-slate-100"
                    value={promptId ?? ""}
                    onChange={(event) =>
                      setPromptId(
                        event.target.value ? Number(event.target.value) : undefined
                      )
                    }
                  >
                    <option value="">Select prompt</option>
                    {prompts.map((prompt) => (
                      <option key={prompt.id} value={prompt.id}>
                        {prompt.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                </div>
              </label>
              <label className="space-y-1 text-xs text-slate-300">
                <div className="mb-1">AI profile</div>
                <div className="relative">
                  <select
                    className="h-10 w-full truncate min-w-[170px] appearance-none rounded-xl border border-[#2a2f55] bg-[#111633] px-3 pr-9 text-sm text-slate-100"
                    value={aiConfigId ?? ""}
                    onChange={(event) => {
                      const nextId = event.target.value
                        ? Number(event.target.value)
                        : undefined;
                      const nextConfig = aiConfigs.find((config) => config.id === nextId);
                      const nextModel = getDefaultModelForProfile(nextConfig);
                      setAiConfigId(nextId);
                      setIsCustomModel(
                        nextConfig ? isCustomProfileModel(nextConfig, nextModel) : false
                      );
                      setModel(nextModel);
                    }}
                  >
                    <option value="">Select AI profile</option>
                    {aiConfigs.map((config) => (
                      <option key={config.id} value={config.id}>
                        {config.name} - {getProviderLabel(config.provider)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                </div>
              </label>
              <label className="space-y-1 text-xs text-slate-300">
                <div className="mb-1">Model</div>
                <div className="relative">
                  <select
                    className="h-10 w-full truncate min-w-[170px] appearance-none rounded-xl border border-[#2a2f55] bg-[#111633] px-3 pr-9 text-sm text-slate-100"
                    value={selectedModelValue}
                    onChange={(event) => {
                      const nextModel = event.target.value;
                      setIsCustomModel(nextModel === "__custom");
                      setModel(nextModel === "__custom" ? "" : nextModel);
                    }}
                    disabled={!selectedAiConfig}
                  >
                    <option value="">Select model</option>
                    {selectedProviderModels.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.custom ? `${item.label} (saved)` : item.label}
                        {item.thinking ? " (thinking)" : ""}
                      </option>
                    ))}
                    <option value="__custom">Custom model ID</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                </div>
              </label>
              {selectedModelValue === "__custom" && (
                <input
                  className="h-10 w-full min-w-[170px] rounded-xl border border-[#2a2f55] bg-[#111633] px-3 text-sm text-slate-100 placeholder:text-slate-500"
                  placeholder="Custom model ID"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
