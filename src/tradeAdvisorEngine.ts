import type {
  FeedSource,
  FullAnalysisReport,
  GoldChannelType,
  HoldingHorizonType,
  KlinePoint,
  PositionDiagnosis,
  RiskTierKey,
  RiskTierStrategy,
  StrategyScenarioForecast,
  TradeActionCode,
  TradeAdvicePlan,
  UserPortfolio,
} from "./types";

export const GRAMS_PER_TROY_OUNCE = 31.1034768;

export const CHANNEL_META: Record<
  GoldChannelType,
  {
    label: string;
    feeRatePct: number;
    defaultFeeCnyG: number;
    presetsCnyG: { label: string; value: number }[];
    tip: string;
  }
> = {
  bank_acc: {
    label: "银行积存金",
    feeRatePct: 0.38,
    defaultFeeCnyG: 3.0,
    presetsCnyG: [
      { label: "低点差行 ¥1.2/g", value: 1.2 },
      { label: "股份行 ¥2.0/g", value: 2.0 },
      { label: "国有大行 ¥3.5/g", value: 3.5 },
    ],
    tip: "不同银行赎回点差/手续费约 ¥1.0~¥4.0/克，适合按克定投和中线波段",
  },
  gold_etf: {
    label: "场内黄金 ETF / 联接",
    feeRatePct: 0.06,
    defaultFeeCnyG: 0.45,
    presetsCnyG: [
      { label: "低佣券商 ¥0.2/g", value: 0.2 },
      { label: "常规ETF ¥0.45/g", value: 0.45 },
      { label: "场外联接C ¥1.2/g", value: 1.2 },
    ],
    tip: "场内黄金ETF（如518880/159937）免印花税且支持A股时段T+0，交易损耗极低",
  },
  physical: {
    label: "银行投资金条 / 实物存金",
    feeRatePct: 2.0,
    defaultFeeCnyG: 16.0,
    presetsCnyG: [
      { label: "标准金条回购 ¥14/g", value: 14 },
      { label: "银行金条 ¥18/g", value: 18 },
      { label: "高工费金饰 ¥65/g", value: 65 },
    ],
    tip: "实物金含每克工费与回购折价（投资金条约 ¥12~20/克），忌短线进出，宜长期囤金",
  },
  spot: {
    label: "上海金现货 / 国际基准",
    feeRatePct: 0.1,
    defaultFeeCnyG: 0.8,
    presetsCnyG: [
      { label: "上金所现货 ¥0.6/g", value: 0.6 },
      { label: "标准点差 ¥1.0/g", value: 1.0 },
    ],
    tip: "直接锚定上海金 Au99.99 与国际现货基准，摩擦极低，留意夜间数据波动",
  },
};

export const HORIZON_META: Record<HoldingHorizonType, { label: string; desc: string }> = {
  short: { label: "短线波段（几天~2周）", desc: "侧重 1H/4H 技术支撑阻力与快进快出风控" },
  medium: { label: "中线配置（1~6个月）", desc: "兼顾趋势波段与成本优化，逢高减仓、回踩接回" },
  long: { label: "长期存金（6个月以上）", desc: "逢大回调分批囤克数，淡化短线噪声、关注大周期" },
};

export function createDefaultPortfolio(): UserPortfolio {
  return {
    grams: 0,
    avgCostCnyG: 0,
    availableCashCny: 50000,
    channel: "bank_acc",
    holdingHorizon: "medium",
    note: "",
    domesticPremiumCnyG: 0,
    autoPremium: true,
    customFeeCnyG: null,
    lots: [],
    updatedAtMs: 0,
  };
}

export function resolveChannelFeeCnyG(portfolio: UserPortfolio, refPriceCnyG: number): number {
  if (
    portfolio.customFeeCnyG !== null &&
    portfolio.customFeeCnyG !== undefined &&
    Number.isFinite(portfolio.customFeeCnyG) &&
    portfolio.customFeeCnyG >= 0
  ) {
    return round2(clamp(portfolio.customFeeCnyG, 0, 200));
  }
  const meta = CHANNEL_META[portfolio.channel] ?? CHANNEL_META.bank_acc;
  if (portfolio.channel === "gold_etf" || portfolio.channel === "spot") {
    return round2(
      refPriceCnyG > 50 ? (refPriceCnyG * meta.feeRatePct) / 100 : meta.defaultFeeCnyG
    );
  }
  return meta.defaultFeeCnyG;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

export function usdToCnyPerGram(usdOz: number, fxRate: number, premiumCnyG = 0): number {
  const fx = fxRate > 0 ? fxRate : 7.2;
  const prem = Number.isFinite(premiumCnyG) ? premiumCnyG : 0;
  return (usdOz * fx) / GRAMS_PER_TROY_OUNCE + prem;
}

export function cnyPerGramToUsd(cnyG: number, fxRate: number, premiumCnyG = 0): number {
  const fx = fxRate > 0 ? fxRate : 7.2;
  const prem = Number.isFinite(premiumCnyG) ? premiumCnyG : 0;
  return Math.max(0, (cnyG - prem) * GRAMS_PER_TROY_OUNCE) / fx;
}

function estimateAtrUsd(report: FullAnalysisReport | null, fallbackKlines: KlinePoint[], priceUsd: number): number {
  const tf1d = report?.multiTimeframe.find((t) => t.interval === "1d");
  if (tf1d?.atr14 && tf1d.atr14 > 0) return tf1d.atr14;
  const tf4h = report?.multiTimeframe.find((t) => t.interval === "4h");
  if (tf4h?.atr14 && tf4h.atr14 > 0) return tf4h.atr14 * 2.1;

  if (fallbackKlines.length >= 16) {
    let trSum = 0;
    const n = Math.min(14, fallbackKlines.length - 1);
    for (let i = fallbackKlines.length - n; i < fallbackKlines.length; i++) {
      const cur = fallbackKlines[i];
      const prev = fallbackKlines[i - 1];
      const tr = Math.max(
        cur.high - cur.low,
        Math.abs(cur.high - prev.close),
        Math.abs(cur.low - prev.close)
      );
      trSum += tr;
    }
    const barAtr = trSum / n;
    if (barAtr > 0) return Math.max(priceUsd * 0.008, barAtr * 3.5);
  }
  return priceUsd * 0.015;
}

export interface TradeAdvisorInput {
  portfolio: UserPortfolio;
  source: FeedSource;
  livePriceUsd: number | null;
  fxRate: number;
  report: FullAnalysisReport | null;
  fallbackKlines: KlinePoint[];
}

export function buildPositionDiagnosis(
  portfolio: UserPortfolio,
  priceUsd: number,
  fxRate: number
): PositionDiagnosis {
  const prem = Number.isFinite(portfolio.domesticPremiumCnyG) ? portfolio.domesticPremiumCnyG : 0;
  const currentPriceCnyG = usdToCnyPerGram(priceUsd, fxRate, prem);
  const grams = Math.max(0, Number.isFinite(portfolio.grams) ? portfolio.grams : 0);
  const avgCostCnyG = Math.max(0, Number.isFinite(portfolio.avgCostCnyG) ? portfolio.avgCostCnyG : 0);
  const availableCashCny = Math.max(
    0,
    Number.isFinite(portfolio.availableCashCny) ? portfolio.availableCashCny : 0
  );
  const hasPosition = grams > 0.0001 && avgCostCnyG > 0.01;
  const feeCnyG = resolveChannelFeeCnyG(portfolio, currentPriceCnyG);
  const feeRatePct =
    currentPriceCnyG > 0 ? round2((feeCnyG / currentPriceCnyG) * 100) : CHANNEL_META[portfolio.channel]?.feeRatePct ?? 0.38;

  const costTotalCny = hasPosition ? grams * avgCostCnyG : 0;
  const marketValueCny = hasPosition ? grams * currentPriceCnyG : 0;
  const totalCapitalCny = marketValueCny + availableCashCny;
  const allocationPct = totalCapitalCny > 0 ? (marketValueCny / totalCapitalCny) * 100 : 0;
  const unrealizedPnlCny = hasPosition ? marketValueCny - costTotalCny : 0;
  const unrealizedPnlPct = costTotalCny > 0 ? (unrealizedPnlCny / costTotalCny) * 100 : 0;
  const netPnlAfterFeeCny = hasPosition
    ? grams * (Math.max(0, currentPriceCnyG - feeCnyG) - avgCostCnyG)
    : 0;
  const breakevenPriceCnyG = hasPosition ? avgCostCnyG + feeCnyG : currentPriceCnyG + feeCnyG;
  const breakevenGapCnyG = hasPosition ? breakevenPriceCnyG - currentPriceCnyG : feeCnyG;
  const breakevenNeededPct =
    hasPosition && currentPriceCnyG > 0 ? (breakevenGapCnyG / currentPriceCnyG) * 100 : 0;

  let stateCode: PositionDiagnosis["stateCode"] = "empty";
  let stateLabel = "空仓待机";
  let stateSummary = "当前未持有黄金仓位，可结合支撑位与可用资金分批择机建仓。";

  if (hasPosition) {
    if (unrealizedPnlPct >= 6) {
      stateCode = "deep_profit";
      stateLabel = "丰厚浮盈";
      stateSummary = `当前盈利已达 +${unrealizedPnlPct.toFixed(2)}%（约 +¥${unrealizedPnlCny.toFixed(
        0
      )}），安全垫充足，重点在于分批锁定利润与移动止盈保护。`;
    } else if (unrealizedPnlPct >= 1.5) {
      stateCode = "profit";
      stateLabel = "稳健浮盈";
      stateSummary = `持仓处于盈利状态（+${unrealizedPnlPct.toFixed(2)}%），可顺势持有，同时关注上方阻力位的阶段性止盈机会。`;
    } else if (unrealizedPnlPct > -1.5) {
      stateCode = "breakeven";
      stateLabel = "成本线附近";
      stateSummary = `现价紧贴持仓成本（${unrealizedPnlPct >= 0 ? "+" : ""}${unrealizedPnlPct.toFixed(
        2
      )}%），重点防范方向选择风险，避免情绪化追涨杀跌。`;
    } else if (unrealizedPnlPct > -6) {
      stateCode = "drawdown";
      stateLabel = "轻度回撤";
      stateSummary = `当前浮亏 ${unrealizedPnlPct.toFixed(2)}%（距保本还差 ¥${Math.max(
        0,
        breakevenGapCnyG
      ).toFixed(2)}/克），切忌盲目补仓，宜等待关键支撑企稳再分批降本。`;
    } else {
      stateCode = "trapped";
      stateLabel = "深度承压";
      stateSummary = `当前浮亏达 ${unrealizedPnlPct.toFixed(
        2
      )}%，优先做好仓位防守与资金规划，拒绝一把梭哈摊平，等待大周期企稳信号。`;
    }
  }

  return {
    hasPosition,
    currentPriceUsd: priceUsd,
    currentPriceCnyG,
    fxRate,
    grams,
    avgCostCnyG,
    avgCostUsdOz: avgCostCnyG > 0 ? cnyPerGramToUsd(avgCostCnyG, fxRate, prem) : 0,
    costTotalCny,
    marketValueCny,
    availableCashCny,
    totalCapitalCny,
    allocationPct,
    unrealizedPnlCny,
    unrealizedPnlPct,
    estimatedFeeRatePct: feeRatePct,
    estimatedFeeCnyG: feeCnyG,
    netPnlAfterFeeCny,
    breakevenPriceCnyG,
    breakevenGapCnyG,
    breakevenNeededPct,
    stateCode,
    stateLabel,
    stateSummary,
  };
}

function makeScenario(
  label: string,
  targetPriceCnyG: number,
  fxRate: number,
  premCnyG: number,
  postGrams: number,
  postAvgCostCnyG: number,
  realizedCashPnlCny: number,
  capitalBaseCny: number,
  currentPnlCny: number,
  feeCnyG: number
): StrategyScenarioForecast {
  const effectiveSellPrice = Math.max(0, targetPriceCnyG - feeCnyG);
  const remainingPnl = postGrams > 0 ? postGrams * (effectiveSellPrice - postAvgCostCnyG) : 0;
  const totalProjectedPnl = realizedCashPnlCny + remainingPnl;
  const pct = capitalBaseCny > 0 ? (totalProjectedPnl / capitalBaseCny) * 100 : 0;

  return {
    label,
    targetPriceCnyG: round2(targetPriceCnyG),
    targetPriceUsd: round2(cnyPerGramToUsd(targetPriceCnyG, fxRate, premCnyG)),
    projectedPnlCny: round2(totalProjectedPnl),
    projectedReturnPct: round2(pct),
    deltaFromNowCny: round2(totalProjectedPnl - currentPnlCny),
  };
}

export function buildTradeAdvicePlan(input: TradeAdvisorInput): TradeAdvicePlan | null {
  const { portfolio, source, livePriceUsd, fxRate, report, fallbackKlines } = input;
  const priceUsd =
    livePriceUsd ??
    report?.currentPriceUsd ??
    (fallbackKlines.length > 0 ? fallbackKlines[fallbackKlines.length - 1].close : null);

  if (!priceUsd || !Number.isFinite(priceUsd) || priceUsd <= 0) {
    return null;
  }

  const fx = fxRate > 0 ? fxRate : 7.2;
  const diagnosis = buildPositionDiagnosis(portfolio, priceUsd, fx);
  const curCny = diagnosis.currentPriceCnyG;
  const feeCnyG = diagnosis.estimatedFeeCnyG ?? resolveChannelFeeCnyG(portfolio, curCny);
  const feeRate = curCny > 0 ? feeCnyG / curCny : diagnosis.estimatedFeeRatePct / 100;

  // Market signals from 5D report (with safe fallbacks when bundle is still loading)
  const compositeScore = report?.compositeScore ?? 52;
  const shortScore = report?.horizons.short.score ?? compositeScore;
  const midScore = report?.horizons.mediumLong.score ?? compositeScore;
  const longScore = report?.horizons.long.score ?? compositeScore;

  // Pick effective trend score weighted by user's holding horizon
  const horizonScore =
    portfolio.holdingHorizon === "short"
      ? Math.round(shortScore * 0.65 + compositeScore * 0.35)
      : portfolio.holdingHorizon === "long"
      ? Math.round(longScore * 0.6 + midScore * 0.25 + compositeScore * 0.15)
      : Math.round(midScore * 0.55 + compositeScore * 0.3 + shortScore * 0.15);

  const marketStanceLabel = report?.compositeStanceLabel ?? "中性震荡";
  const marketRegime = report?.marketRegime ?? "实时技术面初算（五维宏观加载中）";

  const atrUsd = estimateAtrUsd(report, fallbackKlines, priceUsd);
  const atrCnyG = usdToCnyPerGram(atrUsd, fx);
  const atrPct = (atrUsd / priceUsd) * 100;

  // Key structural levels in USD/oz
  const kl = report?.keyLevels ?? null;
  const tf1h = report?.multiTimeframe.find((t) => t.interval === "1h") ?? null;
  const tf4h = report?.multiTimeframe.find((t) => t.interval === "4h") ?? null;
  const tf1d = report?.multiTimeframe.find((t) => t.interval === "1d") ?? null;

  const rsi1h = tf1h?.rsi14 ?? 50;
  const rsi1d = tf1d?.rsi14 ?? 50;
  const biasMa20 = kl?.biasMa20Pct ?? 0;
  const pct52w = kl?.percentile52w ?? 55;
  const isOverbought = rsi1h >= 70 || rsi1d >= 72 || biasMa20 >= 3.2;
  const isOversold = rsi1h <= 34 || rsi1d <= 36 || biasMa20 <= -2.5;

  // Derive realistic structural anchors around current price
  const s1Usd =
    kl && kl.s1 < priceUsd * 0.996 && kl.s1 > priceUsd * 0.91
      ? kl.s1
      : priceUsd - atrUsd * 0.85;
  const s2Usd =
    kl && kl.s2 < s1Usd * 0.995 && kl.s2 > priceUsd * 0.85
      ? kl.s2
      : Math.min(s1Usd - atrUsd * 0.85, priceUsd - atrUsd * 1.75);
  const r1Usd =
    kl && kl.r1 > priceUsd * 1.005 && kl.r1 < priceUsd * 1.1
      ? kl.r1
      : priceUsd + atrUsd * 1.05;
  const r2Usd =
    kl && kl.r2 > r1Usd * 1.005 && kl.r2 < priceUsd * 1.18
      ? kl.r2
      : Math.max(r1Usd + atrUsd * 1.0, priceUsd + atrUsd * 2.15);

  const prem = Number.isFinite(portfolio.domesticPremiumCnyG) ? portfolio.domesticPremiumCnyG : 0;
  const s1Cny = usdToCnyPerGram(s1Usd, fx, prem);
  const s2Cny = usdToCnyPerGram(s2Usd, fx, prem);
  const r1Cny = usdToCnyPerGram(r1Usd, fx, prem);
  const r2Cny = usdToCnyPerGram(r2Usd, fx, prem);

  // Horizon multiplier so long-term targets/stops reflect realistic holding duration
  const horizonMult =
    portfolio.holdingHorizon === "short" ? 0.85 : portfolio.holdingHorizon === "long" ? 1.75 : 1.2;

  const cashForSizing = diagnosis.availableCashCny > 100 ? diagnosis.availableCashCny : 20000;
  const hasRealCash = diagnosis.availableCashCny >= 100;
  const isHeavyPosition = diagnosis.hasPosition && diagnosis.allocationPct >= 75;
  const isPhysical = portfolio.channel === "physical";

  // -------------------------------------------------------------------------
  // 1. Primary Action & Executive Guidance
  // -------------------------------------------------------------------------
  let primaryActionCode: TradeActionCode = "hold_watch";
  let primaryActionLabel = "持仓观望";
  let primaryHeadline = "";
  let primaryTimingHint = "";

  if (!diagnosis.hasPosition) {
    if (horizonScore >= 62 && !isOverbought) {
      primaryActionCode = "buy_now";
      primaryActionLabel = "分批买入";
      primaryHeadline = `多维信号偏强（${horizonScore}/100）且未明显超买，可启动首批建仓并留足回踩子弹`;
      primaryTimingHint = `现价 ¥${curCny.toFixed(2)}/克 附近建首仓，回踩 ¥${s1Cny.toFixed(
        2
      )}~¥${s2Cny.toFixed(2)}/克 分批加码`;
    } else if (horizonScore >= 48) {
      primaryActionCode = "buy_dip";
      primaryActionLabel = "回调低吸";
      primaryHeadline = isOverbought
        ? `短线偏热（RSI ${rsi1h.toFixed(0)}），空仓切忌追高，耐心等待回踩支撑区再分批上车`
        : `当前处于震荡整理期（${horizonScore}/100），建议在支撑带附近挂单分批低吸`;
      primaryTimingHint = `重点观察 ¥${s2Cny.toFixed(2)} ~ ¥${s1Cny.toFixed(2)}/克 企稳信号（缩量止跌/阳线反包）`;
    } else {
      primaryActionCode = "wait_empty";
      primaryActionLabel = "空仓观望";
      primaryHeadline = `综合动能偏弱（${horizonScore}/100），空仓占尽主动权，等待右侧止跌信号再动手`;
      primaryTimingHint = `观望为主；仅当回落至强支撑 ¥${s2Cny.toFixed(2)}/克 以下或五维评分重回 55+ 再启动定投`;
    }
  } else {
    // Has holding
    if (diagnosis.stateCode === "deep_profit" && (isOverbought || horizonScore < 58)) {
      primaryActionCode = "take_profit";
      primaryActionLabel = "逢高分批止盈";
      primaryHeadline = `当前已浮盈 +${diagnosis.unrealizedPnlPct.toFixed(
        2
      )}%（+¥${diagnosis.unrealizedPnlCny.toFixed(0)}），短线动能趋缓，建议先兑现部分利润锁定胜果`;
      primaryTimingHint = `现价至 ¥${r1Cny.toFixed(2)}/克 区间分批减仓 25%~50%，底仓上移保本止盈线至 ¥${Math.max(
        diagnosis.breakevenPriceCnyG,
        s1Cny
      ).toFixed(2)}/克`;
    } else if (diagnosis.stateCode === "profit" && isOverbought && !isPhysical) {
      primaryActionCode = "take_profit";
      primaryActionLabel = "小幅减仓锁利";
      primaryHeadline = `已有浮盈 +${diagnosis.unrealizedPnlPct.toFixed(
        2
      )}%，短线偏离均线较远，可逢高落袋 20%~30% 做高抛低吸`;
      primaryTimingHint = `逼近 ¥${r1Cny.toFixed(2)}/克 分批止盈，回踩 ¥${s1Cny.toFixed(2)}/克 再考虑接回`;
    } else if (
      (diagnosis.stateCode === "drawdown" || diagnosis.stateCode === "trapped") &&
      horizonScore >= 56 &&
      !isHeavyPosition &&
      hasRealCash
    ) {
      primaryActionCode = "add_position";
      primaryActionLabel = "支撑区逢低摊薄";
      primaryHeadline = `持仓浮亏 ${diagnosis.unrealizedPnlPct.toFixed(
        2
      )}%，但中长期五维仍偏多（${horizonScore}/100），可等回踩支撑带分批补仓拉低均价`;
      primaryTimingHint = `勿急于现价一把补满，优先在 ¥${s2Cny.toFixed(2)}~¥${s1Cny.toFixed(
        2
      )}/克 企稳后分 2~3 批补仓`;
    } else if (
      (diagnosis.stateCode === "drawdown" || diagnosis.stateCode === "trapped") &&
      horizonScore <= 43
    ) {
      primaryActionCode = "trim_risk";
      primaryActionLabel = "反弹减仓控险";
      primaryHeadline = `持仓承压（${diagnosis.unrealizedPnlPct.toFixed(
        2
      )}%）且五维动能转弱（${horizonScore}/100），严禁逆势重仓补仓，宜借反抽减负防守`;
      primaryTimingHint = `反抽至 ¥${Math.min(r1Cny, diagnosis.avgCostCnyG).toFixed(
        2
      )}/克 附近逢高降仓；若有效跌破 ¥${s2Cny.toFixed(2)}/克 触发防守纪律`;
    } else if (horizonScore >= 64 && !isOverbought && !isHeavyPosition && hasRealCash) {
      primaryActionCode = "add_position";
      primaryActionLabel = "持仓待涨 / 择机加仓";
      primaryHeadline = `趋势偏强（${horizonScore}/100），当前持仓可稳健持有，回踩支撑可顺势小幅加仓`;
      primaryTimingHint = `底仓不动，若回踩 ¥${s1Cny.toFixed(2)}/克 附近缩量企稳可增配，第一目标看 ¥${r1Cny.toFixed(
        2
      )}/克`;
    } else {
      primaryActionCode = "hold_watch";
      primaryActionLabel = "持仓观望";
      primaryHeadline = `当前处于震荡平衡期（${horizonScore}/100），保持现有 ${diagnosis.grams.toFixed(
        2
      )}g 仓位观望，静待突破或回踩再操作`;
      primaryTimingHint = `向上突破 ¥${r1Cny.toFixed(2)}/克 考虑分批止盈；回踩 ¥${s1Cny.toFixed(
        2
      )}/克 再评估低吸机会`;
    }
  }

  // -------------------------------------------------------------------------
  // 2. Build Three Distinct Risk-Tiered Strategies with Exact Forecasts
  // -------------------------------------------------------------------------
  const buildTierStrategy = (tier: RiskTierKey): RiskTierStrategy => {
    const isCon = tier === "conservative";
    const isBal = tier === "balanced";
    const isAgg = tier === "aggressive";

    const title = isCon ? "保守型策略" : isBal ? "稳健型策略" : "激进型策略";
    const subtitle = isCon
      ? "低回撤优先 · 宁可踏空不追高"
      : isBal
      ? "攻守兼备 · 分批降本与阶梯止盈"
      : "波段博弈 · 紧跟动量高弹性配置";
    const riskTag = isCon ? "低风险" : isBal ? "中风险" : "高风险";
    const riskScore = isCon ? 3 : isBal ? 6 : 9;

    // Tier-specific price anchor factors
    const buyLowCny = isCon
      ? Math.min(s2Cny, curCny - atrCnyG * 1.45 * horizonMult)
      : isBal
      ? Math.min(s1Cny - atrCnyG * 0.35, curCny - atrCnyG * 0.85 * horizonMult)
      : Math.min(curCny * 0.998, curCny - atrCnyG * 0.28);

    const buyHighCny = isCon
      ? Math.min(s1Cny, curCny - atrCnyG * 0.75 * horizonMult)
      : isBal
      ? Math.min(curCny * 0.996, s1Cny + atrCnyG * 0.15)
      : curCny * 1.001;

    const cleanBuyLow = round2(Math.min(buyLowCny, buyHighCny - atrCnyG * 0.15));
    const cleanBuyHigh = round2(Math.max(buyHighCny, cleanBuyLow + atrCnyG * 0.15));
    const assumedBuyFillCny = (cleanBuyLow + cleanBuyHigh) / 2;

    const tp1Cny = round2(
      isCon
        ? Math.max(r1Cny, curCny + atrCnyG * 1.15 * horizonMult)
        : isBal
        ? Math.max(r1Cny + atrCnyG * 0.35, curCny + atrCnyG * 1.75 * horizonMult)
        : Math.max(r2Cny, curCny + atrCnyG * 2.35 * horizonMult)
    );
    const tp2Cny = round2(
      isCon
        ? tp1Cny + atrCnyG * 0.9 * horizonMult
        : isBal
        ? Math.max(r2Cny + atrCnyG * 0.4, tp1Cny + atrCnyG * 1.35 * horizonMult)
        : tp1Cny + atrCnyG * 1.9 * horizonMult
    );

    const baseStopCny = isCon
      ? Math.max(s2Cny * 0.992, curCny - atrCnyG * 1.15 * horizonMult)
      : isBal
      ? Math.min(s2Cny, curCny - atrCnyG * 1.65 * horizonMult)
      : Math.min(s2Cny - atrCnyG * 0.45, curCny - atrCnyG * 2.15 * horizonMult);

    // If deeply profitable & conservative, lift trailing stop near breakeven to protect gains
    const stopLossCny = round2(
      diagnosis.hasPosition && diagnosis.unrealizedPnlPct >= 5 && isCon
        ? Math.max(baseStopCny, diagnosis.breakevenPriceCnyG * 1.005)
        : Math.max(curCny * 0.82, Math.min(curCny * 0.985, baseStopCny))
    );

    // Decide action verb, grams & simulation per tier + portfolio state
    let actionCode: TradeActionCode = "hold_watch";
    let actionVerb: RiskTierStrategy["actionVerb"] = "观望";
    let actionLabel = "持仓观望";
    let suggestedGrams = 0;
    let suggestedAmountCny = 0;
    let tranchesText = "暂不调仓";
    let headline = "";
    let whenToAct = "";
    let postGrams = diagnosis.grams;
    let postAvgCost = diagnosis.avgCostCnyG;
    let realizedPnlFromAction = 0;
    let postActionSummary = "";
    let buyZoneCnyG: [number, number] | null = [cleanBuyLow, cleanBuyHigh];

    if (!diagnosis.hasPosition) {
      // Empty position logic
      const deployRatio = isCon ? 0.3 : isBal ? 0.55 : 0.8;
      const shouldWait =
        (isCon && (horizonScore < 55 || isOverbought || pct52w > 85)) ||
        (isBal && horizonScore < 44);

      if (shouldWait) {
        actionCode = "buy_dip";
        actionVerb = isCon ? "观望" : "买入";
        actionLabel = isCon ? "空仓观望 · 挂深跌单" : "等待回调分批低吸";
        suggestedAmountCny = round2(cashForSizing * (isCon ? 0.25 : 0.45));
        suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
        tranchesText = isCon ? "分 3~4 批挂低位买单" : "分 2~3 批回踩买入";
        headline = isCon
          ? `暂不追高，仅在强支撑 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(
              2
            )}/克 企稳时分批动用 ${Math.round((suggestedAmountCny / cashForSizing) * 100)}% 预算`
          : `耐心等回踩 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(2)}/克 区域分批建仓约 ${suggestedGrams.toFixed(
              2
            )}g`;
        whenToAct = `触发条件：金价回调至 ¥${cleanBuyHigh.toFixed(2)}/克 以下且 1H RSI 回到 45 以下止跌`;
        postGrams = suggestedGrams;
        postAvgCost = assumedBuyFillCny;
        postActionSummary = `若按区间均价 ¥${assumedBuyFillCny.toFixed(2)}/克 成交，建仓 ${suggestedGrams.toFixed(
          2
        )}g（投入约 ¥${suggestedAmountCny.toLocaleString("zh-CN", { maximumFractionDigits: 0 })}）`;
      } else {
        actionCode = isAgg ? "buy_now" : "buy_dip";
        actionVerb = "买入";
        actionLabel = isAgg ? "右侧分批建仓" : isBal ? "分批逢低建仓" : "轻仓试探建仓";
        suggestedAmountCny = round2(cashForSizing * deployRatio);
        suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
        tranchesText = isCon ? "分 3 批（30%/30%/40%）" : isBal ? "分 2~3 批建仓" : "分 2 批（60%现价+40%回踩）";
        headline = isAgg
          ? `顺势建仓 ${suggestedGrams.toFixed(2)}g（约 ¥${suggestedAmountCny.toLocaleString("zh-CN", {
              maximumFractionDigits: 0,
            })}），现价先上底仓、回踩补齐`
          : `按 ${tranchesText} 布局 ${suggestedGrams.toFixed(2)}g，目标成本压在 ¥${assumedBuyFillCny.toFixed(
              2
            )}/克 左右`;
        whenToAct = isAgg
          ? `现价 ¥${curCny.toFixed(2)}/克 可先建首仓，若放量突破 ¥${r1Cny.toFixed(2)}/克 持有博弈主升`
          : `优先在 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(2)}/克 区间分批吸纳`;
        postGrams = suggestedGrams;
        postAvgCost = assumedBuyFillCny;
        postActionSummary = `模拟建仓后持有 ${postGrams.toFixed(2)}g，预估成本 ¥${postAvgCost.toFixed(2)}/克${
          !hasRealCash ? "（按默认 ¥20,000 试算）" : ""
        }`;
      }
    } else if (diagnosis.stateCode === "deep_profit" || diagnosis.stateCode === "profit") {
      // Profitable holding
      if (isCon) {
        const sellRatio = diagnosis.stateCode === "deep_profit" ? 0.45 : isOverbought ? 0.3 : 0.2;
        suggestedGrams = round2(diagnosis.grams * sellRatio);
        suggestedAmountCny = round2(suggestedGrams * curCny);
        actionCode = "take_profit";
        actionVerb = "止盈";
        actionLabel = `分批止盈 ${Math.round(sellRatio * 100)}%`;
        tranchesText = "现价与第一目标位分 2 批落袋";
        const sellFill = Math.max(curCny, (curCny + tp1Cny) / 2);
        realizedPnlFromAction = suggestedGrams * (sellFill * (1 - feeRate) - diagnosis.avgCostCnyG);
        postGrams = round2(Math.max(0, diagnosis.grams - suggestedGrams));
        postAvgCost = diagnosis.avgCostCnyG;
        headline = `趁浮盈先落袋 ${suggestedGrams.toFixed(2)}g（约 ¥${suggestedAmountCny.toLocaleString("zh-CN", {
          maximumFractionDigits: 0,
        })}），锁定到手利润约 +¥${Math.max(0, realizedPnlFromAction).toFixed(0)}`;
        whenToAct = `现价至 ¥${tp1Cny.toFixed(2)}/克 分批卖出；剩余 ${postGrams.toFixed(
          2
        )}g 设保本移动止盈 ¥${stopLossCny.toFixed(2)}/克`;
        postActionSummary = `减仓后剩 ${postGrams.toFixed(2)}g 底仓，已锁定利润约 ¥${realizedPnlFromAction.toFixed(
          0
        )}，进退自如`;
      } else if (isBal) {
        if (isOverbought || horizonScore < 52 || diagnosis.stateCode === "deep_profit") {
          const sellRatio = diagnosis.stateCode === "deep_profit" ? 0.3 : 0.2;
          suggestedGrams = round2(diagnosis.grams * sellRatio);
          suggestedAmountCny = round2(suggestedGrams * tp1Cny);
          actionCode = "take_profit";
          actionVerb = "止盈";
          actionLabel = `冲高止盈 ${Math.round(sellRatio * 100)}%`;
          tranchesText = "触及阻力区挂单止盈，留 70%~80% 底仓";
          realizedPnlFromAction = suggestedGrams * (tp1Cny * (1 - feeRate) - diagnosis.avgCostCnyG);
          postGrams = round2(Math.max(0, diagnosis.grams - suggestedGrams));
          postAvgCost = diagnosis.avgCostCnyG;
          headline = `上攻至 ¥${tp1Cny.toFixed(2)}/克 附近先兑现 ${suggestedGrams.toFixed(
            2
          )}g，主仓继续享受趋势红利`;
          whenToAct = `等待反弹触及 ¥${tp1Cny.toFixed(2)}/克 附近挂单卖出；若先回踩 ¥${cleanBuyHigh.toFixed(
            2
          )}/克 则继续持有`;
          postActionSummary = `目标位兑现后剩 ${postGrams.toFixed(2)}g，提前回收现金 ¥${suggestedAmountCny.toLocaleString(
            "zh-CN",
            { maximumFractionDigits: 0 }
          )}`;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "持有待涨 · 逢回踩小加";
          suggestedGrams = hasRealCash && !isHeavyPosition ? round2((cashForSizing * 0.25) / assumedBuyFillCny) : 0;
          suggestedAmountCny = round2(suggestedGrams * assumedBuyFillCny);
          tranchesText = "底仓稳拿，回踩支撑再动用 25% 闲钱";
          headline = `趋势结构良好，稳拿现有 ${diagnosis.grams.toFixed(2)}g，第一止盈看 ¥${tp1Cny.toFixed(2)}/克`;
          whenToAct = `不跌破 ¥${stopLossCny.toFixed(2)}/克 保持耐心；涨至 ¥${tp1Cny.toFixed(2)}/克 再分批兑现`;
          postActionSummary = `维持 ${diagnosis.grams.toFixed(2)}g 持仓（均价 ¥${diagnosis.avgCostCnyG.toFixed(
            2
          )}/克），让利润奔跑`;
        }
      } else {
        // Aggressive on profit
        if (horizonScore >= 56 && hasRealCash && !isHeavyPosition) {
          suggestedAmountCny = round2(cashForSizing * 0.45);
          suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
          actionCode = "add_position";
          actionVerb = "加仓";
          actionLabel = "顺势滚仓加码";
          tranchesText = "回踩支撑或放量突破分 2 批加码";
          postGrams = round2(diagnosis.grams + suggestedGrams);
          postAvgCost = round2(
            (diagnosis.costTotalCny + suggestedGrams * assumedBuyFillCny) / Math.max(0.0001, postGrams)
          );
          headline = `顺势扩大战果：在 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(
            2
          )}/克 加仓 ${suggestedGrams.toFixed(2)}g，博弈 ¥${tp1Cny.toFixed(2)}~¥${tp2Cny.toFixed(2)}/克`;
          whenToAct = `短线回踩 1H 均线企稳或突破 ¥${r1Cny.toFixed(2)}/克 时执行，跌破 ¥${stopLossCny.toFixed(
            2
          )}/克 果断止盈离场`;
          postActionSummary = `加仓后总持仓 ${postGrams.toFixed(2)}g，综合均价 ¥${postAvgCost.toFixed(
            2
          )}/克（仍低于现价，安全垫仍在）`;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "满仓持有博主升";
          tranchesText = "不急于下车，盯紧移动止盈线";
          headline = `保留全部 ${diagnosis.grams.toFixed(2)}g 仓位博弈高弹目标 ¥${tp2Cny.toFixed(2)}/克`;
          whenToAct = `仅当跌破 ¥${stopLossCny.toFixed(2)}/克 破坏趋势或触及 ¥${tp2Cny.toFixed(2)}/克 加速冲顶时止盈`;
          postActionSummary = `全仓持有 ${diagnosis.grams.toFixed(2)}g，上行弹性最大化，注意严守移动止盈`;
        }
      }
    } else if (diagnosis.stateCode === "breakeven") {
      // Near breakeven
      if (isCon) {
        if (horizonScore < 46) {
          suggestedGrams = round2(diagnosis.grams * 0.35);
          suggestedAmountCny = round2(suggestedGrams * curCny);
          actionCode = "trim_risk";
          actionVerb = "减仓";
          actionLabel = "成本区减仓降险";
          tranchesText = "成本线附近先减 35% 轻装观望";
          realizedPnlFromAction = suggestedGrams * (curCny * (1 - feeRate) - diagnosis.avgCostCnyG);
          postGrams = round2(diagnosis.grams - suggestedGrams);
          headline = `五维信号偏弱（${horizonScore}/100），趁仍在成本线附近先减仓 ${suggestedGrams.toFixed(
            2
          )}g 避险`;
          whenToAct = `现价 ¥${curCny.toFixed(2)}/克 或小幅反抽时执行，等待跌至 ¥${cleanBuyLow.toFixed(
            2
          )}/克 再低吸接回`;
          postActionSummary = `减仓后剩 ${postGrams.toFixed(2)}g，大幅降低被套风险`;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "持仓观望 · 等方向";
          tranchesText = "暂不加减仓，守好防守线";
          headline = `现价贴近均价 ¥${diagnosis.avgCostCnyG.toFixed(2)}/克，保持现有 ${diagnosis.grams.toFixed(
            2
          )}g 静待突破`;
          whenToAct = `上破 ¥${tp1Cny.toFixed(2)}/克 分批止盈；回踩 ¥${cleanBuyLow.toFixed(
            2
          )}/克 强支撑再考虑小幅低吸`;
          postActionSummary = `维持 ${diagnosis.grams.toFixed(2)}g 仓位，零摩擦成本观察市场选择方向`;
        }
      } else if (isBal) {
        if (horizonScore >= 58 && hasRealCash && !isHeavyPosition) {
          suggestedAmountCny = round2(cashForSizing * 0.35);
          suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
          actionCode = "add_position";
          actionVerb = "加仓";
          actionLabel = "回踩支撑分批加仓";
          tranchesText = "分 2 批逢低增配";
          postGrams = round2(diagnosis.grams + suggestedGrams);
          postAvgCost = round2(
            (diagnosis.costTotalCny + suggestedGrams * assumedBuyFillCny) / Math.max(0.0001, postGrams)
          );
          headline = `多维偏多，回踩 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(
            2
          )}/克 增配 ${suggestedGrams.toFixed(2)}g，拉低均价至 ¥${postAvgCost.toFixed(2)}/克`;
          whenToAct = `等金价回踩至 ¥${cleanBuyHigh.toFixed(2)}/克 附近企稳执行，上方看 ¥${tp1Cny.toFixed(2)}/克`;
          postActionSummary = `成交后持仓 ${postGrams.toFixed(2)}g，均价微降至 ¥${postAvgCost.toFixed(2)}/克`;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "持仓做波段观望";
          tranchesText = "高抛低吸区间运作";
          headline = `在 ¥${cleanBuyLow.toFixed(2)} ~ ¥${tp1Cny.toFixed(2)}/克 箱体内持有观察，不追涨杀跌`;
          whenToAct = `冲高至 ¥${tp1Cny.toFixed(2)}/克 可先止盈 30%，回落至 ¥${cleanBuyLow.toFixed(2)}/克 再接回`;
          postActionSummary = `维持 ${diagnosis.grams.toFixed(2)}g 持仓，等待胜率更高的右侧机会`;
        }
      } else {
        if (horizonScore >= 52 && hasRealCash && !isHeavyPosition) {
          suggestedAmountCny = round2(cashForSizing * 0.6);
          suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
          actionCode = "add_position";
          actionVerb = "加仓";
          actionLabel = "右侧积极加仓";
          tranchesText = "分 2 批快速增仓";
          postGrams = round2(diagnosis.grams + suggestedGrams);
          postAvgCost = round2(
            (diagnosis.costTotalCny + suggestedGrams * assumedBuyFillCny) / Math.max(0.0001, postGrams)
          );
          headline = `成本区附近积极增配 ${suggestedGrams.toFixed(2)}g，放大利润敞口博弈 ¥${tp1Cny.toFixed(2)}/克 突破`;
          whenToAct = `现价附近或回踩 ¥${cleanBuyHigh.toFixed(2)}/克 介入，跌破 ¥${stopLossCny.toFixed(2)}/克 严格止损`;
          postActionSummary = `加仓后总计 ${postGrams.toFixed(2)}g，均价约 ¥${postAvgCost.toFixed(2)}/克`;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "持仓观察突破方向";
          tranchesText = "带止损持有，突破追击";
          headline = `持有 ${diagnosis.grams.toFixed(2)}g 盯紧 ¥${r1Cny.toFixed(2)}/克 突破与 ¥${stopLossCny.toFixed(
            2
          )}/克 防守位`;
          whenToAct = `放量站稳 ¥${r1Cny.toFixed(2)}/克 可顺势加仓；跌破 ¥${stopLossCny.toFixed(2)}/克 止损出局`;
          postActionSummary = `维持 ${diagnosis.grams.toFixed(2)}g，等待短线变盘信号`;
        }
      }
    } else {
      // Drawdown / Trapped holding
      if (isCon) {
        if (horizonScore <= 46) {
          const trimRatio = diagnosis.stateCode === "trapped" ? 0.3 : 0.25;
          suggestedGrams = round2(diagnosis.grams * trimRatio);
          suggestedAmountCny = round2(suggestedGrams * curCny);
          actionCode = "trim_risk";
          actionVerb = "减仓";
          actionLabel = `反抽减仓 ${Math.round(trimRatio * 100)}% 控险`;
          tranchesText = "拒绝逆势补仓，借反弹瘦身";
          const trimFill = Math.min(diagnosis.avgCostCnyG, Math.max(curCny, (curCny + r1Cny) / 2));
          realizedPnlFromAction = suggestedGrams * (trimFill * (1 - feeRate) - diagnosis.avgCostCnyG);
          postGrams = round2(diagnosis.grams - suggestedGrams);
          headline = `趋势偏弱时切忌盲目摊平，借反抽至 ¥${trimFill.toFixed(2)}/克 附近先减 ${suggestedGrams.toFixed(
            2
          )}g 控回撤`;
          whenToAct = `反抽阻力区减仓留现金，等待大级别企稳（五维回升至 55+）再重新买回`;
          postActionSummary = `减仓后剩 ${postGrams.toFixed(2)}g，释放约 ¥${suggestedAmountCny.toLocaleString(
            "zh-CN",
            { maximumFractionDigits: 0 }
          )} 防守现金`;
          buyZoneCnyG = null;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "卧倒观望 · 不盲目补仓";
          tranchesText = "锁定仓位，深跌强支撑才小额摊薄";
          headline = `中长期逻辑未坏，先稳拿 ${diagnosis.grams.toFixed(2)}g，回本线在 ¥${diagnosis.breakevenPriceCnyG.toFixed(
            2
          )}/克`;
          whenToAct = `现价附近不急于补仓；仅当深跌至强支撑 ¥${cleanBuyLow.toFixed(2)}/克 企稳时小额补仓，或反弹近成本线减负`;
          postActionSummary = `维持 ${diagnosis.grams.toFixed(2)}g（均价 ¥${diagnosis.avgCostCnyG.toFixed(
            2
          )}/克），避免越套越重`;
        }
      } else if (isBal) {
        if (hasRealCash && !isHeavyPosition && horizonScore >= 46) {
          suggestedAmountCny = round2(cashForSizing * 0.4);
          suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
          actionCode = "add_position";
          actionVerb = "加仓";
          actionLabel = "支撑带分批摊薄均价";
          tranchesText = "分 2~3 批在强支撑区补仓";
          postGrams = round2(diagnosis.grams + suggestedGrams);
          postAvgCost = round2(
            (diagnosis.costTotalCny + suggestedGrams * assumedBuyFillCny) / Math.max(0.0001, postGrams)
          );
          const newNeedPct = ((postAvgCost - curCny) / curCny) * 100;
          headline = `在 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(2)}/克 补仓 ${suggestedGrams.toFixed(
            2
          )}g，均价由 ¥${diagnosis.avgCostCnyG.toFixed(2)} 降至 ¥${postAvgCost.toFixed(2)}/克`;
          whenToAct = `等待回踩 ¥${cleanBuyHigh.toFixed(2)}/克 以下出现止跌信号分批买入，反弹至 ¥${postAvgCost.toFixed(
            2
          )}/克 上方可先出掉补仓筹码做 T`;
          postActionSummary = `摊薄后持仓 ${postGrams.toFixed(2)}g，回本所需涨幅由 +${Math.max(
            0,
            diagnosis.breakevenNeededPct
          ).toFixed(1)}% 降至 +${Math.max(0, newNeedPct).toFixed(1)}%`;
        } else {
          actionCode = "hold_watch";
          actionVerb = "观望";
          actionLabel = "高抛低吸解套";
          tranchesText = "仓位已较重，利用波段降成本";
          headline = `当前仓位占比 ${diagnosis.allocationPct.toFixed(0)}%，暂不追加新资金，反弹至 ¥${r1Cny.toFixed(
            2
          )}/克 做 20% 差价降本`;
          whenToAct = `反弹遇阻先卖 20%，跌回 ¥${cleanBuyLow.toFixed(2)}/克 再接回，逐步下移持仓成本`;
          postActionSummary = `不增加总风险敞口，通过波段差价修复 ¥${Math.abs(diagnosis.unrealizedPnlCny).toFixed(
            0
          )} 浮亏`;
        }
      } else {
        // Aggressive on drawdown
        if (hasRealCash && !isHeavyPosition && (isOversold || horizonScore >= 44)) {
          suggestedAmountCny = round2(cashForSizing * 0.65);
          suggestedGrams = round2(suggestedAmountCny / assumedBuyFillCny);
          actionCode = "add_position";
          actionVerb = "加仓";
          actionLabel = "左侧/右侧博弈反抽摊平";
          tranchesText = "分 2 批快速拉低均价";
          postGrams = round2(diagnosis.grams + suggestedGrams);
          postAvgCost = round2(
            (diagnosis.costTotalCny + suggestedGrams * assumedBuyFillCny) / Math.max(0.0001, postGrams)
          );
          headline = `积极补仓 ${suggestedGrams.toFixed(2)}g（约 ¥${suggestedAmountCny.toLocaleString("zh-CN", {
            maximumFractionDigits: 0,
          })}），一口气将均价压至 ¥${postAvgCost.toFixed(2)}/克 加速解套转盈`;
          whenToAct = `在 ¥${cleanBuyLow.toFixed(2)}~¥${cleanBuyHigh.toFixed(2)}/克 企稳时介入，若跌破 ¥${stopLossCny.toFixed(
            2
          )}/克 必须果断止损补仓部分`;
          postActionSummary = `摊薄后总持仓 ${postGrams.toFixed(2)}g，均价 ¥${postAvgCost.toFixed(
            2
          )}/克，反抽至 ¥${tp1Cny.toFixed(2)}/克 即可扭亏为盈`;
        } else {
          const cutRatio = 0.35;
          suggestedGrams = round2(diagnosis.grams * cutRatio);
          suggestedAmountCny = round2(suggestedGrams * curCny);
          actionCode = "trim_risk";
          actionVerb = "减仓";
          actionLabel = "破位止损换主动权";
          tranchesText = "跌破防守线果断砍掉弱势仓";
          realizedPnlFromAction = suggestedGrams * (stopLossCny * (1 - feeRate) - diagnosis.avgCostCnyG);
          postGrams = round2(diagnosis.grams - suggestedGrams);
          headline = `若放量跌破 ¥${stopLossCny.toFixed(2)}/克，先止损 ${suggestedGrams.toFixed(
            2
          )}g 保存弹药，等待更低位置重新接回`;
          whenToAct = `以 ¥${stopLossCny.toFixed(2)}/克 为严格止损触发线；守住则继续博弈反弹`;
          postActionSummary = `保留核心 ${postGrams.toFixed(2)}g，避免极端单边下跌造成过大回撤`;
        }
      }
    }

    // Capital denominator for return percentage
    const capitalBaseCny = Math.max(
      1,
      diagnosis.hasPosition
        ? diagnosis.costTotalCny + (actionVerb === "加仓" ? suggestedAmountCny : 0)
        : suggestedAmountCny > 0
        ? suggestedAmountCny
        : cashForSizing
    );

    const optTargetCny = Math.max(tp2Cny, postAvgCost > 0 ? postAvgCost * (1 + 0.03 * horizonMult) : tp2Cny);
    const baseTargetCny = Math.max(tp1Cny, curCny + atrCnyG * 0.65);

    const optimistic = makeScenario(
      "乐观目标 (T2)",
      optTargetCny,
      fx,
      prem,
      postGrams,
      postAvgCost,
      realizedPnlFromAction,
      capitalBaseCny,
      diagnosis.unrealizedPnlCny,
      feeCnyG
    );
    const base = makeScenario(
      "基准预期 (T1)",
      baseTargetCny,
      fx,
      prem,
      postGrams,
      postAvgCost,
      realizedPnlFromAction,
      capitalBaseCny,
      diagnosis.unrealizedPnlCny,
      feeCnyG
    );
    const pessimistic = makeScenario(
      "止损防守 (SL)",
      stopLossCny,
      fx,
      prem,
      postGrams,
      postAvgCost,
      realizedPnlFromAction,
      capitalBaseCny,
      diagnosis.unrealizedPnlCny,
      feeCnyG
    );

    const refEntry = actionVerb === "买入" || actionVerb === "加仓" ? assumedBuyFillCny : curCny;
    const rewardGap = Math.max(0.5, baseTargetCny - refEntry);
    const riskGap = Math.max(0.5, refEntry - stopLossCny);
    const riskRewardRatio = round2(clamp(rewardGap / riskGap, 0.5, 6.0));

    const winBiasPct = Math.round(
      clamp(
        horizonScore * 0.55 + (isCon ? 22 : isBal ? 18 : 13) + (isOversold ? 5 : isOverbought ? -6 : 0),
        34,
        78
      )
    );

    const expectedHorizon =
      portfolio.holdingHorizon === "short"
        ? isAgg
          ? "1 ~ 5 个交易日"
          : "3 ~ 10 个交易日"
        : portfolio.holdingHorizon === "long"
        ? isCon
          ? "3 ~ 12 个月"
          : "2 ~ 6 个月"
        : isCon
        ? "3 ~ 8 周"
        : isBal
        ? "2 ~ 6 周"
        : "1 ~ 3 周";

    const rationale: string[] = [
      `参考日线 ATR 波动约 ¥${atrCnyG.toFixed(2)}/克（${atrPct.toFixed(2)}%），止盈止损按真实波动率动态校准。`,
      `已扣除「${CHANNEL_META[portfolio.channel].label}」估算摩擦 ¥${feeCnyG.toFixed(
        2
      )}/克（约 ${diagnosis.estimatedFeeRatePct.toFixed(2)}%），预测收益为到手净值。`,
      tf4h?.rsi14
        ? `多周期动能：1H RSI ${rsi1h.toFixed(0)} / 4H RSI ${tf4h.rsi14.toFixed(0)}，五维综合得分 ${compositeScore}/100。`
        : `结合当前五维综合评分 ${compositeScore}/100（${marketStanceLabel}）与用户持有周期动态加权。`,
    ];

    const riskWarning = isCon
      ? "保守策略可能因买点挂单较深而踏空单边暴涨行情，适合厌恶回撤资金。"
      : isBal
      ? "若突发重磅利率/地缘黑天鹅导致跳空跌破支撑，请严格执行分批与止损纪律。"
      : "激进策略仓位弹性大、短线波动剧烈，务必用闲钱参与并严禁加杠杆硬扛。";

    const recommended =
      (portfolio.holdingHorizon === "long" && isCon) ||
      (portfolio.holdingHorizon === "medium" && isBal) ||
      (portfolio.holdingHorizon === "short" && (horizonScore >= 60 ? isAgg : isBal));

    return {
      tier,
      title,
      subtitle,
      riskTag,
      riskScore,
      recommended,
      actionCode,
      actionLabel,
      actionVerb,
      headline,
      whenToAct,
      suggestedGrams,
      suggestedAmountCny,
      tranchesText,
      buyZoneUsd: buyZoneCnyG
        ? [
            round2(cnyPerGramToUsd(buyZoneCnyG[0], fx, prem)),
            round2(cnyPerGramToUsd(buyZoneCnyG[1], fx, prem)),
          ]
        : null,
      buyZoneCnyG,
      sellTarget1Usd: round2(cnyPerGramToUsd(tp1Cny, fx, prem)),
      sellTarget1CnyG: tp1Cny,
      sellTarget2Usd: round2(cnyPerGramToUsd(tp2Cny, fx, prem)),
      sellTarget2CnyG: tp2Cny,
      stopLossUsd: round2(cnyPerGramToUsd(stopLossCny, fx, prem)),
      stopLossCnyG: stopLossCny,
      postActionGrams: postGrams,
      postActionAvgCostCnyG: round2(postAvgCost),
      postActionSummary,
      expectedHorizon,
      riskRewardRatio,
      winBiasPct,
      scenarios: {
        optimistic,
        base,
        pessimistic,
      },
      rationale,
      riskWarning,
      overlaySpec: {
        tier,
        tierLabel: title,
        costPriceUsd: diagnosis.hasPosition ? round2(diagnosis.avgCostUsdOz) : null,
        buyPriceUsd: buyZoneCnyG ? round2(cnyPerGramToUsd(buyZoneCnyG[1], fx, prem)) : null,
        takeProfitUsd: round2(cnyPerGramToUsd(tp1Cny, fx, prem)),
        stopLossUsd: round2(cnyPerGramToUsd(stopLossCny, fx, prem)),
      },
    };
  };

  const strategies: Record<RiskTierKey, RiskTierStrategy> = {
    conservative: buildTierStrategy("conservative"),
    balanced: buildTierStrategy("balanced"),
    aggressive: buildTierStrategy("aggressive"),
  };

  // Key reasons & watch signals
  const keyReasons: string[] = [];
  if (diagnosis.hasPosition) {
    keyReasons.push(
      `持仓体检：持有 ${diagnosis.grams.toFixed(2)}g，均价 ¥${diagnosis.avgCostCnyG.toFixed(
        2
      )}/克，当前市值 ¥${diagnosis.marketValueCny.toLocaleString("zh-CN", {
        maximumFractionDigits: 0,
      })}，${diagnosis.unrealizedPnlCny >= 0 ? "浮盈" : "浮亏"} ${
        diagnosis.unrealizedPnlCny >= 0 ? "+" : ""
      }¥${diagnosis.unrealizedPnlCny.toFixed(0)}（${
        diagnosis.unrealizedPnlPct >= 0 ? "+" : ""
      }${diagnosis.unrealizedPnlPct.toFixed(2)}%）。`
    );
  } else {
    keyReasons.push(
      `空仓状态：可用预算 ¥${diagnosis.availableCashCny.toLocaleString("zh-CN", {
        maximumFractionDigits: 0,
      })}，可按当前金价约购入 ${(diagnosis.availableCashCny / curCny).toFixed(2)}g，具备充分择时主动权。`
    );
  }
  keyReasons.push(
    `五维研判：综合评分 ${compositeScore}/100（${marketStanceLabel}），适配「${
      HORIZON_META[portfolio.holdingHorizon].label
    }」加权得分为 ${horizonScore}/100。`
  );
  keyReasons.push(
    `结构位置：下方支撑 ¥${s1Cny.toFixed(2)} / ¥${s2Cny.toFixed(2)}/克，上方阻力 ¥${r1Cny.toFixed(
      2
    )} / ¥${r2Cny.toFixed(2)}/克，近 52 周处于 ${pct52w.toFixed(0)}% 分位。`
  );
  if (isPhysical) {
    keyReasons.push(
      `渠道提示：实物金条工费与回购扣减约 ¥${feeCnyG.toFixed(1)}/克（${diagnosis.estimatedFeeRatePct.toFixed(
        2
      )}%），策略已自动抑制短线频繁换手。`
    );
  }
  if (report?.domesticMetrics) {
    const dm = report.domesticMetrics;
    if (dm.sgePremiumCnyG >= 10) {
      keyReasons.push(
        `溢价提示：当前上海金较国际折算价溢价 +¥${dm.sgePremiumCnyG.toFixed(
          2
        )}/克（${dm.premiumLabel}），新增买入建议分批慢买，防溢价回落损耗。`
      );
    } else if (!dm.sgeIsOpen && Math.abs(dm.offHoursDeltaCnyG) >= 0.8) {
      keyReasons.push(
        `休市风向：国内休市期间外盘变动 ${dm.offHoursMovePct >= 0 ? "+" : ""}${dm.offHoursMovePct.toFixed(
          2
        )}%，下一时段国内预估开盘约 ¥${dm.impliedOpenCnyG.toFixed(2)}/克。`
      );
    }
  }

  const watchSignals: string[] = [
    `🟢 低吸/加仓观察线：回踩 ¥${s1Cny.toFixed(2)} ~ ¥${s2Cny.toFixed(2)}/克（$${s1Usd.toFixed(
      0
    )}~$${s2Usd.toFixed(0)}/oz）且出现缩量止跌`,
    `🟡 止盈/减仓观察线：上冲 ¥${r1Cny.toFixed(2)} ~ ¥${r2Cny.toFixed(2)}/克（$${r1Usd.toFixed(
      0
    )}~$${r2Usd.toFixed(0)}/oz）若放量滞涨分批落袋`,
    `🔴 风险失效红线：若放量有效跌破 ¥${strategies.balanced.stopLossCnyG.toFixed(
      2
    )}/克，说明短线多头结构破坏，优先防守`,
  ];

  const confidence = Math.round(
    clamp(
      (report ? report.dataCoveragePct * 0.4 + 38 : 48) + Math.abs(horizonScore - 50) * 0.45,
      46,
      88
    )
  );

  return {
    generatedAtMs: Date.now(),
    source,
    marketScore: compositeScore,
    marketStanceLabel,
    marketRegime,
    diagnosis,
    primaryActionCode,
    primaryActionLabel,
    primaryHeadline,
    primaryTimingHint,
    confidence,
    keyReasons,
    watchSignals,
    strategies,
    atrCnyG: round2(atrCnyG),
    atrPct: round2(atrPct),
  };
}
