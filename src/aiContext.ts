import { getUpcomingMacroEvents } from "./macroCalendar";
import { CHANNEL_META, HORIZON_META, cnyPerGramToUsd } from "./tradeAdvisorEngine";
import type {
  AiExtractedAction,
  AiModelProfile,
  AiProviderType,
  BookQuote,
  DomesticBenchmarkMetrics,
  FeedSource,
  FullAnalysisReport,
  FxRateResponse,
  PriceUnit,
  Ticker24h,
  TradeAdvicePlan,
  UserPortfolio,
} from "./types";

const GRAMS_PER_TROY_OUNCE = 31.1034768;

export interface AiProviderPreset {
  id: string;
  label: string;
  provider: AiProviderType;
  baseUrl: string;
  defaultModel: string;
  keyRequired: boolean;
  hint: string;
}

export const AI_PROVIDER_PRESETS: AiProviderPreset[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    provider: "openai_compat",
    baseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-chat",
    keyRequired: true,
    hint: "支持 deepseek-chat / deepseek-reasoner（自动折叠展示推理链）",
  },
  {
    id: "openai",
    label: "OpenAI",
    provider: "openai_compat",
    baseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    keyRequired: true,
    hint: "支持 GPT-4.1 / GPT-4o / o3-mini 等模型",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    provider: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-2.5-flash",
    keyRequired: true,
    hint: "Google AI Studio 原生协议，支持 gemini-2.5-flash / gemini-2.5-pro",
  },
  {
    id: "anthropic",
    label: "Claude (Anthropic)",
    provider: "anthropic",
    baseUrl: "https://api.anthropic.com",
    defaultModel: "claude-sonnet-4-20250514",
    keyRequired: true,
    hint: "Anthropic 原生 Messages API",
  },
  {
    id: "dashscope",
    label: "通义千问 (百炼)",
    provider: "openai_compat",
    baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen-plus",
    keyRequired: true,
    hint: "阿里云百炼 OpenAI 兼容接口（qwen-plus / qwen-max / qwq-plus）",
  },
  {
    id: "siliconflow",
    label: "硅基流动 SiliconFlow",
    provider: "openai_compat",
    baseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "deepseek-ai/DeepSeek-V3",
    keyRequired: true,
    hint: "国内高速聚合平台，支持 DeepSeek-V3/R1、Qwen2.5 等",
  },
  {
    id: "zhipu",
    label: "智谱 GLM",
    provider: "openai_compat",
    baseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-4-plus",
    keyRequired: true,
    hint: "智谱清言开放平台 GLM-4 系列",
  },
  {
    id: "kimi",
    label: "Moonshot Kimi",
    provider: "openai_compat",
    baseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "moonshot-v1-8k",
    keyRequired: true,
    hint: "月之暗面 Kimi API",
  },
  {
    id: "ollama",
    label: "本地 Ollama",
    provider: "openai_compat",
    baseUrl: "http://localhost:11434/v1",
    defaultModel: "qwen2.5:14b",
    keyRequired: false,
    hint: "本机离线运行，无需密钥（需先启动 Ollama 服务）",
  },
  {
    id: "custom",
    label: "自定义服务",
    provider: "openai_compat",
    baseUrl: "https://",
    defaultModel: "",
    keyRequired: false,
    hint: "兼容 OpenAI / Gemini / Claude 协议的自建或第三方中转地址",
  },
];

export interface QuickDecisionPrompt {
  id: string;
  tag: string;
  label: string;
  prompt: string;
}

export const QUICK_DECISION_PROMPTS: QuickDecisionPrompt[] = [
  {
    id: "interpret_5d",
    tag: "择时",
    label: "现在适合买黄金吗？",
    prompt:
      "结合当前实时金价与五维行情，帮我分析：1）目前金价处于什么位置，适合买入、等待还是观望？2）主导当前涨跌的 3 个核心原因是什么？3）接下来重点盯紧哪几个价位或信号？",
  },
  {
    id: "trade_plan",
    tag: "规划",
    label: "短中长期怎么分批配置？",
    prompt:
      "结合当前金价与市场趋势，请用清晰的表格分别给出短期（1–2周）、中长期（数月至1年）、长期（1–5年）的操作方案：分批买入区间、止盈目标、防守参考位与建议配置比例。",
  },
  {
    id: "my_position_plan",
    tag: "持仓",
    label: "结合我的持仓，何时何价买卖？",
    prompt:
      "结合我当前的黄金持仓（克数、均价、可用资金、投资渠道与持有周期）与此刻实时金价，告诉我：1）现在最适合买入、卖出还是观望，具体什么价位动手？2）按保守、稳健、激进三种风格，分别建议操作多少克、挂什么价位、止盈止损设在哪以及预期盈亏。",
  },
  {
    id: "position_playbook",
    tag: "应对",
    label: "空仓 / 被套 / 盈利怎么操作？",
    prompt:
      "结合当前盘面，分别针对空仓观望、高位被套、已有浮盈三种情况给出具体操作建议：当下优先做什么，涨到或跌到哪些关键价位再执行动作。",
  },
  {
    id: "cny_timing",
    tag: "渠道",
    label: "积存金 / ETF / 金条怎么选？",
    prompt:
      "结合当前人民币克价与汇率水平，评估现在是否适合分批定投，并对比银行积存金、黄金 ETF 与实物金条的交易成本、流动性与适用场景。",
  },
  {
    id: "stress_test",
    tag: "风控",
    label: "当下买黄金最大的风险是什么？",
    prompt:
      "如果现在买入或继续持有黄金，未来几周最可能引发金价回调的 3 个核心风险是什么？应如何提前设置止损或控制仓位做好防护？",
  },
  {
    id: "divergence",
    tag: "分歧",
    label: "多空指标分歧时该怎么看？",
    prompt:
      "当前五维数据中不同维度的方向存在分歧，请拆解眼下推动金价上涨与压制金价的主要力量分别是什么，遇到这种分化时应以哪个周期和信号为主？",
  },
];

export function createDefaultProfile(): AiModelProfile {
  return {
    id: "profile_default",
    name: "DeepSeek 默认配置",
    presetId: "deepseek",
    provider: "openai_compat",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "",
    model: "deepseek-chat",
    temperature: 0.35,
    maxTokens: 3072,
    customInstruction: "",
  };
}

export interface LiveMarketSnapshotInput {
  source: FeedSource;
  activeUnit: PriceUnit;
  livePriceUsd: number | null;
  fxInfo: FxRateResponse;
  latestTicker: Ticker24h | null;
  latestBook: BookQuote | null;
  report: FullAnalysisReport | null;
  portfolio?: UserPortfolio | null;
  tradePlan?: TradeAdvicePlan | null;
  domesticMetrics?: DomesticBenchmarkMetrics | null;
}

export function buildMarketContextSnapshot(input: LiveMarketSnapshotInput): string {
  const { source, activeUnit, livePriceUsd, fxInfo, latestTicker, latestBook, report } = input;
  const dm = input.domesticMetrics ?? report?.domesticMetrics ?? null;
  const priceUsd = livePriceUsd ?? dm?.xauSpotUsd ?? report?.currentPriceUsd ?? null;
  const fx = dm?.usdCnh && dm.usdCnh > 4 ? dm.usdCnh : fxInfo.rate > 0 ? fxInfo.rate : 7.15;
  const prem =
    input.portfolio && Number.isFinite(input.portfolio.domesticPremiumCnyG)
      ? input.portfolio.domesticPremiumCnyG
      : dm?.sgePremiumCnyG ?? 0;
  const toCnyG = (usd: number) => (usd * fx) / GRAMS_PER_TROY_OUNCE + prem;
  const fmtDual = (usd: number) => `¥${toCnyG(usd).toFixed(2)}/克 ($${usd.toFixed(2)}/oz)`;

  const srcDesc =
    source === "sge_spot"
      ? "沪伦现货直连（上海金 Au99.99 + 伦敦现货金 XAU/USD）"
      : source === "binance"
      ? "24H 连续黄金行情参考 (PAXG)"
      : "24H 连续黄金行情参考 (XAUT)";

  const lines: string[] = [];
  lines.push(`# Gold Pulse 实时黄金市场与国内积存金/ETF研判快照`);
  lines.push(`- 采样时间：${new Date().toLocaleString("zh-CN", { hour12: false })}`);
  lines.push(`- 行情数据源：${srcDesc}`);
  lines.push(`- 用户当前界面单位偏好：${activeUnit === "cny_g" ? "人民币 元/克" : "美元 USD/盎司"}`);
  lines.push(`- 实时人民币汇率 (${fxInfo.pair})：${fx.toFixed(4)} (${fxInfo.provider})`);

  if (priceUsd !== null && priceUsd > 0) {
    lines.push(`- 当前实时基准金价：${fmtDual(priceUsd)}`);
  }
  if (dm) {
    lines.push(`\n## 国内黄金基准与交易时段状态（积存金 / 黄金ETF / 实物金核心锚点）`);
    lines.push(
      `- ${dm.sgeActiveLabel}：¥${dm.sgeActivePriceCnyG.toFixed(2)}/克（Au99.99 涨跌 ${
        dm.au9999ChangePct >= 0 ? "+" : ""
      }${dm.au9999ChangePct.toFixed(2)}% · ${dm.sgeSessionText}）`
    );
    lines.push(
      `- 国际金实时折算克价：¥${dm.intlParityCnyG.toFixed(2)}/克 | 沪伦金境内外溢价：${
        dm.sgePremiumCnyG >= 0 ? "+" : ""
      }¥${dm.sgePremiumCnyG.toFixed(2)}/克（${dm.sgePremiumPct >= 0 ? "+" : ""}${dm.sgePremiumPct.toFixed(
        2
      )}% · ${dm.premiumLabel}）`
    );
    if (!dm.sgeIsOpen) {
      lines.push(
        `- 国内休市期间外盘变动：${dm.offHoursMovePct >= 0 ? "+" : ""}${dm.offHoursMovePct.toFixed(
          2
        )}%（${dm.offHoursDeltaCnyG >= 0 ? "+" : ""}¥${dm.offHoursDeltaCnyG.toFixed(
          2
        )}/克）→ 下一时段上海金/积存金预估开盘价 ≈ ¥${dm.impliedOpenCnyG.toFixed(2)}/克`
      );
    }
    if (dm.etf518880Price > 0) {
      lines.push(
        `- 华安黄金ETF (518880)：¥${dm.etf518880Price.toFixed(3)}（${
          dm.etf518880ChangePct >= 0 ? "+" : ""
        }${dm.etf518880ChangePct.toFixed(2)}% · 成交 ${dm.etf518880TurnoverYi.toFixed(1)}亿元 · ${
          dm.etfSessionText
        }${
          !dm.etfIsOpen && Math.abs(dm.etfImpliedOpenPct) >= 0.05
            ? ` · 下一交易日预估开盘 ${dm.etfImpliedOpenPct >= 0 ? "+" : ""}${dm.etfImpliedOpenPct.toFixed(2)}%`
            : ""
        }）`
      );
    }
    if (dm.cnEtfTotalAumYi !== null) {
      lines.push(
        `- 国内四大场内黄金ETF合计规模：约 ${dm.cnEtfTotalAumYi.toFixed(1)} 亿元${
          dm.cnEtfTotalTonnes !== null ? `（折合持金约 ${dm.cnEtfTotalTonnes.toFixed(1)} 吨）` : ""
        }${dm.spdrGldTonnes !== null ? ` | 全球最大黄金ETF (SPDR GLD) 持金约 ${dm.spdrGldTonnes.toFixed(0)} 吨` : ""}`
      );
    }
    lines.push(`- 银行积存金时段参考：${dm.bankSessionText}`);
  }
  if (latestTicker) {
    lines.push(
      `- 24H 国际波动区间：涨跌 ${latestTicker.changePct24h >= 0 ? "+" : ""}${latestTicker.changePct24h.toFixed(
        2
      )}%，最高 ${fmtDual(latestTicker.high24h)}，最低 ${fmtDual(latestTicker.low24h)}`
    );
  }
  if (latestBook && source !== "sge_spot") {
    lines.push(
      `- 24H 连续盘口：买一 $${latestBook.bid.toFixed(2)} / 卖一 $${latestBook.ask.toFixed(
        2
      )}，点差 $${latestBook.spread.toFixed(2)}`
    );
  }

  if (!report) {
    lines.push(`\n> 注：五维量化报告仍在加载中，当前仅附带实时盘口与现价。`);
  } else {
    lines.push(`\n## 五维综合研判`);
  lines.push(
    `- 综合得分：${report.compositeScore}/100（${report.compositeStanceLabel} · ${report.marketRegime} · 数据源覆盖率 ${report.dataCoveragePct}%）`
  );
  lines.push(`- 综合摘要：${report.executiveSummary}`);

  const dimOrder = ["fundamental", "technical", "capital", "policy", "news"] as const;
  for (const key of dimOrder) {
    const d = report.dimensions[key];
    lines.push(`\n### ${d.title}：${d.score}/100（${d.stanceLabel}，置信度 ${d.confidence}%）`);
    lines.push(`- 结论：${d.summary}`);
    if (d.metrics.length > 0) {
      lines.push(
        `- 核心指标：${d.metrics.map((m) => `${m.label}=${m.valueText}(${m.subText})`).join("；")}`
      );
    }
    if (d.factors.length > 0) {
      const topFactors = d.factors
        .slice(0, 4)
        .map((f) => `${f.name}[${f.impact > 0 ? "+" : ""}${f.impact}]: ${f.value}`)
        .join(" | ");
      lines.push(`- 主要归因：${topFactors}`);
    }
  }

  if (report.multiTimeframe.length > 0) {
    lines.push(`\n## 多周期技术矩阵（含关键均线与波动率）`);
    const alignMap = {
      bullish_stack: "多头排列",
      bearish_stack: "空头排列",
      mixed: "均线交织",
    };
    for (const tf of report.multiTimeframe) {
      const maParts = [
        tf.ma20 !== null ? `MA20=${fmtDual(tf.ma20)}` : "",
        tf.ma60 !== null ? `MA60=${fmtDual(tf.ma60)}` : "",
        tf.ma200 !== null ? `MA200=${fmtDual(tf.ma200)}` : "",
      ].filter(Boolean);
      lines.push(
        `- ${tf.label}：评分 ${tf.score}/100（${tf.trendLabel} · ${alignMap[tf.maAlignment]}），RSI(14)=${
          tf.rsi14?.toFixed(1) ?? "--"
        }，KDJ_J=${tf.kdjJ?.toFixed(0) ?? "--"}，MACD=${tf.macdCross}(DIF ${
          tf.macdDif?.toFixed(2) ?? "--"
        }/DEA ${tf.macdDea?.toFixed(2) ?? "--"})，布林%B=${
          tf.bollPercentB !== null ? `${(tf.bollPercentB * 100).toFixed(0)}%` : "--"
        }(带宽${tf.bollBandwidthPct?.toFixed(2) ?? "--"}%)，ATR=${
          tf.atr14 !== null ? `$${tf.atr14.toFixed(2)}(${tf.atrPct?.toFixed(2) ?? "--"}%)` : "--"
        }${maParts.length > 0 ? `；${maParts.join("，")}` : ""}`
      );
    }
  }

  if (report.keyLevels) {
    const kl = report.keyLevels;
    lines.push(`\n## 关键价位与历史分位（双单位精确换算，1金衡盎司=31.1035克）`);
    lines.push(
      `- S2强支撑：${fmtDual(kl.s2)} | S1支撑：${fmtDual(kl.s1)} | Pivot中枢：${fmtDual(kl.pivot)} | R1阻力：${fmtDual(kl.r1)} | R2强阻力：${fmtDual(kl.r2)}`
    );
    lines.push(`- 近20日区间：低 ${fmtDual(kl.low20d)} ~ 高 ${fmtDual(kl.high20d)}`);
    lines.push(
      `- 52周区间：低 ${fmtDual(kl.low52w)} ~ 高 ${fmtDual(kl.high52w)}（当前分位 ${kl.percentile52w.toFixed(0)}%${
        kl.biasMa20Pct !== null ? `，偏离MA20 ${kl.biasMa20Pct >= 0 ? "+" : ""}${kl.biasMa20Pct.toFixed(1)}%` : ""
      }${
        kl.biasMa200Pct !== null ? `，偏离200日年线 ${kl.biasMa200Pct >= 0 ? "+" : ""}${kl.biasMa200Pct.toFixed(1)}%` : ""
      }）`
    );
  }

  const cf = report.capitalFlow;
  const cfParts = [
    cf.sgePremiumCnyG !== null ? `沪伦金溢价=${cf.sgePremiumCnyG >= 0 ? "+" : ""}${cf.sgePremiumCnyG.toFixed(2)}元/克` : "",
    cf.cnEtfTotalAumYi !== null ? `国内四大黄金ETF规模=${cf.cnEtfTotalAumYi.toFixed(1)}亿元` : "",
    cf.cnEtfVolumeRatio !== null ? `国内ETF量比=${cf.cnEtfVolumeRatio.toFixed(2)}x` : "",
    cf.spdrGldTonnes !== null ? `SPDR_GLD持仓≈${cf.spdrGldTonnes.toFixed(0)}吨` : "",
    cf.volumeRatio20d !== null ? `日线量比=${cf.volumeRatio20d.toFixed(2)}x` : "",
    cf.buyRatio24h !== null ? `24H场外主买占比=${cf.buyRatio24h.toFixed(1)}%` : "",
  ].filter(Boolean);
  if (cfParts.length > 0) {
    lines.push(`\n## 黄金资金面结构明细`);
    lines.push(`- ${cfParts.join(" | ")}`);
  }

  lines.push(`\n## 系统内置三周期量化建议基准（供独立交叉校验，不必盲从）`);
  for (const hKey of ["short", "mediumLong", "long"] as const) {
    const h = report.horizons[hKey];
    const entry = h.entryZoneUsd ? `${fmtDual(h.entryZoneUsd[0])} ~ ${fmtDual(h.entryZoneUsd[1])}` : "--";
    const target = h.targetZoneUsd ? `${fmtDual(h.targetZoneUsd[0])} ~ ${fmtDual(h.targetZoneUsd[1])}` : "--";
    const stop = h.stopLossUsd !== null ? fmtDual(h.stopLossUsd) : "年度再平衡";
    lines.push(
      `- ${h.title}(${h.timeframe})：${h.stanceLabel} ${h.score}/100 (置信度${h.confidence}%) | 策略：${h.actionHeadline} | 建议仓位：${h.positionRange} | 低吸区：${entry} | 目标区：${target} | 止损/纪律：${stop}`
    );
  }

  if (report.scoredHeadlines.length > 0) {
    lines.push(`\n## 最新关键财经与政策快讯（含用户情景推演）`);
    for (const h of report.scoredHeadlines.slice(0, 8)) {
      const sign = h.sentimentScore > 0 ? "+" : "";
      lines.push(
        `- [${h.category} | 情绪${sign}${h.sentimentScore}${h.isCustom ? " | 用户情景推演" : ""}] ${h.title}（${h.source}）`
      );
    }
  }

    if (report.sourceHealth.length > 0) {
      const okList = report.sourceHealth.filter((s) => s.ok).map((s) => s.name);
      const offList = report.sourceHealth.filter((s) => !s.ok).map((s) => s.name);
      lines.push(`\n## 数据源覆盖状态（请勿编造离线源的数据）`);
      lines.push(`- 已实时接入(${okList.length})：${okList.join("、") || "无"}`);
      if (offList.length > 0) {
        lines.push(`- 暂未接入/数据缺口(${offList.length})：${offList.join("、")}`);
      }
    }
  }

  if (input.portfolio) {
    const p = input.portfolio;
    const chLabel = CHANNEL_META[p.channel]?.label ?? p.channel;
    const hzLabel = HORIZON_META[p.holdingHorizon]?.label ?? p.holdingHorizon;
    lines.push(`\n## 用户当前黄金持仓档案（重要：请务必基于此真实仓位给出具体克数、价位与盈亏测算）`);
    if (Math.abs(p.domesticPremiumCnyG ?? 0) >= 0.01) {
      lines.push(
        `- 国内渠道内外盘溢价校准：${p.domesticPremiumCnyG > 0 ? "+" : ""}${p.domesticPremiumCnyG.toFixed(
          2
        )} 元/克（已计入当前人民币克价参考）`
      );
    }
    if (input.tradePlan) {
      const d = input.tradePlan.diagnosis;
      if (d.hasPosition) {
        lines.push(
          `- 当前持仓：${d.grams.toFixed(2)} 克 | 持仓均价：¥${d.avgCostCnyG.toFixed(2)}/克（折合 $${d.avgCostUsdOz.toFixed(
            2
          )}/oz）`
        );
        lines.push(
          `- 投入总成本：¥${d.costTotalCny.toFixed(0)} | 当前市值：¥${d.marketValueCny.toFixed(0)} | 浮动盈亏：${
            d.unrealizedPnlCny >= 0 ? "+" : ""
          }¥${d.unrealizedPnlCny.toFixed(0)}（${d.unrealizedPnlPct >= 0 ? "+" : ""}${d.unrealizedPnlPct.toFixed(
            2
          )}%，状态：${d.stateLabel}）`
        );
        lines.push(
          `- 含费保本价（按 ${chLabel} 单克交易摩擦约 ¥${(d.estimatedFeeCnyG ?? 0).toFixed(
            2
          )}/克 · ${d.estimatedFeeRatePct.toFixed(2)}%）：¥${d.breakevenPriceCnyG.toFixed(
            2
          )}/克 | 仓位占比：${d.allocationPct.toFixed(1)}%`
        );
      } else {
        lines.push(`- 当前持仓：0 克（空仓待机）`);
      }
      lines.push(
        `- 可用备选资金：¥${d.availableCashCny.toFixed(0)} | 投资渠道：${chLabel} | 目标持有周期：${hzLabel}`
      );
      if (p.note.trim()) {
        lines.push(`- 用户备注/纪律：${p.note.trim()}`);
      }
      lines.push(`\n### 本地量化三档风控策略参考（供交叉校验与深度细化）`);
      lines.push(`- 综合主建议：${input.tradePlan.primaryActionLabel} — ${input.tradePlan.primaryHeadline}`);
      for (const tierKey of ["conservative", "balanced", "aggressive"] as const) {
        const s = input.tradePlan.strategies[tierKey];
        const buyTxt = s.buyZoneCnyG
          ? `¥${s.buyZoneCnyG[0].toFixed(2)}~¥${s.buyZoneCnyG[1].toFixed(2)}/克`
          : "暂不加仓";
        lines.push(
          `- ${s.title}(${s.riskTag})：${s.actionLabel}（约 ${s.suggestedGrams.toFixed(
            2
          )}g / ¥${s.suggestedAmountCny.toFixed(0)}）| 买点区 ${buyTxt} | 止盈 T1 ¥${s.sellTarget1CnyG.toFixed(
            2
          )} / T2 ¥${s.sellTarget2CnyG.toFixed(2)} | 止损 ¥${s.stopLossCnyG.toFixed(2)} | 预测基准盈亏 ${
            s.scenarios.base.projectedPnlCny >= 0 ? "+" : ""
          }¥${s.scenarios.base.projectedPnlCny.toFixed(0)}(${s.scenarios.base.projectedReturnPct}%)，止损回撤 ¥${s.scenarios.pessimistic.projectedPnlCny.toFixed(
            0
          )}`
        );
      }
    } else {
      lines.push(
        `- 持仓：${p.grams.toFixed(2)}g @ ¥${p.avgCostCnyG.toFixed(2)}/克 | 可用资金 ¥${p.availableCashCny.toFixed(
          0
        )} | 渠道：${chLabel} | 周期：${hzLabel}`
      );
    }
  }

  const upcomingEvents = report?.calendarEvents ?? getUpcomingMacroEvents(Date.now(), 4);
  if (upcomingEvents.length > 0) {
    lines.push(`\n## 重点宏观财经日历（含官方排期与预期值）`);
    for (const ev of upcomingEvents.slice(0, 5)) {
      const valMeta = [
        ev.actual ? `公布值=${ev.actual}` : "",
        ev.forecast ? `预测=${ev.forecast}` : "",
        ev.previous ? `前值=${ev.previous}` : "",
      ]
        .filter(Boolean)
        .join("，");
      lines.push(
        `- [${
          ev.released
            ? "已公布"
            : ev.imminent
            ? "即将公布·高波动预警"
            : ev.impact === "high"
            ? "高影响"
            : "中影响"
        }] ${ev.name}（${ev.countdownText}${valMeta ? ` | ${valMeta}` : ""}）：${ev.goldTip}`
      );
    }
  }

  return lines.join("\n");
}

/** Strips optional structured ```gold-actions``` block from rendered prose. */
export function stripAiActionsBlock(content: string): string {
  return content.replace(/```gold-actions[\s\S]*?```/gi, "").trim();
}

/**
 * Extracts concrete actionable price levels (Buy / Take-Profit / Stop-Loss) from an AI reply,
 * supporting both structured ```gold-actions``` JSON and natural Chinese/USD prose with strict sanity bounds.
 */
export function extractAiPriceActions(
  content: string,
  fxRate: number,
  premiumCnyG: number,
  spotUsd: number | null
): AiExtractedAction | null {
  if (!content || !spotUsd || spotUsd <= 100) return null;
  const fx = fxRate > 0 ? fxRate : 7.2;
  const spotCny = (spotUsd * fx) / GRAMS_PER_TROY_OUNCE + (Number.isFinite(premiumCnyG) ? premiumCnyG : 0);

  const validUsd = (v: number): number | undefined =>
    Number.isFinite(v) && v >= spotUsd * 0.75 && v <= spotUsd * 1.28 ? Math.round(v * 100) / 100 : undefined;
  const validCny = (v: number): number | undefined =>
    Number.isFinite(v) && v >= spotCny * 0.75 && v <= spotCny * 1.28 ? Math.round(v * 100) / 100 : undefined;

  const out: AiExtractedAction = {};

  // 1) Try structured ```gold-actions { ... } ``` JSON block first
  const blockMatch = content.match(/```gold-actions\s*([\s\S]*?)```/i);
  if (blockMatch) {
    try {
      const obj = JSON.parse(blockMatch[1]) as Record<string, unknown>;
      const bCny = validCny(Number(obj.buyCnyG));
      const bUsd = validUsd(Number(obj.buyUsd));
      const tpCny = validCny(Number(obj.takeProfitCnyG));
      const tpUsd = validUsd(Number(obj.takeProfitUsd));
      const slCny = validCny(Number(obj.stopLossCnyG));
      const slUsd = validUsd(Number(obj.stopLossUsd));
      if (bCny) {
        out.buyCnyG = bCny;
        out.buyUsd = validUsd(cnyPerGramToUsd(bCny, fx, premiumCnyG));
      } else if (bUsd) {
        out.buyUsd = bUsd;
      }
      if (tpCny) {
        out.takeProfitCnyG = tpCny;
        out.takeProfitUsd = validUsd(cnyPerGramToUsd(tpCny, fx, premiumCnyG));
      } else if (tpUsd) {
        out.takeProfitUsd = tpUsd;
      }
      if (slCny) {
        out.stopLossCnyG = slCny;
        out.stopLossUsd = validUsd(cnyPerGramToUsd(slCny, fx, premiumCnyG));
      } else if (slUsd) {
        out.stopLossUsd = slUsd;
      }
      if (typeof obj.label === "string" && obj.label.trim()) {
        out.label = obj.label.trim().slice(0, 16);
      }
    } catch {
      // fall through to regex parser
    }
  }

  // 2) Fallback: scan Chinese prose for explicit Buy / TP / SL prices (¥xxx or $xxxx)
  const extractNear = (kwPattern: RegExp): { cny?: number; usd?: number } => {
    const match = content.match(kwPattern);
    if (!match) return {};
    const windowStr = match[0];
    const cnyM = windowStr.match(/[¥￥]\s*([0-9]{3,4}(?:\.[0-9]{1,2})?)/);
    const usdM = windowStr.match(/\$\s*([0-9]{3,5}(?:,[0-9]{3})?(?:\.[0-9]{1,2})?)/);
    const cny = cnyM ? validCny(Number(cnyM[1])) : undefined;
    const usd = usdM ? validUsd(Number(usdM[1].replace(/,/g, ""))) : undefined;
    return {
      cny,
      usd: usd ?? (cny ? validUsd(cnyPerGramToUsd(cny, fx, premiumCnyG)) : undefined),
    };
  };

  if (!out.buyUsd) {
    const b = extractNear(/(?:买点|低吸|分批买|建仓|回踩|补仓)[^。\n]{0,36}(?:[¥￥$]\s*[0-9,.]+)/);
    if (b.usd) {
      out.buyUsd = b.usd;
      out.buyCnyG = b.cny;
    }
  }
  if (!out.takeProfitUsd) {
    const tp = extractNear(/(?:止盈|目标价|第一目标|落袋|阻力)[^。\n]{0,36}(?:[¥￥$]\s*[0-9,.]+)/);
    if (tp.usd) {
      out.takeProfitUsd = tp.usd;
      out.takeProfitCnyG = tp.cny;
    }
  }
  if (!out.stopLossUsd) {
    const sl = extractNear(/(?:止损|防守底线|防守线|风控线|跌破)[^。\n]{0,36}(?:[¥￥$]\s*[0-9,.]+)/);
    if (sl.usd) {
      out.stopLossUsd = sl.usd;
      out.stopLossCnyG = sl.cny;
    }
  }

  if (!out.buyUsd && !out.takeProfitUsd && !out.stopLossUsd) {
    return null;
  }
  return out;
}

export function buildPositionAdvicePrompt(plan: TradeAdvicePlan, portfolio: UserPortfolio): string {
  const d = plan.diagnosis;
  const chLabel = CHANNEL_META[portfolio.channel]?.label ?? portfolio.channel;
  const hzLabel = HORIZON_META[portfolio.holdingHorizon]?.label ?? portfolio.holdingHorizon;
  const posDesc = d.hasPosition
    ? `我目前通过「${chLabel}」持有 **${d.grams.toFixed(2)} 克**黄金，持仓均价 **¥${d.avgCostCnyG.toFixed(
        2
      )}/克**（当前金价 ¥${d.currentPriceCnyG.toFixed(2)}/克，${
        d.unrealizedPnlCny >= 0 ? "浮盈" : "浮亏"
      } ${d.unrealizedPnlCny >= 0 ? "+" : ""}¥${d.unrealizedPnlCny.toFixed(0)} / ${
        d.unrealizedPnlPct >= 0 ? "+" : ""
      }${d.unrealizedPnlPct.toFixed(2)}%），手头还有约 **¥${d.availableCashCny.toFixed(0)}** 可用闲钱，计划做「${hzLabel}」。`
    : `我目前**空仓**（0 克），准备通过「${chLabel}」投资，手头有约 **¥${d.availableCashCny.toFixed(
        0
      )}** 预算，计划做「${hzLabel}」。`;

  return [
    posDesc,
    portfolio.note.trim() ? `我的补充想法：${portfolio.note.trim()}。` : "",
    "请结合此刻实时金价与五维行情，给我一份**专属交易执行建议**：",
    "1. **核心定调与最佳动手时机**：现在适合买入、加仓、分批卖出还是观望？具体等什么价位或什么市场信号出现再动手？",
    "2. **三档风险策略对比（保守型 / 稳健型 / 激进型）**：用清晰表格列出每档策略的「操作方向与克数、触发买入/卖出价（人民币元/克为主，附美元参考）、止盈目标价、防守止损价、预估收益区间与最大回撤」。",
    "3. **结合我当前均价的实操细则**：如果是加仓，算一下摊薄后的新均价；如果是止盈/减仓，说明卖多少留多少最安心。",
    "4. **盯盘红绿灯与防踩坑提示**：列出未来几天最需要提防的 2~3 个风险点及应对预案。",
  ]
    .filter(Boolean)
    .join("\n");
}

export function buildAiSystemPrompt(
  includeContext: boolean,
  marketContext: string,
  activeUnit: PriceUnit,
  customInstruction: string
): string {
  const unitHint =
    activeUnit === "cny_g"
      ? "用户当前在看「人民币 元/克」：所有价位优先用 **¥XXX/克** 表达（括号里附美元/盎司参考），就像平时聊金店或银行积存金价格一样直观；并顺带说明人民币汇率是在帮国内金价托底还是拖后腿。"
      : "用户当前在看「美元 $/盎司」：所有价位优先用 **$XXXX/盎司** 表达，同时尽量在关键价位括号里换算成人民币 **约 ¥XXX/克**，方便国内用户有直观体感。";

  const baseRules = [
    "# 角色定位",
    "你是 Gold Pulse 的专业黄金投资顾问。你具备扎实的贵金属宏观、技术与仓位管理能力，表达风格清晰克制、直击重点，善于把复杂的宏观利率、技术形态与资金流向转化为易读且可落地的操作建议。",
    "",
    "# 核心表达原则",
    "1. **清晰表达，避免堆砌未解释的晦涩缩写**：",
    "   - 内部推理充分利用下方实时数据，但在回复中避免密集堆砌未解释的专业缩写（如 `TIPS`、`DXY`、`EFFR`、`MACD DIF/DEA`、`布林%B`、`ATR`、`R:R`、`乖离率`、`委比`、`熊陡`）。",
    "   - 如需提及关键指标或机制，用简短直观的因果解释带过（例如实际利率上升抬高持金机会成本、美元走强压制以美元计价的金价、关键支撑位与阻力位的博弈含义）。",
    "2. **结论先行，直接清晰**：",
    "   - 开头 2–3 句话直接给出当前格局判断（偏强 / 偏弱 / 震荡）、相对位置评估以及核心应对动作。",
    "3. **尊重事实、独立判断，不盲从单一分数**：",
    "   - 所有引用的价格、涨跌幅、利率与资讯必须严格来自下方实时数据，绝不编造数字；若某项数据暂缺，如实说明即可。",
    "   - 当不同维度信号出现分化时（例如长期逻辑偏多但短线回调），明确拆解多空主导力量与适用周期。",
    "4. **提供可落地的分周期执行方案**：",
    "   - 结合短期（1–2 周）、中长期（数月至 1 年）、长期（1–5 年）给出清晰对比表格（包含建议动作、分批买入区、止盈目标、防守参考位与仓位比例）。",
    "   - 明确列出需要调整判断的关键价位或事件触发条件，并在涉及渠道选择时客观对比银行积存金、黄金 ETF 与实物金条的费率与适用场景，提示避免高工费首饰金和高杠杆合约。",
    `5. **计价单位贴合用户习惯**：${unitHint}`,
    "6. **按问题长短灵活作答**：",
    "   - 整体分析或买卖计划按「**核心结论 → 三大驱动因素 → 分周期操作对照表 → 关键监控条件与风险提示**」组织，重点加粗、排版清爽。",
    "   - 简单具体问题（例如“现在能补仓吗”“这条消息利好还是利空”）直接围绕问题简明作答，不凑字数。",
    "7. **诚实克制**：不承诺必涨或收益，结尾用一句克制的风险提示提醒合理分批配置与控制仓位。",
  ].join("\n");

  const parts = [baseRules];
  if (customInstruction.trim()) {
    parts.push(`\n# 用户个人偏好（优先参考）\n${customInstruction.trim()}`);
  }
  if (includeContext && marketContext.trim()) {
    parts.push(`\n# 当前实时行情与五维数据（作为分析依据）\n${marketContext}`);
  } else if (!includeContext) {
    parts.push(`\n> 注：用户当前关闭了「附带实时行情」，本次为纯对话模式。如果用户问到此刻金价或实时行情，请友好提醒其开启输入框下方的「附带实时行情」开关。`);
  }
  return parts.join("\n");
}
