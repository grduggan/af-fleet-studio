export type AiModelTier = "gemini-2.5-flash" | "gemini-2.5-pro";

export interface SiteBrandGuide {
  brandName: string;
  tagline: string;
  voice: string;
  palette: Record<string, string>;
  typography: string[];
  protectedRoutes: string[];
  artDirectorRules: string[];
}

export interface SiteConfig {
  slug: string;
  title: string;
  domain: string;
  liveOrigin: string;
  workerName: string;
  description: string;
  brandGuide: SiteBrandGuide;
}

export interface BatchItem {
  id: string;
  title: string;
  detail: string;
  area: "copy" | "layout" | "style" | "media" | "structure";
  artDirectorNote?: string;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  questions?: string[];
  artDirectorNotes?: string[];
  modelUsed?: AiModelTier;
  costUsd?: number;
  createdAt: string;
}

export interface RevisionSummary {
  id: number;
  label: string;
  summary: string;
  source: "live-sync" | "ai-batch" | "rollback";
  modelUsed?: AiModelTier | null;
  costUsd: number;
  approvedForPublish: boolean;
  approvedAt?: string | null;
  createdAt: string;
}

export interface CostSummary {
  sessionUsd: number;
  dailyUsd: number;
  maxSessionUsd: number;
  maxDailyUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  remainingSessionUsd: number;
}

export interface ValidationReport {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export interface StudioStateResponse {
  site: SiteConfig;
  aiConfigured: boolean;
  authMode: "cloudflare-access" | "passcode" | "open-dev";
  userLabel: string;
  activeRevisionId: number | null;
  previewUrl: string;
  messages: ChatMessage[];
  batch: BatchItem[];
  revisions: RevisionSummary[];
  cost: CostSummary;
}

export interface IntakeResponsePayload {
  reply: string;
  followUpQuestions: string[];
  artDirectorNotes: string[];
  updatedBatch: BatchItem[];
  readyToBuild: boolean;
}

export interface BuildBatchPayload {
  summary: string;
  artDirectorSignoff: string;
  html: string;
  css: string;
}
