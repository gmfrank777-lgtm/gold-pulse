import {
  buildAiSystemPrompt,
  buildMarketContextSnapshot,
  buildPositionAdvicePrompt,
  type LiveMarketSnapshotInput,
} from "./aiContext";
import {
  AiChatStreamClient,
  dbDeleteAdvisorReport,
  dbListAdvisorReports,
  dbSaveAdvisorReport,
  exportTextFile,
} from "./bridge";
import { renderMarkdownSafe } from "./markdown";
import {
  CHANNEL_META,
  HORIZON_META,
  resolveChannelFeeCnyG,
  usdToCnyPerGram,
} from "./tradeAdvisorEngine";
import type {
  AdvisorReportRecord,
  AiModelProfile,
  AiStreamEvent,
  GoldChannelType,
  HoldingHorizonType,
  PortfolioTradeLot,
  PriceUnit,
  RiskTierKey,
  RiskTierStrategy,
  StrategyChartOverlaySpec,
  TradeActionCode,
  TradeAdvicePlan,
  UserPortfolio,
} from "./types";

export interface TradeAdvisorViewHandlers {
  getPortfolio: () => UserPortfolio;
  onPortfolioChange: (next: UserPortfolio) => void;
  getMarketSnapshotInput: () => LiveMarketSnapshotInput;
  getActiveUnit: () => PriceUnit;
  getActiveAiModel: () => { profile: AiModelProfile; ready: boolean };
  onOpenAiConfig: () => void;
  onContinueInAiChat: (prompt: string) => void;
  onApplyStrategyToChart: (spec: StrategyChartOverlaySpec) => void;
  onSetAlertFromPrice: (usdPrice: number, dir: "above" | "below") => void;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatCny(val: number, showSign = false): string {
  const sign = showSign ? (val > 0 ? "+" : val < 0 ? "-" : "") : val < 0 ? "-" : "";
  return `${sign}¥${Math.abs(val).toLocaleString("zh-CN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  })}`;
}

function formatDualPrice(cnyG: number, usdOz: number, activeUnit: PriceUnit): { main: string; sub: string } {
  if (activeUnit === "usd_oz") {
    return {
      main: `$${usdOz.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
      sub: `≈ ¥${cnyG.toFixed(2)}/克`,
    };
  }
  return {
    main: `¥${cnyG.toFixed(2)}/克`,
    sub: `≈ $${usdOz.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}/oz`,
  };
}

function actionToneClass(code: TradeActionCode): string {
  if (code === "buy_now" || code === "buy_dip" || code === "add_position") return "tone-buy";
  if (code === "take_profit") return "tone-gold";
  if (code === "trim_risk") return "tone-sell";
  return "tone-hold";
}

function tierAccentClass(tier: RiskTierKey): string {
  if (tier === "conservative") return "tier-conservative";
  if (tier === "balanced") return "tier-balanced";
  return "tier-aggressive";
}

function stateBadgeClass(stateCode: string): string {
  if (stateCode === "deep_profit" || stateCode === "profit") return "state-up";
  if (stateCode === "drawdown" || stateCode === "trapped") return "state-down";
  if (stateCode === "empty") return "state-empty";
  return "state-flat";
}

function formatDateShort(ms: number): string {
  const d = new Date(ms);
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${mo}-${da} ${hh}:${mm}`;
}

export class TradeAdvisorView {
  private container: HTMLElement;
  private handlers: TradeAdvisorViewHandlers;
  private streamClient: AiChatStreamClient;

  private lastPlan: TradeAdvicePlan | null = null;
  private activeMappedTier: RiskTierKey | null = null;
  private lotDrawerOpen = false;
  private saveToastText = "";
  private saveToastTimer: number | null = null;
  private confirmClearPosUntil = 0;
  private confirmClearLotsUntil = 0;
  private confirmDelReportUntil = 0;

  // Embedded LLM Deep Analysis state (archived in SQLite)
  private aiReqId: string | null = null;
  private aiContent = "";
  private aiReasoning = "";
  private aiError: string | null = null;
  private aiModelLabel = "";
  private aiGeneratedAtMs: number | null = null;
  private aiStreamRaf: number | null = null;
  private archivedReports: AdvisorReportRecord[] = [];
  private activeReportId: string | null = null;

  // Split DOM roots so portfolio form inputs never lose focus during live tick updates
  private shellEl: HTMLDivElement;
  private formHostEl: HTMLDivElement;
  private diagBarEl: HTMLDivElement;
  private verdictHostEl: HTMLDivElement;
  private strategiesHostEl: HTMLDivElement;
  private llmHostEl: HTMLDivElement;

  constructor(container: HTMLElement, handlers: TradeAdvisorViewHandlers) {
    this.container = container;
    this.handlers = handlers;
    this.streamClient = new AiChatStreamClient((evt) => this.handleAiStreamEvent(evt));

    this.shellEl = document.createElement("div");
    this.shellEl.className = "advisor-shell";
    this.shellEl.innerHTML = `
      <div class="advisor-top-grid">
        <section class="panel advisor-portfolio-card">
          <div id="adv-form-host"></div>
          <div id="adv-diag-bar"></div>
        </section>
        <section class="panel advisor-verdict-card" id="adv-verdict-host"></section>
      </div>

      <section class="advisor-strategies-section">
        <div class="advisor-section-head">
          <div>
            <h2>三档风险等级交易策略与收益预测</h2>
            <p class="advisor-section-sub">基于实时金价、日线波动率 ATR、五维综合评分、渠道费率与你的实际持仓均价动态推演</p>
          </div>
          <div class="advisor-legend mono">
            <span><i class="dot-up"></i>乐观目标 T2</span>
            <span><i class="dot-gold"></i>基准预期 T1</span>
            <span><i class="dot-down"></i>防守止损 SL</span>
          </div>
        </div>
        <div class="advisor-strategies-grid" id="adv-strategies-host"></div>
      </section>

      <section class="panel advisor-llm-card" id="adv-llm-host"></section>
    `;

    this.container.replaceChildren(this.shellEl);
    this.formHostEl = this.shellEl.querySelector<HTMLDivElement>("#adv-form-host")!;
    this.diagBarEl = this.shellEl.querySelector<HTMLDivElement>("#adv-diag-bar")!;
    this.verdictHostEl = this.shellEl.querySelector<HTMLDivElement>("#adv-verdict-host")!;
    this.strategiesHostEl = this.shellEl.querySelector<HTMLDivElement>("#adv-strategies-host")!;
    this.llmHostEl = this.shellEl.querySelector<HTMLDivElement>("#adv-llm-host")!;

    this.bindEvents();
    this.renderPortfolioForm();
    this.renderLlmSection();
    void this.reloadReportsFromSqlite();
  }

  public async reloadReportsFromSqlite(): Promise<void> {
    try {
      const list = await dbListAdvisorReports();
      this.archivedReports = list;
      if (this.aiReqId === null && !this.aiContent && list.length > 0) {
        this.loadArchivedReport(list[0]);
      } else {
        this.renderLlmSection();
      }
    } catch {
      // ignore storage load error
    }
  }

  private loadArchivedReport(rec: AdvisorReportRecord): void {
    this.activeReportId = rec.id;
    this.aiContent = rec.content;
    this.aiReasoning = rec.reasoning;
    this.aiModelLabel = rec.modelLabel;
    this.aiGeneratedAtMs = rec.createdAtMs;
    this.aiError = null;
    this.renderLlmSection();
  }

  public setActiveMappedTier(tier: RiskTierKey | null): void {
    this.activeMappedTier = tier;
    if (this.lastPlan) {
      this.renderStrategies(this.lastPlan);
    }
  }

  public syncPortfolioFormFromState(): void {
    this.renderPortfolioForm();
  }

  public render(plan: TradeAdvicePlan | null, options: { isBackgroundTick?: boolean } = {}): void {
    this.lastPlan = plan;
    if (!options.isBackgroundTick) {
      // Only re-render form when user isn't actively typing inside it
      const activeEl = document.activeElement;
      const isEditingForm = Boolean(activeEl && this.formHostEl.contains(activeEl));
      if (!isEditingForm) {
        this.renderPortfolioForm();
      }
      this.renderLlmSection();
    }

    if (!plan) {
      this.diagBarEl.innerHTML = `<div class="advisor-empty-hint">正在等待实时金价与汇率数据加载...</div>`;
      this.verdictHostEl.innerHTML = `<div class="advisor-empty-hint">正在连接实时行情流并计算五维策略基准...</div>`;
      this.strategiesHostEl.innerHTML = `<div class="panel advisor-empty-hint">实时行情就绪后将自动生成保守 / 稳健 / 激进三档策略卡片。</div>`;
      return;
    }

    this.renderDiagnosisBar(plan);
    this.renderVerdictCard(plan);
    this.renderStrategies(plan);
  }

  private flashSavedToast(msg = "已自动保存"): void {
    this.saveToastText = msg;
    const badge = this.formHostEl.querySelector<HTMLElement>("#adv-save-toast");
    if (badge) {
      badge.textContent = msg;
      badge.classList.add("visible");
    }
    if (this.saveToastTimer !== null) window.clearTimeout(this.saveToastTimer);
    this.saveToastTimer = window.setTimeout(() => {
      this.saveToastText = "";
      const b = this.formHostEl.querySelector<HTMLElement>("#adv-save-toast");
      if (b) b.classList.remove("visible");
    }, 2200);
  }

  private renderPortfolioForm(): void {
    const p = this.handlers.getPortfolio();
    const channelMeta = CHANNEL_META[p.channel] ?? CHANNEL_META.bank_acc;
    const snap = this.handlers.getMarketSnapshotInput();
    const fxRate = snap.fxInfo.rate || 7.15;
    const refPxUsd = snap.livePriceUsd ?? snap.report?.currentPriceUsd ?? 3500;
    const refCnyG = usdToCnyPerGram(refPxUsd, fxRate, p.domesticPremiumCnyG ?? 0);
    const effectiveFeeCnyG = resolveChannelFeeCnyG(p, refCnyG);
    const avgUsdHint =
      p.avgCostCnyG > 0
        ? `≈ $${((p.avgCostCnyG * 31.1034768) / fxRate).toFixed(0)}/oz`
        : "按买入成交的人民币元/克填写";

    const now = Date.now();
    const isConfirmingClearPos = now < this.confirmClearPosUntil;
    const isConfirmingClearLots = now < this.confirmClearLotsUntil;

    this.formHostEl.innerHTML = `
      <div class="advisor-card-head">
        <div class="advisor-title-group">
          <h2>我的黄金持仓</h2>
          <span id="adv-save-toast" class="adv-save-toast ${this.saveToastText ? "visible" : ""}" role="status" aria-live="polite">${escapeHtml(
      this.saveToastText || "自动保存"
    )}</span>
        </div>
        <div class="advisor-head-actions">
          <button type="button" class="mini-tab" id="btn-adv-toggle-lot" aria-expanded="${
            this.lotDrawerOpen ? "true" : "false"
          }">
            ${this.lotDrawerOpen ? "收起记账" : "+ 记一笔买卖算均价"}
          </button>
          ${
            p.grams > 0
              ? `<button type="button" class="mini-tab danger ${
                  isConfirmingClearPos ? "is-confirming" : ""
                }" id="btn-adv-clear-pos" title="清空持仓模拟空仓">${
                  isConfirmingClearPos ? "确认清空持仓？" : "清空持仓"
                }</button>`
              : ""
          }
        </div>
      </div>

      <div class="adv-form-grid">
        <label class="adv-field">
          <span class="adv-label">当前持仓克数 (g)</span>
          <div class="adv-input-wrap">
            <input id="adv-grams" class="mono" type="number" min="0" step="0.01" value="${
              p.grams > 0 ? p.grams : ""
            }" placeholder="0（空仓寻机）" />
            <span class="adv-suffix">克</span>
          </div>
        </label>

        <label class="adv-field">
          <span class="adv-label">
            持仓均价 (¥/克)
            <button type="button" class="adv-inline-link" id="btn-adv-fill-spot" title="一键填入当前实时克价">填入现价</button>
          </span>
          <div class="adv-input-wrap">
            <input id="adv-avg-cost" class="mono" type="number" min="0" step="0.01" value="${
              p.avgCostCnyG > 0 ? p.avgCostCnyG : ""
            }" placeholder="如 785.50" />
            <span class="adv-suffix">¥/g</span>
          </div>
          <span class="adv-sub-hint mono" id="adv-avg-usd-hint">${avgUsdHint}</span>
        </label>

        <label class="adv-field">
          <span class="adv-label">可用加仓预算 (¥)</span>
          <div class="adv-input-wrap">
            <input id="adv-cash" class="mono" type="number" min="0" step="500" value="${
              p.availableCashCny > 0 ? p.availableCashCny : ""
            }" placeholder="如 50000" />
            <span class="adv-suffix">元</span>
          </div>
        </label>

        <label class="adv-field">
          <span class="adv-label">投资渠道</span>
          <select id="adv-channel">
            ${(Object.keys(CHANNEL_META) as GoldChannelType[])
              .map(
                (k) =>
                  `<option value="${k}" ${p.channel === k ? "selected" : ""}>${
                    CHANNEL_META[k].label
                  } (默认≈¥${CHANNEL_META[k].defaultFeeCnyG}/g)</option>`
              )
              .join("")}
          </select>
        </label>

        <div class="adv-field">
          <label class="adv-label" for="adv-custom-fee">
            <span>单克点差 / 回购损耗 (¥/克)</span>
            ${
              p.customFeeCnyG !== null && p.customFeeCnyG !== undefined
                ? `<button type="button" class="adv-inline-link" id="btn-adv-reset-fee" title="恢复当前渠道默认损耗">恢复默认</button>`
                : ""
            }
          </label>
          <div class="adv-input-wrap">
            <input id="adv-custom-fee" class="mono" type="number" min="0" max="200" step="0.1" value="${
              p.customFeeCnyG !== null && p.customFeeCnyG !== undefined ? p.customFeeCnyG : ""
            }" placeholder="默认 ¥${effectiveFeeCnyG.toFixed(2)}/g" />
            <span class="adv-suffix">¥/g</span>
          </div>
          <div class="adv-fee-presets">
            ${channelMeta.presetsCnyG
              .map(
                (pr) =>
                  `<button type="button" class="adv-fee-chip mono ${
                    Math.abs(effectiveFeeCnyG - pr.value) < 0.03 ? "active" : ""
                  }" data-fee-preset="${pr.value}">${escapeHtml(pr.label)}</button>`
              )
              .join("")}
          </div>
        </div>

        <label class="adv-field">
          <span class="adv-label">目标持有周期</span>
          <select id="adv-horizon">
            ${(Object.keys(HORIZON_META) as HoldingHorizonType[])
              .map(
                (k) =>
                  `<option value="${k}" ${p.holdingHorizon === k ? "selected" : ""}>${
                    HORIZON_META[k].label
                  }</option>`
              )
              .join("")}
          </select>
        </label>

        <label class="adv-field" style="grid-column: 1 / -1">
          <span class="adv-label">个人目标 / 纪律备注（可选）</span>
          <input id="adv-note" type="text" value="${escapeHtml(
            p.note
          )}" placeholder="例如：每月发薪定投 3 克、盈利 8% 先落袋一半、不追高" />
        </label>
      </div>

      <div class="adv-channel-tip">${escapeHtml(channelMeta.tip)}${
        p.grams <= 0 ? " · 当前为空仓模式，填写可用预算即可测算分批建仓方案。" : ""
      }</div>

      ${
        this.lotDrawerOpen
          ? `
        <div class="adv-lot-drawer">
          <div class="adv-lot-form">
            <select id="adv-lot-side" aria-label="买卖方向">
              <option value="buy">买入 / 加仓</option>
              <option value="sell">卖出 / 减仓</option>
            </select>
            <input id="adv-lot-grams" class="mono" type="number" min="0.01" step="0.01" placeholder="成交克数 (g)" />
            <input id="adv-lot-price" class="mono" type="number" min="1" step="0.01" placeholder="成交单价 (¥/克)" />
            <button type="button" class="gold-btn" id="btn-adv-add-lot">计入并重算均价</button>
          </div>
          ${
            p.lots.length > 0
              ? `
            <div class="adv-lot-list">
              <div class="adv-lot-list-head">
                <span>最近记录（${p.lots.length} 笔）</span>
                <button type="button" class="adv-inline-link" id="btn-adv-clear-lots">${
                  isConfirmingClearLots ? "确认清空全部记录？" : "清空记录"
                }</button>
              </div>
              <ul>
                ${p.lots
                  .slice(0, 6)
                  .map(
                    (lot) => `
                  <li class="mono">
                    <span class="${lot.side === "buy" ? "text-up" : "text-down"}">${
                      lot.side === "buy" ? "买入" : "卖出"
                    }</span>
                    <span>${lot.grams.toFixed(2)} g @ ¥${lot.priceCnyG.toFixed(2)}/g</span>
                    <span class="adv-lot-time">${formatDateShort(lot.createdAtMs)}</span>
                  </li>
                `
                  )
                  .join("")}
              </ul>
            </div>
          `
              : `<p class="adv-lot-empty">记录每一笔分批买卖，系统将自动按加权平均更新你的总克数与持仓均价。</p>`
          }
        </div>
      `
          : ""
      }
    `;
  }

  private renderDiagnosisBar(plan: TradeAdvicePlan): void {
    const d = plan.diagnosis;
    const pnlClass = d.unrealizedPnlCny >= 0 ? "text-up" : "text-down";
    const pnlSign = d.unrealizedPnlCny >= 0 ? "+" : "";

    this.diagBarEl.innerHTML = `
      <div class="adv-diag-strip">
        <div class="adv-diag-cell">
          <span class="adv-diag-label">持仓状态</span>
          <strong class="adv-state-pill ${stateBadgeClass(d.stateCode)}">${escapeHtml(d.stateLabel)}</strong>
          <span class="adv-diag-sub mono">仓位占比 ${d.allocationPct.toFixed(1)}%</span>
        </div>
        <div class="adv-diag-cell">
          <span class="adv-diag-label">实时市值 / 成本</span>
          <strong class="mono">${d.hasPosition ? formatCny(d.marketValueCny) : "¥0"}</strong>
          <span class="adv-diag-sub mono">${
            d.hasPosition ? `成本 ${formatCny(d.costTotalCny)}` : `预算 ${formatCny(d.availableCashCny)}`
          }</span>
        </div>
        <div class="adv-diag-cell">
          <span class="adv-diag-label">浮动盈亏（扣费净值）</span>
          <strong class="mono ${d.hasPosition ? pnlClass : ""}">${
      d.hasPosition
        ? `${formatCny(d.unrealizedPnlCny, true)} (${pnlSign}${d.unrealizedPnlPct.toFixed(2)}%)`
        : "--"
    }</strong>
          <span class="adv-diag-sub mono">${
            d.hasPosition ? `扣费参考 ${formatCny(d.netPnlAfterFeeCny, true)}` : "空仓无浮亏风险"
          }</span>
        </div>
        <div class="adv-diag-cell">
          <span class="adv-diag-label">含费保本线 (损耗≈¥${(d.estimatedFeeCnyG ?? 0).toFixed(2)}/g)</span>
          <strong class="mono">${d.hasPosition ? `¥${d.breakevenPriceCnyG.toFixed(2)}/g` : `现价 ¥${d.currentPriceCnyG.toFixed(2)}/g`}</strong>
          <span class="adv-diag-sub mono">${
            d.hasPosition
              ? d.breakevenGapCnyG > 0.05
                ? `距保本差 +¥${d.breakevenGapCnyG.toFixed(2)}/g (+${d.breakevenNeededPct.toFixed(1)}%)`
                : `已高于保本 ¥${Math.abs(d.breakevenGapCnyG).toFixed(2)}/g`
              : `日波动 ATR ≈ ¥${plan.atrCnyG.toFixed(2)}/g`
          }</span>
        </div>
      </div>
    `;
  }

  private renderVerdictCard(plan: TradeAdvicePlan): void {
    const toneCls = actionToneClass(plan.primaryActionCode);
    const { ready, profile } = this.handlers.getActiveAiModel();
    const isAiRunning = this.aiReqId !== null;

    this.verdictHostEl.innerHTML = `
      <div class="adv-verdict-top">
        <div class="adv-verdict-badges">
          <span class="adv-action-hero ${toneCls}">${escapeHtml(plan.primaryActionLabel)}</span>
          <span class="adv-meta-chip mono">置信度 ${plan.confidence}%</span>
          <span class="adv-meta-chip mono">五维 ${plan.marketScore}/100 · ${escapeHtml(plan.marketStanceLabel)}</span>
          <span class="adv-meta-chip mono">日均波动 ±¥${plan.atrCnyG.toFixed(2)}/g (${plan.atrPct.toFixed(2)}%)</span>
        </div>
        <div class="adv-verdict-ctas">
          <button type="button" class="gold-btn adv-ai-run-btn" id="btn-adv-run-llm" ${
            isAiRunning ? "disabled" : ""
          }>
            ${isAiRunning ? "✦ 正在生成报告..." : ready ? `✦ 生成 AI 策略报告` : `✦ 配置 AI 生成报告`}
          </button>
          <button type="button" class="ghost-btn" id="btn-adv-ask-chat" title="携带当前持仓与策略进入 AI 对话">
            继续向 AI 追问 →
          </button>
        </div>
      </div>

      <h3 class="adv-verdict-headline">${escapeHtml(plan.primaryHeadline)}</h3>

      <div class="adv-timing-box">
        <span class="adv-timing-tag">何时何价动手</span>
        <p>${escapeHtml(plan.primaryTimingHint)}</p>
      </div>

      <div class="adv-verdict-columns">
        <div class="adv-list-block">
          <h4>核心诊断依据</h4>
          <ul>
            ${plan.keyReasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
          </ul>
        </div>
        <div class="adv-list-block">
          <h4>盯盘红绿灯触发条件</h4>
          <ul class="adv-signals-list">
            ${plan.watchSignals.map((s) => `<li>${escapeHtml(s)}</li>`).join("")}
          </ul>
        </div>
      </div>

      <div class="adv-verdict-foot">
        <span>持仓诊断：${escapeHtml(plan.diagnosis.stateSummary)}</span>
        <span class="mono">${ready ? `当前 AI 模型：${escapeHtml(profile.model)}` : "实时量化策略已就绪"}</span>
      </div>
    `;
  }

  private renderScenarioBars(s: RiskTierStrategy, activeUnit: PriceUnit): string {
    const items = [
      { key: "opt", sc: s.scenarios.optimistic, cls: "bar-up" },
      { key: "base", sc: s.scenarios.base, cls: "bar-gold" },
      { key: "pess", sc: s.scenarios.pessimistic, cls: "bar-down" },
    ];
    const maxAbs = Math.max(
      100,
      ...items.map((it) => Math.abs(it.sc.projectedPnlCny))
    );

    return items
      .map(({ sc, cls }) => {
        const widthPct = Math.max(8, Math.min(100, (Math.abs(sc.projectedPnlCny) / maxAbs) * 100));
        const px = formatDualPrice(sc.targetPriceCnyG, sc.targetPriceUsd, activeUnit);
        const valCls = sc.projectedPnlCny >= 0 ? "text-up" : "text-down";
        const pctSign = sc.projectedReturnPct >= 0 ? "+" : "";
        return `
          <div class="adv-scenario-row">
            <div class="adv-scenario-meta">
              <span class="adv-scenario-lbl">${escapeHtml(sc.label)}</span>
              <span class="adv-scenario-px mono" title="${escapeHtml(px.sub)}">${escapeHtml(px.main)}</span>
              <strong class="adv-scenario-pnl mono ${valCls}">
                ${formatCny(sc.projectedPnlCny, true)} (${pctSign}${sc.projectedReturnPct.toFixed(1)}%)
              </strong>
            </div>
            <div class="adv-scenario-track">
              <div class="adv-scenario-fill ${cls}" style="width:${widthPct.toFixed(1)}%"></div>
            </div>
          </div>
        `;
      })
      .join("");
  }

  private renderSingleStrategyCard(s: RiskTierStrategy, activeUnit: PriceUnit): string {
    const isMapped = this.activeMappedTier === s.tier;
    const buyText = s.buyZoneCnyG && s.buyZoneUsd
      ? activeUnit === "usd_oz"
        ? {
            main: `$${s.buyZoneUsd[0].toFixed(0)} ~ $${s.buyZoneUsd[1].toFixed(0)}`,
            sub: `≈ ¥${s.buyZoneCnyG[0].toFixed(2)}~¥${s.buyZoneCnyG[1].toFixed(2)}/g`,
          }
        : {
            main: `¥${s.buyZoneCnyG[0].toFixed(2)} ~ ¥${s.buyZoneCnyG[1].toFixed(2)}`,
            sub: `≈ $${s.buyZoneUsd[0].toFixed(0)}~$${s.buyZoneUsd[1].toFixed(0)}/oz`,
          }
      : { main: "暂不加仓", sub: "严控逆势补仓" };

    const tp1 = formatDualPrice(s.sellTarget1CnyG, s.sellTarget1Usd, activeUnit);
    const tp2 = formatDualPrice(s.sellTarget2CnyG, s.sellTarget2Usd, activeUnit);
    const sl = formatDualPrice(s.stopLossCnyG, s.stopLossUsd, activeUnit);

    const riskDots = Array.from({ length: 10 }, (_, idx) => {
      const filled = idx < s.riskScore;
      return `<i class="${filled ? "on" : ""}"></i>`;
    }).join("");

    return `
      <article class="panel adv-tier-card ${tierAccentClass(s.tier)} ${s.recommended ? "is-recommended" : ""}">
        <div class="adv-tier-head">
          <div>
            <div class="adv-tier-title-row">
              <h3>${escapeHtml(s.title)}</h3>
              <span class="adv-risk-tag">${escapeHtml(s.riskTag)}</span>
              ${s.recommended ? `<span class="adv-rec-ribbon">★ 适配当前</span>` : ""}
            </div>
            <p class="adv-tier-sub">${escapeHtml(s.subtitle)}</p>
          </div>
          <div class="adv-risk-meter" title="风险指数 ${s.riskScore}/10">
            <span class="mono">${s.riskScore}/10</span>
            <div class="adv-risk-bars">${riskDots}</div>
          </div>
        </div>

        <div class="adv-tier-action-banner ${actionToneClass(s.actionCode)}">
          <div class="adv-tier-action-left">
            <span class="adv-verb-badge">${escapeHtml(s.actionVerb)}</span>
            <strong>${escapeHtml(s.actionLabel)}</strong>
          </div>
          <div class="adv-tier-action-right mono">
            ${
              s.suggestedGrams > 0
                ? `${s.suggestedGrams.toFixed(2)} g · ${formatCny(s.suggestedAmountCny)}`
                : "维持现有仓位"
            }
          </div>
        </div>

        <p class="adv-tier-headline">${escapeHtml(s.headline)}</p>

        <div class="adv-price-matrix">
          <div class="adv-px-cell">
            <div class="adv-px-label">
              <span>建议买入 / 补仓区</span>
              ${
                s.buyZoneUsd
                  ? `<button type="button" class="mini-action-btn" data-adv-alert-usd="${s.buyZoneUsd[1].toFixed(
                      2
                    )}" data-adv-alert-dir="below" title="在实时主图设置跌破买入提醒">设预警</button>`
                  : ""
              }
            </div>
            <strong class="mono text-up">${escapeHtml(buyText.main)}</strong>
            <span class="adv-px-sub mono">${escapeHtml(buyText.sub)}</span>
          </div>

          <div class="adv-px-cell">
            <div class="adv-px-label">
              <span>第一止盈目标 (T1)</span>
              <button type="button" class="mini-action-btn" data-adv-alert-usd="${s.sellTarget1Usd.toFixed(
                2
              )}" data-adv-alert-dir="above" title="在实时主图设置突破止盈提醒">设预警</button>
            </div>
            <strong class="mono text-gold">${escapeHtml(tp1.main)}</strong>
            <span class="adv-px-sub mono">${escapeHtml(tp1.sub)}</span>
          </div>

          <div class="adv-px-cell">
            <div class="adv-px-label"><span>乐观目标 (T2)</span></div>
            <strong class="mono">${escapeHtml(tp2.main)}</strong>
            <span class="adv-px-sub mono">${escapeHtml(tp2.sub)}</span>
          </div>

          <div class="adv-px-cell">
            <div class="adv-px-label">
              <span>风控止损 / 保护线</span>
              <button type="button" class="mini-action-btn" data-adv-alert-usd="${s.stopLossUsd.toFixed(
                2
              )}" data-adv-alert-dir="below" title="在实时主图设置跌破止损提醒">设预警</button>
            </div>
            <strong class="mono text-down">${escapeHtml(sl.main)}</strong>
            <span class="adv-px-sub mono">${escapeHtml(sl.sub)}</span>
          </div>
        </div>

        <div class="adv-when-box">
          <div><b>执行时机：</b>${escapeHtml(s.whenToAct)}</div>
          <div><b>执行节奏：</b>${escapeHtml(s.tranchesText)}</div>
          <div class="adv-post-sim"><b>模拟结果：</b>${escapeHtml(s.postActionSummary)}</div>
        </div>

        <div class="adv-forecast-block">
          <div class="adv-forecast-head">
            <span>收益与回撤预测（扣费净值）</span>
            <span class="mono">盈亏比 1 : ${s.riskRewardRatio.toFixed(1)} · 周期 ${escapeHtml(
      s.expectedHorizon
    )}</span>
          </div>
          ${this.renderScenarioBars(s, activeUnit)}
          <div class="adv-forecast-meta mono">
            <span>多维信号共振度 ${s.winBiasPct}%</span>
            <span>模型基于 ATR 波动与支撑阻力测算</span>
          </div>
        </div>

        <ul class="adv-rationale-list">
          ${s.rationale.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}
        </ul>
        <p class="adv-risk-note">⚠ ${escapeHtml(s.riskWarning)}</p>

        <div class="adv-tier-footer">
          <button type="button" class="ghost-btn ${isMapped ? "mapped-active" : ""}" data-map-tier="${s.tier}">
            ${isMapped ? "✓ 已映射到实时主图" : "映射到实时主图"}
          </button>
          <button type="button" class="mini-tab" data-ask-tier="${s.tier}">就该策略问 AI →</button>
        </div>
      </article>
    `;
  }

  private renderStrategies(plan: TradeAdvicePlan): void {
    const unit = this.handlers.getActiveUnit();
    const tiers: RiskTierKey[] = ["conservative", "balanced", "aggressive"];
    this.strategiesHostEl.innerHTML = tiers
      .map((t) => this.renderSingleStrategyCard(plan.strategies[t], unit))
      .join("");
  }

  private renderLlmSection(): void {
    const { profile, ready } = this.handlers.getActiveAiModel();
    const isRunning = this.aiReqId !== null;
    const hasOutput = Boolean(this.aiContent.trim() || this.aiReasoning.trim() || this.aiError);

    const isConfirmingDelReport = Date.now() < this.confirmDelReportUntil;
    const archiveSelectHtml =
      this.archivedReports.length > 0
        ? `
      <select id="adv-report-select" class="adv-report-select mono" aria-label="历史深度研判报告" title="切换已归档的历史深度研判报告">
        ${this.archivedReports
          .map(
            (r) =>
              `<option value="${escapeHtml(r.id)}" ${
                r.id === this.activeReportId ? "selected" : ""
              }>${formatDateShort(r.createdAtMs)} · ¥${r.priceCnyG.toFixed(1)}/g · ${escapeHtml(
                r.modelLabel.split("·").pop()?.trim() || r.modelLabel
              )}</option>`
          )
          .join("")}
      </select>
      ${
        this.activeReportId
          ? `<button type="button" class="mini-tab danger ${
              isConfirmingDelReport ? "is-confirming" : ""
            }" id="btn-adv-del-report" title="删除当前归档报告">${
              isConfirmingDelReport ? "确认删除？" : "删除"
            }</button>`
          : ""
      }
    `
        : "";

    this.llmHostEl.innerHTML = `
      <div class="advisor-card-head">
        <div class="advisor-title-group">
          <h2>✦ AI 定制策略报告</h2>
          <span class="adv-meta-chip mono">${
            ready ? `${escapeHtml(profile.name)} · ${escapeHtml(profile.model)}` : "未配置 AI 模型"
          }</span>
          ${
            this.aiGeneratedAtMs
              ? `<span class="adv-meta-chip mono">生成于 ${formatDateShort(this.aiGeneratedAtMs)}</span>`
              : ""
          }
        </div>
        <div class="advisor-head-actions">
          ${archiveSelectHtml}
          ${
            isRunning
              ? `<button type="button" class="ai-stop-btn compact" id="btn-adv-stop-llm">■ 停止生成</button>`
              : `<button type="button" class="gold-btn" id="btn-adv-run-llm-panel">${
                  hasOutput ? "↻ 重新生成报告" : ready ? "✦ 生成策略报告" : "去配置 AI 模型"
                }</button>`
          }
          ${
            this.aiContent
              ? `<button type="button" class="mini-tab" id="btn-adv-copy-llm">复制报告</button>
                 <button type="button" class="mini-tab" id="btn-adv-export-llm">导出文档</button>`
              : ""
          }
          <button type="button" class="mini-tab" id="btn-adv-open-cfg">⚙ 模型设置</button>
        </div>
      </div>

      <div class="adv-llm-body" id="adv-llm-body">
        ${this.renderLlmBodyInnerHtml()}
      </div>
      <p class="adv-llm-disclaimer">AI 生成的策略分析仅供参考，请结合上方量化点位与自身风险承受能力独立核实与决策。</p>
    `;
  }

  private renderLlmBodyInnerHtml(): string {
    const isRunning = this.aiReqId !== null;
    if (this.aiError) {
      return `<div class="ai-msg-error">${escapeHtml(this.aiError)}</div>`;
    }
    if (!this.aiContent && !this.aiReasoning && !isRunning) {
      const { ready } = this.handlers.getActiveAiModel();
      return `
        <div class="adv-llm-placeholder">
          <p>${
            ready
              ? "点击右上角「生成策略报告」，将结合你的持仓、可用预算、实时金价与五维分析，输出完整的分批买卖计划与风控方案。"
              : "上方三档策略已根据实时金价自动测算；如需生成更细致的文字分析与分步执行计划，请点击右上角「去配置 AI 模型」。"
          }</p>
        </div>
      `;
    }

    const hasReasoning = this.aiReasoning.trim().length > 0;
    return `
      ${
        hasReasoning
          ? `
        <details class="ai-thinking-box" ${isRunning && !this.aiContent ? "open" : ""}>
          <summary>AI 深度思考过程（点击展开 / 收起）</summary>
          <div class="ai-thinking-content">${escapeHtml(this.aiReasoning).replace(/\n/g, "<br />")}</div>
        </details>
      `
          : ""
      }
      <div class="ai-md-body">
        ${
          this.aiContent
            ? renderMarkdownSafe(this.aiContent)
            : `<div class="ai-typing-hint"><span class="loading-spinner sm"></span><span>${
                hasReasoning ? "模型正在推理你的最佳持仓方案..." : `正在请求 ${escapeHtml(this.aiModelLabel)} 生成策略...`
              }</span></div>`
        }
      </div>
      ${isRunning ? `<span class="ai-stream-cursor" aria-hidden="true"></span>` : ""}
    `;
  }

  private async runLlmDeepAnalysis(): Promise<void> {
    if (this.aiReqId !== null) return;
    const { profile, ready } = this.handlers.getActiveAiModel();
    if (!ready) {
      this.handlers.onOpenAiConfig();
      return;
    }
    if (!this.lastPlan) return;

    const portfolio = this.handlers.getPortfolio();
    const snapInput = this.handlers.getMarketSnapshotInput();
    const marketContext = buildMarketContextSnapshot(snapInput);
    const systemPrompt = buildAiSystemPrompt(
      true,
      marketContext,
      snapInput.activeUnit,
      profile.customInstruction
    );
    const userPrompt = buildPositionAdvicePrompt(this.lastPlan, portfolio);

    const reqId = `adv_req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    this.aiReqId = reqId;
    this.aiContent = "";
    this.aiReasoning = "";
    this.aiError = null;
    this.aiModelLabel = `${profile.name} · ${profile.model}`;
    this.aiGeneratedAtMs = Date.now();

    this.renderLlmSection();
    if (this.lastPlan) this.renderVerdictCard(this.lastPlan);
    this.llmHostEl.scrollIntoView({ behavior: "smooth", block: "nearest" });

    try {
      await this.streamClient.start({
        requestId: reqId,
        config: {
          provider: profile.provider,
          baseUrl: profile.baseUrl,
          apiKey: profile.apiKey,
          model: profile.model,
          temperature: profile.temperature,
          maxTokens: Math.max(2048, profile.maxTokens),
        },
        systemPrompt,
        messages: [{ role: "user", content: userPrompt }],
      });
    } catch (err) {
      this.handleAiStreamEvent({
        requestId: reqId,
        delta: "",
        reasoningDelta: "",
        done: true,
        error: `启动大模型策略研判失败：${String(err)}`,
      });
    }
  }

  private async stopLlmAnalysis(): Promise<void> {
    if (!this.aiReqId) return;
    const reqId = this.aiReqId;
    this.aiReqId = null;
    await this.streamClient.stop(reqId);
    if (!this.aiContent && !this.aiError) {
      this.aiContent = "（已手动停止生成）";
    }
    this.renderLlmSection();
    if (this.lastPlan) this.renderVerdictCard(this.lastPlan);
  }

  private handleAiStreamEvent(evt: AiStreamEvent): void {
    if (!this.aiReqId || evt.requestId !== this.aiReqId) return;

    if (evt.reasoningDelta) this.aiReasoning += evt.reasoningDelta;
    if (evt.delta) this.aiContent += evt.delta;
    if (evt.error) this.aiError = evt.error;

    if (evt.done) {
      this.aiReqId = null;
      if (this.aiStreamRaf !== null) {
        window.cancelAnimationFrame(this.aiStreamRaf);
        this.aiStreamRaf = null;
      }
      if (this.aiContent.trim().length > 10 && !this.aiError) {
        const portfolio = this.handlers.getPortfolio();
        const rec: AdvisorReportRecord = {
          id: `rep_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          modelLabel: this.aiModelLabel,
          priceCnyG: this.lastPlan?.diagnosis.currentPriceCnyG ?? 0,
          grams: portfolio.grams,
          avgCostCnyG: portfolio.avgCostCnyG,
          content: this.aiContent,
          reasoning: this.aiReasoning,
          createdAtMs: this.aiGeneratedAtMs ?? Date.now(),
        };
        this.activeReportId = rec.id;
        void dbSaveAdvisorReport(rec)
          .then(() => dbListAdvisorReports())
          .then((list) => {
            this.archivedReports = list;
            this.renderLlmSection();
          });
      }
      this.renderLlmSection();
      if (this.lastPlan) this.renderVerdictCard(this.lastPlan);
      return;
    }

    if (this.aiStreamRaf === null) {
      this.aiStreamRaf = window.requestAnimationFrame(() => {
        this.aiStreamRaf = null;
        const body = this.llmHostEl.querySelector<HTMLElement>("#adv-llm-body");
        if (body) {
          body.innerHTML = this.renderLlmBodyInnerHtml();
        }
      });
    }
  }

  private readFormAndEmitPortfolio(): void {
    const cur = this.handlers.getPortfolio();
    const gramsVal = Number(this.formHostEl.querySelector<HTMLInputElement>("#adv-grams")?.value ?? 0);
    const avgVal = Number(this.formHostEl.querySelector<HTMLInputElement>("#adv-avg-cost")?.value ?? 0);
    const cashVal = Number(this.formHostEl.querySelector<HTMLInputElement>("#adv-cash")?.value ?? 0);
    const chVal = (this.formHostEl.querySelector<HTMLSelectElement>("#adv-channel")?.value ??
      cur.channel) as GoldChannelType;
    const hzVal = (this.formHostEl.querySelector<HTMLSelectElement>("#adv-horizon")?.value ??
      cur.holdingHorizon) as HoldingHorizonType;
    const noteVal = this.formHostEl.querySelector<HTMLInputElement>("#adv-note")?.value ?? "";
    const feeInputEl = this.formHostEl.querySelector<HTMLInputElement>("#adv-custom-fee");
    const feeRawStr = feeInputEl?.value.trim() ?? "";
    let nextCustomFee: number | null =
      chVal !== cur.channel
        ? null
        : feeRawStr === ""
        ? null
        : Number.isFinite(Number(feeRawStr)) && Number(feeRawStr) >= 0
        ? Number(feeRawStr)
        : cur.customFeeCnyG ?? null;

    const next: UserPortfolio = {
      ...cur,
      grams: Number.isFinite(gramsVal) && gramsVal >= 0 ? gramsVal : 0,
      avgCostCnyG: Number.isFinite(avgVal) && avgVal >= 0 ? avgVal : 0,
      availableCashCny: Number.isFinite(cashVal) && cashVal >= 0 ? cashVal : 0,
      channel: chVal,
      holdingHorizon: hzVal,
      customFeeCnyG: nextCustomFee,
      note: noteVal,
      updatedAtMs: Date.now(),
    };

    // Live-update USD/oz equivalent hint without re-rendering input
    const fxRate = this.handlers.getMarketSnapshotInput().fxInfo.rate || 7.2;
    const hintEl = this.formHostEl.querySelector<HTMLElement>("#adv-avg-usd-hint");
    if (hintEl) {
      hintEl.textContent =
        next.avgCostCnyG > 0
          ? `≈ $${((next.avgCostCnyG * 31.1034768) / fxRate).toFixed(0)}/oz`
          : "按人民币元/克填写";
    }

    this.handlers.onPortfolioChange(next);
    this.flashSavedToast("已保存");
  }

  private applyTradeLot(): void {
    const side = (this.formHostEl.querySelector<HTMLSelectElement>("#adv-lot-side")?.value === "sell"
      ? "sell"
      : "buy") as "buy" | "sell";
    const lotGrams = Number(
      this.formHostEl.querySelector<HTMLInputElement>("#adv-lot-grams")?.value ?? 0
    );
    const lotPrice = Number(
      this.formHostEl.querySelector<HTMLInputElement>("#adv-lot-price")?.value ?? 0
    );
    if (!Number.isFinite(lotGrams) || lotGrams <= 0 || !Number.isFinite(lotPrice) || lotPrice <= 0) {
      this.flashSavedToast("请输入有效的克数与单价");
      return;
    }

    const cur = this.handlers.getPortfolio();
    let nextGrams = cur.grams;
    let nextAvg = cur.avgCostCnyG;
    let nextCash = cur.availableCashCny;

    if (side === "buy") {
      const oldCost = cur.grams * cur.avgCostCnyG;
      const addCost = lotGrams * lotPrice;
      nextGrams = Math.round((cur.grams + lotGrams) * 1000) / 1000;
      nextAvg = nextGrams > 0 ? Math.round(((oldCost + addCost) / nextGrams) * 100) / 100 : lotPrice;
      nextCash = Math.max(0, Math.round(cur.availableCashCny - addCost));
    } else {
      const sold = Math.min(cur.grams, lotGrams);
      nextGrams = Math.round(Math.max(0, cur.grams - sold) * 1000) / 1000;
      if (nextGrams <= 0.0001) {
        nextGrams = 0;
        nextAvg = 0;
      }
      nextCash = Math.round(cur.availableCashCny + sold * lotPrice);
    }

    const newLot: PortfolioTradeLot = {
      id: `lot_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      side,
      grams: lotGrams,
      priceCnyG: lotPrice,
      note: "",
      createdAtMs: Date.now(),
    };

    const next: UserPortfolio = {
      ...cur,
      grams: nextGrams,
      avgCostCnyG: nextAvg,
      availableCashCny: nextCash,
      lots: [newLot, ...cur.lots].slice(0, 50),
      updatedAtMs: Date.now(),
    };
    this.handlers.onPortfolioChange(next);
    this.renderPortfolioForm();
    this.flashSavedToast(side === "buy" ? "已计入加仓并重算均价" : "已计入减仓并回笼现金");
  }

  private bindEvents(): void {
    this.formHostEl.addEventListener("input", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;
      if (
        target.id === "adv-grams" ||
        target.id === "adv-avg-cost" ||
        target.id === "adv-cash" ||
        target.id === "adv-custom-fee" ||
        target.id === "adv-note"
      ) {
        this.readFormAndEmitPortfolio();
      }
    });

    this.formHostEl.addEventListener("change", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;
      if (target.id === "adv-channel" || target.id === "adv-horizon") {
        this.readFormAndEmitPortfolio();
        this.renderPortfolioForm();
      }
    });

    this.llmHostEl.addEventListener("change", (evt) => {
      const target = evt.target as HTMLSelectElement | null;
      if (target?.id === "adv-report-select") {
        const found = this.archivedReports.find((r) => r.id === target.value);
        if (found) this.loadArchivedReport(found);
      }
    });

    this.shellEl.addEventListener("click", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      const btn = target.closest<HTMLButtonElement>("button");
      if (!btn) return;

      if (btn.id === "btn-adv-reset-fee") {
        const cur = this.handlers.getPortfolio();
        this.handlers.onPortfolioChange({
          ...cur,
          customFeeCnyG: null,
          updatedAtMs: Date.now(),
        });
        this.renderPortfolioForm();
        this.flashSavedToast("已恢复渠道默认损耗");
        return;
      }

      const feePresetStr = btn.dataset.feePreset;
      if (feePresetStr !== undefined) {
        const v = Number(feePresetStr);
        if (Number.isFinite(v) && v >= 0) {
          const cur = this.handlers.getPortfolio();
          this.handlers.onPortfolioChange({
            ...cur,
            customFeeCnyG: v,
            updatedAtMs: Date.now(),
          });
          this.renderPortfolioForm();
          this.flashSavedToast(`已设单克损耗 ¥${v.toFixed(2)}/g`);
        }
        return;
      }

      if (btn.id === "btn-adv-toggle-lot") {
        this.lotDrawerOpen = !this.lotDrawerOpen;
        this.renderPortfolioForm();
        return;
      }

      if (btn.id === "btn-adv-fill-spot") {
        const snap = this.handlers.getMarketSnapshotInput();
        const pxUsd = snap.livePriceUsd ?? snap.report?.currentPriceUsd;
        if (pxUsd && pxUsd > 0) {
          const cur = this.handlers.getPortfolio();
          const spotCny =
            Math.round(
              usdToCnyPerGram(pxUsd, snap.fxInfo.rate || 7.2, cur.domesticPremiumCnyG ?? 0) * 100
            ) / 100;
          this.handlers.onPortfolioChange({
            ...cur,
            avgCostCnyG: spotCny,
            updatedAtMs: Date.now(),
          });
          this.renderPortfolioForm();
          this.flashSavedToast(`已填入现价 ¥${spotCny.toFixed(2)}/g`);
        }
        return;
      }

      if (btn.id === "btn-adv-clear-pos") {
        if (Date.now() >= this.confirmClearPosUntil) {
          this.confirmClearPosUntil = Date.now() + 3500;
          this.renderPortfolioForm();
          window.setTimeout(() => {
            if (Date.now() >= this.confirmClearPosUntil) this.renderPortfolioForm();
          }, 3600);
          return;
        }
        this.confirmClearPosUntil = 0;
        const cur = this.handlers.getPortfolio();
        this.handlers.onPortfolioChange({
          ...cur,
          grams: 0,
          avgCostCnyG: 0,
          updatedAtMs: Date.now(),
        });
        this.renderPortfolioForm();
        this.flashSavedToast("已切换为空仓模式");
        return;
      }

      if (btn.id === "btn-adv-add-lot") {
        this.applyTradeLot();
        return;
      }

      if (btn.id === "btn-adv-clear-lots") {
        if (Date.now() >= this.confirmClearLotsUntil) {
          this.confirmClearLotsUntil = Date.now() + 3500;
          this.renderPortfolioForm();
          window.setTimeout(() => {
            if (Date.now() >= this.confirmClearLotsUntil) this.renderPortfolioForm();
          }, 3600);
          return;
        }
        this.confirmClearLotsUntil = 0;
        const cur = this.handlers.getPortfolio();
        this.handlers.onPortfolioChange({
          ...cur,
          lots: [],
          updatedAtMs: Date.now(),
        });
        this.renderPortfolioForm();
        this.flashSavedToast("已清空买卖记录");
        return;
      }

      if (btn.id === "btn-adv-run-llm" || btn.id === "btn-adv-run-llm-panel") {
        void this.runLlmDeepAnalysis();
        return;
      }

      if (btn.id === "btn-adv-stop-llm") {
        void this.stopLlmAnalysis();
        return;
      }

      if (btn.id === "btn-adv-open-cfg") {
        this.handlers.onOpenAiConfig();
        return;
      }

      if (btn.id === "btn-adv-copy-llm" && this.aiContent) {
        void navigator.clipboard?.writeText(this.aiContent).then(() => {
          btn.textContent = "已复制 ✓";
          window.setTimeout(() => {
            btn.textContent = "复制报告";
          }, 1400);
        });
        return;
      }

      if (btn.id === "btn-adv-export-llm" && this.aiContent) {
        const md = `# Gold Pulse 持仓深度研判报告\n\n- 模型：${this.aiModelLabel}\n- 生成时间：${
          this.aiGeneratedAtMs ? new Date(this.aiGeneratedAtMs).toLocaleString("zh-CN") : ""
        }\n\n${this.aiContent}\n`;
        void exportTextFile(
          `gold-pulse-advisor-${new Date().toISOString().slice(0, 10)}.md`,
          md,
          "text/markdown;charset=utf-8"
        );
        return;
      }

      if (btn.id === "btn-adv-del-report" && this.activeReportId) {
        if (Date.now() >= this.confirmDelReportUntil) {
          this.confirmDelReportUntil = Date.now() + 3500;
          this.renderLlmSection();
          window.setTimeout(() => {
            if (Date.now() >= this.confirmDelReportUntil) this.renderLlmSection();
          }, 3600);
          return;
        }
        this.confirmDelReportUntil = 0;
        const delId = this.activeReportId;
        void dbDeleteAdvisorReport(delId)
          .then(() => dbListAdvisorReports())
          .then((list) => {
            this.archivedReports = list;
            if (list.length > 0) {
              this.loadArchivedReport(list[0]);
            } else {
              this.activeReportId = null;
              this.aiContent = "";
              this.aiReasoning = "";
              this.aiGeneratedAtMs = null;
              this.renderLlmSection();
            }
          });
        return;
      }

      if (btn.id === "btn-adv-ask-chat" && this.lastPlan) {
        const prompt = buildPositionAdvicePrompt(this.lastPlan, this.handlers.getPortfolio());
        this.handlers.onContinueInAiChat(prompt);
        return;
      }

      const alertUsdStr = btn.dataset.advAlertUsd;
      const alertDir = btn.dataset.advAlertDir as "above" | "below" | undefined;
      if (alertUsdStr && alertDir) {
        const val = Number(alertUsdStr);
        if (Number.isFinite(val) && val > 0) {
          this.handlers.onSetAlertFromPrice(val, alertDir);
        }
        return;
      }

      const mapTier = btn.dataset.mapTier as RiskTierKey | undefined;
      if (mapTier && this.lastPlan) {
        const spec = this.lastPlan.strategies[mapTier].overlaySpec;
        this.activeMappedTier = mapTier;
        this.handlers.onApplyStrategyToChart(spec);
        this.renderStrategies(this.lastPlan);
        return;
      }

      const askTier = btn.dataset.askTier as RiskTierKey | undefined;
      if (askTier && this.lastPlan) {
        const s = this.lastPlan.strategies[askTier];
        const p = this.handlers.getPortfolio();
        const prompt = `我对「${s.title}（${s.riskTag}）」很感兴趣：系统建议「${s.actionLabel}（${s.suggestedGrams.toFixed(
          2
        )}g）」，买点区 ${
          s.buyZoneCnyG ? `¥${s.buyZoneCnyG[0].toFixed(2)}~¥${s.buyZoneCnyG[1].toFixed(2)}/克` : "暂不加仓"
        }，第一止盈 ¥${s.sellTarget1CnyG.toFixed(2)}/克，止损 ¥${s.stopLossCnyG.toFixed(
          2
        )}/克。结合我当前 ${p.grams.toFixed(2)}g（均价 ¥${p.avgCostCnyG.toFixed(
          2
        )}/克）和实时五维行情，请帮我深入评估这个方案靠不靠谱，应该怎么拆成更细的执行步骤？`;
        this.handlers.onContinueInAiChat(prompt);
      }
    });
  }
}
