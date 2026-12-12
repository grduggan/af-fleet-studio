import { DurableObject } from "cloudflare:workers";
import type {
  AiModelTier,
  BatchItem,
  ChatMessage,
  CostSummary,
  RevisionSummary,
  SiteConfig,
  ValidationReport,
} from "../shared/types";
import { GeminiAiEngine } from "./ai/gemini";
import { getSiteConfig } from "./site-registry";
import { validateSiteBuild } from "./validator";

export interface WorkerEnv {
  ASSETS: Fetcher;
  SITE_STUDIO: DurableObjectNamespace<SiteStudioDO>;
  APP_NAME?: string;
  DEFAULT_MODEL?: string;
  MAX_SESSION_USD?: string;
  MAX_DAILY_USD?: string;
  GEMINI_API_KEY?: string;
  FLEET_ACCESS_CODE?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  CF_ACCESS_AUD?: string;
}

interface RevisionMetaRow extends Record<string, SqlStorageValue> {
  id: number;
  label: string;
  summary: string;
  source: string;
  model_used: string | null;
  cost_usd: number;
  approved_for_publish: number;
  approved_at: string | null;
  created_at: string;
}

interface RevisionRow extends RevisionMetaRow {
  html: string;
  css: string;
}

interface MessageRow extends Record<string, SqlStorageValue> {
  id: string;
  role: string;
  content: string;
  questions_json: string;
  notes_json: string;
  model_used: string | null;
  cost_usd: number;
  created_at: string;
}

interface MetaRow extends Record<string, SqlStorageValue> {
  key: string;
  value: string;
}

interface CostRow extends Record<string, SqlStorageValue> {
  total_usd: number | null;
  total_in: number | null;
  total_out: number | null;
}

export interface StudioSnapshot {
  activeRevisionId: number | null;
  messages: ChatMessage[];
  batch: BatchItem[];
  revisions: RevisionSummary[];
  cost: CostSummary;
}

export interface ActivePreviewPayload {
  revisionId: number;
  html: string;
  css: string;
  approvedForPublish: boolean;
  createdAt: string;
}

export interface BuildActionResult {
  revision: RevisionSummary;
  validation: ValidationReport;
  artDirectorSignoff: string;
  cost: CostSummary;
}

const MAX_FETCH_BYTES = 1_000_000;

function parsePositiveFloat(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeModel(requested: string | undefined, defaultModel: string | undefined): AiModelTier {
  if (requested === "gemini-2.5-pro") return "gemini-2.5-pro";
  if (requested === "gemini-2.5-flash") return "gemini-2.5-flash";
  return defaultModel === "gemini-2.5-pro" ? "gemini-2.5-pro" : "gemini-2.5-flash";
}

function todayUtcPrefix(): string {
  return new Date().toISOString().slice(0, 10);
}

async function fetchTextBounded(url: string): Promise<string> {
  const res = await fetch(url, {
    headers: { "User-Agent": "FleetStudio/1.0 (Cloudflare Workers)" },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch ${url} (HTTP ${res.status})`);
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_FETCH_BYTES) {
    throw new Error(`Response from ${url} exceeded ${MAX_FETCH_BYTES} bytes.`);
  }
  return new TextDecoder().decode(buf);
}

/**
 * One SQLite-backed Durable Object per web-fleet site slug (e.g. "squatchart").
 * Stores Intake LUMI conversations, agreed Change Batch, versioned HTML/CSS revisions,
 * Hard Gate #2 publish approvals, and strict USD token/cost ledger.
 */
export class SiteStudioDO extends DurableObject<WorkerEnv> {
  constructor(ctx: DurableObjectState, env: WorkerEnv) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.sql.exec(`
        CREATE TABLE IF NOT EXISTS meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          questions_json TEXT NOT NULL DEFAULT '[]',
          notes_json TEXT NOT NULL DEFAULT '[]',
          model_used TEXT,
          cost_usd REAL NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS revisions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          label TEXT NOT NULL,
          summary TEXT NOT NULL,
          source TEXT NOT NULL,
          model_used TEXT,
          cost_usd REAL NOT NULL DEFAULT 0,
          html TEXT NOT NULL,
          css TEXT NOT NULL,
          approved_for_publish INTEGER NOT NULL DEFAULT 0,
          approved_at TEXT,
          created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS usage_ledger (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          day_utc TEXT NOT NULL,
          action TEXT NOT NULL,
          model TEXT NOT NULL,
          input_tokens INTEGER NOT NULL,
          output_tokens INTEGER NOT NULL,
          cost_usd REAL NOT NULL,
          created_at TEXT NOT NULL
        );
      `);
    });
  }

  private getMeta(key: string): string | null {
    const rows = this.ctx.storage.sql
      .exec<MetaRow>("SELECT key, value FROM meta WHERE key = ?", key)
      .toArray();
    return rows.length > 0 ? rows[0].value : null;
  }

  private setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      key,
      value
    );
  }

  private getActiveRevisionId(): number | null {
    const raw = this.getMeta("active_revision_id");
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) ? parsed : null;
  }

  private getBatch(): BatchItem[] {
    const raw = this.getMeta("batch_json");
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as BatchItem[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private setBatch(batch: BatchItem[]): void {
    this.setMeta("batch_json", JSON.stringify(batch));
  }

  private getMessages(): ChatMessage[] {
    const rows = this.ctx.storage.sql
      .exec<MessageRow>(
        "SELECT id, role, content, questions_json, notes_json, model_used, cost_usd, created_at FROM messages ORDER BY rowid ASC LIMIT 100"
      )
      .toArray();
    return rows.map((row) => ({
      id: row.id,
      role: row.role === "user" ? "user" : "assistant",
      content: row.content,
      questions: JSON.parse(row.questions_json) as string[],
      artDirectorNotes: JSON.parse(row.notes_json) as string[],
      modelUsed:
        row.model_used === "gemini-2.5-pro" || row.model_used === "gemini-2.5-flash"
          ? row.model_used
          : undefined,
      costUsd: Number(row.cost_usd ?? 0),
      createdAt: row.created_at,
    }));
  }

  private getRevisions(): RevisionSummary[] {
    const rows = this.ctx.storage.sql
      .exec<RevisionMetaRow>(
        "SELECT id, label, summary, source, model_used, cost_usd, approved_for_publish, approved_at, created_at FROM revisions ORDER BY id DESC LIMIT 30"
      )
      .toArray();
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      summary: r.summary,
      source:
        r.source === "ai-batch" || r.source === "rollback" ? r.source : "live-sync",
      modelUsed:
        r.model_used === "gemini-2.5-pro" || r.model_used === "gemini-2.5-flash"
          ? r.model_used
          : null,
      costUsd: Number(r.cost_usd ?? 0),
      approvedForPublish: Boolean(r.approved_for_publish),
      approvedAt: r.approved_at,
      createdAt: r.created_at,
    }));
  }

  private getCostSummary(): CostSummary {
    const maxSessionUsd = parsePositiveFloat(this.env.MAX_SESSION_USD, 0.5);
    const maxDailyUsd = parsePositiveFloat(this.env.MAX_DAILY_USD, 2.0);
    const sessionStart = this.getMeta("session_started_at") ?? "1970-01-01T00:00:00.000Z";
    const today = todayUtcPrefix();

    const sessionRow = this.ctx.storage.sql
      .exec<CostRow>(
        "SELECT COALESCE(SUM(cost_usd), 0) AS total_usd, COALESCE(SUM(input_tokens), 0) AS total_in, COALESCE(SUM(output_tokens), 0) AS total_out FROM usage_ledger WHERE created_at >= ?",
        sessionStart
      )
      .one();

    const dailyRow = this.ctx.storage.sql
      .exec<CostRow>(
        "SELECT COALESCE(SUM(cost_usd), 0) AS total_usd, COALESCE(SUM(input_tokens), 0) AS total_in, COALESCE(SUM(output_tokens), 0) AS total_out FROM usage_ledger WHERE day_utc = ?",
        today
      )
      .one();

    const sessionUsd = Number((sessionRow.total_usd ?? 0).toFixed(6));
    const dailyUsd = Number((dailyRow.total_usd ?? 0).toFixed(6));

    return {
      sessionUsd,
      dailyUsd,
      maxSessionUsd,
      maxDailyUsd,
      totalInputTokens: Number(sessionRow.total_in ?? 0),
      totalOutputTokens: Number(sessionRow.total_out ?? 0),
      remainingSessionUsd: Number(Math.max(0, maxSessionUsd - sessionUsd).toFixed(6)),
    };
  }

  private assertWithinBudget(): void {
    const cost = this.getCostSummary();
    if (cost.sessionUsd >= cost.maxSessionUsd) {
      throw new Error(
        `Session budget cap reached ($${cost.sessionUsd.toFixed(3)} / $${cost.maxSessionUsd.toFixed(2)}). Start a new session or raise MAX_SESSION_USD if you want to continue.`
      );
    }
    if (cost.dailyUsd >= cost.maxDailyUsd) {
      throw new Error(
        `Daily safety budget cap reached ($${cost.dailyUsd.toFixed(3)} / $${cost.maxDailyUsd.toFixed(2)}).`
      );
    }
  }

  private recordUsage(
    action: "intake" | "build",
    model: AiModelTier,
    inputTokens: number,
    outputTokens: number,
    costUsd: number
  ): void {
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO usage_ledger (day_utc, action, model, input_tokens, output_tokens, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
      todayUtcPrefix(),
      action,
      model,
      inputTokens,
      outputTokens,
      costUsd,
      now
    );
  }

  private requireSite(slug: string): SiteConfig {
    const site = getSiteConfig(slug);
    if (!site) {
      throw new Error(`Unknown site "${slug}" in web-fleet registry.`);
    }
    return site;
  }

  private getRevisionById(id: number): RevisionRow | null {
    const rows = this.ctx.storage.sql
      .exec<RevisionRow>("SELECT * FROM revisions WHERE id = ?", id)
      .toArray();
    return rows.length > 0 ? rows[0] : null;
  }

  /**
   * Ensures Revision v1 exists by syncing directly from the site's live Cloudflare origin.
   */
  async ensureInitialized(slug: string): Promise<StudioSnapshot> {
    if (!this.getMeta("session_started_at")) {
      this.setMeta("session_started_at", new Date().toISOString());
    }
    if (this.getActiveRevisionId() === null) {
      await this.syncFromLive(slug);
    }
    return this.getSnapshot();
  }

  getSnapshot(): StudioSnapshot {
    return {
      activeRevisionId: this.getActiveRevisionId(),
      messages: this.getMessages(),
      batch: this.getBatch(),
      revisions: this.getRevisions(),
      cost: this.getCostSummary(),
    };
  }

  async syncFromLive(slug: string): Promise<RevisionSummary> {
    const site = this.requireSite(slug);
    const [html, css] = await Promise.all([
      fetchTextBounded(`${site.liveOrigin}/`),
      fetchTextBounded(`${site.liveOrigin}/styles.css`),
    ]);

    const now = new Date().toISOString();
    const countRow = this.ctx.storage.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM revisions")
      .one();
    const nextNum = (countRow.c ?? 0) + 1;
    const label = nextNum === 1 ? "v1 · Live Baseline" : `v${nextNum} · Re-synced from Live`;

    const inserted = this.ctx.storage.sql
      .exec<{ id: number }>(
        "INSERT INTO revisions (label, summary, source, model_used, cost_usd, html, css, approved_for_publish, created_at) VALUES (?, ?, 'live-sync', NULL, 0, ?, ?, 0, ?) RETURNING id",
        label,
        `Synced live ${site.domain} snapshot from Cloudflare edge.`,
        html,
        css,
        now
      )
      .one();

    this.setMeta("active_revision_id", String(inserted.id));

    // Seed welcoming Intake LUMI intro once on a fresh site workspace
    const msgCount = this.ctx.storage.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM messages")
      .one().c;
    if (msgCount === 0) {
      this.ctx.storage.sql.exec(
        "INSERT INTO messages (id, role, content, questions_json, notes_json, model_used, cost_usd, created_at) VALUES (?, 'assistant', ?, ?, ?, NULL, 0, ?)",
        crypto.randomUUID(),
        `Welcome to FleetStudio! I'm synced with the live ${site.domain} site and have your Art Director & Graphic Designer guardrails loaded. Tell me what you'd like to refine or change — we'll talk it through, batch everything cleanly, and only build a preview when you say go.`,
        JSON.stringify([
          "Is there a specific section, headline, or photo you want to adjust first?",
          "Are we tweaking copy & flow, or looking for a fresh visual layout shift?",
        ]),
        JSON.stringify([
          `Brand guardrails active: ${site.brandGuide.brandName} palette, typography, and protected routes (${site.brandGuide.protectedRoutes.join(", ") || "none"}) locked.`,
        ]),
        now
      );
    }

    const row = this.getRevisionById(inserted.id)!;
    return {
      id: row.id,
      label: row.label,
      summary: row.summary,
      source: "live-sync",
      modelUsed: null,
      costUsd: 0,
      approvedForPublish: false,
      approvedAt: null,
      createdAt: row.created_at,
    };
  }

  getActivePreview(revisionId?: number): ActivePreviewPayload | null {
    const targetId = revisionId ?? this.getActiveRevisionId();
    if (targetId === null) return null;
    const row = this.getRevisionById(targetId);
    if (!row) return null;
    return {
      revisionId: row.id,
      html: row.html,
      css: row.css,
      approvedForPublish: Boolean(row.approved_for_publish),
      createdAt: row.created_at,
    };
  }

  async sendChat(
    slug: string,
    userMessage: string,
    requestedModel?: string
  ): Promise<StudioSnapshot> {
    const site = this.requireSite(slug);
    const cleanMsg = userMessage.trim();
    if (!cleanMsg) {
      throw new Error("Message cannot be empty.");
    }
    if (cleanMsg.length > 4000) {
      throw new Error("Message exceeds 4,000 character limit.");
    }

    const apiKey = this.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "GEMINI_API_KEY is not configured yet on this Cloudflare Worker. Add it via Cloudflare Secrets (wrangler secret put GEMINI_API_KEY) to enable live Intake LUMI."
      );
    }

    this.assertWithinBudget();
    await this.ensureInitialized(slug);

    const activeRevId = this.getActiveRevisionId();
    const activeRev = activeRevId !== null ? this.getRevisionById(activeRevId) : null;
    if (!activeRev) {
      throw new Error("No active site revision available. Sync from live first.");
    }

    const model = normalizeModel(requestedModel, this.env.DEFAULT_MODEL);
    const history = this.getMessages();
    const currentBatch = this.getBatch();

    // Persist user message first
    const userMsgTime = new Date().toISOString();
    this.ctx.storage.sql.exec(
      "INSERT INTO messages (id, role, content, questions_json, notes_json, model_used, cost_usd, created_at) VALUES (?, 'user', ?, '[]', '[]', NULL, 0, ?)",
      crypto.randomUUID(),
      cleanMsg,
      userMsgTime
    );

    const engine = new GeminiAiEngine(apiKey);
    const result = await engine.intakeTurn({
      site,
      currentHtml: activeRev.html,
      currentCss: activeRev.css,
      history,
      currentBatch,
      userMessage: cleanMsg,
      model,
    });

    this.recordUsage(
      "intake",
      result.model,
      result.usage.inputTokens,
      result.usage.outputTokens,
      result.costUsd
    );

    this.setBatch(result.data.updatedBatch);

    this.ctx.storage.sql.exec(
      "INSERT INTO messages (id, role, content, questions_json, notes_json, model_used, cost_usd, created_at) VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      result.data.reply,
      JSON.stringify(result.data.followUpQuestions),
      JSON.stringify(result.data.artDirectorNotes),
      result.model,
      result.costUsd,
      new Date().toISOString()
    );

    return this.getSnapshot();
  }

  updateBatch(batch: BatchItem[]): StudioSnapshot {
    const cleaned = Array.isArray(batch)
      ? batch
          .filter((i) => i && typeof i.title === "string" && i.title.trim())
          .slice(0, 20)
          .map((i, idx) => ({
            id: i.id?.trim() || `item-${idx + 1}`,
            title: i.title.trim(),
            detail: typeof i.detail === "string" ? i.detail.trim() : "",
            area: i.area ?? "copy",
            artDirectorNote: i.artDirectorNote?.trim() || undefined,
          }))
      : [];
    this.setBatch(cleaned);
    return this.getSnapshot();
  }

  async buildPreview(slug: string, requestedModel?: string): Promise<BuildActionResult> {
    const site = this.requireSite(slug);
    const batch = this.getBatch();
    if (batch.length === 0) {
      throw new Error("Your Change Batch is empty. Discuss at least one edit with Intake LUMI first.");
    }

    const apiKey = this.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      throw new Error(
        "GEMINI_API_KEY is not configured yet on this Cloudflare Worker. Add it via Cloudflare Secrets first."
      );
    }

    this.assertWithinBudget();
    await this.ensureInitialized(slug);

    const activeRevId = this.getActiveRevisionId();
    const activeRev = activeRevId !== null ? this.getRevisionById(activeRevId) : null;
    if (!activeRev) {
      throw new Error("No active baseline revision found.");
    }

    const model = normalizeModel(requestedModel, this.env.DEFAULT_MODEL);
    const engine = new GeminiAiEngine(apiKey);
    const result = await engine.buildBatch({
      site,
      currentHtml: activeRev.html,
      currentCss: activeRev.css,
      batch,
      history: this.getMessages(),
      model,
    });

    this.recordUsage(
      "build",
      result.model,
      result.usage.inputTokens,
      result.usage.outputTokens,
      result.costUsd
    );

    const validation = validateSiteBuild(result.data.html, result.data.css, site);
    if (!validation.ok) {
      throw new Error(
        `Post-build safety validator rejected the draft: ${validation.errors.join(" ")}`
      );
    }

    const now = new Date().toISOString();
    const countRow = this.ctx.storage.sql
      .exec<{ c: number }>("SELECT COUNT(*) AS c FROM revisions")
      .one();
    const nextNum = (countRow.c ?? 0) + 1;
    const label = `v${nextNum} · Preview Build`;

    const inserted = this.ctx.storage.sql
      .exec<{ id: number }>(
        "INSERT INTO revisions (label, summary, source, model_used, cost_usd, html, css, approved_for_publish, created_at) VALUES (?, ?, 'ai-batch', ?, ?, ?, ?, 0, ?) RETURNING id",
        label,
        result.data.summary.trim() || `Applied ${batch.length} batched change(s).`,
        result.model,
        result.costUsd,
        result.data.html,
        result.data.css,
        now
      )
      .one();

    this.setMeta("active_revision_id", String(inserted.id));
    this.setBatch([]);

    const notes = [result.data.artDirectorSignoff.trim(), ...validation.warnings].filter(Boolean);
    this.ctx.storage.sql.exec(
      "INSERT INTO messages (id, role, content, questions_json, notes_json, model_used, cost_usd, created_at) VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?)",
      crypto.randomUUID(),
      `Preview ${label} is live! ${result.data.summary.trim()} Tap the Preview tab to inspect it on your phone, then tell me what you'd like to refine next — or approve it when you're ready to publish live.`,
      JSON.stringify([
        "How do the layout, spacing, and mobile feel look on your screen?",
        "Want to tweak anything else, or mark this version Approved for Live Publish?",
      ]),
      JSON.stringify(notes),
      result.model,
      result.costUsd,
      now
    );

    const row = this.getRevisionById(inserted.id)!;
    return {
      revision: {
        id: row.id,
        label: row.label,
        summary: row.summary,
        source: "ai-batch",
        modelUsed: result.model,
        costUsd: result.costUsd,
        approvedForPublish: false,
        approvedAt: null,
        createdAt: row.created_at,
      },
      validation,
      artDirectorSignoff: result.data.artDirectorSignoff,
      cost: this.getCostSummary(),
    };
  }

  activateRevision(revisionId: number): StudioSnapshot {
    const row = this.getRevisionById(revisionId);
    if (!row) {
      throw new Error(`Revision #${revisionId} not found.`);
    }
    this.setMeta("active_revision_id", String(row.id));
    return this.getSnapshot();
  }

  approveRevisionForPublish(revisionId?: number): StudioSnapshot {
    const targetId = revisionId ?? this.getActiveRevisionId();
    if (targetId === null) {
      throw new Error("No active revision to approve.");
    }
    const row = this.getRevisionById(targetId);
    if (!row) {
      throw new Error(`Revision #${targetId} not found.`);
    }
    const now = new Date().toISOString();
    this.ctx.storage.sql.exec("UPDATE revisions SET approved_for_publish = 0, approved_at = NULL");
    this.ctx.storage.sql.exec(
      "UPDATE revisions SET approved_for_publish = 1, approved_at = ? WHERE id = ?",
      now,
      targetId
    );
    this.setMeta("active_revision_id", String(targetId));
    return this.getSnapshot();
  }

  resetSession(): StudioSnapshot {
    this.ctx.storage.sql.exec("DELETE FROM messages");
    this.setBatch([]);
    this.setMeta("session_started_at", new Date().toISOString());
    return this.getSnapshot();
  }
}
