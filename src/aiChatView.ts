import {
  AI_PROVIDER_PRESETS,
  QUICK_DECISION_PROMPTS,
  buildAiSystemPrompt,
  buildMarketContextSnapshot,
  createDefaultProfile,
  extractAiPriceActions,
  stripAiActionsBlock,
  type LiveMarketSnapshotInput,
} from "./aiContext";
import {
  AiChatStreamClient,
  dbClearAllSessions,
  dbDeleteMessage,
  dbDeleteSession,
  dbGetAiState,
  dbGetSessionMessages,
  dbListSessions,
  dbRenameSession,
  dbSaveAiProfiles,
  dbSaveMessage,
  dbSetAiSetting,
  dbUpsertSession,
  exportTextFile,
  listAiModels,
  testAiConnection,
} from "./bridge";
import { renderMarkdownSafe } from "./markdown";
import type {
  AiChatMessage,
  AiConversationEntry,
  AiMessageRecord,
  AiModelProfile,
  AiProviderType,
  AiSessionRecord,
  AiStreamEvent,
  StrategyChartOverlaySpec,
} from "./types";

const LEGACY_PROFILES_KEY = "gold_pulse_ai_profiles_v1";
const LEGACY_CHAT_KEY = "gold_pulse_ai_chat_v1";
const LEGACY_CTX_KEY = "gold_pulse_ai_include_ctx_v1";
const MIGRATED_FLAG_KEY = "gold_pulse_ai_migrated_sqlite_v1";

export interface AiChatViewDeps {
  getMarketSnapshotInput: () => LiveMarketSnapshotInput;
  onSetAlertFromPrice?: (usdPrice: number, dir: "above" | "below", note?: string) => void;
  onApplyAiLevelsToChart?: (spec: StrategyChartOverlaySpec) => void;
  settingsConfigMount?: HTMLElement;
  onOpenAiSettings?: () => void;
  onReturnToAiChat?: () => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatShortTime(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  }
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function getDateGroupLabel(ms: number): string {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const start7Days = startToday - 6 * 86_400_000;
  if (ms >= startToday) return "今天";
  if (ms >= startYesterday) return "昨天";
  if (ms >= start7Days) return "近 7 天";
  return "更早";
}

function deriveSessionTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return "新对话";
  return clean.length > 22 ? `${clean.slice(0, 22)}…` : clean;
}

function isLocalEndpoint(url: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::\d+)?/i.test(url.trim());
}

function inferPresetId(profile: AiModelProfile): string {
  if (profile.presetId) return profile.presetId;
  const matched = AI_PROVIDER_PRESETS.find((p) => {
    if (p.id === "custom") return false;
    const host = p.baseUrl.replace(/^https?:\/\//, "").split("/")[0];
    return Boolean(host) && profile.baseUrl.includes(host);
  });
  return matched ? matched.id : "custom";
}

function hasUserEnteredConfig(profile: AiModelProfile): boolean {
  if (profile.apiKey.trim().length > 0) return true;
  if (profile.customInstruction.trim().length > 0) return true;
  const preset = AI_PROVIDER_PRESETS.find((p) => p.id === inferPresetId(profile));
  const cleanUrl = profile.baseUrl.trim().replace(/\/+$/, "");
  const cleanModel = profile.model.trim();
  if (!preset || preset.id === "custom") {
    return (
      (cleanUrl.length > 0 && cleanUrl !== "https://" && cleanUrl !== "http://") ||
      cleanModel.length > 0
    );
  }
  const presetUrl = preset.baseUrl.trim().replace(/\/+$/, "");
  return (
    (cleanUrl.length > 0 && cleanUrl !== presetUrl) ||
    (cleanModel.length > 0 && cleanModel !== preset.defaultModel)
  );
}

function providerShortLabel(provider: AiProviderType): string {
  if (provider === "gemini") return "Gemini";
  if (provider === "anthropic") return "Claude";
  return "OpenAI 兼容";
}

function toMessageRecord(sessionId: string, entry: AiConversationEntry): AiMessageRecord {
  return {
    id: entry.id,
    sessionId,
    role: entry.role,
    content: entry.content,
    reasoning: entry.reasoning ?? "",
    createdAtMs: entry.createdAtMs,
    modelLabel: entry.modelLabel ?? "",
    withContext: Boolean(entry.withContext),
    error: entry.error ?? null,
  };
}

function fromMessageRecord(rec: AiMessageRecord): AiConversationEntry {
  return {
    id: rec.id,
    role: rec.role === "assistant" ? "assistant" : "user",
    content: rec.content,
    reasoning: rec.reasoning || undefined,
    createdAtMs: rec.createdAtMs,
    modelLabel: rec.modelLabel || undefined,
    withContext: rec.withContext,
    streaming: false,
    error: rec.error ?? undefined,
  };
}

export class AiChatStudioView {
  private container: HTMLElement;
  private deps: AiChatViewDeps;
  private streamClient: AiChatStreamClient;

  // Persisted local state
  private profiles: AiModelProfile[] = [createDefaultProfile()];
  private activeProfileId = this.profiles[0].id;
  private includeMarketContext = true;
  private sessions: AiSessionRecord[] = [];
  private activeSessionId: string | null = null;
  private messages: AiConversationEntry[] = [];

  // UI state (default collapsed on compact mobile viewports so chat opens full-width)
  private historyCollapsed = typeof window !== "undefined" && window.innerWidth <= 820;
  private historySearchOpen = false;
  private historySearch = "";
  private renamingSessionId: string | null = null;
  private clearAllConfirmUntil = 0;

  private modelPopoverOpen = false;
  private configModalOpen = false;
  private contextModalOpen = false;

  // Dual-model PK compare state
  private pkCompareEnabled = false;
  private pkProfileId = "";

  // Concurrent streaming & modal state
  private activeStreams = new Map<string, { msgId: string; sessionId: string }>();
  private fetchedModels: string[] = [];
  private isTesting = false;
  private isFetchingModels = false;
  private configFeedback: { tone: "ok" | "err" | "info"; text: string } | null = null;
  private showApiKey = false;
  private streamRenderRaf: number | null = null;
  private saveProfilesTimer: number | null = null;

  private isStreamingActive(): boolean {
    return this.activeStreams.size > 0;
  }

  public startNewConversation(): void {
    this.startNewDraftSession(true);
  }

  public async reloadFromSqlite(): Promise<void> {
    await this.bootstrapFromSqlite();
  }

  // Persistent DOM roots
  private rootEl: HTMLDivElement;
  private modalEl: HTMLDivElement;
  private settingsHostEl: HTMLElement | null = null;

  constructor(container: HTMLElement, deps: AiChatViewDeps) {
    this.container = container;
    this.deps = deps;

    this.streamClient = new AiChatStreamClient((evt) => this.handleStreamEvent(evt));

    this.rootEl = document.createElement("div");
    this.rootEl.className = "ai-studio-shell";
    this.modalEl = document.createElement("div");
    this.modalEl.className = "news-modal-backdrop view-hidden";
    this.modalEl.setAttribute("role", "dialog");
    this.modalEl.setAttribute("aria-modal", "true");
    this.container.replaceChildren(this.rootEl, this.modalEl);

    if (deps.settingsConfigMount) {
      this.settingsHostEl = deps.settingsConfigMount;
      this.bindConfigHostEvents(this.settingsHostEl);
    }

    this.bindEvents();
    this.renderShell();
    this.renderSettingsConfigPanel();
    void this.bootstrapFromSqlite();

    if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
      const mq = window.matchMedia("(max-width: 820px)");
      mq.addEventListener("change", (ev) => {
        if (ev.matches && !this.historyCollapsed) {
          this.historyCollapsed = true;
          this.renderShell();
        }
      });
    }
  }

  private async bootstrapFromSqlite(): Promise<void> {
    try {
      const state = await dbGetAiState();
      this.includeMarketContext = state.includeMarketContext;

      if (state.profiles.length > 0) {
        this.profiles = state.profiles.map((p) => {
          const merged: AiModelProfile = { ...createDefaultProfile(), ...p };
          merged.presetId = inferPresetId(merged);
          return merged;
        });
        this.activeProfileId = state.activeProfileId || this.profiles[0].id;
        this.sessions = state.sessions;
      } else {
        // First time on SQLite: migrate any legacy localStorage profiles & chat seamlessly
        await this.migrateLegacyLocalStorageIfAny();
      }

      // Open latest session automatically if available
      if (this.sessions.length > 0 && !this.activeSessionId) {
        const latest = this.sessions[0];
        this.activeSessionId = latest.id;
        const recs = await dbGetSessionMessages(latest.id);
        this.messages = recs.map(fromMessageRecord);
      }

      this.renderShell({ scrollChatToBottom: true });
      this.renderSettingsConfigPanel();
    } catch {
      this.renderShell();
      this.renderSettingsConfigPanel();
    }
  }

  private async migrateLegacyLocalStorageIfAny(): Promise<void> {
    let migratedProfiles: AiModelProfile[] = [];
    let migratedActiveId = "";
    let migratedIncludeCtx = this.includeMarketContext;

    try {
      if (localStorage.getItem(MIGRATED_FLAG_KEY) !== "1") {
        const rawProfiles = localStorage.getItem(LEGACY_PROFILES_KEY);
        if (rawProfiles) {
          const parsed = JSON.parse(rawProfiles) as {
            activeId?: string;
            profiles?: AiModelProfile[];
          };
          if (Array.isArray(parsed?.profiles) && parsed.profiles.length > 0) {
            migratedProfiles = parsed.profiles.map((p) => {
              const merged: AiModelProfile = { ...createDefaultProfile(), ...p };
              merged.presetId = inferPresetId(merged);
              return merged;
            });
            migratedActiveId = parsed.activeId || migratedProfiles[0].id;
          }
        }

        const rawCtx = localStorage.getItem(LEGACY_CTX_KEY);
        if (rawCtx !== null) {
          migratedIncludeCtx = rawCtx !== "false";
        }

        const rawChat = localStorage.getItem(LEGACY_CHAT_KEY);
        if (rawChat) {
          const legacyMsgs = JSON.parse(rawChat) as AiConversationEntry[];
          if (Array.isArray(legacyMsgs) && legacyMsgs.length > 0) {
            const valid = legacyMsgs.filter(
              (m) => m && (m.role === "user" || m.role === "assistant") && m.content
            );
            if (valid.length > 0) {
              const firstUser = valid.find((m) => m.role === "user");
              const lastMsg = valid[valid.length - 1];
              const sessId = `sess_migrated_${Date.now()}`;
              const session: AiSessionRecord = {
                id: sessId,
                title: deriveSessionTitle(firstUser?.content ?? "迁移的历史对话"),
                preview: lastMsg.content.replace(/\s+/g, " ").trim().slice(0, 64),
                modelLabel: valid.find((m) => m.modelLabel)?.modelLabel ?? "",
                createdAtMs: valid[0].createdAtMs || Date.now(),
                updatedAtMs: lastMsg.createdAtMs || Date.now(),
                messageCount: valid.length,
              };
              await dbUpsertSession(session);
              for (const m of valid) {
                await dbSaveMessage(toMessageRecord(sessId, { ...m, streaming: false }));
              }
              this.sessions = await dbListSessions();
            }
          }
        }
        localStorage.setItem(MIGRATED_FLAG_KEY, "1");
      }
    } catch {
      // ignore legacy parse issues
    }

    if (migratedProfiles.length > 0) {
      this.profiles = migratedProfiles;
      this.activeProfileId = migratedActiveId;
    } else {
      const def = createDefaultProfile();
      this.profiles = [def];
      this.activeProfileId = def.id;
    }
    this.includeMarketContext = migratedIncludeCtx;

    await dbSaveAiProfiles(this.profiles, this.activeProfileId);
    await dbSetAiSetting("include_market_context", String(this.includeMarketContext));
  }

  private schedulePersistProfiles(): void {
    if (this.saveProfilesTimer !== null) {
      window.clearTimeout(this.saveProfilesTimer);
    }
    this.saveProfilesTimer = window.setTimeout(() => {
      this.saveProfilesTimer = null;
      void dbSaveAiProfiles(this.profiles, this.activeProfileId);
    }, 220);
  }

  private persistProfilesNow(): void {
    if (this.saveProfilesTimer !== null) {
      window.clearTimeout(this.saveProfilesTimer);
      this.saveProfilesTimer = null;
    }
    void dbSaveAiProfiles(this.profiles, this.activeProfileId);
  }

  private getActiveProfile(): AiModelProfile {
    return this.profiles.find((p) => p.id === this.activeProfileId) ?? this.profiles[0];
  }

  private isProfileReady(p: AiModelProfile): boolean {
    if (!p.baseUrl.trim() || !p.model.trim()) return false;
    if (p.provider === "openai_compat" && isLocalEndpoint(p.baseUrl)) return true;
    return p.apiKey.trim().length > 0;
  }

  public getActiveModelProfile(): { profile: AiModelProfile; ready: boolean } {
    const profile = this.getActiveProfile();
    return { profile, ready: this.isProfileReady(profile) };
  }

  public openModelConfigModal(): void {
    this.openConfigModal({ revealFeedback: false });
  }

  public syncLiveMarketMeta(): void {
    const badge = this.rootEl.querySelector<HTMLElement>("#ai-live-ctx-meta");
    if (!badge) return;
    const snap = this.deps.getMarketSnapshotInput();
    const px = snap.livePriceUsd ?? snap.report?.currentPriceUsd;
    const scoreText = snap.report
      ? `五维 ${snap.report.compositeScore}/100 (${snap.report.compositeStanceLabel})`
      : "五维计算中";
    const pxText = px ? `$${px.toFixed(2)}/oz` : "--";
    badge.textContent = `${pxText} · ${scoreText}`;
  }

  public askWithPrompt(promptText: string): void {
    const profile = this.getActiveProfile();
    if (!this.isProfileReady(profile)) {
      this.configFeedback = {
        tone: "info",
        text: "请先完成 AI 模型密钥配置（或切换为本地 Ollama），保存后即可直接对话。",
      };
      this.openConfigModal();
      const textarea = this.rootEl.querySelector<HTMLTextAreaElement>("#ai-chat-input");
      if (textarea) textarea.value = promptText;
      return;
    }
    // Start a clean session when triggered from "AI 深度解读" button if current chat already has messages
    if (this.messages.length > 0 && !this.isStreamingActive()) {
      this.startNewDraftSession(false);
    }
    void this.sendUserMessage(promptText);
  }

  private startNewDraftSession(shouldRender = true): void {
    if (this.isStreamingActive()) return;
    this.activeSessionId = null;
    this.messages = [];
    this.renamingSessionId = null;
    if (window.innerWidth <= 820) {
      this.historyCollapsed = true;
    }
    if (shouldRender) {
      this.renderShell({ scrollChatToBottom: true });
      this.rootEl.querySelector<HTMLTextAreaElement>("#ai-chat-input")?.focus();
    }
  }

  private async selectSession(sessionId: string): Promise<void> {
    if (this.isStreamingActive()) return;
    if (sessionId === this.activeSessionId && this.messages.length > 0) {
      if (window.innerWidth <= 820 && !this.historyCollapsed) {
        this.historyCollapsed = true;
        this.renderShell();
      }
      return;
    }
    this.activeSessionId = sessionId;
    this.renamingSessionId = null;
    if (window.innerWidth <= 820) {
      this.historyCollapsed = true;
    }
    try {
      const recs = await dbGetSessionMessages(sessionId);
      this.messages = recs.map(fromMessageRecord);
    } catch {
      this.messages = [];
    }
    this.renderShell({ scrollChatToBottom: true });
  }

  private readModalFormIntoActiveProfile(): AiModelProfile {
    const host: ParentNode = this.settingsHostEl ?? this.modalEl;
    const profile = this.getActiveProfile();
    const nameEl = host.querySelector<HTMLInputElement>("#ai-cfg-name");
    const provEl = host.querySelector<HTMLSelectElement>("#ai-cfg-provider");
    const urlEl = host.querySelector<HTMLInputElement>("#ai-cfg-url");
    const modelEl = host.querySelector<HTMLInputElement>("#ai-cfg-model");
    const keyEl = host.querySelector<HTMLInputElement>("#ai-cfg-key");
    const tempEl = host.querySelector<HTMLInputElement>("#ai-cfg-temp");
    const maxTokEl = host.querySelector<HTMLInputElement>("#ai-cfg-maxtok");
    const instrEl = host.querySelector<HTMLTextAreaElement>("#ai-cfg-instr");

    if (nameEl) profile.name = nameEl.value.trim() || "自定义模型";
    if (provEl) profile.provider = provEl.value as AiProviderType;
    if (urlEl) profile.baseUrl = urlEl.value.trim();
    if (modelEl) profile.model = modelEl.value.trim();
    if (keyEl) profile.apiKey = keyEl.value.trim();
    if (tempEl) {
      const t = Number(tempEl.value);
      if (Number.isFinite(t)) profile.temperature = Math.max(0, Math.min(2, t));
    }
    if (maxTokEl) {
      const m = Math.round(Number(maxTokEl.value));
      if (Number.isFinite(m)) profile.maxTokens = Math.max(128, Math.min(16384, m));
    }
    if (instrEl) profile.customInstruction = instrEl.value;
    return profile;
  }

  // -------------------------------------------------------------------------
  // Rendering: Left History Sidebar
  // -------------------------------------------------------------------------
  private renderHistoryListHtml(): string {
    const q = this.historySearch.trim().toLowerCase();
    const filtered = q
      ? this.sessions.filter(
          (s) =>
            s.title.toLowerCase().includes(q) ||
            s.preview.toLowerCase().includes(q) ||
            s.modelLabel.toLowerCase().includes(q)
        )
      : this.sessions;

    if (filtered.length === 0) {
      return `
        <div class="ai-history-empty">
          ${q ? "没有匹配的历史对话" : "暂无历史对话，提问后将自动保留记录。"}
        </div>
      `;
    }

    const groups: { label: string; items: AiSessionRecord[] }[] = [];
    for (const sess of filtered) {
      const lbl = getDateGroupLabel(sess.updatedAtMs);
      let grp = groups.find((g) => g.label === lbl);
      if (!grp) {
        grp = { label: lbl, items: [] };
        groups.push(grp);
      }
      grp.items.push(sess);
    }

    return groups
      .map(
        (grp) => `
        <div class="ai-history-group">
          <div class="ai-history-group-label">${escapeHtml(grp.label)}</div>
          <ul class="ai-history-items">
            ${grp.items
              .map((s) => {
                const isActive = s.id === this.activeSessionId;
                const isRenaming = s.id === this.renamingSessionId;
                return `
                  <li class="ai-history-item ${isActive ? "active" : ""}" data-select-session="${escapeHtml(s.id)}">
                    ${
                      isRenaming
                        ? `
                      <div class="ai-rename-row">
                        <input type="text" class="ai-rename-input" id="ai-rename-input" value="${escapeHtml(
                          s.title
                        )}" data-rename-id="${escapeHtml(s.id)}" />
                        <button type="button" class="mini-tab" data-confirm-rename="${escapeHtml(s.id)}">确定</button>
                      </div>
                    `
                        : `
                      <div class="ai-history-item-top">
                        <strong class="ai-history-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</strong>
                        <span class="ai-history-time mono">${formatShortTime(s.updatedAtMs)}</span>
                      </div>
                      <div class="ai-history-preview">${escapeHtml(s.preview || "点击继续对话")}</div>
                      <div class="ai-history-foot">
                        <span class="ai-history-meta mono">${s.messageCount} 条${
                          s.modelLabel ? ` · ${escapeHtml(s.modelLabel.split("·").pop()?.trim() ?? "")}` : ""
                        }</span>
                        <div class="ai-history-actions">
                          <button type="button" class="ai-hist-icon-btn" data-start-rename="${escapeHtml(
                            s.id
                          )}" title="重命名">✎</button>
                          <button type="button" class="ai-hist-icon-btn danger" data-delete-session="${escapeHtml(
                            s.id
                          )}" title="删除对话">×</button>
                        </div>
                      </div>
                    `
                    }
                  </li>
                `;
              })
              .join("")}
          </ul>
        </div>
      `
      )
      .join("");
  }

  // -------------------------------------------------------------------------
  // Rendering: Antigravity-Style Model Switcher Popover (Inside Composer)
  // -------------------------------------------------------------------------
  private renderModelPopoverHtml(): string {
    if (!this.modelPopoverOpen) return "";
    const active = this.getActiveProfile();
    return `
      <div class="ai-model-popover" id="ai-model-popover" role="menu" aria-label="切换 AI 模型">
        <div class="ai-popover-head">
          <span>切换模型</span>
          <span class="mono">${this.profiles.length} 个配置</span>
        </div>
        <div class="ai-popover-list">
          ${this.profiles
            .map((p) => {
              const isAct = p.id === active.id;
              const ready = this.isProfileReady(p);
              return `
                <div class="ai-popover-row ${isAct ? "active" : ""}">
                  <button type="button" class="ai-popover-select" data-pick-profile="${escapeHtml(p.id)}">
                    <span class="ai-status-dot sm ${ready ? "ready" : "unready"}"></span>
                    <div class="ai-popover-info">
                      <strong>${escapeHtml(p.name)}</strong>
                      <span class="mono">${escapeHtml(p.model || "未设置模型")} · ${providerShortLabel(
                p.provider
              )}</span>
                    </div>
                    ${isAct ? `<span class="ai-popover-check">✓</span>` : ""}
                  </button>
                  <button type="button" class="ai-popover-edit" data-edit-profile="${escapeHtml(
                    p.id
                  )}" title="配置此模型">⚙</button>
                </div>
              `;
            })
            .join("")}
        </div>
        <div class="ai-popover-foot">
          <button type="button" class="ai-popover-action" id="btn-popover-manage">⚙ 配置 / 管理模型...</button>
          <button type="button" class="ai-popover-action gold" id="btn-popover-add">+ 新增模型</button>
        </div>
      </div>
    `;
  }

  // -------------------------------------------------------------------------
  // Rendering: Chat Thread
  // -------------------------------------------------------------------------
  private renderMessagesHtml(): string {
    if (this.messages.length === 0) {
      const ready = this.isProfileReady(this.getActiveProfile());
      return `
        <div class="ai-welcome">
          <div class="ai-welcome-badge">✦ AI 黄金助手</div>
          <h3>黄金决策助手</h3>
          <p>结合当前金价、五维行情与你的持仓情况，帮你快速分析买卖时机、仓位节奏与风险边界。</p>
          ${
            !ready
              ? `
            <div class="ai-welcome-setup-banner">
              <span>尚未配置 AI 模型，填写密钥或启用本地模型后即可开始对话。</span>
              <button type="button" class="gold-btn" id="btn-welcome-open-cfg">前往配置模型</button>
            </div>
          `
              : ""
          }
          <div class="ai-prompt-grid">
            ${QUICK_DECISION_PROMPTS.slice(0, 6)
              .map(
                (p) => `
              <button type="button" class="ai-prompt-card" data-quick-prompt="${escapeHtml(p.id)}">
                <span class="ai-prompt-tag">${escapeHtml(p.tag)}</span>
                <strong>${escapeHtml(p.label)}</strong>
                <span>${escapeHtml(p.prompt.slice(0, 40))}…</span>
              </button>
            `
              )
              .join("")}
          </div>
        </div>
      `;
    }

    return this.messages
      .map((m, idx) => this.renderSingleMessageHtml(m, idx === this.messages.length - 1))
      .join("");
  }

  private renderSingleMessageHtml(m: AiConversationEntry, isLast: boolean): string {
    if (m.role === "user") {
      return `
        <article class="ai-msg ai-msg-user" data-msg-id="${escapeHtml(m.id)}">
          <div class="ai-msg-meta mono">
            <span>你</span>
            <span>·</span>
            <span>${formatClock(m.createdAtMs)}</span>
            ${m.withContext ? `<span class="ai-ctx-pill">已附带实时行情</span>` : ""}
          </div>
          <div class="ai-msg-bubble user-bubble">${escapeHtml(m.content).replace(/\n/g, "<br />")}</div>
        </article>
      `;
    }

    const hasReasoning = Boolean(m.reasoning && m.reasoning.trim().length > 0);
    const cleanContent = stripAiActionsBlock(m.content);
    const bodyHtml = m.error
      ? `<div class="ai-msg-error">${escapeHtml(m.error)}</div>`
      : cleanContent
      ? renderMarkdownSafe(cleanContent)
      : m.streaming
      ? `<div class="ai-typing-hint"><span class="loading-spinner sm"></span><span>${
          hasReasoning ? "模型正在深度思考中..." : "正在等待模型流式回复..."
        }</span></div>`
      : `<p class="md-p">（空回复）</p>`;

    // Extract executable price action buttons for completed assistant replies
    let actionChipsHtml = "";
    if (!m.streaming && !m.error && m.content) {
      const snap = this.deps.getMarketSnapshotInput();
      const spotUsd = snap.livePriceUsd ?? snap.report?.currentPriceUsd ?? null;
      const prem = snap.portfolio?.domesticPremiumCnyG ?? 0;
      const act = extractAiPriceActions(m.content, snap.fxInfo.rate || 7.2, prem, spotUsd);
      if (act) {
        const chips: string[] = [];
        const fmtTag = (cny?: number, usd?: number) =>
          cny ? `¥${cny.toFixed(1)}/g` : usd ? `$${usd.toFixed(0)}` : "";
        if (this.deps.onApplyAiLevelsToChart) {
          chips.push(
            `<button type="button" class="ai-exec-btn gold" data-ai-map-msg="${escapeHtml(
              m.id
            )}" title="将 AI 提到的买点/止盈/止损价位绘制到实时主图">📈 映射 AI 点位到主图</button>`
          );
        }
        if (act.buyUsd && this.deps.onSetAlertFromPrice) {
          chips.push(
            `<button type="button" class="ai-exec-btn" data-ai-alert-usd="${act.buyUsd}" data-ai-alert-dir="below" data-ai-alert-note="AI买点">🔔 低吸提醒 ${escapeHtml(
              fmtTag(act.buyCnyG, act.buyUsd)
            )}</button>`
          );
        }
        if (act.takeProfitUsd && this.deps.onSetAlertFromPrice) {
          chips.push(
            `<button type="button" class="ai-exec-btn" data-ai-alert-usd="${act.takeProfitUsd}" data-ai-alert-dir="above" data-ai-alert-note="AI止盈">🔔 止盈提醒 ${escapeHtml(
              fmtTag(act.takeProfitCnyG, act.takeProfitUsd)
            )}</button>`
          );
        }
        if (act.stopLossUsd && this.deps.onSetAlertFromPrice) {
          chips.push(
            `<button type="button" class="ai-exec-btn" data-ai-alert-usd="${act.stopLossUsd}" data-ai-alert-dir="below" data-ai-alert-note="AI止损">🔔 止损提醒 ${escapeHtml(
              fmtTag(act.stopLossCnyG, act.stopLossUsd)
            )}</button>`
          );
        }
        if (chips.length > 0) {
          actionChipsHtml = `<div class="ai-exec-bar">${chips.join("")}</div>`;
        }
      }
    }

    return `
      <article class="ai-msg ai-msg-assistant ${m.streaming ? "is-streaming" : ""}" data-msg-id="${escapeHtml(
      m.id
    )}">
        <div class="ai-msg-meta mono">
          <span class="ai-role-badge">AI 黄金助手</span>
          ${m.modelLabel ? `<span class="ai-model-chip">${escapeHtml(m.modelLabel)}</span>` : ""}
          <span>·</span>
          <span>${formatClock(m.createdAtMs)}</span>
        </div>
        <div class="ai-msg-bubble assistant-bubble">
          ${
            hasReasoning
              ? `
            <details class="ai-thinking-box" ${m.streaming && !m.content ? "open" : ""}>
              <summary>深度思考过程（点击展开 / 收起）</summary>
              <div class="ai-thinking-content">${escapeHtml(m.reasoning ?? "").replace(/\n/g, "<br />")}</div>
            </details>
          `
              : ""
          }
          <div class="ai-md-body">${bodyHtml}</div>
          ${m.streaming ? `<span class="ai-stream-cursor" aria-hidden="true"></span>` : ""}
        </div>
        ${actionChipsHtml}
        ${
          !m.streaming
            ? `
          <div class="ai-msg-actions">
            ${
              m.content
                ? `<button type="button" class="mini-tab" data-copy-msg="${escapeHtml(m.id)}">复制内容</button>
                   <button type="button" class="mini-tab" data-export-msg="${escapeHtml(m.id)}">导出笔记</button>`
                : ""
            }
            ${
              isLast
                ? `<button type="button" class="mini-tab" id="btn-ai-regen">重新生成</button>`
                : ""
            }
          </div>
        `
            : ""
        }
      </article>
    `;
  }

  // -------------------------------------------------------------------------
  // Rendering: Main Shell
  // -------------------------------------------------------------------------
  private renderShell(options: { scrollChatToBottom?: boolean; focusHistorySearch?: boolean } = {}): void {
    const profile = this.getActiveProfile();
    const ready = this.isProfileReady(profile);
    const isStreaming = this.isStreamingActive();
    const prevInput = this.rootEl.querySelector<HTMLTextAreaElement>("#ai-chat-input")?.value ?? "";

    // Snapshot scroll positions
    const prevHistScrollTop =
      this.rootEl.querySelector<HTMLElement>(".ai-history-scroll")?.scrollTop ?? 0;
    const prevChatScroll = this.rootEl.querySelector<HTMLElement>("#ai-messages-scroll");
    const prevChatScrollTop = prevChatScroll?.scrollTop ?? 0;
    const wasChatNearBottom = prevChatScroll
      ? prevChatScroll.scrollHeight - prevChatScroll.scrollTop - prevChatScroll.clientHeight < 90
      : true;

    const snap = this.deps.getMarketSnapshotInput();
    const px = snap.livePriceUsd ?? snap.report?.currentPriceUsd;
    const scoreText = snap.report
      ? `五维 ${snap.report.compositeScore}/100 (${snap.report.compositeStanceLabel})`
      : "五维计算中";
    const pxText = px ? `$${px.toFixed(2)}/oz` : "--";

    const activeSession = this.sessions.find((s) => s.id === this.activeSessionId);
    const headerTitle = activeSession ? activeSession.title : "新对话";
    const isConfirmingClear = Date.now() < this.clearAllConfirmUntil;
    const searchVisible = this.historySearchOpen || this.historySearch.length > 0;

    const sidebarExpandedIconSvg = `
      <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
        <rect x="2" y="2.5" width="14" height="13" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.5" />
        <path d="M4.2 2.5H6.6V15.5H4.2C2.98 15.5 2 14.52 2 13.3V4.7C2 3.48 2.98 2.5 4.2 2.5Z" fill="currentColor" />
      </svg>
    `;

    const sidebarCollapsedIconSvg = `
      <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
        <rect x="2" y="2.5" width="14" height="13" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.5" />
        <line x1="6.6" y1="2.5" x2="6.6" y2="15.5" stroke="currentColor" stroke-width="1.5" />
      </svg>
    `;

    const searchIconSvg = `
      <svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true">
        <circle cx="8" cy="8" r="4.7" fill="none" stroke="currentColor" stroke-width="1.5" />
        <line x1="11.5" y1="11.5" x2="15.4" y2="15.4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
      </svg>
    `;

    const newChatIconSvg = `
      <svg viewBox="0 0 18 18" width="15" height="15" aria-hidden="true">
        <path d="M9 3.5V14.5M3.5 9H14.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" />
      </svg>
    `;

    this.rootEl.classList.toggle("sidebar-collapsed", this.historyCollapsed);

    this.rootEl.innerHTML = `
      <!-- Mobile Drawer Backdrop (visible on <= 820px when history drawer is open) -->
      <div class="ai-drawer-backdrop ${this.historyCollapsed ? "view-hidden" : ""}" id="ai-drawer-backdrop" aria-hidden="true"></div>

      <!-- Left Sidebar: Chat History -->
      <aside class="panel ai-history-panel ${this.historyCollapsed ? "view-hidden" : ""}">
        <div class="ai-history-header">
          <div class="ai-history-header-top">
            <h2>历史会话</h2>
            <div class="ai-header-icon-group">
              <button type="button" class="ai-icon-btn" id="btn-ai-collapse-sidebar" title="收起历史会话" aria-label="收起历史会话">
                ${sidebarExpandedIconSvg}
              </button>
              <button type="button" class="ai-icon-btn ${searchVisible ? "active" : ""}" id="btn-ai-toggle-search" title="搜索历史会话" aria-label="搜索历史会话">
                ${searchIconSvg}
              </button>
            </div>
          </div>

          <button type="button" class="ai-new-chat-full-btn" id="btn-ai-new-chat" ${
            isStreaming ? "disabled" : ""
          }>
            ${newChatIconSvg}
            <span>新建对话</span>
          </button>

          ${
            searchVisible
              ? `<input id="ai-history-search" class="ai-history-search" type="search" value="${escapeHtml(
                  this.historySearch
                )}" placeholder="搜索历史对话标题或内容..." />`
              : ""
          }
        </div>

        <div class="ai-history-scroll" id="ai-history-scroll">
          ${this.renderHistoryListHtml()}
        </div>

        <div class="ai-history-footer">
          <span class="ai-db-badge mono">
            <i></i>共 ${this.sessions.length} 段对话
          </span>
          ${
            this.sessions.length > 0
              ? `<button type="button" class="mini-tab danger" id="btn-ai-clear-all" ${
                  isStreaming ? "disabled" : ""
                }>${isConfirmingClear ? "再次点击确认清空" : "清空全部"}</button>`
              : ""
          }
        </div>
      </aside>

      <!-- Right Studio: Streaming Chat + Antigravity-Style Composer -->
      <section class="panel ai-chat-panel">
        <div class="ai-chat-header">
          <div class="ai-chat-header-left">
            ${
              this.historyCollapsed
                ? `
              <div class="ai-header-icon-group">
                <button type="button" class="ai-icon-btn" id="btn-ai-expand-sidebar" title="展开历史会话" aria-label="展开历史会话">
                  ${sidebarCollapsedIconSvg}
                </button>
                <button type="button" class="ai-icon-btn" id="btn-ai-header-new" title="新建对话" aria-label="新建对话" ${
                  isStreaming ? "disabled" : ""
                }>
                  ${newChatIconSvg}
                </button>
              </div>
              <span class="ai-header-divider" aria-hidden="true"></span>
            `
                : ""
            }
            <strong class="ai-session-heading" title="${escapeHtml(headerTitle)}">${escapeHtml(
      headerTitle
    )}</strong>
          </div>

          <div class="ai-chat-header-right">
            <span class="ai-live-pill mono" id="ai-live-ctx-meta">${escapeHtml(pxText)} · ${escapeHtml(
      scoreText
    )}</span>
            ${
              this.messages.length > 0
                ? `<button type="button" class="mini-tab" id="btn-ai-export-session" title="将整段对话导出为 Markdown 笔记">导出对话</button>`
                : ""
            }
          </div>
        </div>

        <div class="ai-messages-scroll" id="ai-messages-scroll">
          <div class="ai-messages-list" id="ai-messages-list">
            ${this.renderMessagesHtml()}
          </div>
        </div>

        <div class="ai-composer-wrap">
          ${
            this.messages.length > 0
              ? `
          <div class="ai-quick-bar">
            ${QUICK_DECISION_PROMPTS.map(
              (p) =>
                `<button type="button" class="ai-quick-chip" data-quick-prompt="${escapeHtml(p.id)}" ${
                  isStreaming ? "disabled" : ""
                }>${escapeHtml(p.label)}</button>`
            ).join("")}
          </div>
          `
              : ""
          }

          <!-- Unified Composer Box -->
          <div class="ai-composer-card ${isStreaming ? "is-busy" : ""}">
            <textarea id="ai-chat-input" rows="2" placeholder="输入你的问题，例如：现在适合分批买银行积存金吗？当前仓位该如何止盈止损？" ${
              isStreaming ? "disabled" : ""
            }>${escapeHtml(prevInput)}</textarea>

            <div class="ai-composer-toolbar">
              <div class="ai-composer-tools-left">
                <div class="ai-model-picker-anchor">
                  ${this.renderModelPopoverHtml()}
                  <button type="button" class="ai-model-trigger ${
                    this.modelPopoverOpen ? "open" : ""
                  }" id="btn-model-popover" aria-expanded="${
                    this.modelPopoverOpen ? "true" : "false"
                  }" title="切换或配置 AI 模型">
                    <span class="ai-status-dot sm ${isStreaming ? "streaming" : ready ? "ready" : "unready"}"></span>
                    <span class="ai-model-trigger-name">${escapeHtml(
                      profile.model || profile.name || "未配置模型"
                    )}</span>
                    <span class="ai-model-trigger-sub">${escapeHtml(profile.name)}</span>
                    <svg class="ai-model-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                      <path d="M2.5 7.5L6 4L9.5 7.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
                    </svg>
                  </button>
                </div>

                <div class="ai-ctx-pill-group">
                  <button type="button" class="ai-ctx-toggle-pill ${
                    this.includeMarketContext ? "active" : ""
                  }" id="btn-toggle-ctx-pill" aria-pressed="${
                    this.includeMarketContext ? "true" : "false"
                  }" title="开启后提问时自动附带实时金价、五维分析与持仓信息">
                    <span>✦ 附带实时行情</span>
                  </button>
                  <button type="button" class="ai-ctx-preview-btn" id="btn-ai-preview-ctx" title="查看当前附带的行情数据">预览</button>
                </div>

                ${this.renderPkCompareControlHtml(profile, isStreaming)}
              </div>

              <div class="ai-composer-tools-right">
                ${
                  !ready
                    ? `<button type="button" class="ai-need-key-link" id="btn-open-config-warn">未配置模型，去设置 →</button>`
                    : `<span class="ai-enter-hint">Enter 发送</span>`
                }
                ${
                  isStreaming
                    ? `<button type="button" class="ai-stop-btn compact" id="btn-ai-stop">■ 停止</button>`
                    : `<button type="button" class="gold-btn ai-send-btn compact" id="btn-ai-send">↑ 发送</button>`
                }
              </div>
            </div>
          </div>
          <p class="ai-disclaimer-note">AI 生成内容仅供参考，可能存在数据滞后或模型偏差，请独立核对关键价格与仓位风控。</p>
        </div>
      </section>
    `;

    // Restore scroll positions cleanly
    const nextHistScroll = this.rootEl.querySelector<HTMLElement>(".ai-history-scroll");
    if (nextHistScroll && prevHistScrollTop > 0) {
      nextHistScroll.scrollTop = prevHistScrollTop;
    }

    const nextChatScroll = this.rootEl.querySelector<HTMLElement>("#ai-messages-scroll");
    if (nextChatScroll) {
      if (options.scrollChatToBottom || wasChatNearBottom) {
        nextChatScroll.scrollTop = nextChatScroll.scrollHeight;
      } else {
        nextChatScroll.scrollTop = prevChatScrollTop;
      }
    }

    if (this.renamingSessionId) {
      const renameInput = this.rootEl.querySelector<HTMLInputElement>("#ai-rename-input");
      renameInput?.focus();
      renameInput?.select();
    } else if (options.focusHistorySearch) {
      const searchInput = this.rootEl.querySelector<HTMLInputElement>("#ai-history-search");
      searchInput?.focus();
    }
  }

  // -------------------------------------------------------------------------
  // AI Model Configuration (Embedded in Settings Center + Modal Fallback)
  // -------------------------------------------------------------------------
  public refreshSettingsConfigPanel(): void {
    this.renderSettingsConfigPanel();
  }

  private openConfigModal(options: { revealFeedback?: boolean } = {}): void {
    this.modelPopoverOpen = false;
    this.contextModalOpen = false;
    if (this.settingsHostEl && this.deps.onOpenAiSettings) {
      this.configModalOpen = false;
      this.renderSettingsConfigPanel(options);
      this.renderShell();
      this.deps.onOpenAiSettings();
      return;
    }
    this.configModalOpen = true;
    this.renderConfigModal(options);
    this.renderShell();
  }

  private buildConfigFieldsHtml(): string {
    const profile = this.getActiveProfile();
    const activePresetId = inferPresetId(profile);

    const presetChips = AI_PROVIDER_PRESETS.map((p) => {
      const hasSaved = this.profiles.some(
        (prof) => inferPresetId(prof) === p.id && hasUserEnteredConfig(prof)
      );
      const isActive = activePresetId === p.id;
      return `<button type="button" class="ai-preset-pill ${isActive ? "active" : ""} ${
        hasSaved ? "has-saved" : ""
      }" data-ai-preset="${p.id}" title="${escapeHtml(p.hint)}${
        hasSaved ? "（已保存配置，点击切换不覆盖）" : ""
      }">${hasSaved ? '<i class="preset-saved-dot"></i>' : ""}${escapeHtml(p.label)}</button>`;
    }).join("");

    const modelOptionsHtml = this.fetchedModels
      .map((m) => `<option value="${escapeHtml(m)}"></option>`)
      .join("");

    return `
      <div class="ai-modal-profile-row">
        <div class="ai-field" style="flex:1">
          <label for="ai-profile-select">已保存模型配置</label>
          <select id="ai-profile-select">
            ${this.profiles
              .map(
                (p) =>
                  `<option value="${escapeHtml(p.id)}" ${
                    p.id === profile.id ? "selected" : ""
                  }>${escapeHtml(p.name)} (${escapeHtml(p.model || "未填模型")})</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="ai-modal-profile-btns">
          <button type="button" class="ghost-btn compact-btn" id="btn-ai-new-profile">+ 新建</button>
          ${
            this.profiles.length > 1
              ? `<button type="button" class="mini-tab danger" id="btn-ai-del-profile">删除</button>`
              : ""
          }
        </div>
      </div>

      <div class="ai-field">
        <label>选择服务商（各服务商配置独立保存，切换互不影响）</label>
        <div class="ai-preset-grid">${presetChips}</div>
      </div>

      <div class="ai-field-row2">
        <div class="ai-field">
          <div class="ai-label-row">
            <label for="ai-cfg-model">模型名称</label>
            <button type="button" class="mini-tab" id="btn-ai-fetch-models" ${
              this.isFetchingModels ? "disabled" : ""
            }>${this.isFetchingModels ? "获取中..." : "获取可用模型"}</button>
          </div>
          <input id="ai-cfg-model" class="mono" type="text" list="ai-model-datalist" value="${escapeHtml(
            profile.model
          )}" placeholder="例如：deepseek-chat / gpt-4o-mini" />
          <datalist id="ai-model-datalist">${modelOptionsHtml}</datalist>
          ${
            this.fetchedModels.length > 0
              ? `<span class="ai-field-hint">已获取 ${this.fetchedModels.length} 个模型，点击输入框下拉选择</span>`
              : ""
          }
        </div>

        <div class="ai-field">
          <div class="ai-label-row">
            <label for="ai-cfg-key">访问密钥（仅保存于本机）</label>
            <button type="button" class="mini-tab" id="btn-ai-toggle-key">${
              this.showApiKey ? "隐藏" : "显示"
            }</button>
          </div>
          <input id="ai-cfg-key" class="mono" type="${
            this.showApiKey ? "text" : "password"
          }" value="${escapeHtml(profile.apiKey)}" placeholder="${
      isLocalEndpoint(profile.baseUrl) ? "本地模型服务（如 Ollama）可留空" : "粘贴服务商密钥（如 sk-...）"
    }" autocomplete="off" />
        </div>
      </div>

      <div class="ai-field">
        <label for="ai-cfg-instr">个人投资偏好补充（可选）</label>
        <textarea id="ai-cfg-instr" rows="2" placeholder="例如：主要配置银行积存金与黄金 ETF，偏好稳健分批买入，单次波动容忍度较低">${escapeHtml(
          profile.customInstruction
        )}</textarea>
      </div>

      <details class="ai-advanced-box" ${activePresetId === "custom" ? "open" : ""}>
        <summary>高级连接参数（名称 · 接口地址 · 回答风格）</summary>
        <div class="ai-advanced-body">
          <div class="ai-field-row2">
            <div class="ai-field">
              <label for="ai-cfg-name">配置名称</label>
              <input id="ai-cfg-name" type="text" value="${escapeHtml(profile.name)}" placeholder="例如：DeepSeek 黄金助手" />
            </div>
            <div class="ai-field">
              <label for="ai-cfg-provider">接口协议</label>
              <select id="ai-cfg-provider">
                <option value="openai_compat" ${
                  profile.provider === "openai_compat" ? "selected" : ""
                }>OpenAI 兼容 (DeepSeek/Qwen/Ollama等)</option>
                <option value="gemini" ${
                  profile.provider === "gemini" ? "selected" : ""
                }>Google Gemini 原生</option>
                <option value="anthropic" ${
                  profile.provider === "anthropic" ? "selected" : ""
                }>Anthropic Claude 原生</option>
              </select>
            </div>
          </div>

          <div class="ai-field">
            <label for="ai-cfg-url">接口地址 (Base URL)</label>
            <input id="ai-cfg-url" class="mono" type="text" value="${escapeHtml(
              profile.baseUrl
            )}" placeholder="https://api.deepseek.com/v1" />
          </div>

          <div class="ai-field-row2">
            <div class="ai-field">
              <label for="ai-cfg-temp">回答风格（0 偏严谨，建议 0.3~0.5）</label>
              <input id="ai-cfg-temp" class="mono" type="number" min="0" max="2" step="0.05" value="${
                profile.temperature
              }" />
            </div>
            <div class="ai-field">
              <label for="ai-cfg-maxtok">单次回复长度上限</label>
              <input id="ai-cfg-maxtok" class="mono" type="number" min="128" max="16384" step="128" value="${
                profile.maxTokens
              }" />
            </div>
          </div>
        </div>
      </details>

      ${
        this.configFeedback
          ? `<div class="ai-feedback tone-${this.configFeedback.tone}">${escapeHtml(
              this.configFeedback.text
            )}</div>`
          : ""
      }
    `;
  }

  private renderSettingsConfigPanel(options: { revealFeedback?: boolean } = {}): void {
    if (!this.settingsHostEl) return;
    const profile = this.getActiveProfile();
    const ready = this.isProfileReady(profile);

    this.settingsHostEl.innerHTML = `
      <div class="settings-pane-head">
        <div>
          <h2>AI 模型配置</h2>
          <p>支持主流云端模型与本地 Ollama，密钥与对话记录仅保存在当前设备本地。</p>
        </div>
        <span class="settings-ai-status-pill ${ready ? "ready" : "unready"}">
          <i></i>${ready ? `当前就绪 · ${escapeHtml(profile.name)}` : "待配置密钥"}
        </span>
      </div>

      <div class="settings-group-card settings-ai-form-card">
        ${this.buildConfigFieldsHtml()}

        <div class="settings-ai-footer">
          <span class="news-modal-url">密钥仅保存在本机，不会上传至任何第三方服务器</span>
          <div class="news-modal-actions">
            <button type="button" class="ghost-btn" id="btn-ai-test" ${
              this.isTesting ? "disabled" : ""
            }>${this.isTesting ? "测试中..." : "测试连接"}</button>
            <button type="button" class="gold-btn modal-open-btn" id="btn-ai-save">保存配置</button>
            ${
              this.deps.onReturnToAiChat
                ? `<button type="button" class="ghost-btn" id="btn-ai-goto-chat">前往 AI 决策 →</button>`
                : ""
            }
          </div>
        </div>
      </div>
    `;

    if (options.revealFeedback) {
      this.settingsHostEl.querySelector<HTMLElement>(".ai-feedback")?.scrollIntoView({ block: "nearest" });
    }
  }

  private renderConfigModal(options: { revealFeedback?: boolean } = {}): void {
    if (this.settingsHostEl) {
      this.renderSettingsConfigPanel(options);
      return;
    }
    if (!this.configModalOpen) return;
    const prevScrollTop =
      this.modalEl.querySelector<HTMLElement>(".ai-config-modal-body")?.scrollTop ?? 0;

    this.modalEl.setAttribute("aria-label", "自定义 AI 模型配置");
    this.modalEl.innerHTML = `
      <div class="news-modal-card ai-config-modal-card" role="document">
        <div class="news-modal-head">
          <div class="news-modal-badges">
            <span class="dim-tag">AI 模型配置</span>
            <span class="news-cat-pill">本地安全保存</span>
          </div>
          <button type="button" class="news-modal-close" id="btn-close-ai-modal" aria-label="关闭">×</button>
        </div>

        <div class="ai-config-modal-body">
          ${this.buildConfigFieldsHtml()}
        </div>

        <div class="news-modal-footer">
          <span class="news-modal-url">密钥仅保存在本机设备</span>
          <div class="news-modal-actions">
            <button type="button" class="ghost-btn" id="btn-ai-test" ${
              this.isTesting ? "disabled" : ""
            }>${this.isTesting ? "测试中..." : "测试连接"}</button>
            <button type="button" class="gold-btn modal-open-btn" id="btn-ai-save">保存配置</button>
            <button type="button" class="ghost-btn" id="btn-close-ai-modal-foot">完成</button>
          </div>
        </div>
      </div>
    `;
    this.modalEl.classList.remove("view-hidden");

    const nextBody = this.modalEl.querySelector<HTMLElement>(".ai-config-modal-body");
    if (nextBody && prevScrollTop > 0) {
      nextBody.scrollTop = prevScrollTop;
    }
    if (options.revealFeedback) {
      this.modalEl.querySelector<HTMLElement>(".ai-feedback")?.scrollIntoView({ block: "nearest" });
    }
  }

  private openContextPreviewModal(): void {
    this.modelPopoverOpen = false;
    this.configModalOpen = false;
    this.contextModalOpen = true;
    const snap = buildMarketContextSnapshot(this.deps.getMarketSnapshotInput());
    this.modalEl.setAttribute("aria-label", "实时行情数据预览");
    this.modalEl.innerHTML = `
      <div class="news-modal-card ai-ctx-modal-card" role="document">
        <div class="news-modal-head">
          <div class="news-modal-badges">
            <span class="dim-tag">附带行情数据</span>
            <span class="news-cat-pill mono">${snap.length} 字</span>
          </div>
          <button type="button" class="news-modal-close" id="btn-close-ai-modal" aria-label="关闭">×</button>
        </div>
        <h3 class="news-modal-title">本次提问将同步提供以下实时行情与持仓摘要</h3>
        <div class="news-modal-body ai-ctx-pre mono">${escapeHtml(snap)}</div>
        <div class="news-modal-footer">
          <span class="news-modal-url">AI 将结合以下实时盘面与持仓信息给出针对性分析</span>
          <div class="news-modal-actions">
            <button type="button" class="ghost-btn" id="btn-copy-ctx-snap">复制数据</button>
            <button type="button" class="gold-btn modal-open-btn" id="btn-close-ai-modal-foot">知道了</button>
          </div>
        </div>
      </div>
    `;
    this.modalEl.classList.remove("view-hidden");
  }

  private closeAllModals(): void {
    if (this.configModalOpen) {
      this.readModalFormIntoActiveProfile();
      this.persistProfilesNow();
    }
    this.configModalOpen = false;
    this.contextModalOpen = false;
    this.modalEl.classList.add("view-hidden");
    this.modalEl.innerHTML = "";
    this.renderShell();
  }

  // -------------------------------------------------------------------------
  // Streaming & Chat Execution (Persisted to SQLite)
  // -------------------------------------------------------------------------
  private scrollMessagesToBottom(force = false): void {
    const scrollEl = this.rootEl.querySelector<HTMLElement>("#ai-messages-scroll");
    if (!scrollEl) return;
    const distFromBottom = scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight;
    if (force || distFromBottom < 90) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  private renderPkCompareControlHtml(active: AiModelProfile, isStreaming: boolean): string {
    const rivals = this.profiles.filter((p) => p.id !== active.id && this.isProfileReady(p));
    if (rivals.length === 0) {
      return `<button type="button" class="ai-pk-btn" id="btn-toggle-pk" title="配置至少 2 个模型后可开启双模型并行 PK 对比，交叉验证研判结论" ${
        isStreaming ? "disabled" : ""
      }>⚖️ 双模型PK</button>`;
    }
    if (!rivals.some((r) => r.id === this.pkProfileId)) {
      this.pkProfileId = rivals[0].id;
    }
    return `
      <div class="ai-pk-group ${this.pkCompareEnabled ? "active" : ""}">
        <button type="button" class="ai-pk-btn ${this.pkCompareEnabled ? "active" : ""}" id="btn-toggle-pk" title="开启后每次提问同时发送给两个模型并行回答对比" ${
          isStreaming ? "disabled" : ""
        }>⚖️ PK对比</button>
        ${
          this.pkCompareEnabled
            ? `<select id="ai-pk-rival-select" class="ai-pk-select mono" title="选择 PK 对比的第二个模型" ${
                isStreaming ? "disabled" : ""
              }>
                ${rivals
                  .map(
                    (r) =>
                      `<option value="${escapeHtml(r.id)}" ${
                        r.id === this.pkProfileId ? "selected" : ""
                      }>vs ${escapeHtml(r.model || r.name)}</option>`
                  )
                  .join("")}
              </select>`
            : ""
        }
      </div>
    `;
  }

  private updateStreamingBubblesDom(): void {
    for (const meta of this.activeStreams.values()) {
      const msg = this.messages.find((m) => m.id === meta.msgId);
      if (!msg) continue;
      const article = this.rootEl.querySelector<HTMLElement>(
        `[data-msg-id="${CSS.escape(msg.id)}"]`
      );
      if (!article) continue;

      const bubble = article.querySelector<HTMLElement>(".assistant-bubble");
      if (!bubble) continue;

      const hasReasoning = Boolean(msg.reasoning && msg.reasoning.trim().length > 0);
      let thinkingBox = bubble.querySelector<HTMLDetailsElement>(".ai-thinking-box");
      if (hasReasoning) {
        if (!thinkingBox) {
          thinkingBox = document.createElement("details");
          thinkingBox.className = "ai-thinking-box";
          thinkingBox.open = !msg.content;
          thinkingBox.innerHTML = `<summary>深度思考过程（点击展开 / 收起）</summary><div class="ai-thinking-content"></div>`;
          bubble.prepend(thinkingBox);
        }
        const tc = thinkingBox.querySelector<HTMLElement>(".ai-thinking-content");
        if (tc) {
          tc.innerHTML = escapeHtml(msg.reasoning ?? "").replace(/\n/g, "<br />");
        }
      }

      const mdBody = bubble.querySelector<HTMLElement>(".ai-md-body");
      if (mdBody) {
        if (msg.error) {
          mdBody.innerHTML = `<div class="ai-msg-error">${escapeHtml(msg.error)}</div>`;
        } else if (msg.content) {
          mdBody.innerHTML = renderMarkdownSafe(stripAiActionsBlock(msg.content));
        }
      }
    }

    this.scrollMessagesToBottom(false);
  }

  private handleStreamEvent(evt: AiStreamEvent): void {
    const meta = this.activeStreams.get(evt.requestId);
    if (!meta) return;
    const msg = this.messages.find((m) => m.id === meta.msgId);
    if (!msg) return;

    if (evt.reasoningDelta) {
      msg.reasoning = (msg.reasoning ?? "") + evt.reasoningDelta;
    }
    if (evt.delta) {
      msg.content += evt.delta;
    }
    if (evt.error) {
      msg.error = evt.error;
    }

    if (evt.done) {
      msg.streaming = false;
      this.activeStreams.delete(evt.requestId);
      if (this.activeStreams.size === 0 && this.streamRenderRaf !== null) {
        window.cancelAnimationFrame(this.streamRenderRaf);
        this.streamRenderRaf = null;
      }

      void dbSaveMessage(toMessageRecord(meta.sessionId, msg))
        .then(() => dbListSessions())
        .then((list) => {
          this.sessions = list;
          this.renderShell();
        });
      this.renderShell();
      return;
    }

    if (this.streamRenderRaf === null) {
      this.streamRenderRaf = window.requestAnimationFrame(() => {
        this.streamRenderRaf = null;
        this.updateStreamingBubblesDom();
      });
    }
  }

  private async sendUserMessage(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || this.isStreamingActive()) return;

    const profile = this.getActiveProfile();
    if (!this.isProfileReady(profile)) {
      this.configFeedback = {
        tone: "err",
        text: "请先完善模型名称、API Base URL 与 API Key（本地 Ollama 可留空 Key）。",
      };
      this.openConfigModal({ revealFeedback: true });
      return;
    }

    const rivalProfile =
      this.pkCompareEnabled
        ? this.profiles.find(
            (p) => p.id === this.pkProfileId && p.id !== profile.id && this.isProfileReady(p)
          ) ?? null
        : null;
    const targets: { profile: AiModelProfile; suffix: string }[] = [
      { profile, suffix: rivalProfile ? " · 模型 A" : "" },
    ];
    if (rivalProfile) {
      targets.push({ profile: rivalProfile, suffix: " · 模型 B (PK)" });
    }

    const now = Date.now();
    const primaryLabel = `${profile.name} · ${profile.model}`;

    // Create SQLite session if starting a brand-new conversation
    let sessionId = this.activeSessionId;
    if (!sessionId) {
      sessionId = `sess_${now}_${Math.random().toString(36).slice(2, 6)}`;
      this.activeSessionId = sessionId;
      const newSess: AiSessionRecord = {
        id: sessionId,
        title: deriveSessionTitle(trimmed),
        preview: trimmed.slice(0, 64),
        modelLabel: rivalProfile ? `${profile.model} vs ${rivalProfile.model}` : primaryLabel,
        createdAtMs: now,
        updatedAtMs: now,
        messageCount: 0,
      };
      this.sessions.unshift(newSess);
      await dbUpsertSession(newSess);
    }

    const userMsg: AiConversationEntry = {
      id: `u_${now}_${Math.random().toString(36).slice(2, 6)}`,
      role: "user",
      content: trimmed,
      createdAtMs: now,
      withContext: this.includeMarketContext,
    };

    this.messages.push(userMsg);
    this.modelPopoverOpen = false;

    const inputEl = this.rootEl.querySelector<HTMLTextAreaElement>("#ai-chat-input");
    if (inputEl) inputEl.value = "";

    const historyMsgs: AiChatMessage[] = this.messages
      .filter((m) => !m.error && m.content.trim().length > 0)
      .slice(-14)
      .map((m) => ({ role: m.role, content: m.content }));

    const launchItems: { reqId: string; prof: AiModelProfile; msg: AiConversationEntry }[] = [];
    targets.forEach((t, idx) => {
      const reqId = `req_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      const msg: AiConversationEntry = {
        id: `a_${now + 1 + idx}_${Math.random().toString(36).slice(2, 6)}`,
        role: "assistant",
        content: "",
        reasoning: "",
        createdAtMs: now + 1 + idx,
        modelLabel: `${t.profile.name} · ${t.profile.model}${t.suffix}`,
        streaming: true,
      };
      this.messages.push(msg);
      this.activeStreams.set(reqId, { msgId: msg.id, sessionId });
      launchItems.push({ reqId, prof: t.profile, msg });
    });

    // Persist user message immediately into SQLite
    await dbSaveMessage(toMessageRecord(sessionId, userMsg));
    this.sessions = await dbListSessions();
    this.renderShell({ scrollChatToBottom: true });

    const snapInput = this.deps.getMarketSnapshotInput();
    const marketContext = this.includeMarketContext ? buildMarketContextSnapshot(snapInput) : "";

    // Launch streams concurrently (safe with Rust HashMap AiStreamManager)
    await Promise.all(
      launchItems.map(async ({ reqId, prof }) => {
        const systemPrompt = buildAiSystemPrompt(
          this.includeMarketContext,
          marketContext,
          snapInput.activeUnit,
          prof.customInstruction
        );
        try {
          await this.streamClient.start({
            requestId: reqId,
            config: {
              provider: prof.provider,
              baseUrl: prof.baseUrl,
              apiKey: prof.apiKey,
              model: prof.model,
              temperature: prof.temperature,
              maxTokens: prof.maxTokens,
            },
            systemPrompt,
            messages: historyMsgs,
          });
        } catch (err) {
          this.handleStreamEvent({
            requestId: reqId,
            delta: "",
            reasoningDelta: "",
            done: true,
            error: `发起对话失败：${String(err)}`,
          });
        }
      })
    );
  }

  private async stopGeneration(): Promise<void> {
    if (!this.isStreamingActive()) return;
    const entries = Array.from(this.activeStreams.entries());
    this.activeStreams.clear();
    for (const [reqId, meta] of entries) {
      await this.streamClient.stop(reqId);
      const msg = this.messages.find((m) => m.id === meta.msgId);
      if (msg) {
        msg.streaming = false;
        if (!msg.content && !msg.error) {
          msg.content = "（已手动停止生成）";
        }
        await dbSaveMessage(toMessageRecord(meta.sessionId, msg));
      }
    }
    this.sessions = await dbListSessions();
    this.renderShell();
  }

  private async commitSessionRename(sessionId: string, newTitle: string): Promise<void> {
    const clean = newTitle.trim();
    this.renamingSessionId = null;
    if (clean) {
      await dbRenameSession(sessionId, clean);
      this.sessions = await dbListSessions();
    }
    this.renderShell();
  }

  // -------------------------------------------------------------------------
  // Delegated Event Handlers (Shared Config Form + Chat Studio)
  // -------------------------------------------------------------------------
  private handleConfigInput(target: HTMLElement): boolean {
    if (
      target.id === "ai-cfg-name" ||
      target.id === "ai-cfg-url" ||
      target.id === "ai-cfg-model" ||
      target.id === "ai-cfg-key" ||
      target.id === "ai-cfg-temp" ||
      target.id === "ai-cfg-maxtok" ||
      target.id === "ai-cfg-instr"
    ) {
      this.readModalFormIntoActiveProfile();
      this.schedulePersistProfiles();
      return true;
    }
    return false;
  }

  private handleConfigChange(target: HTMLElement): boolean {
    if (target.id === "ai-profile-select") {
      this.readModalFormIntoActiveProfile();
      const sel = target as HTMLSelectElement;
      this.activeProfileId = sel.value;
      this.fetchedModels = [];
      this.configFeedback = null;
      this.persistProfilesNow();
      this.renderConfigModal();
      this.renderShell();
      return true;
    }

    if (target.id === "ai-cfg-provider") {
      this.readModalFormIntoActiveProfile();
      this.persistProfilesNow();
      this.renderConfigModal();
      return true;
    }

    return false;
  }

  private handleConfigClick(target: HTMLElement): boolean {
    if (target.closest("#btn-ai-goto-chat")) {
      this.readModalFormIntoActiveProfile();
      this.persistProfilesNow();
      this.deps.onReturnToAiChat?.();
      return true;
    }

    const presetBtn = target.closest<HTMLButtonElement>("[data-ai-preset]");
    if (presetBtn) {
      const preset = AI_PROVIDER_PRESETS.find((p) => p.id === presetBtn.dataset.aiPreset);
      if (preset) {
        const current = this.readModalFormIntoActiveProfile();
        if (inferPresetId(current) === preset.id) return true;

        const existing = this.profiles.find(
          (p) => p.id !== current.id && inferPresetId(p) === preset.id
        );
        if (existing) {
          this.activeProfileId = existing.id;
          this.fetchedModels = [];
          this.configFeedback = {
            tone: "info",
            text: `已切换至已保存的「${existing.name}」配置（原「${current.name}」已保留）。`,
          };
          this.persistProfilesNow();
          this.renderConfigModal({ revealFeedback: true });
          this.renderShell();
          return true;
        }

        if (hasUserEnteredConfig(current)) {
          const fresh: AiModelProfile = {
            ...createDefaultProfile(),
            id: `profile_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            name: preset.label,
            presetId: preset.id,
            provider: preset.provider,
            baseUrl: preset.baseUrl,
            model: preset.defaultModel,
            apiKey: "",
            customInstruction: "",
          };
          this.profiles.push(fresh);
          this.activeProfileId = fresh.id;
          this.fetchedModels = [];
          this.configFeedback = {
            tone: "info",
            text: `已自动保留「${current.name}」，并新建切换到「${preset.label}」：${preset.hint}`,
          };
          this.persistProfilesNow();
          this.renderConfigModal({ revealFeedback: true });
          this.renderShell();
          return true;
        }

        current.name = preset.label;
        current.presetId = preset.id;
        current.provider = preset.provider;
        current.baseUrl = preset.baseUrl;
        current.model = preset.defaultModel;
        this.fetchedModels = [];
        this.configFeedback = { tone: "info", text: `已切换至「${preset.label}」：${preset.hint}` };
        this.persistProfilesNow();
        this.renderConfigModal({ revealFeedback: true });
        this.renderShell();
      }
      return true;
    }

    if (target.closest("#btn-ai-new-profile")) {
      this.readModalFormIntoActiveProfile();
      const fresh: AiModelProfile = {
        ...createDefaultProfile(),
        id: `profile_${Date.now()}`,
        name: `自定义模型 #${this.profiles.length + 1}`,
        presetId: "custom",
        baseUrl: "https://",
        model: "",
        apiKey: "",
      };
      this.profiles.push(fresh);
      this.activeProfileId = fresh.id;
      this.fetchedModels = [];
      this.configFeedback = { tone: "info", text: "已创建新配置（原配置已保留），请填写接口参数。" };
      this.persistProfilesNow();
      this.renderConfigModal({ revealFeedback: true });
      this.renderShell();
      return true;
    }

    if (target.closest("#btn-ai-del-profile") && this.profiles.length > 1) {
      this.profiles = this.profiles.filter((p) => p.id !== this.activeProfileId);
      this.activeProfileId = this.profiles[0].id;
      this.fetchedModels = [];
      this.configFeedback = { tone: "info", text: "已删除当前配置。" };
      this.persistProfilesNow();
      this.renderConfigModal({ revealFeedback: true });
      this.renderShell();
      return true;
    }

    if (target.closest("#btn-ai-toggle-key")) {
      this.readModalFormIntoActiveProfile();
      this.showApiKey = !this.showApiKey;
      this.renderConfigModal();
      return true;
    }

    if (target.closest("#btn-ai-save")) {
      const saved = this.readModalFormIntoActiveProfile();
      this.persistProfilesNow();
      this.configFeedback = {
        tone: "ok",
        text: `已保存配置：「${saved.name} (${saved.model || "未填模型"})」。`,
      };
      this.renderConfigModal({ revealFeedback: true });
      this.renderShell();
      return true;
    }

    if (target.closest("#btn-ai-test")) {
      const cfg = this.readModalFormIntoActiveProfile();
      this.persistProfilesNow();
      this.isTesting = true;
      this.configFeedback = { tone: "info", text: "正在测试模型连接与密钥鉴权..." };
      this.renderConfigModal({ revealFeedback: true });
      void testAiConnection(cfg).then((res) => {
        this.isTesting = false;
        this.configFeedback = {
          tone: res.ok ? "ok" : "err",
          text: res.ok
            ? `${res.message}${res.replyPreview ? ` · 回复: ${res.replyPreview}` : ""}`
            : res.message,
        };
        this.renderConfigModal({ revealFeedback: true });
        this.renderShell();
      });
      return true;
    }

    if (target.closest("#btn-ai-fetch-models")) {
      const cfg = this.readModalFormIntoActiveProfile();
      this.persistProfilesNow();
      this.isFetchingModels = true;
      this.configFeedback = { tone: "info", text: "正在拉取该接口可用模型列表..." };
      this.renderConfigModal({ revealFeedback: true });
      void listAiModels(cfg)
        .then((models) => {
          this.isFetchingModels = false;
          this.fetchedModels = models;
          if (models.length > 0 && !cfg.model) {
            cfg.model = models[0];
            this.persistProfilesNow();
          }
          this.configFeedback = {
            tone: "ok",
            text:
              models.length > 0
                ? `成功获取 ${models.length} 个模型，点击「模型名称」输入框即可下拉选择。`
                : "接口返回模型列表为空，请手动输入 Model ID。",
          };
          this.renderConfigModal({ revealFeedback: true });
          this.renderShell();
        })
        .catch((err) => {
          this.isFetchingModels = false;
          this.configFeedback = { tone: "err", text: String(err) };
          this.renderConfigModal({ revealFeedback: true });
        });
      return true;
    }

    return false;
  }

  private bindConfigHostEvents(host: HTMLElement): void {
    host.addEventListener("input", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (target) this.handleConfigInput(target);
    });
    host.addEventListener("change", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (target) this.handleConfigChange(target);
    });
    host.addEventListener("click", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (target) this.handleConfigClick(target);
    });
  }

  private bindEvents(): void {
    // Global Esc & outside click for model popover
    window.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape") {
        if (this.configModalOpen || this.contextModalOpen) {
          this.closeAllModals();
        } else if (this.modelPopoverOpen) {
          this.modelPopoverOpen = false;
          this.renderShell();
        } else if (this.renamingSessionId) {
          this.renamingSessionId = null;
          this.renderShell();
        } else if (this.historySearchOpen) {
          this.historySearchOpen = false;
          this.historySearch = "";
          this.renderShell();
        }
      }
    });

    document.addEventListener("click", (evt) => {
      if (!this.modelPopoverOpen) return;
      const target = evt.target as HTMLElement | null;
      if (!target || !target.isConnected) return;
      if (!target.closest(".ai-model-picker-anchor")) {
        this.modelPopoverOpen = false;
        this.renderShell();
      }
    });

    this.container.addEventListener("input", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      // Auto-grow composer textarea smoothly up to 160px
      if (target.id === "ai-chat-input") {
        const ta = target as HTMLTextAreaElement;
        ta.style.height = "auto";
        ta.style.height = `${Math.min(160, Math.max(44, ta.scrollHeight))}px`;
        return;
      }

      // Live search in chat history sidebar without losing search input focus
      if (target.id === "ai-history-search") {
        this.historySearch = (target as HTMLInputElement).value;
        const listEl = this.rootEl.querySelector<HTMLElement>("#ai-history-scroll");
        if (listEl) {
          listEl.innerHTML = this.renderHistoryListHtml();
        }
        return;
      }

      // Auto-persist modal form inputs into SQLite (debounced)
      this.handleConfigInput(target);
    });

    this.container.addEventListener("change", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      if (this.handleConfigChange(target)) {
        return;
      }

      if (target.id === "ai-pk-rival-select") {
        this.pkProfileId = (target as HTMLSelectElement).value;
      }
    });

    this.container.addEventListener("click", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      // ---- Modal Controls ----
      if (
        target === this.modalEl ||
        target.closest("#btn-close-ai-modal") ||
        target.closest("#btn-close-ai-modal-foot")
      ) {
        this.closeAllModals();
        return;
      }

      if (target.closest("#btn-copy-ctx-snap")) {
        const snap = buildMarketContextSnapshot(this.deps.getMarketSnapshotInput());
        const btn = target.closest<HTMLButtonElement>("#btn-copy-ctx-snap");
        if (navigator.clipboard && btn) {
          void navigator.clipboard.writeText(snap).then(() => {
            btn.textContent = "已复制 ✓";
            window.setTimeout(() => {
              btn.textContent = "复制数据";
            }, 1400);
          });
        }
        return;
      }

      // ---- History Sidebar Controls ----
      if (target.closest("#ai-drawer-backdrop")) {
        this.historyCollapsed = true;
        this.renderShell();
        return;
      }

      if (target.closest("#btn-ai-collapse-sidebar") || target.closest("#btn-ai-expand-sidebar")) {
        this.historyCollapsed = !this.historyCollapsed;
        this.renderShell();
        return;
      }

      if (target.closest("#btn-ai-toggle-search")) {
        if (this.historySearchOpen || this.historySearch.length > 0) {
          this.historySearchOpen = false;
          this.historySearch = "";
          this.renderShell();
        } else {
          this.historySearchOpen = true;
          this.renderShell({ focusHistorySearch: true });
        }
        return;
      }

      if (target.closest("#btn-ai-new-chat") || target.closest("#btn-ai-header-new")) {
        this.startNewDraftSession(true);
        return;
      }

      // Confirm rename button
      const confirmRenameBtn = target.closest<HTMLButtonElement>("[data-confirm-rename]");
      if (confirmRenameBtn) {
        evt.stopPropagation();
        const sid = confirmRenameBtn.dataset.confirmRename;
        const input = this.rootEl.querySelector<HTMLInputElement>("#ai-rename-input");
        if (sid && input) {
          void this.commitSessionRename(sid, input.value);
        }
        return;
      }

      // Start rename button
      const renameBtn = target.closest<HTMLButtonElement>("[data-start-rename]");
      if (renameBtn) {
        evt.stopPropagation();
        const sid = renameBtn.dataset.startRename;
        if (sid) {
          this.renamingSessionId = sid;
          this.renderShell();
        }
        return;
      }

      // Delete session button
      const delSessBtn = target.closest<HTMLButtonElement>("[data-delete-session]");
      if (delSessBtn) {
        evt.stopPropagation();
        if (this.isStreamingActive()) return;
        const sid = delSessBtn.dataset.deleteSession;
        if (sid) {
          void dbDeleteSession(sid)
            .then(() => dbListSessions())
            .then(async (list) => {
              this.sessions = list;
              if (this.activeSessionId === sid) {
                if (list.length > 0) {
                  this.activeSessionId = list[0].id;
                  const recs = await dbGetSessionMessages(list[0].id);
                  this.messages = recs.map(fromMessageRecord);
                } else {
                  this.activeSessionId = null;
                  this.messages = [];
                }
              }
              this.renderShell();
            });
        }
        return;
      }

      // Click on session item to load history
      const sessRow = target.closest<HTMLElement>("[data-select-session]");
      if (sessRow && !target.closest(".ai-rename-row")) {
        const sid = sessRow.dataset.selectSession;
        if (sid) {
          void this.selectSession(sid);
        }
        return;
      }

      // Clear all sessions (two-step confirm)
      if (target.closest("#btn-ai-clear-all")) {
        if (this.isStreamingActive()) return;
        const now = Date.now();
        if (now < this.clearAllConfirmUntil) {
          this.clearAllConfirmUntil = 0;
          void dbClearAllSessions().then(() => {
            this.sessions = [];
            this.activeSessionId = null;
            this.messages = [];
            this.renderShell();
          });
        } else {
          this.clearAllConfirmUntil = now + 4000;
          this.renderShell();
          window.setTimeout(() => {
            if (Date.now() >= this.clearAllConfirmUntil && this.clearAllConfirmUntil > 0) {
              this.clearAllConfirmUntil = 0;
              this.renderShell();
            }
          }, 4100);
        }
        return;
      }

      // ---- Antigravity-Style Composer Model Switcher ----
      if (target.closest("#btn-model-popover")) {
        evt.stopPropagation();
        this.modelPopoverOpen = !this.modelPopoverOpen;
        this.renderShell();
        return;
      }

      const pickProfBtn = target.closest<HTMLButtonElement>("[data-pick-profile]");
      if (pickProfBtn) {
        const pid = pickProfBtn.dataset.pickProfile;
        if (pid) {
          this.activeProfileId = pid;
          this.modelPopoverOpen = false;
          this.fetchedModels = [];
          this.persistProfilesNow();
          this.renderSettingsConfigPanel();
          this.renderShell();
        }
        return;
      }

      const editProfBtn = target.closest<HTMLButtonElement>("[data-edit-profile]");
      if (editProfBtn) {
        const pid = editProfBtn.dataset.editProfile;
        if (pid) {
          this.activeProfileId = pid;
          this.fetchedModels = [];
          this.configFeedback = null;
          this.persistProfilesNow();
          this.openConfigModal();
        }
        return;
      }

      if (
        target.closest("#btn-popover-manage") ||
        target.closest("#btn-open-config-warn")
      ) {
        this.configFeedback = null;
        this.openConfigModal();
        return;
      }

      if (target.closest("#btn-popover-add")) {
        const fresh: AiModelProfile = {
          ...createDefaultProfile(),
          id: `profile_${Date.now()}`,
          name: `自定义模型 #${this.profiles.length + 1}`,
          presetId: "custom",
          baseUrl: "https://",
          model: "",
          apiKey: "",
        };
        this.profiles.push(fresh);
        this.activeProfileId = fresh.id;
        this.fetchedModels = [];
        this.configFeedback = { tone: "info", text: "已创建新配置（原配置已保留），请选择服务商或填写参数。" };
        this.persistProfilesNow();
        this.openConfigModal();
        return;
      }

      if (target.closest("#btn-welcome-open-cfg")) {
        this.openConfigModal();
        return;
      }

      // Context pill toggle & preview inside composer
      if (target.closest("#btn-toggle-ctx-pill")) {
        this.includeMarketContext = !this.includeMarketContext;
        void dbSetAiSetting("include_market_context", String(this.includeMarketContext));
        this.renderShell();
        return;
      }

      if (target.closest("#btn-ai-preview-ctx")) {
        this.openContextPreviewModal();
        return;
      }

      // Dual-model PK toggle
      if (target.closest("#btn-toggle-pk")) {
        const active = this.getActiveProfile();
        const rivals = this.profiles.filter((p) => p.id !== active.id && this.isProfileReady(p));
        if (rivals.length === 0) {
          this.configFeedback = {
            tone: "info",
            text: "开启「双模型 PK 对比」需要至少 2 套已填写 Key 的模型配置。点击「+ 新建」添加第二个模型即可！",
          };
          this.openConfigModal({ revealFeedback: true });
          return;
        }
        this.pkCompareEnabled = !this.pkCompareEnabled;
        if (!rivals.some((r) => r.id === this.pkProfileId)) {
          this.pkProfileId = rivals[0].id;
        }
        this.renderShell();
        return;
      }

      // Export entire session to Markdown
      if (target.closest("#btn-ai-export-session") && this.messages.length > 0) {
        const activeSess = this.sessions.find((s) => s.id === this.activeSessionId);
        const title = activeSess?.title || "Gold Pulse AI 研判对话";
        const md = [
          `# ${title}`,
          "",
          ...this.messages.map((m) =>
            m.role === "user"
              ? `## 提问 (${formatClock(m.createdAtMs)})\n\n${m.content}\n`
              : `## AI 回复 · ${m.modelLabel || "黄金助手"} (${formatClock(m.createdAtMs)})\n\n${stripAiActionsBlock(
                  m.content
                )}\n`
          ),
        ].join("\n");
        void exportTextFile(
          `gold-pulse-chat-${new Date().toISOString().slice(0, 10)}.md`,
          md,
          "text/markdown;charset=utf-8"
        );
        return;
      }

      // ---- Model Config Modal Controls (fallback when not mounted in Settings Center) ----
      if (this.handleConfigClick(target)) {
        return;
      }

      // ---- Chat Actions ----
      const quickBtn = target.closest<HTMLButtonElement>("[data-quick-prompt]");
      if (quickBtn) {
        const found = QUICK_DECISION_PROMPTS.find((p) => p.id === quickBtn.dataset.quickPrompt);
        if (found) {
          void this.sendUserMessage(found.prompt);
        }
        return;
      }

      if (target.closest("#btn-ai-send")) {
        const input = this.rootEl.querySelector<HTMLTextAreaElement>("#ai-chat-input");
        if (input && input.value.trim()) {
          void this.sendUserMessage(input.value);
        }
        return;
      }

      if (target.closest("#btn-ai-stop")) {
        void this.stopGeneration();
        return;
      }

      // Executable AI action buttons (Set alert / Map AI levels to chart / Export single message)
      const aiAlertBtn = target.closest<HTMLButtonElement>("[data-ai-alert-usd]");
      if (aiAlertBtn && this.deps.onSetAlertFromPrice) {
        const usd = Number(aiAlertBtn.dataset.aiAlertUsd);
        const dir = aiAlertBtn.dataset.aiAlertDir === "below" ? "below" : "above";
        const note = aiAlertBtn.dataset.aiAlertNote || "AI 建议";
        if (Number.isFinite(usd) && usd > 0) {
          this.deps.onSetAlertFromPrice(usd, dir, note);
        }
        return;
      }

      const aiMapBtn = target.closest<HTMLButtonElement>("[data-ai-map-msg]");
      if (aiMapBtn && this.deps.onApplyAiLevelsToChart) {
        const msg = this.messages.find((m) => m.id === aiMapBtn.dataset.aiMapMsg);
        if (msg) {
          const snap = this.deps.getMarketSnapshotInput();
          const spotUsd = snap.livePriceUsd ?? snap.report?.currentPriceUsd ?? null;
          const prem = snap.portfolio?.domesticPremiumCnyG ?? 0;
          const act = extractAiPriceActions(msg.content, snap.fxInfo.rate || 7.2, prem, spotUsd);
          if (act) {
            this.deps.onApplyAiLevelsToChart({
              tier: "balanced",
              tierLabel: act.label || "AI 建议",
              costPriceUsd:
                snap.tradePlan?.diagnosis.hasPosition ? snap.tradePlan.diagnosis.avgCostUsdOz : null,
              buyPriceUsd: act.buyUsd ?? null,
              takeProfitUsd: act.takeProfitUsd ?? null,
              stopLossUsd: act.stopLossUsd ?? null,
            });
          }
        }
        return;
      }

      const exportMsgBtn = target.closest<HTMLButtonElement>("[data-export-msg]");
      if (exportMsgBtn) {
        const msg = this.messages.find((m) => m.id === exportMsgBtn.dataset.exportMsg);
        if (msg) {
          const md = `# Gold Pulse AI 黄金决策回复\n\n- 模型：${msg.modelLabel || "AI 助手"}\n- 时间：${new Date(
            msg.createdAtMs
          ).toLocaleString("zh-CN")}\n\n${stripAiActionsBlock(msg.content)}\n`;
          void exportTextFile(
            `gold-pulse-ai-${new Date().toISOString().slice(0, 10)}.md`,
            md,
            "text/markdown;charset=utf-8"
          );
        }
        return;
      }

      const copyMsgBtn = target.closest<HTMLButtonElement>("[data-copy-msg]");
      if (copyMsgBtn) {
        const msg = this.messages.find((m) => m.id === copyMsgBtn.dataset.copyMsg);
        if (msg && navigator.clipboard) {
          void navigator.clipboard.writeText(stripAiActionsBlock(msg.content)).then(() => {
            copyMsgBtn.textContent = "已复制 ✓";
            window.setTimeout(() => {
              copyMsgBtn.textContent = "复制内容";
            }, 1400);
          });
        }
        return;
      }

      if (target.closest("#btn-ai-regen") && !this.isStreamingActive()) {
        while (this.messages.length > 0 && this.messages[this.messages.length - 1].role === "assistant") {
          const last = this.messages.pop()!;
          void dbDeleteMessage(last.id);
        }
        const prevUser = this.messages[this.messages.length - 1];
        if (prevUser?.role === "user") {
          const text = prevUser.content;
          this.messages.pop();
          void dbDeleteMessage(prevUser.id).then(() => this.sendUserMessage(text));
        }
      }
    });

    this.container.addEventListener("keydown", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      if (target.id === "ai-rename-input") {
        if (evt.key === "Enter" && !evt.isComposing) {
          evt.preventDefault();
          const inp = target as HTMLInputElement;
          const sid = inp.dataset.renameId;
          if (sid) void this.commitSessionRename(sid, inp.value);
        } else if (evt.key === "Escape") {
          this.renamingSessionId = null;
          this.renderShell();
        }
        return;
      }

      if (
        target.id === "ai-chat-input" &&
        evt.key === "Enter" &&
        !evt.shiftKey &&
        !evt.isComposing
      ) {
        evt.preventDefault();
        const ta = target as HTMLTextAreaElement;
        if (ta.value.trim() && !this.isStreamingActive()) {
          void this.sendUserMessage(ta.value);
        }
      }
    });
  }
}
