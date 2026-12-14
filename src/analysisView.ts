import { getUpcomingMacroEvents } from "./macroCalendar";
import { PRESET_SCENARIO_EVENTS } from "./sentiment";
import type {
  CustomEventInput,
  DimensionAnalysis,
  DimensionKey,
  FullAnalysisReport,
  HorizonAdvice,
  PriceUnit,
  ScoredHeadline,
  StanceLevel,
} from "./types";

export interface AnalysisViewHandlers {
  formatPrice: (usdPerOz: number) => string;
  getUnitLabel: () => string;
  getActiveUnit: () => PriceUnit;
  onRefresh: () => void;
  onApplyChartOverlays: () => void;
  onSetAlertFromPrice: (usdPrice: number, dir: "above" | "below") => void;
  onAddCustomEvent: (title: string, feedType: "policy" | "news") => void;
  onRemoveCustomEvent: (id: string) => void;
  onClearCustomEvents: () => void;
  onOpenExternalUrl: (url: string) => void | Promise<void>;
  onAskAiInterpret: () => void;
}

type DimensionFilter = "all" | DimensionKey;
type NewsFilter = "all" | "policy" | "bullish" | "bearish";

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpUrl(url: string): string | null {
  if (!url) return null;
  const trimmed = url.trim();
  return /^https?:\/\//i.test(trimmed) ? trimmed : null;
}

function sanitizeSummaryText(raw: string, title: string, source: string): string {
  if (!raw) return "";
  // Strip any residual HTML tags (defense-in-depth against escaped RSS markup)
  const plain = raw
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return "";

  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[\s\-—–:：,，。！？“”‘’'"()（）【】[\]]+/g, "");
  const nTitle = norm(title);
  const nSrc = norm(source);
  const nTitleNoSrc = nSrc ? nTitle.replaceAll(nSrc, "") : nTitle;
  const nPlainNoSrc = nSrc ? norm(plain).replaceAll(nSrc, "") : norm(plain);

  if (
    !nPlainNoSrc ||
    nPlainNoSrc === nTitle ||
    nPlainNoSrc === nTitleNoSrc ||
    (nTitleNoSrc.length > 0 &&
      nPlainNoSrc.includes(nTitleNoSrc) &&
      nPlainNoSrc.length - nTitleNoSrc.length < 16)
  ) {
    return "";
  }
  return plain;
}

function stanceClass(stance: StanceLevel): string {
  switch (stance) {
    case "strong_bull":
      return "stance-strong-bull";
    case "bull":
      return "stance-bull";
    case "neutral":
      return "stance-neutral";
    case "bear":
      return "stance-bear";
    case "strong_bear":
      return "stance-strong-bear";
  }
}

function scoreColor(score: number): string {
  if (score >= 70) return "var(--score-strong-up)";
  if (score >= 58) return "var(--score-up)";
  if (score <= 30) return "var(--score-strong-down)";
  if (score <= 42) return "var(--score-down)";
  return "var(--score-mid)";
}

function formatRelativeTime(ms: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return "刚刚";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  return `${Math.floor(diffSec / 86400)}天前`;
}

function formatClock(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatFullDateTime(ms: number): string {
  const d = new Date(ms);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${mo}-${da} ${formatClock(ms)}`;
}

function buildRadarSvg(dimensions: Record<DimensionKey, DimensionAnalysis>): string {
  const axes: { key: DimensionKey; label: string }[] = [
    { key: "fundamental", label: "基本面" },
    { key: "technical", label: "技术面" },
    { key: "capital", label: "资金面" },
    { key: "policy", label: "政策面" },
    { key: "news", label: "消息面" },
  ];

  const cx = 150;
  const cy = 134;
  const maxR = 76;
  const levels = [20, 40, 60, 80, 100];

  const polar = (idx: number, val: number): [number, number] => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / axes.length;
    const r = (val / 100) * maxR;
    return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
  };

  const gridRings = levels
    .map((lv) => {
      const pts = axes.map((_, i) => polar(i, lv).map((v) => v.toFixed(1)).join(",")).join(" ");
      const isMid = lv === 60;
      return `<polygon points="${pts}" fill="none" stroke="${
        isMid ? "var(--radar-mid)" : "var(--radar-grid)"
      }" stroke-width="${isMid ? "1.1" : "1"}" stroke-dasharray="${isMid ? "3 3" : "none"}" />`;
    })
    .join("");

  const spokes = axes
    .map((_, i) => {
      const [x, y] = polar(i, 100);
      return `<line x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="var(--radar-grid)" stroke-width="1" />`;
    })
    .join("");

  const dataCoords = axes.map((ax, i) => polar(i, dimensions[ax.key].score));
  const dataPointsStr = dataCoords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");

  const vertexDots = dataCoords
    .map(([x, y], i) => {
      const sc = dimensions[axes[i].key].score;
      const col = scoreColor(sc);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4.2" fill="${col}" stroke="var(--radar-dot-stroke)" stroke-width="1.5" />`;
    })
    .join("");

  const labels = axes
    .map((ax, i) => {
      const [lx, ly] = polar(i, 128);
      const sc = dimensions[ax.key].score;
      const col = scoreColor(sc);
      const anchor = i === 0 ? "middle" : i === 1 || i === 2 ? "start" : "end";
      const xShift = i === 1 || i === 2 ? -6 : i === 3 || i === 4 ? 6 : 0;
      const yShift = i === 0 ? -4 : i === 2 || i === 3 ? 6 : 2;
      return `
        <text x="${(lx + xShift).toFixed(1)}" y="${(ly + yShift).toFixed(1)}" text-anchor="${anchor}" fill="var(--radar-label)" font-size="12" font-weight="600">${ax.label}</text>
        <text x="${(lx + xShift).toFixed(1)}" y="${(ly + yShift + 14).toFixed(1)}" text-anchor="${anchor}" fill="${col}" font-size="11.5" font-family="SF Mono, ui-monospace, Menlo, monospace" font-weight="700">${sc}</text>
      `;
    })
    .join("");

  const ariaSummary = axes.map((ax) => `${ax.label} ${dimensions[ax.key].score} 分`).join("，");

  return `
    <svg class="radar-svg" viewBox="0 0 300 264" width="244" height="215" role="img" aria-label="五维分析评分雷达图：${ariaSummary}">
      <defs>
        <radialGradient id="goldRadarFill" cx="50%" cy="50%" r="55%">
          <stop offset="0%" stop-color="var(--radar-grad-start)" stop-opacity="0.42" />
          <stop offset="100%" stop-color="var(--radar-grad-end)" stop-opacity="0.12" />
        </radialGradient>
      </defs>
      ${gridRings}
      ${spokes}
      <polygon points="${dataPointsStr}" fill="url(#goldRadarFill)" stroke="var(--radar-stroke)" stroke-width="2" stroke-linejoin="round" />
      ${vertexDots}
      ${labels}
    </svg>
  `;
}

function renderWeightBar(weights: Record<DimensionKey, number>): string {
  const items: { key: DimensionKey; label: string; color: string }[] = [
    { key: "fundamental", label: "基本", color: "var(--gold)" },
    { key: "technical", label: "技术", color: "var(--accent-blue)" },
    { key: "capital", label: "资金", color: "var(--status-ok)" },
    { key: "policy", label: "政策", color: "var(--accent-purple)" },
    { key: "news", label: "消息", color: "var(--status-err)" },
  ];

  const segments = items
    .filter((it) => weights[it.key] > 0)
    .map(
      (it) =>
        `<span class="weight-seg" style="width:${Math.round(weights[it.key] * 100)}%;background:${it.color}" title="${it.label} ${Math.round(
          weights[it.key] * 100
        )}%"></span>`
    )
    .join("");

  const legend = items
    .filter((it) => weights[it.key] > 0)
    .map(
      (it) =>
        `<span class="weight-legend-item"><i style="background:${it.color}"></i>${it.label}${Math.round(
          weights[it.key] * 100
        )}%</span>`
    )
    .join("");

  return `
    <div class="weight-wrap">
      <div class="weight-bar">${segments}</div>
      <div class="weight-legend mono">${legend}</div>
    </div>
  `;
}

function renderHorizonCard(
  advice: HorizonAdvice,
  handlers: AnalysisViewHandlers
): string {
  const unit = handlers.getUnitLabel();
  const fmt = handlers.formatPrice;

  const entryText = advice.entryZoneUsd
    ? `${fmt(advice.entryZoneUsd[0])} ~ ${fmt(advice.entryZoneUsd[1])}`
    : "--";
  const targetText = advice.targetZoneUsd
    ? `${fmt(advice.targetZoneUsd[0])} ~ ${fmt(advice.targetZoneUsd[1])}`
    : "--";
  const stopText = advice.stopLossUsd !== null ? fmt(advice.stopLossUsd) : "年度再平衡 · 不设窄止损";

  const alertEntryUsd = advice.entryZoneUsd ? advice.entryZoneUsd[0] : null;
  const alertTargetUsd = advice.targetZoneUsd ? advice.targetZoneUsd[0] : null;

  return `
    <article class="horizon-card ${stanceClass(advice.stance)}" id="horizon-card-${advice.key}">
      <div class="horizon-head">
        <div>
          <div class="horizon-title-row">
            <h3>${escapeHtml(advice.title)}</h3>
            <span class="horizon-tf">${escapeHtml(advice.timeframe)}</span>
          </div>
          <div class="horizon-confidence">模型置信度 <b class="mono">${advice.confidence}%</b></div>
        </div>
        <div class="horizon-score-box">
          <span class="stance-pill ${stanceClass(advice.stance)}">${escapeHtml(advice.stanceLabel)}</span>
          <strong class="horizon-score mono" style="color:${scoreColor(advice.score)}">${advice.score}<small>/100</small></strong>
        </div>
      </div>

      <div class="horizon-headline">${escapeHtml(advice.actionHeadline)}</div>
      <p class="horizon-summary">${escapeHtml(advice.strategySummary)}</p>

      <div class="horizon-params">
        <div class="param-cell">
          <span class="param-label">建议仓位</span>
          <strong class="param-val">${escapeHtml(advice.positionRange)}</strong>
        </div>
        <div class="param-cell">
          <span class="param-label">执行节奏</span>
          <strong class="param-val">${escapeHtml(advice.executionPace)}</strong>
        </div>
        <div class="param-cell">
          <span class="param-label">参考低吸/配置区 (${escapeHtml(unit)})</span>
          <div class="param-val-row">
            <strong class="param-val mono text-up">${entryText}</strong>
            ${
              alertEntryUsd !== null
                ? `<button type="button" class="mini-action-btn" data-alert-usd="${alertEntryUsd.toFixed(
                    2
                  )}" data-alert-dir="below" title="在主图设定跌破预警">预警</button>`
                : ""
            }
          </div>
        </div>
        <div class="param-cell">
          <span class="param-label">参考目标/阻力区 (${escapeHtml(unit)})</span>
          <div class="param-val-row">
            <strong class="param-val mono text-gold">${targetText}</strong>
            ${
              alertTargetUsd !== null
                ? `<button type="button" class="mini-action-btn" data-alert-usd="${alertTargetUsd.toFixed(
                    2
                  )}" data-alert-dir="above" title="在主图设定突破预警">预警</button>`
                : ""
            }
          </div>
        </div>
        <div class="param-cell">
          <span class="param-label">${advice.stopLossUsd !== null ? `风控止损参考 (${escapeHtml(unit)})` : "长期风控纪律"}</span>
          <strong class="param-val ${advice.stopLossUsd !== null ? "mono text-down" : ""}">${stopText}</strong>
        </div>
        <div class="param-cell">
          <span class="param-label">适配投资工具</span>
          <strong class="param-val">${escapeHtml(advice.vehicles)}</strong>
        </div>
      </div>

      ${renderWeightBar(advice.weights)}

      <div class="horizon-lists">
        <div class="horizon-list-block">
          <h4>核心逻辑依据</h4>
          <ul>
            ${advice.drivers.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}
          </ul>
        </div>
        <div class="horizon-list-block risk">
          <h4>风险提示与证伪信号</h4>
          <ul>
            ${advice.risks.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
            <li class="invalidation-item">${escapeHtml(advice.invalidation)}</li>
          </ul>
        </div>
      </div>
    </article>
  `;
}

function renderFactorList(dim: DimensionAnalysis): string {
  if (dim.factors.length === 0) {
    return `<p class="empty-hint">暂无可用因子数据。</p>`;
  }
  return `
    <ul class="factor-list">
      ${dim.factors
        .map((f) => {
          const sign = f.impact > 0 ? "+" : "";
          const badgeClass =
            f.tone === "bull" ? "impact-bull" : f.tone === "bear" ? "impact-bear" : "impact-neutral";
          return `
            <li class="factor-row">
              <div class="factor-top">
                <span class="factor-name">${escapeHtml(f.name)}</span>
                <div class="factor-right">
                  <span class="factor-value mono">${escapeHtml(f.value)}</span>
                  <span class="factor-impact mono ${badgeClass}">${sign}${f.impact}</span>
                </div>
              </div>
              <p class="factor-detail">${escapeHtml(f.detail)} <span class="factor-src">· ${escapeHtml(f.source)}</span></p>
            </li>
          `;
        })
        .join("")}
    </ul>
  `;
}

function renderTechnicalExtras(
  report: FullAnalysisReport,
  handlers: AnalysisViewHandlers
): string {
  const fmt = handlers.formatPrice;
  const unit = handlers.getUnitLabel();

  const mtfRows = report.multiTimeframe
    .map((t) => {
      const macdLabel =
        t.macdCross === "golden"
          ? "金叉"
          : t.macdCross === "death"
          ? "死叉"
          : t.macdCross === "bullish"
          ? "多头"
          : t.macdCross === "bearish"
          ? "空头"
          : "平缓";
      const macdCls =
        t.macdCross === "golden" || t.macdCross === "bullish"
          ? "text-up"
          : t.macdCross === "death" || t.macdCross === "bearish"
          ? "text-down"
          : "";
      return `
        <tr>
          <td><b>${escapeHtml(t.label)}</b></td>
          <td class="mono" style="color:${scoreColor(t.score)}"><b>${t.score}</b></td>
          <td>${escapeHtml(t.trendLabel)}</td>
          <td class="mono">${t.rsi14 !== null ? t.rsi14.toFixed(1) : "--"}</td>
          <td class="${macdCls}">${macdLabel}</td>
          <td class="mono">${t.bollPercentB !== null ? `${(t.bollPercentB * 100).toFixed(0)}%` : "--"}</td>
        </tr>
      `;
    })
    .join("");

  const kl = report.keyLevels;
  const levelsStrip = kl
    ? `
      <div class="levels-strip">
        <div class="levels-head">
          <span>日线关键支撑 / 阻力位 (${escapeHtml(unit)})</span>
          <button type="button" class="ghost-btn compact-btn" id="btn-show-overlays">在主图叠加均线与支撑阻力 →</button>
        </div>
        <div class="levels-grid mono">
          <div class="level-box support"><span>S2 强支撑</span><b>${fmt(kl.s2)}</b></div>
          <div class="level-box support"><span>S1 支撑</span><b>${fmt(kl.s1)}</b></div>
          <div class="level-box pivot"><span>Pivot 中枢</span><b>${fmt(kl.pivot)}</b></div>
          <div class="level-box resist"><span>R1 阻力</span><b>${fmt(kl.r1)}</b></div>
          <div class="level-box resist"><span>R2 强阻力</span><b>${fmt(kl.r2)}</b></div>
        </div>
      </div>
    `
    : "";

  return `
    ${
      mtfRows
        ? `
      <div class="mtf-table-wrap">
        <table class="mtf-table">
          <thead>
            <tr>
              <th>周期</th>
              <th>评分</th>
              <th>趋势状态</th>
              <th>RSI(14)</th>
              <th>MACD</th>
              <th>布林%B</th>
            </tr>
          </thead>
          <tbody>${mtfRows}</tbody>
        </table>
      </div>
    `
        : ""
    }
    ${levelsStrip}
  `;
}

function renderCapitalExtras(report: FullAnalysisReport): string {
  const dm = report.domesticMetrics;
  let premBar = "";
  if (dm) {
    // Map -15 .. +25 CNY/g to 0% .. 100% gauge position (0 CNY/g sits at 37.5%)
    const posPct = Math.max(4, Math.min(96, ((dm.sgePremiumCnyG + 15) / 40) * 100));
    const sign = dm.sgePremiumCnyG >= 0 ? "+" : "";
    const valCls =
      dm.premiumTone === "bull"
        ? "text-up"
        : dm.premiumTone === "bear"
        ? "text-down"
        : dm.premiumTone === "gold"
        ? "text-gold"
        : "";
    premBar = `
      <div class="flow-ratio-box">
        <div class="flow-ratio-head">
          <span class="text-up mono">国内折价优势 (≤-3¥)</span>
          <span class="flow-ratio-title">沪伦金溢价温度：<b class="mono ${valCls}">${sign}¥${dm.sgePremiumCnyG.toFixed(
      2
    )}/g · ${escapeHtml(dm.premiumLabel)}</b></span>
          <span class="text-down mono">高溢价防追高 (≥+12¥)</span>
        </div>
        <div class="hero-range-track" style="margin-top:4px">
          <div class="hero-range-fill" style="width:${posPct.toFixed(1)}%"></div>
          <span class="hero-range-pin" style="left:${posPct.toFixed(1)}%"></span>
        </div>
      </div>
    `;
  }

  const ratio = report.capitalFlow.buyRatio24h;
  if (ratio === null) return premBar;
  const buyPct = Math.max(5, Math.min(95, ratio));
  const sellPct = 100 - buyPct;
  return `
    ${premBar}
    <div class="flow-ratio-box">
      <div class="flow-ratio-head">
        <span class="text-up mono">主动买盘 ${buyPct.toFixed(1)}%</span>
        <span class="flow-ratio-title">24H 连续市场主动成交多空占比</span>
        <span class="text-down mono">主动卖盘 ${sellPct.toFixed(1)}%</span>
      </div>
      <div class="flow-ratio-bar">
        <div class="flow-buy" style="width:${buyPct.toFixed(1)}%"></div>
        <div class="flow-sell" style="width:${sellPct.toFixed(1)}%"></div>
      </div>
    </div>
  `;
}

function renderNewsFeedAndSimulator(
  report: FullAnalysisReport,
  customEvents: CustomEventInput[],
  newsFilter: NewsFilter
): string {
  const all = report.scoredHeadlines;
  const bullCnt = all.filter((h) => h.impact === "bullish").length;
  const bearCnt = all.filter((h) => h.impact === "bearish").length;
  const neutralCnt = all.length - bullCnt - bearCnt;
  const tot = Math.max(1, all.length);

  const filtered = all.filter((h) => {
    if (newsFilter === "policy") return h.feedType === "policy" || h.category === "央行政策";
    if (newsFilter === "bullish") return h.impact === "bullish";
    if (newsFilter === "bearish") return h.impact === "bearish";
    return true;
  });

  const renderHeadlineItem = (h: ScoredHeadline): string => {
    const impClass =
      h.impact === "bullish" ? "imp-bull" : h.impact === "bearish" ? "imp-bear" : "imp-neutral";
    const impLabel =
      h.impact === "bullish"
        ? `利多 +${h.sentimentScore}`
        : h.impact === "bearish"
        ? `利空 ${h.sentimentScore}`
        : "中性 0";
    const summaryClean = sanitizeSummaryText(h.summary ?? "", h.title, h.source);
    const preview =
      summaryClean.length > 0
        ? summaryClean.length > 84
          ? `${summaryClean.slice(0, 84)}…`
          : summaryClean
        : "";

    return `
      <li class="news-item clickable ${h.isCustom ? "is-custom" : ""}" data-open-news-id="${escapeHtml(h.id)}" role="button" tabindex="0">
        <div class="news-item-top">
          <span class="news-impact-pill mono ${impClass}">${impLabel}</span>
          <span class="news-cat-pill">${escapeHtml(h.category)}</span>
          <span class="news-meta">${escapeHtml(h.source)} · ${formatRelativeTime(h.publishedAtMs)}</span>
          ${
            h.isCustom
              ? `<button type="button" class="remove-custom-btn" data-remove-custom="${escapeHtml(h.id)}" title="移除此推演事件">×</button>`
              : ""
          }
        </div>
        <div class="news-title"><span class="news-link">${escapeHtml(h.title)}</span></div>
        ${preview ? `<p class="news-snippet">${escapeHtml(preview)}</p>` : ""}
        <div class="news-item-foot">
          <div class="news-signals">
            ${h.matchedSignals
              .map((s) => `<span class="signal-chip">${escapeHtml(s)}</span>`)
              .join("")}
          </div>
          <span class="news-detail-cta">查看详情 ›</span>
        </div>
      </li>
    `;
  };

  return `
    <div class="news-sentiment-bar-wrap">
      <div class="news-sentiment-stats mono">
        <span class="text-up">利多 ${bullCnt}</span>
        <span>中性 ${neutralCnt}</span>
        <span class="text-down">利空 ${bearCnt}</span>
      </div>
      <div class="news-sentiment-bar">
        <span style="width:${(bullCnt / tot) * 100}%;background:var(--up)"></span>
        <span style="width:${(neutralCnt / tot) * 100}%;background:var(--text-muted)"></span>
        <span style="width:${(bearCnt / tot) * 100}%;background:var(--down)"></span>
      </div>
    </div>

    <div class="scenario-box">
      <div class="scenario-head">
        <div>
          <h4>突发事件影响模拟</h4>
          <span>输入最新快讯或点选常见情景，即时测算事件对金价评分与周期建议的影响</span>
        </div>
        ${
          customEvents.length > 0
            ? `<button type="button" class="ghost-btn compact-btn" id="btn-clear-custom">清空模拟 (${customEvents.length})</button>`
            : ""
        }
      </div>
      <div class="scenario-form">
        <select id="custom-event-type" aria-label="事件类型">
          <option value="news">消息面</option>
          <option value="policy">政策面</option>
        </select>
        <input id="custom-event-input" type="text" placeholder="例如：美联储释放超预期降息信号 / 中东局势突发升级..." />
        <button type="button" class="gold-btn" id="btn-add-custom">模拟影响</button>
      </div>
      <div class="scenario-presets">
        ${PRESET_SCENARIO_EVENTS.map(
          (p, idx) =>
            `<button type="button" class="preset-chip ${
              p.label.startsWith("+") ? "pos" : "neg"
            }" data-preset-idx="${idx}">${escapeHtml(p.label)}</button>`
        ).join("")}
      </div>
    </div>

    <div class="news-feed-header">
      <h4>实时财经与政策舆情流 (${filtered.length})</h4>
      <div class="news-filter-tabs" role="group" aria-label="快讯筛选">
        ${(
          [
            ["all", "全部"],
            ["policy", "政策"],
            ["bullish", "利多"],
            ["bearish", "利空"],
          ] as [NewsFilter, string][]
        )
          .map(
            ([k, lbl]) =>
              `<button type="button" class="mini-tab ${
                newsFilter === k ? "active" : ""
              }" data-news-filter="${k}" aria-pressed="${newsFilter === k ? "true" : "false"}">${lbl}</button>`
          )
          .join("")}
      </div>
    </div>

    <ul class="news-feed-list">
      ${
        filtered.length > 0
          ? filtered.slice(0, 18).map(renderHeadlineItem).join("")
          : `<li class="news-empty">当前筛选条件下暂无相关快讯，可在上方输入突发消息模拟对金价的影响。</li>`
      }
    </ul>
  `;
}

const METRIC_GLOSSARY: [string, string][] = [
  ["实际利率", "扣除通胀后的美债真实回报。黄金不生息，实际利率越低或下行，越利好黄金上涨。"],
  ["名义利率", "10年期美国国债票面收益率。飙升时资金倾向买美债，短线通常压制金价。"],
  ["美元指数", "美元兑一篮子主要货币的强弱。国际黄金以美元计价，美元走弱通常利多黄金。"],
  ["通胀预期", "市场对未来通胀的定价（名义利率减实际利率）。通胀升温时黄金抗通胀买盘增强。"],
  ["金银比", "1盎司黄金能买多少盎司白银。过高说明避险情绪浓、白银补涨潜力大；回落时贵金属偏强。"],
  ["汇兑", "人民币兑美元汇率。人民币贬值时，即使国际金价不动，国内人民币克价也会更坚挺。"],
  ["均线", "不同周期平均成交价连线。短期均线在长期均线上方叫多头排列（上升趋势），反之偏弱。"],
  ["RSI", "衡量涨跌过热程度的强弱指标（0~100）。高于70说明涨太快容易回调，低于30说明跌过头易反弹。"],
  ["MACD", "趋势动量指标。红柱放大/金叉代表上涨动能增强，绿柱放大/死叉代表下跌动能占优。"],
  ["布林带", "衡量价格在波动通道里的位置。%B 接近100%说明触及上轨偏贵，接近0%说明接近下轨偏便宜。"],
  ["ATR", "平均每日真实波幅，用来衡量黄金一天大概能波动多少钱，便于设置合理止损避免被震出局。"],
  ["52周", "当前金价在过去一年最低到最高区间里的相对位置。越接近100%越处于年内高位。"],
  ["沪伦", "上海金 Au99.99 与国际伦敦金折算人民币克价的差值。溢价过高（>+12元/克）时买国内金需防溢价回落损耗；折价时买国内积存金/ETF性价比更高。"],
  ["黄金ETF", "场内或海外黄金ETF基金总规模与量价动量，反映公募机构与个人配置资金的真实持金热度。"],
  ["量价", "近期日均成交活跃度相对20日均量的比值。放量上涨代表买盘扎实，缩量回调说明底仓惜售。"],
  ["央行购金", "各国央行外汇储备增持黄金的战略买盘，对金价具有长期托底作用。"],
  ["主买", "24小时连续交易市场里主动出价买入的成交占比。超过52%说明短线买盘更积极。"],
  ["联邦基金", "美联储官方基准利率。降息周期通常利好黄金，高利率维持过久则构成压力。"],
  ["降息预期", "2年期美债收益率减去联邦基金利率。负值越大，说明债券市场押注美联储降息幅度越大。"],
  ["期限利差", "10Y减2Y美债利差。长期倒挂后转陡峭往往预示经济走弱或进入降息宽松阶段。"],
  ["VIX", "美股恐慌指数。数值越高（如>20）说明市场越避险，通常会带动资金流入黄金。"],
  ["舆情", "基于中英文黄金快讯情绪词典加权打分（含否定词与时效衰减），高于55偏利多。"],
];

function lookupMetricTooltip(label: string): string {
  for (const [kw, desc] of METRIC_GLOSSARY) {
    if (label.includes(kw)) return desc;
  }
  return "点击下方因子拆解可查看该指标对黄金评分的具体加减分逻辑。";
}

function renderDimensionCard(
  dim: DimensionAnalysis,
  report: FullAnalysisReport,
  customEvents: CustomEventInput[],
  newsFilter: NewsFilter,
  handlers: AnalysisViewHandlers,
  isSingleFocus: boolean
): string {
  return `
    <section class="dim-card ${isSingleFocus ? "full-span" : ""}" id="dim-card-${dim.key}">
      <div class="dim-card-head">
        <div>
          <div class="dim-title-row">
            <h3>${escapeHtml(dim.title)}分析</h3>
            <span class="stance-pill ${stanceClass(dim.stance)}">${escapeHtml(dim.stanceLabel)}</span>
            <span class="dim-conf mono">置信度 ${dim.confidence}%</span>
          </div>
          <p class="dim-sub">${escapeHtml(dim.subtitle)}</p>
        </div>
        <div class="dim-score-ring mono" style="color:${scoreColor(dim.score)};border-color:${scoreColor(dim.score)}">
          ${dim.score}
        </div>
      </div>

      <p class="dim-summary">${escapeHtml(dim.summary)}</p>

      <div class="dim-tags">
        ${dim.tags.map((t) => `<span class="dim-tag">${escapeHtml(t)}</span>`).join("")}
      </div>

      ${
        dim.metrics.length > 0
          ? `
        <div class="metric-tiles">
          ${dim.metrics
            .map((m) => {
              const tip = lookupMetricTooltip(m.label);
              return `
            <div class="metric-tile tone-${m.tone}">
              <span class="metric-label">
                ${escapeHtml(m.label)}
                <button type="button" class="metric-help-tip" data-glossary-title="${escapeHtml(
                  m.label
                )}" data-glossary-desc="${escapeHtml(tip)}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(
                tip
              )}">?</button>
              </span>
              <strong class="metric-val mono">${escapeHtml(m.valueText)}</strong>
              <span class="metric-sub">${escapeHtml(m.subText)}</span>
            </div>
          `;
            })
            .join("")}
        </div>
      `
          : ""
      }

      ${dim.key === "technical" ? renderTechnicalExtras(report, handlers) : ""}
      ${dim.key === "capital" ? renderCapitalExtras(report) : ""}

      <div class="dim-factors-title">核心因子拆解与得分归因</div>
      ${renderFactorList(dim)}

      ${dim.key === "news" ? renderNewsFeedAndSimulator(report, customEvents, newsFilter) : ""}
    </section>
  `;
}

export interface AnalysisRenderOptions {
  isBackgroundTick?: boolean;
  clearInput?: boolean;
}

export class AnalysisDashboardView {
  private container: HTMLElement;
  private scrollRoot: HTMLDivElement;
  private contentRoot: HTMLDivElement;
  private modalRoot: HTMLDivElement;
  private handlers: AnalysisViewHandlers;
  private activeDimFilter: DimensionFilter = "all";
  private activeNewsFilter: NewsFilter = "all";
  private lastReport: FullAnalysisReport | null = null;
  private lastCustomEvents: CustomEventInput[] = [];
  private activeModalHeadline: ScoredHeadline | null = null;
  private activeGlossary: { title: string; desc: string } | null = null;
  private lastFocusedBeforeModal: HTMLElement | null = null;
  private isLoading = false;
  private cacheTimestampMs: number | null = null;
  private lastScrollAtMs = 0;
  private isPointerDown = false;

  public setCacheTimestamp(ms: number | null): void {
    this.cacheTimestampMs = ms;
  }

  constructor(container: HTMLElement, handlers: AnalysisViewHandlers) {
    this.container = container;
    this.handlers = handlers;

    // Persistent scroll container so re-renders never destroy scrollbar or jump to top
    this.scrollRoot = document.createElement("div");
    this.scrollRoot.className = "analysis-scroll";
    this.contentRoot = document.createElement("div");
    this.contentRoot.className = "analysis-content";
    this.scrollRoot.appendChild(this.contentRoot);

    // Persistent detail modal overlay mounted outside contentRoot so ticks never close it
    this.modalRoot = document.createElement("div");
    this.modalRoot.className = "news-modal-backdrop view-hidden";
    this.modalRoot.setAttribute("role", "dialog");
    this.modalRoot.setAttribute("aria-modal", "true");
    this.modalRoot.setAttribute("aria-label", "快讯与舆情详情");

    this.container.replaceChildren(this.scrollRoot, this.modalRoot);

    this.scrollRoot.addEventListener(
      "scroll",
      () => {
        this.lastScrollAtMs = Date.now();
      },
      { passive: true }
    );
    this.container.addEventListener("pointerdown", () => {
      this.isPointerDown = true;
    });
    window.addEventListener("pointerup", () => {
      this.isPointerDown = false;
    });
    window.addEventListener("pointercancel", () => {
      this.isPointerDown = false;
    });
    window.addEventListener("keydown", (evt) => {
      if (evt.key === "Escape" && (this.activeModalHeadline || this.activeGlossary)) {
        this.closeNewsModal();
      }
    });

    this.bindDelegatedEvents();
  }

  setLoading(loading: boolean): void {
    this.isLoading = loading;
    const btn = this.contentRoot.querySelector<HTMLButtonElement>("#btn-refresh-analysis");
    if (btn) {
      btn.disabled = loading;
      btn.textContent = loading ? "正在更新..." : "刷新分析";
    }
    if (loading && !this.lastReport) {
      this.contentRoot.innerHTML = `
        <div class="analysis-loading-state">
          <div class="loading-spinner"></div>
          <p>正在获取黄金行情、宏观利率与最新财经快讯...</p>
        </div>
      `;
    }
  }

  focusHorizon(horizon: "short" | "mediumLong" | "long"): void {
    const el = this.contentRoot.querySelector(`#horizon-card-${horizon}`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.add("pulse-highlight");
      window.setTimeout(() => el.classList.remove("pulse-highlight"), 1200);
    }
  }

  private isUserInteracting(): boolean {
    if (this.activeModalHeadline || this.activeGlossary) return true;
    if (this.isPointerDown) return true;
    if (Date.now() - this.lastScrollAtMs < 2200) return true;

    const inputEl = this.contentRoot.querySelector<HTMLInputElement>("#custom-event-input");
    if (inputEl && (document.activeElement === inputEl || inputEl.value.trim().length > 0)) {
      return true;
    }

    const sel = window.getSelection();
    if (sel && sel.toString().length > 0 && sel.anchorNode && this.container.contains(sel.anchorNode)) {
      return true;
    }

    return false;
  }

  private openNewsModal(headline: ScoredHeadline): void {
    this.lastFocusedBeforeModal =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.activeModalHeadline = headline;
    const impClass =
      headline.impact === "bullish"
        ? "imp-bull"
        : headline.impact === "bearish"
        ? "imp-bear"
        : "imp-neutral";
    const impLabel =
      headline.impact === "bullish"
        ? `利多黄金 (+${headline.sentimentScore})`
        : headline.impact === "bearish"
        ? `利空黄金 (${headline.sentimentScore})`
        : "中性影响 (0)";
    const safeUrl = safeHttpUrl(headline.url);
    const bodyText = sanitizeSummaryText(headline.summary ?? "", headline.title, headline.source);
    const displayBody =
      bodyText.length > 0
        ? bodyText
        : `该来源（${headline.source}）仅提供快讯标题，点击下方「阅读原文 ↗」可在浏览器中查看完整报道。`;
    const feedChannel =
      headline.feedType === "policy" || headline.category === "央行政策"
        ? "政策面 + 消息面联动计分"
        : "消息面舆情通道";

    this.modalRoot.innerHTML = `
      <div class="news-modal-card" role="document">
        <div class="news-modal-head">
          <div class="news-modal-badges">
            <span class="news-impact-pill mono ${impClass}">${impLabel}</span>
            <span class="news-cat-pill">${escapeHtml(headline.category)}</span>
            ${headline.isCustom ? `<span class="dim-tag">自定义推演</span>` : ""}
          </div>
          <button type="button" class="news-modal-close" id="btn-close-news-modal" aria-label="关闭弹窗">×</button>
        </div>

        <h3 class="news-modal-title">${escapeHtml(headline.title)}</h3>

        <div class="news-modal-meta mono">
          <span>来源：${escapeHtml(headline.source)}</span>
          <span>·</span>
          <span>时间：${formatFullDateTime(headline.publishedAtMs)} (${formatRelativeTime(headline.publishedAtMs)})</span>
        </div>

        <div class="news-modal-body">${escapeHtml(displayBody)}</div>

        <div class="news-modal-quant">
          <div class="nmq-cell">
            <span>量化情绪分</span>
            <strong class="mono ${
              headline.impact === "bullish"
                ? "text-up"
                : headline.impact === "bearish"
                ? "text-down"
                : "text-gold"
            }">${headline.sentimentScore > 0 ? "+" : ""}${headline.sentimentScore}</strong>
          </div>
          <div class="nmq-cell">
            <span>时效衰减权重</span>
            <strong class="mono">${Math.round(headline.recencyWeight * 100)}%</strong>
          </div>
          <div class="nmq-cell">
            <span>归属计分维度</span>
            <strong>${feedChannel}</strong>
          </div>
        </div>

        ${
          headline.matchedSignals.length > 0
            ? `
          <div class="news-modal-signals">
            <span class="nms-label">命中的关键信号：</span>
            <div class="news-signals">
              ${headline.matchedSignals.map((s) => `<span class="signal-chip">${escapeHtml(s)}</span>`).join("")}
            </div>
          </div>
        `
            : ""
        }

        <div class="news-modal-footer">
          <div class="news-modal-url mono" title="${safeUrl ? escapeHtml(safeUrl) : ""}">
            ${safeUrl ? escapeHtml(safeUrl) : "无外部原文链接"}
          </div>
          <div class="news-modal-actions">
            ${
              safeUrl
                ? `
              <button type="button" class="ghost-btn" id="btn-copy-news-url" data-url="${escapeHtml(safeUrl)}">复制链接</button>
              <button type="button" class="gold-btn modal-open-btn" id="btn-open-news-ext" data-url="${escapeHtml(safeUrl)}">阅读原文 ↗</button>
            `
                : ""
            }
            <button type="button" class="ghost-btn" id="btn-close-news-modal-foot">关闭</button>
          </div>
        </div>
      </div>
    `;
    this.modalRoot.classList.remove("view-hidden");
    this.modalRoot.querySelector<HTMLButtonElement>("#btn-close-news-modal")?.focus();
  }

  private openGlossaryModal(title: string, desc: string, badge = "指标说明"): void {
    this.lastFocusedBeforeModal =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.activeModalHeadline = null;
    this.activeGlossary = { title, desc };
    this.modalRoot.innerHTML = `
      <div class="news-modal-card glossary-modal-card" role="document">
        <div class="news-modal-head">
          <div class="news-modal-badges">
            <span class="dim-tag">${escapeHtml(badge)}</span>
          </div>
          <button type="button" class="news-modal-close" id="btn-close-news-modal" aria-label="关闭弹窗">×</button>
        </div>
        <h3 class="news-modal-title">${escapeHtml(title)}</h3>
        <div class="news-modal-body">${escapeHtml(desc)}</div>
        <div class="news-modal-footer glossary-modal-footer">
          <span class="news-modal-url">提示：所有宏观与技术指标均已自动参与五维评分计算</span>
          <div class="news-modal-actions">
            <button type="button" class="gold-btn" id="btn-close-news-modal-foot">明白了</button>
          </div>
        </div>
      </div>
    `;
    this.modalRoot.classList.remove("view-hidden");
    this.modalRoot.querySelector<HTMLButtonElement>("#btn-close-news-modal")?.focus();
  }

  private closeNewsModal(): void {
    this.activeModalHeadline = null;
    this.activeGlossary = null;
    this.modalRoot.classList.add("view-hidden");
    this.modalRoot.innerHTML = "";
    if (this.lastFocusedBeforeModal && this.lastFocusedBeforeModal.isConnected) {
      this.lastFocusedBeforeModal.focus();
    }
    this.lastFocusedBeforeModal = null;
  }

  render(
    report: FullAnalysisReport,
    customEvents: CustomEventInput[],
    options: AnalysisRenderOptions = {}
  ): void {
    this.lastReport = report;
    this.lastCustomEvents = customEvents;

    // On background WS tick recomputes, skip DOM rebuild if user is scrolling, selecting, or typing
    if (options.isBackgroundTick && this.contentRoot.childElementCount > 0 && this.isUserInteracting()) {
      return;
    }

    // Snapshot scroll & form state before updating inner DOM
    const prevScrollTop = this.scrollRoot.scrollTop;
    const prevNewsList = this.contentRoot.querySelector<HTMLElement>(".news-feed-list");
    const prevNewsScrollTop = prevNewsList?.scrollTop ?? 0;

    const prevInput = this.contentRoot.querySelector<HTMLInputElement>("#custom-event-input");
    const prevSelect = this.contentRoot.querySelector<HTMLSelectElement>("#custom-event-type");
    const preserveInput = !options.clearInput && prevInput !== null;
    const savedInputValue = preserveInput ? prevInput.value : "";
    const savedSelectValue = prevSelect?.value ?? "news";
    const wasInputFocused = preserveInput && document.activeElement === prevInput;
    const savedSelStart = preserveInput ? prevInput.selectionStart : null;
    const savedSelEnd = preserveInput ? prevInput.selectionEnd : null;

    const dimsOrder: DimensionKey[] = ["fundamental", "technical", "capital", "policy", "news"];
    const visibleDims =
      this.activeDimFilter === "all" ? dimsOrder : [this.activeDimFilter];

    const dimScoreBars = dimsOrder
      .map((k) => {
        const d = report.dimensions[k];
        const col = scoreColor(d.score);
        return `
          <button type="button" class="overview-dim-row" data-jump-dim="${k}">
            <span class="ov-dim-name">${escapeHtml(d.title)}</span>
            <div class="ov-dim-track">
              <div class="ov-dim-fill" style="width:${d.score}%;background:${col}"></div>
              <span class="ov-dim-mid"></span>
            </div>
            <span class="ov-dim-score mono" style="color:${col}">${d.score}</span>
            <span class="ov-dim-stance ${stanceClass(d.stance)}">${escapeHtml(d.stanceLabel)}</span>
          </button>
        `;
      })
      .join("");

    const healthPills = report.sourceHealth
      .map(
        (s) => `
        <span class="health-pill ${s.ok ? "ok" : "off"}" title="${escapeHtml(s.detail)}">
          <i></i>${escapeHtml(s.name)}
        </span>
      `
      )
      .join("");

    const upcomingMacro =
      report.calendarEvents && report.calendarEvents.length > 0
        ? report.calendarEvents.slice(0, 5)
        : getUpcomingMacroEvents(Date.now(), 4);
    const hasOfficialCal = upcomingMacro.some((e) => e.isOfficial);
    const macroStripHtml =
      upcomingMacro.length > 0
        ? `
      <div class="macro-calendar-strip">
        <span class="macro-cal-title">${hasOfficialCal ? "重点财经日程" : "常规宏观窗口"}</span>
        <div class="macro-cal-items">
          ${upcomingMacro
            .map((ev) => {
              const dataPreview = ev.actual
                ? `公布 ${ev.actual}${ev.forecast ? ` (预期${ev.forecast})` : ""}`
                : ev.forecast
                ? `${ev.countdownText} · 预期${ev.forecast}`
                : ev.previous
                ? `${ev.countdownText} · 前值${ev.previous}`
                : ev.countdownText;
              const modalLines = [
                `计划发布时间：${formatFullDateTime(ev.scheduledAtMs)}（${ev.countdownText}）`,
                ev.previous ? `前值：${ev.previous}` : "",
                ev.forecast ? `市场预期：${ev.forecast}` : "",
                ev.actual ? `实际公布值：${ev.actual}` : "",
                `对黄金影响解读：${ev.goldTip}`,
              ]
                .filter(Boolean)
                .join("\n");
              return `
            <button type="button" class="macro-cal-chip ${ev.imminent ? "is-imminent" : ""} imp-${
                ev.impact
              }" data-glossary-title="${escapeHtml(ev.name)}" data-glossary-desc="${escapeHtml(
                modalLines
              )}" data-glossary-badge="${ev.isOfficial ? "官方财经日历" : "常规宏观排期"}" title="${escapeHtml(
                `${ev.name} · ${ev.goldTip}`
              )}">
              <b>${escapeHtml(ev.shortName)}</b>
              <em class="mono">${escapeHtml(dataPreview)}</em>
            </button>
          `;
            })
            .join("")}
        </div>
      </div>
    `
        : "";

    const cachePillHtml = this.cacheTimestampMs
      ? `<span class="cache-age-pill mono" title="当前展示上次缓存数据，正在后台同步最新行情">缓存 ${formatRelativeTime(
          this.cacheTimestampMs
        )}</span>`
      : "";

    const backtestHtml = report.backtest
      ? `
        <section class="panel backtest-strip">
          <div class="backtest-head">
            <div>
              <strong>${report.backtest.sampleBars}日历史相似区间回测参考</strong>
              <span class="backtest-regime-tag">${escapeHtml(report.backtest.currentRegimeLabel)} · 历史出现 ${
          report.backtest.matchedCount
        } 次</span>
            </div>
            <span class="backtest-disclaimer">基于历史日线统计，不代表未来收益承诺</span>
          </div>
          <div class="backtest-grid mono">
            <div class="bt-cell">
              <span>后 5 日上涨概率 / 均值</span>
              <strong class="${report.backtest.fwd5dAvgPct >= 0 ? "text-up" : "text-down"}">${
          report.backtest.fwd5dWinRatePct
        }% · ${report.backtest.fwd5dAvgPct >= 0 ? "+" : ""}${report.backtest.fwd5dAvgPct.toFixed(2)}%</strong>
            </div>
            <div class="bt-cell">
              <span>后 20 日上涨概率 / 均值</span>
              <strong class="${report.backtest.fwd20dAvgPct >= 0 ? "text-up" : "text-down"}">${
          report.backtest.fwd20dWinRatePct
        }% · ${report.backtest.fwd20dAvgPct >= 0 ? "+" : ""}${report.backtest.fwd20dAvgPct.toFixed(2)}%</strong>
            </div>
            <div class="bt-cell">
              <span>样本期最大回撤</span>
              <strong class="text-down">-${report.backtest.maxDrawdown260dPct.toFixed(1)}%</strong>
            </div>
            <div class="bt-cell">
              <span>年化实现波动率</span>
              <strong>${report.backtest.realizedVolAnnualPct.toFixed(1)}%</strong>
            </div>
          </div>
        </section>
      `
      : "";

    const html = `
        <!-- Executive Overview Banner -->
        <section class="overview-banner">
          <div class="overview-radar-col">
            <div class="section-eyebrow">五维共振雷达</div>
            ${buildRadarSvg(report.dimensions)}
          </div>

          <div class="overview-center-col">
            <div class="overview-top-row">
              <div>
                <div class="section-eyebrow">五维全景量化研判</div>
                <div class="composite-row">
                  <strong class="composite-score mono" style="color:${scoreColor(report.compositeScore)}">${report.compositeScore}</strong>
                  <span class="composite-denom mono">/ 100</span>
                  <span class="stance-pill lg ${stanceClass(report.compositeStance)}">${escapeHtml(report.compositeStanceLabel)}</span>
                  <span class="regime-pill">${escapeHtml(report.marketRegime)}</span>
                </div>
              </div>
              <div class="overview-actions">
                ${cachePillHtml}
                <span class="updated-meta mono">更新 ${formatClock(report.generatedAtMs)} · 覆盖 ${report.dataCoveragePct}%</span>
                <button type="button" class="ghost-btn ai-jump-btn" id="btn-ask-ai-report" title="将当前五维报告带入 AI 决策进行深度解读">✦ AI 解读</button>
                <button type="button" class="gold-btn refresh-btn" id="btn-refresh-analysis" ${
                  this.isLoading ? "disabled" : ""
                }>${this.isLoading ? "正在更新..." : "刷新分析"}</button>
              </div>
            </div>

            <div class="meter-wrap">
              <div class="meter-track">
                <div class="meter-marker" style="left:${report.compositeScore}%"></div>
              </div>
              <div class="meter-labels">
                <span>强烈看空 (0)</span>
                <span>中性震荡 (50)</span>
                <span>强烈看多 (100)</span>
              </div>
            </div>

            <p class="executive-summary">${escapeHtml(report.executiveSummary)}</p>

            ${macroStripHtml}
          </div>

          <div class="overview-bars-col">
            <div class="section-eyebrow">五维得分明细（点击直达）</div>
            <div class="overview-dim-list">${dimScoreBars}</div>
          </div>
        </section>

        ${backtestHtml}

        <!-- Section 1: 3-Horizon Investment Advice -->
        <section class="analysis-section">
          <div class="section-header">
            <div>
              <h2>分周期操作建议</h2>
              <p>按短期、中长期、长期差异化权重测算，参考点位随顶部计价单位（${escapeHtml(
                this.handlers.getUnitLabel()
              )}）自动实时折算</p>
            </div>
            <div class="section-header-right">
              <button type="button" class="ghost-btn" id="btn-jump-overlays">在主图叠加技术位 →</button>
            </div>
          </div>

          <div class="horizons-grid">
            ${renderHorizonCard(report.horizons.short, this.handlers)}
            ${renderHorizonCard(report.horizons.mediumLong, this.handlers)}
            ${renderHorizonCard(report.horizons.long, this.handlers)}
          </div>
        </section>

        <!-- Section 2: 5-Dimension Deep-Dive -->
        <section class="analysis-section">
          <div class="section-header">
            <div>
              <h2>五维深度分析拆解</h2>
              <p>基本面 · 技术面 · 资金面 · 政策面 · 消息面全指标透明归因</p>
            </div>
            <div class="segmented compact" id="dim-filter-switch" role="group" aria-label="维度筛选">
              ${(
                [
                  ["all", "全景五维"],
                  ["fundamental", "基本面"],
                  ["technical", "技术面"],
                  ["capital", "资金面"],
                  ["policy", "政策面"],
                  ["news", "消息面"],
                ] as [DimensionFilter, string][]
              )
                .map(
                  ([key, label]) =>
                    `<button type="button" class="seg-btn ${
                      this.activeDimFilter === key ? "active" : ""
                    }" data-dim-filter="${key}" aria-pressed="${
                      this.activeDimFilter === key ? "true" : "false"
                    }">${label}</button>`
                )
                .join("")}
            </div>
          </div>

          <div class="dimensions-grid ${this.activeDimFilter !== "all" ? "single-col" : ""}">
            ${visibleDims
              .map((k) =>
                renderDimensionCard(
                  report.dimensions[k],
                  report,
                  customEvents,
                  this.activeNewsFilter,
                  this.handlers,
                  this.activeDimFilter !== "all" || k === "news"
                )
              )
              .join("")}
          </div>
        </section>

        <div class="analysis-footer-meta">
          <div class="health-strip" aria-label="数据源状态">
            <span class="health-strip-label">行情与宏观数据源</span>
            ${healthPills}
          </div>
          <div class="analysis-disclaimer">
            <strong>风险提示：</strong>以上五维评分与分周期建议由实时行情、宏观利率与财经资讯自动测算生成，仅供研究与复盘参考，不构成投资建议或收益承诺。黄金受宏观政策与突发事件影响较大，请结合自身风险承受能力合理控制仓位。
          </div>
        </div>
    `;

    this.contentRoot.innerHTML = html;

    // Restore scroll positions & form state cleanly
    if (prevScrollTop > 0) {
      this.scrollRoot.scrollTop = prevScrollTop;
    }
    if (prevNewsScrollTop > 0) {
      const nextNewsList = this.contentRoot.querySelector<HTMLElement>(".news-feed-list");
      if (nextNewsList) nextNewsList.scrollTop = prevNewsScrollTop;
    }
    const nextSelect = this.contentRoot.querySelector<HTMLSelectElement>("#custom-event-type");
    if (nextSelect && savedSelectValue) {
      nextSelect.value = savedSelectValue;
    }
    if (preserveInput && savedInputValue) {
      const nextInput = this.contentRoot.querySelector<HTMLInputElement>("#custom-event-input");
      if (nextInput) {
        nextInput.value = savedInputValue;
        if (wasInputFocused) {
          nextInput.focus({ preventScroll: true });
          if (savedSelStart !== null && savedSelEnd !== null) {
            nextInput.setSelectionRange(savedSelStart, savedSelEnd);
          }
        }
      }
    }
  }

  private bindDelegatedEvents(): void {
    this.container.addEventListener("click", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (!target) return;

      // Refresh button
      if (target.closest("#btn-refresh-analysis")) {
        this.handlers.onRefresh();
        return;
      }

      // Ask AI to interpret current 5D report
      if (target.closest("#btn-ask-ai-report")) {
        this.handlers.onAskAiInterpret();
        return;
      }

      // Apply chart overlays buttons
      if (target.closest("#btn-show-overlays") || target.closest("#btn-jump-overlays")) {
        this.handlers.onApplyChartOverlays();
        return;
      }

      // Dimension filter switch
      const dimFilterBtn = target.closest<HTMLButtonElement>("[data-dim-filter]");
      if (dimFilterBtn) {
        const next = dimFilterBtn.dataset.dimFilter as DimensionFilter;
        if (next && next !== this.activeDimFilter) {
          this.activeDimFilter = next;
          if (this.lastReport) this.render(this.lastReport, this.lastCustomEvents);
        }
        return;
      }

      // Overview dimension bar jump
      const jumpBtn = target.closest<HTMLButtonElement>("[data-jump-dim]");
      if (jumpBtn) {
        const dimKey = jumpBtn.dataset.jumpDim as DimensionKey;
        if (dimKey) {
          if (this.activeDimFilter !== "all" && this.activeDimFilter !== dimKey) {
            this.activeDimFilter = dimKey;
            if (this.lastReport) this.render(this.lastReport, this.lastCustomEvents);
          }
          const card = this.container.querySelector(`#dim-card-${dimKey}`);
          if (card) {
            card.scrollIntoView({ behavior: "smooth", block: "start" });
            card.classList.add("pulse-highlight");
            window.setTimeout(() => card.classList.remove("pulse-highlight"), 1200);
          }
        }
        return;
      }

      // News filter tabs
      const newsFilterBtn = target.closest<HTMLButtonElement>("[data-news-filter]");
      if (newsFilterBtn) {
        const next = newsFilterBtn.dataset.newsFilter as NewsFilter;
        if (next && next !== this.activeNewsFilter) {
          this.activeNewsFilter = next;
          if (this.lastReport) this.render(this.lastReport, this.lastCustomEvents);
        }
        return;
      }

      // Quick price alert from advice card
      const alertBtn = target.closest<HTMLButtonElement>("[data-alert-usd]");
      if (alertBtn) {
        const usd = Number(alertBtn.dataset.alertUsd);
        const dir = alertBtn.dataset.alertDir === "below" ? "below" : "above";
        if (Number.isFinite(usd) && usd > 0) {
          this.handlers.onSetAlertFromPrice(usd, dir);
        }
        return;
      }

      // Add custom scenario event
      if (target.closest("#btn-add-custom")) {
        const input = this.contentRoot.querySelector<HTMLInputElement>("#custom-event-input");
        const sel = this.contentRoot.querySelector<HTMLSelectElement>("#custom-event-type");
        const text = input?.value.trim() ?? "";
        if (text.length >= 2) {
          const feedType = sel?.value === "policy" ? "policy" : "news";
          if (input) input.value = "";
          this.handlers.onAddCustomEvent(text, feedType);
        }
        return;
      }

      // Preset scenario button
      const presetBtn = target.closest<HTMLButtonElement>("[data-preset-idx]");
      if (presetBtn) {
        const idx = Number(presetBtn.dataset.presetIdx);
        const preset = PRESET_SCENARIO_EVENTS[idx];
        if (preset) {
          this.handlers.onAddCustomEvent(preset.title, preset.feedType);
        }
        return;
      }

      // Remove single custom event
      const removeBtn = target.closest<HTMLButtonElement>("[data-remove-custom]");
      if (removeBtn) {
        evt.stopPropagation();
        const id = removeBtn.dataset.removeCustom;
        if (id) this.handlers.onRemoveCustomEvent(id);
        return;
      }

      // Tappable glossary / macro event explanation (mobile bottom-sheet & desktop modal)
      const glossaryBtn = target.closest<HTMLElement>("[data-glossary-title]");
      if (glossaryBtn) {
        evt.stopPropagation();
        const title = glossaryBtn.dataset.glossaryTitle ?? "指标解读";
        const desc = glossaryBtn.dataset.glossaryDesc ?? "";
        const badge = glossaryBtn.dataset.glossaryBadge ?? "指标说明";
        if (desc) {
          this.openGlossaryModal(title, desc, badge);
        }
        return;
      }

      // Open news detail modal when clicking any news card
      const newsCard = target.closest<HTMLElement>("[data-open-news-id]");
      if (newsCard && this.lastReport) {
        evt.preventDefault();
        const id = newsCard.dataset.openNewsId;
        const found = this.lastReport.scoredHeadlines.find((h) => h.id === id);
        if (found) {
          this.openNewsModal(found);
        }
        return;
      }

      // Close modal on close button or backdrop click
      if (
        target === this.modalRoot ||
        target.closest("#btn-close-news-modal") ||
        target.closest("#btn-close-news-modal-foot")
      ) {
        this.closeNewsModal();
        return;
      }

      // Open external article in OS default browser via Tauri command
      const openExtBtn = target.closest<HTMLButtonElement>("#btn-open-news-ext");
      if (openExtBtn) {
        const url = openExtBtn.dataset.url;
        if (url) {
          openExtBtn.disabled = true;
          openExtBtn.textContent = "正在唤起浏览器...";
          Promise.resolve(this.handlers.onOpenExternalUrl(url))
            .then(() => {
              openExtBtn.textContent = "已在浏览器打开 ✓";
              window.setTimeout(() => {
                openExtBtn.disabled = false;
                openExtBtn.textContent = "在默认浏览器打开原文 ↗";
              }, 1600);
            })
            .catch(() => {
              openExtBtn.disabled = false;
              openExtBtn.textContent = "打开失败，请点击复制链接";
            });
        }
        return;
      }

      // Copy URL to clipboard
      const copyBtn = target.closest<HTMLButtonElement>("#btn-copy-news-url");
      if (copyBtn) {
        const url = copyBtn.dataset.url ?? "";
        if (url && navigator.clipboard) {
          void navigator.clipboard.writeText(url).then(() => {
            copyBtn.textContent = "已复制 ✓";
            window.setTimeout(() => {
              copyBtn.textContent = "复制链接";
            }, 1400);
          });
        }
        return;
      }

      // Clear all custom events
      if (target.closest("#btn-clear-custom")) {
        this.handlers.onClearCustomEvents();
        return;
      }
    });

    // Enter key submits custom scenario input or opens focused news card
    this.container.addEventListener("keydown", (evt) => {
      const target = evt.target as HTMLElement | null;
      if (target?.id === "custom-event-input" && evt.key === "Enter") {
        evt.preventDefault();
        const input = target as HTMLInputElement;
        const sel = this.contentRoot.querySelector<HTMLSelectElement>("#custom-event-type");
        const text = input.value.trim();
        if (text.length >= 2) {
          const feedType = sel?.value === "policy" ? "policy" : "news";
          input.value = "";
          this.handlers.onAddCustomEvent(text, feedType);
        }
        return;
      }
      if ((evt.key === "Enter" || evt.key === " ") && target?.dataset.openNewsId && this.lastReport) {
        evt.preventDefault();
        const found = this.lastReport.scoredHeadlines.find((h) => h.id === target.dataset.openNewsId);
        if (found) this.openNewsModal(found);
      }
    });
  }
}
