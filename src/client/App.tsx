import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AiModelTier,
  BatchItem,
  SiteConfig,
  StudioStateResponse,
} from "../shared/types";
import { api, type HealthResponse } from "./lib/api";
import {
  API_BASE_URL,
  loadDraftLocally,
  openExternalPreview,
  saveDraftLocally,
  triggerHaptic,
} from "./lib/platform";

type StudioTab = "talk" | "preview" | "batch" | "history";
type PreviewViewport = "mobile" | "desktop";

function formatUsd(amount: number): string {
  if (amount <= 0) return "$0.00";
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  return `$${amount.toFixed(3)}`;
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [passcode, setPasscode] = useState("");
  const [showPasscode, setShowPasscode] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [sites, setSites] = useState<SiteConfig[]>([]);
  const [selectedSlug, setSelectedSlug] = useState<string>("squatchart");
  const [studio, setStudio] = useState<StudioStateResponse | null>(null);
  const [loadingStudio, setLoadingStudio] = useState<boolean>(true);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [statusToast, setStatusToast] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<StudioTab>("talk");
  const [previewViewport, setPreviewViewport] = useState<PreviewViewport>("mobile");
  const [modelTier, setModelTier] = useState<AiModelTier>("gemini-2.5-flash");
  const [draft, setDraft] = useState<string>("");
  const [sendingChat, setSendingChat] = useState(false);
  const [buildingPreview, setBuildingPreview] = useState(false);
  const [syncingLive, setSyncingLive] = useState(false);
  const [approving, setApproving] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);

  const flashToast = useCallback((msg: string) => {
    setStatusToast(msg);
    window.setTimeout(() => {
      setStatusToast((prev) => (prev === msg ? null : prev));
    }, 3500);
  }, []);

  const loadWorkspace = useCallback(async (slug: string) => {
    setLoadingStudio(true);
    setErrorBanner(null);
    try {
      const state = await api.getSiteState(slug);
      setStudio(state);
      setDraft(loadDraftLocally(slug));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to load site workspace.");
    } finally {
      setLoadingStudio(false);
    }
  }, []);

  const bootstrap = useCallback(async () => {
    setLoadingStudio(true);
    setErrorBanner(null);
    try {
      const h = await api.getHealth();
      setHealth(h);
      setModelTier(h.defaultModel ?? "gemini-2.5-flash");
      if (h.authenticated) {
        const { sites: siteList } = await api.listSites();
        setSites(siteList);
        const initialSlug = siteList[0]?.slug ?? "squatchart";
        setSelectedSlug(initialSlug);
        await loadWorkspace(initialSlug);
      } else {
        setLoadingStudio(false);
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Unable to reach FleetStudio Worker.");
      setLoadingStudio(false);
    }
  }, [loadWorkspace]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  useEffect(() => {
    if (activeTab === "talk") {
      chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, [studio?.messages.length, activeTab]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      await api.login(passcode);
      triggerHaptic("light");
      setPasscode("");
      await bootstrap();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSiteSwitch(slug: string) {
    setSelectedSlug(slug);
    await loadWorkspace(slug);
  }

  async function handleSendMessage(e?: React.FormEvent) {
    if (e) e.preventDefault();
    if (!studio || !draft.trim() || sendingChat || buildingPreview) return;

    const text = draft.trim();
    setSendingChat(true);
    setErrorBanner(null);
    triggerHaptic("light");

    try {
      const updated = await api.sendChat(selectedSlug, text, modelTier);
      setDraft("");
      saveDraftLocally(selectedSlug, "");
      setStudio((prev) => (prev ? { ...prev, ...updated } : prev));
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Lumi encountered an error.");
    } finally {
      setSendingChat(false);
    }
  }

  function handleDraftChange(value: string) {
    setDraft(value);
    saveDraftLocally(selectedSlug, value);
  }

  function appendQuestionToDraft(question: string) {
    const prefix = draft.trim() ? `${draft.trim()}\n` : "";
    const next = `${prefix}Re: "${question}" — `;
    handleDraftChange(next);
  }

  async function handleRemoveBatchItem(itemId: string) {
    if (!studio) return;
    const nextBatch: BatchItem[] = studio.batch.filter((item) => item.id !== itemId);
    setStudio({ ...studio, batch: nextBatch });
    try {
      await api.updateBatch(selectedSlug, nextBatch);
      triggerHaptic("light");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not update batch.");
    }
  }

  async function handleBuildPreview() {
    if (!studio || studio.batch.length === 0 || buildingPreview) return;
    setBuildingPreview(true);
    setErrorBanner(null);
    triggerHaptic("medium");
    try {
      const updated = await api.buildPreview(selectedSlug, modelTier);
      setStudio((prev) => (prev ? { ...prev, ...updated } : prev));
      flashToast("Preview updated! Inspect it now in the Preview tab.");
      // On narrow mobile screens, jump straight to Preview so ME sees the fresh build immediately
      if (window.innerWidth < 960) {
        setActiveTab("preview");
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Preview build failed.");
    } finally {
      setBuildingPreview(false);
    }
  }

  async function handleSyncLive() {
    if (!studio || syncingLive) return;
    setSyncingLive(true);
    setErrorBanner(null);
    try {
      await api.syncFromLive(selectedSlug);
      await loadWorkspace(selectedSlug);
      flashToast(`Synced fresh baseline from live ${studio.site.domain}.`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Live sync failed.");
    } finally {
      setSyncingLive(false);
    }
  }

  async function handleActivateRevision(revisionId: number) {
    if (!studio) return;
    setErrorBanner(null);
    try {
      const updated = await api.activateRevision(selectedSlug, revisionId);
      setStudio((prev) => (prev ? { ...prev, ...updated } : prev));
      triggerHaptic("light");
      flashToast(`Switched preview to Revision #${revisionId}.`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to switch revision.");
    }
  }

  async function handleApproveForPublish() {
    if (!studio || approving) return;
    setApproving(true);
    setErrorBanner(null);
    try {
      const updated = await api.approveRevision(selectedSlug);
      setStudio((prev) => (prev ? { ...prev, ...updated } : prev));
      triggerHaptic("medium");
      flashToast("Marked Approved for Hard Gate #2 Live Publish!");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Approval failed.");
    } finally {
      setApproving(false);
    }
  }

  // Passcode login screen when protected by FLEET_ACCESS_CODE
  if (health && !health.authenticated) {
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <div className="auth-card-top">
            <div className="brand-pill">APP FOUNDRY · WEB-FLEET</div>
            <button
              type="button"
              className="btn-icon"
              onClick={() => window.location.reload()}
              aria-label="Refresh app"
              title="Refresh app"
            >
              ↻
            </button>
          </div>
          <h1>FleetStudio</h1>
          <p className="muted">
            Talk to Lumi — your Art Director &amp; Graphic Designer — to refine and preview your
            Cloudflare sites.
          </p>
          <form onSubmit={handleLogin} className="auth-form">
            <label htmlFor="passcode" className="field-label">
              Studio Access Code
            </label>
            <div className="password-field">
              <input
                id="passcode"
                type={showPasscode ? "text" : "password"}
                inputMode="text"
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Enter family studio code"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                className="text-input password-input"
                required
              />
              <div className="password-actions">
                {passcode.length > 0 && (
                  <button
                    type="button"
                    className="pw-action-btn"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setPasscode("");
                      setAuthError(null);
                    }}
                    aria-label="Clear access code"
                    title="Clear"
                  >
                    ×
                  </button>
                )}
                <button
                  type="button"
                  className="pw-action-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setShowPasscode((prev) => !prev)}
                  aria-label={showPasscode ? "Hide access code" : "Show access code"}
                  title={showPasscode ? "Hide code" : "Show code"}
                >
                  {showPasscode ? (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </svg>
                  ) : (
                    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
            {authError && <p className="inline-error">{authError}</p>}
            <button type="submit" className="btn btn-primary" disabled={authBusy}>
              {authBusy ? "Unlocking…" : "Enter Studio"}
            </button>
          </form>
        </div>
      </main>
    );
  }

  const activeRevision = studio?.revisions.find((r) => r.id === studio.activeRevisionId) ?? null;
  const fullPreviewSrc = studio
    ? `${API_BASE_URL}${studio.previewUrl}`
    : "";

  return (
    <div className="app-shell">
      {/* TOP BAR */}
      <header className="top-bar">
        <div className="top-bar-left">
          <span className="logo-dot" aria-hidden="true" />
          <div className="brand-stack">
            <span className="brand-title">FleetStudio</span>
            {sites.length > 0 && (
              <select
                aria-label="Select website"
                className="site-select"
                value={selectedSlug}
                onChange={(e) => void handleSiteSwitch(e.target.value)}
              >
                {sites.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.domain}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="top-bar-right">
          {studio && (
            <div className="cost-chip" title="Token-aware session spend vs cap">
              <span>{formatUsd(studio.cost.sessionUsd)}</span>
              <span className="cost-sep">/</span>
              <span>${studio.cost.maxSessionUsd.toFixed(2)}</span>
            </div>
          )}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void handleSyncLive()}
            disabled={syncingLive || loadingStudio}
            title="Pull latest live version from Cloudflare"
          >
            {syncingLive ? "Syncing…" : "Sync Live"}
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={() => window.location.reload()}
            aria-label="Refresh app"
            title="Refresh app"
          >
            ↻
          </button>
        </div>
      </header>

      {/* STATUS / ERROR BANNERS */}
      {studio && !studio.aiConfigured && (
        <div className="banner banner-warn">
          <strong>Gemini API Key Pending:</strong> Preview &amp; site sync are live right now. Add{" "}
          <code>GEMINI_API_KEY</code> in Cloudflare Worker Secrets to activate Lumi &amp;
          Batch Builds.
        </div>
      )}
      {errorBanner && (
        <div className="banner banner-error" role="alert">
          <span>{errorBanner}</span>
          <button
            type="button"
            className="banner-close"
            onClick={() => setErrorBanner(null)}
            aria-label="Dismiss error"
          >
            ×
          </button>
        </div>
      )}
      {statusToast && (
        <div className="banner banner-ok" role="status">
          {statusToast}
        </div>
      )}

      {/* MAIN SPLIT WORKSPACE (Desktop: Split | Mobile: Active Tab) */}
      <main className="workspace">
        {/* PREVIEW PANE */}
        <section
          className={`pane pane-preview ${activeTab === "preview" ? "is-active-mobile" : ""}`}
          aria-label="Live Website Preview"
        >
          <div className="pane-toolbar">
            <div className="rev-badge">
              <span>{activeRevision ? activeRevision.label : "Loading…"}</span>
              {activeRevision?.approvedForPublish && (
                <span className="pill-approved">Approved</span>
              )}
            </div>
            <div className="toolbar-actions">
              <div className="segmented">
                <button
                  type="button"
                  className={previewViewport === "mobile" ? "active" : ""}
                  onClick={() => setPreviewViewport("mobile")}
                >
                  Phone
                </button>
                <button
                  type="button"
                  className={previewViewport === "desktop" ? "active" : ""}
                  onClick={() => setPreviewViewport("desktop")}
                >
                  Wide
                </button>
              </div>
              {studio && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => openExternalPreview(studio.previewUrl)}
                >
                  Open ↗
                </button>
              )}
            </div>
          </div>

          <div className={`preview-stage viewport-${previewViewport}`}>
            {loadingStudio || !fullPreviewSrc ? (
              <div className="empty-state">Loading live preview from Cloudflare…</div>
            ) : (
              <iframe
                key={fullPreviewSrc}
                src={fullPreviewSrc}
                title={`Preview of ${studio?.site.domain ?? "site"}`}
                className="preview-iframe"
              />
            )}
          </div>

          {studio && activeRevision && (
            <div className="preview-footer">
              <span className="muted-sm">
                Safe staging preview — live <strong>{studio.site.domain}</strong> stays untouched
                until Hard Gate #2 publish.
              </span>
              <button
                type="button"
                className="btn btn-approve btn-sm"
                onClick={() => void handleApproveForPublish()}
                disabled={approving || activeRevision.approvedForPublish}
              >
                {activeRevision.approvedForPublish
                  ? "Approved for Live ✓"
                  : approving
                    ? "Approving…"
                    : "Approve for Live"}
              </button>
            </div>
          )}
        </section>

        {/* STUDIO CONTROL PANE (Talk | Batch | History) */}
        <section
          className={`pane pane-studio ${activeTab !== "preview" ? "is-active-mobile" : ""}`}
          aria-label="Talk to Lumi and Batch Controls"
        >
          {/* Desktop sub-tabs */}
          <div className="desktop-subtabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "talk" || activeTab === "preview"}
              className={activeTab === "talk" || activeTab === "preview" ? "active" : ""}
              onClick={() => setActiveTab("talk")}
            >
              Talk to Lumi
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "batch"}
              className={activeTab === "batch" ? "active" : ""}
              onClick={() => setActiveTab("batch")}
            >
              Change Batch ({studio?.batch.length ?? 0})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === "history"}
              className={activeTab === "history" ? "active" : ""}
              onClick={() => setActiveTab("history")}
            >
              History ({studio?.revisions.length ?? 0})
            </button>
          </div>

          {/* TALK VIEW */}
          {(activeTab === "talk" || activeTab === "preview") && (
            <div className="panel-body talk-layout">
              <div className="chat-feed">
                {studio?.messages.map((msg) => (
                  <article key={msg.id} className={`msg msg-${msg.role}`}>
                    <div className="msg-meta">
                      <span>{msg.role === "user" ? "You" : "Lumi"}</span>
                      <span>
                        {formatTime(msg.createdAt)}
                        {msg.costUsd && msg.costUsd > 0 ? ` · ${formatUsd(msg.costUsd)}` : ""}
                      </span>
                    </div>
                    <p className="msg-text">{msg.content}</p>

                    {msg.artDirectorNotes && msg.artDirectorNotes.length > 0 && (
                      <div className="ad-box">
                        <div className="ad-title">Art Director &amp; Graphic Designer Note</div>
                        <ul>
                          {msg.artDirectorNotes.map((note, idx) => (
                            <li key={idx}>{note}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {msg.questions && msg.questions.length > 0 && (
                      <div className="question-chips">
                        {msg.questions.map((q, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="chip"
                            onClick={() => appendQuestionToDraft(q)}
                          >
                            {q}
                          </button>
                        ))}
                      </div>
                    )}
                  </article>
                ))}
                {(sendingChat || buildingPreview) && (
                  <div className="msg msg-assistant msg-thinking">
                    {buildingPreview
                      ? "Building your batched preview & running Art Director safety checks…"
                      : "Lumi is reviewing your site & design guardrails…"}
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              {/* Sticky Batch Ready CTA */}
              {studio && studio.batch.length > 0 && (
                <div className="batch-bar">
                  <button
                    type="button"
                    className="batch-bar-summary"
                    onClick={() => setActiveTab("batch")}
                  >
                    <strong>{studio.batch.length} change(s) batched</strong>
                    <span>Tap to review</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => void handleBuildPreview()}
                    disabled={buildingPreview || sendingChat || !studio.aiConfigured}
                  >
                    {buildingPreview ? "Building…" : "Build Preview"}
                  </button>
                </div>
              )}

              {/* Voice-friendly composer */}
              <form onSubmit={handleSendMessage} className="composer">
                <textarea
                  rows={2}
                  value={draft}
                  onChange={(e) => handleDraftChange(e.target.value)}
                  placeholder="Describe what you'd like changed on your site (iPhone mic dictation works great here)…"
                  className="composer-input"
                  disabled={sendingChat || buildingPreview}
                />
                <button
                  type="submit"
                  className="btn btn-primary composer-send"
                  disabled={!draft.trim() || sendingChat || buildingPreview || !studio?.aiConfigured}
                >
                  {sendingChat ? "…" : "Send"}
                </button>
              </form>
            </div>
          )}

          {/* BATCH VIEW */}
          {activeTab === "batch" && (
            <div className="panel-body scroll-pad">
              <div className="section-head">
                <h2>Agreed Change Batch</h2>
                <p className="muted-sm">
                  Token-aware mode: discuss freely in Talk, then run <strong>one</strong> clean
                  build when this list looks right.
                </p>
              </div>

              <div className="model-picker">
                <span className="field-label">Build Engine Tier</span>
                <div className="segmented full-width">
                  <button
                    type="button"
                    className={modelTier === "gemini-2.5-flash" ? "active" : ""}
                    onClick={() => setModelTier("gemini-2.5-flash")}
                  >
                    Flash (~2–4¢ · Fast)
                  </button>
                  <button
                    type="button"
                    className={modelTier === "gemini-2.5-pro" ? "active" : ""}
                    onClick={() => setModelTier("gemini-2.5-pro")}
                  >
                    Pro (~12¢ · Deep Redesign)
                  </button>
                </div>
              </div>

              {!studio || studio.batch.length === 0 ? (
                <div className="empty-card">
                  No changes queued yet. Head to <strong>Talk</strong> and tell Lumi what
                  you want refined on {studio?.site.domain ?? "your site"}.
                </div>
              ) : (
                <ul className="batch-list">
                  {studio.batch.map((item) => (
                    <li key={item.id} className="batch-card">
                      <div className="batch-card-top">
                        <span className="area-tag">{item.area}</span>
                        <button
                          type="button"
                          className="btn-remove"
                          onClick={() => void handleRemoveBatchItem(item.id)}
                          aria-label={`Remove ${item.title}`}
                        >
                          Remove
                        </button>
                      </div>
                      <h3>{item.title}</h3>
                      <p className="muted-sm">{item.detail}</p>
                      {item.artDirectorNote && (
                        <p className="ad-inline">Art Director: {item.artDirectorNote}</p>
                      )}
                    </li>
                  ))}
                </ul>
              )}

              {studio && studio.batch.length > 0 && (
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  onClick={() => void handleBuildPreview()}
                  disabled={buildingPreview || !studio.aiConfigured}
                >
                  {buildingPreview
                    ? "Building Batched Preview…"
                    : `Build Preview (${studio.batch.length} Changes)`}
                </button>
              )}
            </div>
          )}

          {/* HISTORY & BUDGET VIEW */}
          {activeTab === "history" && (
            <div className="panel-body scroll-pad">
              <div className="section-head">
                <h2>Version History &amp; Undo</h2>
                <p className="muted-sm">
                  Tap any revision to switch or undo instantly. Nothing goes live until you approve
                  it (Hard Gate #2).
                </p>
              </div>

              {studio && (
                <div className="budget-card">
                  <div className="budget-row">
                    <span>Session Spend</span>
                    <strong>
                      {formatUsd(studio.cost.sessionUsd)} / ${studio.cost.maxSessionUsd.toFixed(2)}{" "}
                      cap
                    </strong>
                  </div>
                  <div className="budget-row">
                    <span>Today Total</span>
                    <span>
                      {formatUsd(studio.cost.dailyUsd)} / ${studio.cost.maxDailyUsd.toFixed(2)} cap
                    </span>
                  </div>
                  <div className="budget-row">
                    <span>Tokens (Session)</span>
                    <span>
                      {studio.cost.totalInputTokens.toLocaleString()} in ·{" "}
                      {studio.cost.totalOutputTokens.toLocaleString()} out
                    </span>
                  </div>
                </div>
              )}

              <ul className="rev-list">
                {studio?.revisions.map((rev) => {
                  const isActive = rev.id === studio.activeRevisionId;
                  return (
                    <li key={rev.id} className={`rev-card ${isActive ? "is-current" : ""}`}>
                      <div className="rev-card-top">
                        <strong>{rev.label}</strong>
                        <span className="muted-xs">{formatTime(rev.createdAt)}</span>
                      </div>
                      <p className="muted-sm">{rev.summary}</p>
                      <div className="rev-card-actions">
                        {isActive ? (
                          <span className="pill-current">Viewing Now</span>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            onClick={() => void handleActivateRevision(rev.id)}
                          >
                            Switch / Undo Here
                          </button>
                        )}
                        {rev.approvedForPublish && (
                          <span className="pill-approved">Approved for Live ✓</span>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </section>
      </main>

      {/* MOBILE BOTTOM NAVIGATION BAR */}
      <nav className="mobile-nav" aria-label="Studio Navigation">
        <button
          type="button"
          className={activeTab === "talk" ? "active" : ""}
          onClick={() => setActiveTab("talk")}
        >
          <span>Talk</span>
        </button>
        <button
          type="button"
          className={activeTab === "preview" ? "active" : ""}
          onClick={() => setActiveTab("preview")}
        >
          <span>Preview</span>
        </button>
        <button
          type="button"
          className={activeTab === "batch" ? "active" : ""}
          onClick={() => setActiveTab("batch")}
        >
          <span>Batch {studio && studio.batch.length > 0 ? `(${studio.batch.length})` : ""}</span>
        </button>
        <button
          type="button"
          className={activeTab === "history" ? "active" : ""}
          onClick={() => setActiveTab("history")}
        >
          <span>History</span>
        </button>
      </nav>
    </div>
  );
}
