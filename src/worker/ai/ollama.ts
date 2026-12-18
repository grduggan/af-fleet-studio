import type {
  BuildBatchPayload,
  IntakeResponsePayload,
} from "../../shared/types";
import {
  buildBatchBuilderSystemPrompt,
  buildBatchUserPrompt,
  buildIntakeSystemPrompt,
  buildIntakeUserPrompt,
  normalizeIntakePayload,
  type AiEngine,
  type BuildBatchInput,
  type EngineResult,
  type IntakeInput,
  type TokenUsage,
} from "./engine";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
export const DEFAULT_OLLAMA_MODEL = "qwen2.5:3b-instruct";
const OLLAMA_TEMPERATURE = 0.1;

interface OpenAiChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
  };
}

export interface OllamaEngineOptions {
  baseUrl?: string;
  model?: string;
  fetchImpl?: typeof fetch;
}

const INTAKE_JSON_CONTRACT = [
  ``,
  `OUTPUT FORMAT (STRICT JSON ONLY — NO MARKDOWN, NO PROSE OUTSIDE JSON):`,
  `Return a single JSON object with these exact keys:`,
  `{`,
  `  "reply": "string (warm, concise Art Director response to the owner)",`,
  `  "followUpQuestions": ["string"],`,
  `  "artDirectorNotes": ["string"],`,
  `  "updatedBatch": [`,
  `    { "id": "item-1", "title": "string", "detail": "string", "area": "copy|layout|style|media|structure", "artDirectorNote": "optional string" }`,
  `  ],`,
  `  "readyToBuild": boolean`,
  `}`,
].join("\n");

const BUILD_JSON_CONTRACT = [
  ``,
  `OUTPUT FORMAT (STRICT JSON ONLY — NO MARKDOWN, NO PROSE OUTSIDE JSON):`,
  `Return a single JSON object with these exact keys:`,
  `{`,
  `  "summary": "string (concise summary of implemented changes)",`,
  `  "artDirectorSignoff": "string (brief design & mobile QA sign-off note)",`,
  `  "html": "string (complete valid index.html document)",`,
  `  "css": "string (complete valid styles.css stylesheet)"`,
  `}`,
].join("\n");

function stripCodeFences(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("```")) return trimmed;
  return trimmed
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Local Ollama AI Engine targeting OpenAI-compatible `/v1/chat/completions`.
 * Designed for local dev / Mac-Tunnel inference with fail-closed validation.
 */
export class OllamaLocalEngine implements AiEngine {
  readonly providerName = "ollama";
  readonly baseUrl: string;
  readonly model: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OllamaEngineOptions = {}) {
    const rawUrl = options.baseUrl?.trim() || DEFAULT_OLLAMA_BASE_URL;
    this.baseUrl = rawUrl.replace(/\/+$/, "");
    this.model = options.model?.trim() || DEFAULT_OLLAMA_MODEL;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
  }

  private async callChatJson<T>(
    systemInstruction: string,
    userPrompt: string,
    maxTokens: number
  ): Promise<{ parsed: unknown; usage: TokenUsage }> {
    const endpoint = `${this.baseUrl}/v1/chat/completions`;
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.model,
          temperature: OLLAMA_TEMPERATURE,
          max_tokens: maxTokens,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: userPrompt },
          ],
        }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Ollama request failed (${endpoint}): ${msg}`);
    }

    let payload: OpenAiChatCompletionResponse;
    try {
      payload = (await response.json()) as OpenAiChatCompletionResponse;
    } catch {
      throw new Error(`Ollama returned non-JSON HTTP ${response.status} response.`);
    }

    if (!response.ok || payload.error) {
      const errMsg = payload.error?.message ?? `Ollama HTTP ${response.status}`;
      throw new Error(`Ollama API error: ${errMsg}`);
    }

    const rawText = payload.choices?.[0]?.message?.content;
    if (typeof rawText !== "string" || !rawText.trim()) {
      const reason = payload.choices?.[0]?.finish_reason ?? "UNKNOWN";
      throw new Error(`Ollama returned an empty response (finish_reason: ${reason}).`);
    }

    let parsed: T;
    try {
      parsed = JSON.parse(stripCodeFences(rawText)) as T;
    } catch {
      throw new Error("Ollama returned malformed JSON payload.");
    }

    if (!isPlainObject(parsed)) {
      throw new Error("Ollama returned non-object JSON payload.");
    }

    const usage: TokenUsage = {
      inputTokens: Math.max(0, Number(payload.usage?.prompt_tokens ?? 0) || 0),
      outputTokens: Math.max(0, Number(payload.usage?.completion_tokens ?? 0) || 0),
    };

    return { parsed, usage };
  }

  async intakeTurn(input: IntakeInput): Promise<EngineResult<IntakeResponsePayload>> {
    const systemPrompt = `${buildIntakeSystemPrompt(input.site)}\n${INTAKE_JSON_CONTRACT}`;
    const userPrompt = buildIntakeUserPrompt(input);

    const { parsed, usage } = await this.callChatJson<Partial<IntakeResponsePayload>>(
      systemPrompt,
      userPrompt,
      2048
    );

    if (!isPlainObject(parsed) || typeof parsed.reply !== "string" || !parsed.reply.trim()) {
      throw new Error("Ollama intake response missing required 'reply' field.");
    }

    return {
      data: normalizeIntakePayload(parsed as Partial<IntakeResponsePayload>),
      model: input.model,
      usage,
      costUsd: 0,
    };
  }

  async buildBatch(input: BuildBatchInput): Promise<EngineResult<BuildBatchPayload>> {
    const systemPrompt = `${buildBatchBuilderSystemPrompt(input.site)}\n${BUILD_JSON_CONTRACT}`;
    const userPrompt = buildBatchUserPrompt(input);

    const { parsed, usage } = await this.callChatJson<Partial<BuildBatchPayload>>(
      systemPrompt,
      userPrompt,
      8192
    );

    if (
      !isPlainObject(parsed) ||
      typeof parsed.html !== "string" ||
      !parsed.html.trim() ||
      typeof parsed.css !== "string"
    ) {
      throw new Error("Ollama build response missing required 'html' or 'css' field.");
    }

    return {
      data: {
        summary:
          typeof parsed.summary === "string" && parsed.summary.trim()
            ? parsed.summary.trim()
            : `Applied ${input.batch.length} batched change(s).`,
        artDirectorSignoff:
          typeof parsed.artDirectorSignoff === "string" && parsed.artDirectorSignoff.trim()
            ? parsed.artDirectorSignoff.trim()
            : "Local Ollama build completed.",
        html: parsed.html,
        css: parsed.css,
      },
      model: input.model,
      usage,
      costUsd: 0,
    };
  }
}
