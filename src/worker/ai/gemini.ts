import type {
  AiModelTier,
  BuildBatchPayload,
  IntakeResponsePayload,
} from "../../shared/types";
import {
  buildBatchBuilderSystemPrompt,
  buildBatchUserPrompt,
  buildIntakeSystemPrompt,
  buildIntakeUserPrompt,
  estimateCostUsd,
  normalizeIntakePayload,
  type AiEngine,
  type BuildBatchInput,
  type EngineResult,
  type IntakeInput,
  type TokenUsage,
} from "./engine";

interface GeminiApiResponse {
  candidates?: Array<{
    content?: {
      parts?: Array<{ text?: string }>;
    };
    finishReason?: string;
  }>;
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
  };
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
}

const INTAKE_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    reply: { type: "STRING" },
    followUpQuestions: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    artDirectorNotes: {
      type: "ARRAY",
      items: { type: "STRING" },
    },
    updatedBatch: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          id: { type: "STRING" },
          title: { type: "STRING" },
          detail: { type: "STRING" },
          area: {
            type: "STRING",
            enum: ["copy", "layout", "style", "media", "structure"],
          },
          artDirectorNote: { type: "STRING" },
        },
        required: ["id", "title", "detail", "area"],
      },
    },
    readyToBuild: { type: "BOOLEAN" },
  },
  required: ["reply", "followUpQuestions", "artDirectorNotes", "updatedBatch", "readyToBuild"],
};

const BUILD_BATCH_SCHEMA = {
  type: "OBJECT",
  properties: {
    summary: { type: "STRING" },
    artDirectorSignoff: { type: "STRING" },
    html: { type: "STRING" },
    css: { type: "STRING" },
  },
  required: ["summary", "artDirectorSignoff", "html", "css"],
};

export class GeminiAiEngine implements AiEngine {
  readonly providerName = "gemini";
  private readonly apiKey: string;

  constructor(apiKey: string) {
    this.apiKey = apiKey;
  }

  private async callStructured<T>(
    model: AiModelTier,
    systemInstruction: string,
    userPrompt: string,
    responseSchema: Record<string, unknown>,
    maxOutputTokens: number
  ): Promise<EngineResult<T>> {
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model
    )}:generateContent`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": this.apiKey,
      },
      body: JSON.stringify({
        system_instruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: userPrompt }],
          },
        ],
        generationConfig: {
          temperature: 0.35,
          maxOutputTokens,
          responseMimeType: "application/json",
          responseSchema,
        },
      }),
    });

    const payload = (await response.json()) as GeminiApiResponse;
    if (!response.ok || payload.error) {
      const errMsg = payload.error?.message ?? `Gemini HTTP ${response.status}`;
      throw new Error(`Gemini API error: ${errMsg}`);
    }

    const rawText = payload.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      const reason = payload.candidates?.[0]?.finishReason ?? "UNKNOWN";
      throw new Error(`Gemini returned an empty response (finishReason: ${reason}).`);
    }

    let parsed: T;
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      throw new Error("Gemini returned malformed JSON payload.");
    }

    const usage: TokenUsage = {
      inputTokens: payload.usageMetadata?.promptTokenCount ?? 0,
      outputTokens:
        (payload.usageMetadata?.candidatesTokenCount ?? 0) +
        (payload.usageMetadata?.thoughtsTokenCount ?? 0),
    };

    return {
      data: parsed,
      model,
      usage,
      costUsd: estimateCostUsd(model, usage),
    };
  }

  async intakeTurn(input: IntakeInput): Promise<EngineResult<IntakeResponsePayload>> {
    const prompt = buildIntakeUserPrompt(input);

    const result = await this.callStructured<IntakeResponsePayload>(
      input.model,
      buildIntakeSystemPrompt(input.site),
      prompt,
      INTAKE_RESPONSE_SCHEMA,
      4096
    );

    result.data = normalizeIntakePayload(result.data);
    return result;
  }

  async buildBatch(input: BuildBatchInput): Promise<EngineResult<BuildBatchPayload>> {
    const prompt = buildBatchUserPrompt(input);

    return this.callStructured<BuildBatchPayload>(
      input.model,
      buildBatchBuilderSystemPrompt(input.site),
      prompt,
      BUILD_BATCH_SCHEMA,
      32768
    );
  }
}
