import type {
  AiModelTier,
  BatchItem,
  BuildBatchPayload,
  IntakeResponsePayload,
} from "../../shared/types";
import {
  buildBatchBuilderSystemPrompt,
  buildIntakeSystemPrompt,
  estimateCostUsd,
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

function sanitizeBatchItems(raw: BatchItem[] | undefined): BatchItem[] {
  if (!Array.isArray(raw)) return [];
  const validAreas = new Set(["copy", "layout", "style", "media", "structure"]);
  return raw
    .filter((item) => item && typeof item.title === "string" && item.title.trim().length > 0)
    .slice(0, 20)
    .map((item, idx) => ({
      id: item.id && item.id.trim() ? item.id.trim() : `item-${idx + 1}`,
      title: item.title.trim(),
      detail: typeof item.detail === "string" ? item.detail.trim() : "",
      area: validAreas.has(item.area) ? item.area : "copy",
      artDirectorNote:
        typeof item.artDirectorNote === "string" && item.artDirectorNote.trim()
          ? item.artDirectorNote.trim()
          : undefined,
    }));
}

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
    const recentHistory = input.history
      .slice(-12)
      .map((m) => `${m.role === "user" ? "OWNER" : "LUMI"}: ${m.content}`)
      .join("\n\n");

    const prompt = [
      `CURRENT SITE HTML (index.html):\n\`\`\`html\n${input.currentHtml}\n\`\`\``,
      `\nCURRENT SITE CSS (styles.css):\n\`\`\`css\n${input.currentCss}\n\`\`\``,
      `\nCURRENT CHANGE BATCH:\n${JSON.stringify(input.currentBatch, null, 2)}`,
      recentHistory ? `\nCONVERSATION SO FAR:\n${recentHistory}` : "",
      `\nNEW MESSAGE FROM SITE OWNER:\n${input.userMessage}`,
    ].join("\n");

    const result = await this.callStructured<IntakeResponsePayload>(
      input.model,
      buildIntakeSystemPrompt(input.site),
      prompt,
      INTAKE_RESPONSE_SCHEMA,
      4096
    );

    result.data = {
      reply: result.data.reply?.trim() || "Got it — let me clarify one quick detail before we build.",
      followUpQuestions: Array.isArray(result.data.followUpQuestions)
        ? result.data.followUpQuestions.filter((q) => typeof q === "string" && q.trim()).slice(0, 4)
        : [],
      artDirectorNotes: Array.isArray(result.data.artDirectorNotes)
        ? result.data.artDirectorNotes.filter((n) => typeof n === "string" && n.trim()).slice(0, 4)
        : [],
      updatedBatch: sanitizeBatchItems(result.data.updatedBatch),
      readyToBuild: Boolean(result.data.readyToBuild && sanitizeBatchItems(result.data.updatedBatch).length > 0),
    };

    return result;
  }

  async buildBatch(input: BuildBatchInput): Promise<EngineResult<BuildBatchPayload>> {
    const recentHistory = input.history
      .slice(-10)
      .map((m) => `${m.role === "user" ? "OWNER" : "LUMI"}: ${m.content}`)
      .join("\n\n");

    const prompt = [
      `APPROVED CHANGE BATCH TO IMPLEMENT:\n${JSON.stringify(input.batch, null, 2)}`,
      recentHistory ? `\nCONTEXT FROM INTAKE DISCUSSION:\n${recentHistory}` : "",
      `\nCURRENT SITE HTML (index.html):\n\`\`\`html\n${input.currentHtml}\n\`\`\``,
      `\nCURRENT SITE CSS (styles.css):\n\`\`\`css\n${input.currentCss}\n\`\`\``,
      `\nImplement EVERY item in the approved Change Batch cleanly and return the full updated index.html and styles.css.`,
    ].join("\n");

    return this.callStructured<BuildBatchPayload>(
      input.model,
      buildBatchBuilderSystemPrompt(input.site),
      prompt,
      BUILD_BATCH_SCHEMA,
      32768
    );
  }
}
