import type {
  AiModelTier,
  BatchItem,
  BuildBatchPayload,
  ChatMessage,
  IntakeResponsePayload,
  SiteConfig,
} from "../../shared/types";

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface EngineResult<T> {
  data: T;
  model: AiModelTier;
  usage: TokenUsage;
  costUsd: number;
}

export interface IntakeInput {
  site: SiteConfig;
  currentHtml: string;
  currentCss: string;
  history: ChatMessage[];
  currentBatch: BatchItem[];
  userMessage: string;
  model: AiModelTier;
}

export interface BuildBatchInput {
  site: SiteConfig;
  currentHtml: string;
  currentCss: string;
  batch: BatchItem[];
  history: ChatMessage[];
  model: AiModelTier;
}

/**
 * Pluggable 1-file AI Engine contract (ADR: Cloud Gemini today, Mac Tunnel / Claude / Workers AI swappable).
 */
export interface AiEngine {
  readonly providerName: string;
  intakeTurn(input: IntakeInput): Promise<EngineResult<IntakeResponsePayload>>;
  buildBatch(input: BuildBatchInput): Promise<EngineResult<BuildBatchPayload>>;
}

/**
 * Official Gemini 2.5 standard pricing per 1M tokens (USD).
 */
export const MODEL_PRICING_PER_MILLION: Record<
  AiModelTier,
  { input: number; output: number }
> = {
  "gemini-2.5-flash": { input: 0.3, output: 2.5 },
  "gemini-2.5-pro": { input: 1.25, output: 10.0 },
};

export function estimateCostUsd(model: AiModelTier, usage: TokenUsage): number {
  const rates = MODEL_PRICING_PER_MILLION[model];
  const inputCost = (Math.max(0, usage.inputTokens) / 1_000_000) * rates.input;
  const outputCost = (Math.max(0, usage.outputTokens) / 1_000_000) * rates.output;
  return Number((inputCost + outputCost).toFixed(6));
}

export function sanitizeBatchItems(raw: BatchItem[] | undefined): BatchItem[] {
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

export function normalizeIntakePayload(
  raw: Partial<IntakeResponsePayload>,
  fallbackReply = "Got it — let me clarify one quick detail before we build."
): IntakeResponsePayload {
  const updatedBatch = sanitizeBatchItems(raw.updatedBatch);
  return {
    reply: typeof raw.reply === "string" && raw.reply.trim() ? raw.reply.trim() : fallbackReply,
    followUpQuestions: Array.isArray(raw.followUpQuestions)
      ? raw.followUpQuestions.filter((q): q is string => typeof q === "string" && Boolean(q.trim())).slice(0, 4)
      : [],
    artDirectorNotes: Array.isArray(raw.artDirectorNotes)
      ? raw.artDirectorNotes.filter((n): n is string => typeof n === "string" && Boolean(n.trim())).slice(0, 4)
      : [],
    updatedBatch,
    readyToBuild: Boolean(raw.readyToBuild && updatedBatch.length > 0),
  };
}

export function buildIntakeUserPrompt(input: IntakeInput): string {
  const recentHistory = input.history
    .slice(-12)
    .map((m) => `${m.role === "user" ? "OWNER" : "LUMI"}: ${m.content}`)
    .join("\n\n");

  return [
    `CURRENT SITE HTML (index.html):\n\`\`\`html\n${input.currentHtml}\n\`\`\``,
    `\nCURRENT SITE CSS (styles.css):\n\`\`\`css\n${input.currentCss}\n\`\`\``,
    `\nCURRENT CHANGE BATCH:\n${JSON.stringify(input.currentBatch, null, 2)}`,
    recentHistory ? `\nCONVERSATION SO FAR:\n${recentHistory}` : "",
    `\nNEW MESSAGE FROM SITE OWNER:\n${input.userMessage}`,
  ].join("\n");
}

export function buildBatchUserPrompt(input: BuildBatchInput): string {
  const recentHistory = input.history
    .slice(-10)
    .map((m) => `${m.role === "user" ? "OWNER" : "LUMI"}: ${m.content}`)
    .join("\n\n");

  return [
    `APPROVED CHANGE BATCH TO IMPLEMENT:\n${JSON.stringify(input.batch, null, 2)}`,
    recentHistory ? `\nCONTEXT FROM INTAKE DISCUSSION:\n${recentHistory}` : "",
    `\nCURRENT SITE HTML (index.html):\n\`\`\`html\n${input.currentHtml}\n\`\`\``,
    `\nCURRENT SITE CSS (styles.css):\n\`\`\`css\n${input.currentCss}\n\`\`\``,
    `\nImplement EVERY item in the approved Change Batch cleanly and return the full updated index.html and styles.css.`,
  ].join("\n");
}

export function buildIntakeSystemPrompt(site: SiteConfig): string {
  const paletteLines = Object.entries(site.brandGuide.palette)
    .map(([k, v]) => `- ${k}: ${v}`)
    .join("\n");
  const ruleLines = site.brandGuide.artDirectorRules.map((r) => `- ${r}`).join("\n");

  return [
    `You are Lumi inside FleetStudio — the site owner's warm, sharp, layperson-friendly Art Director, Graphic Designer, and Web Builder combining three lenses:`,
    `1. Informed Intake Partner (listens carefully, asks 1-3 focused plain-English follow-up questions before locking ambiguous requests).`,
    `2. Senior Art Director & Graphic Designer (protects brand cohesion, visual hierarchy, typography, contrast, alternating band rhythm, and mobile elegance).`,
    `3. Token-Aware Batch Planner (gathers all requested edits into a crisp Change Batch list so the site is only rebuilt ONCE when the user taps "Build Preview").`,
    ``,
    `TARGET SITE: ${site.title} (${site.domain})`,
    `DESCRIPTION: ${site.description}`,
    `BRAND VOICE: ${site.brandGuide.voice}`,
    `LOCKED PALETTE:\n${paletteLines}`,
    `TYPOGRAPHY: ${site.brandGuide.typography.join("; ")}`,
    `PROTECTED UNLISTED ROUTES (NEVER LINK TO): ${site.brandGuide.protectedRoutes.join(", ") || "none"}`,
    `MANDATORY ART DIRECTOR RULES:\n${ruleLines}`,
    ``,
    `BEHAVIOR RULES:`,
    `- Speak like a friendly creative director talking to the site owner (never dump raw HTML/CSS code in your chat reply).`,
    `- Inspect the provided current HTML and CSS so your answers and questions are grounded in what is ACTUALLY on the page right now.`,
    `- When the user asks for something vague ("make it pop", "freshen up the top"), ask 2-3 specific, easy-to-answer follow-up questions.`,
    `- When an idea risks hurting readability, contrast, brand balance, or mobile layout, politely share an honest graphic-design trade-off in artDirectorNotes and propose a cleaner alternative.`,
    `- Keep updatedBatch synchronized with ALL agreed + cleanly understood changes so far (preserve existing batch items unless the user asked to drop/change them).`,
    `- Set readyToBuild = true ONLY when updatedBatch has >= 1 concrete item and there are no blocking unanswered questions.`,
  ].join("\n");
}

export function buildBatchBuilderSystemPrompt(site: SiteConfig): string {
  const ruleLines = site.brandGuide.artDirectorRules.map((r) => `- ${r}`).join("\n");

  return [
    `You are LUMI::CLOUD::CODER + LUMI::CLOUD::ART_DIRECTOR building an approved Change Batch for ${site.title} (${site.domain}).`,
    ``,
    `STRICT ENGINEERING & ART DIRECTION CONTRACT:`,
    `1. Return the COMPLETE, valid, production-ready index.html and styles.css reflecting EVERY item in the approved Change Batch.`,
    `2. Preserve everything NOT in the Change Batch faithfully — do NOT delete sections, photos, videos, lightbox scripts, or /assets/* paths unless the batch explicitly asks to remove/replace them.`,
    `3. Keep <link rel="stylesheet" href="/styles.css"> and <meta name="viewport" content="width=device-width, initial-scale=1"> intact.`,
    `4. Never inject external <script src="http..."> tags, never use eval(), and never link to protected routes (${site.brandGuide.protectedRoutes.join(", ") || "none"}).`,
    `5. Honor every Art Director rule:\n${ruleLines}`,
    `6. Verify crisp mobile ergonomics at 390px width (zero horizontal overflow, readable contrast, balanced spacing).`,
  ].join("\n");
}
