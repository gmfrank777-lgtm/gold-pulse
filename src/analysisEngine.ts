import { computeDomesticBenchmarkMetrics } from "./domesticGoldEngine";
import { analyzeTimeframe, calcKeyPriceLevels, computeHistoricalBacktest } from "./indicators";
import { getUpcomingMacroEvents } from "./macroCalendar";
import { scoreAllHeadlines } from "./sentiment";
import type {
  AnalysisBundle,
  BookQuote,
  CapitalFlowSummary,
  CustomEventInput,
  DimensionAnalysis,
  DimensionKey,
  DomesticBenchmarkMetrics,
  DomesticGoldQuote,
  FactorItem,
  FeedSource,
  FullAnalysisReport,
  HorizonAdvice,
  HorizonKey,
  KeyPriceLevels,
  KlinePoint,
  MetricTile,
  ScoredHeadline,
  StanceLevel,
  TimeframeTechSnapshot,
  TradeTick,
} from "./types";

export interface AnalysisEngineContext {
  bundle: AnalysisBundle;
  source: FeedSource;
  livePriceUsd: number | null;
  liveBook: BookQuote | null;
  recentTrades: TradeTick[];
  fallbackKlines: KlinePoint[];
  fxRate: number;
  customEvents: CustomEventInput[];
  liveDomesticQuote?: DomesticGoldQuote | null;
  nowMs?: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function scoreToStance(score: number): { stance: StanceLevel; label: string } {
  if (score >= 72) return { stance: "strong_bull", label: "强烈看多" };
  if (score >= 58) return { stance: "bull", label: "偏多" };
  if (score >= 43) return { stance: "neutral", label: "中性震荡" };
  if (score >= 29) return { stance: "bear", label: "偏空" };
  return { stance: "strong_bear", label: "强烈看空" };
}

function impactTone(impact: number): "bull" | "bear" | "neutral" {
  if (impact >= 2) return "bull";
  if (impact <= -2) return "bear";
  return "neutral";
}

function signedNum(v: number, digits = 2, suffix = ""): string {
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(digits)}${suffix}`;
}

// ---------------------------------------------------------------------------
// 1. Fundamental Analysis (基本面)
// ---------------------------------------------------------------------------
function analyzeFundamental(
  bundle: AnalysisBundle,
  currentPriceUsd: number,
  fxRate: number,
  dailyTech: TimeframeTechSnapshot | null,
  keyLevels: KeyPriceLevels | null
): DimensionAnalysis {
  const m = bundle.macroData;
  const factors: FactorItem[] = [];
  const metrics: MetricTile[] = [];
  const tags: string[] = [];

  let weightedImpact = 0;
  let totalWeight = 0;
  let availableCount = 0;
  const totalSlots = 6;

  // 1) US 10Y Real Yield (TIPS) — #1 fundamental anchor for Gold
  if (m.us10yRealYield) {
    availableCount++;
    const ry = m.us10yRealYield;
    let levelImp = 0;
    if (ry.value < 0.5) levelImp = 10;
    else if (ry.value < 1.3) levelImp = 5;
    else if (ry.value < 2.0) levelImp = -1;
    else levelImp = -8;

    const deltaImp = clamp(-ry.change * 32, -12, 12);
    const imp = Math.round(clamp(levelImp + deltaImp, -18, 18));
    weightedImpact += imp * 1.4;
    totalWeight += 1.4;

    metrics.push({
      label: "美国10Y实际利率",
      valueText: `${ry.value.toFixed(2)}%`,
      subText: `20日变动 ${signedNum(ry.change, 2, "%")}`,
      tone: impactTone(imp),
      source: ry.source,
    });
    factors.push({
      name: "10年期美债实际利率 (TIPS)",
      value: `${ry.value.toFixed(2)}% (${signedNum(ry.change, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        imp >= 3
          ? "实际利率偏低或处于回落通道，降低无息黄金持有机会成本，构成核心利好。"
          : imp <= -3
          ? "实际利率偏高或上行，提升生息资产吸引力，对金价估值形成压制。"
          : "实际利率整体平稳，对黄金定价呈中性影响。",
      source: ry.source,
    });
    if (ry.change <= -0.12) tags.push("实际利率下行");
    else if (ry.change >= 0.12) tags.push("实际利率走高");
  } else {
    metrics.push({
      label: "美国10Y实际利率",
      valueText: "暂未获取",
      subText: "US Treasury TIPS",
      tone: "neutral",
      source: "未连接",
    });
  }

  // 2) US 10Y Nominal Treasury Yield
  if (m.us10yYield) {
    availableCount++;
    const y10 = m.us10yYield;
    const imp = Math.round(clamp(-y10.change * 26 + (y10.value < 3.8 ? 4 : y10.value > 4.6 ? -4 : 0), -14, 14));
    const w = m.us10yRealYield ? 0.7 : 1.3;
    weightedImpact += imp * w;
    totalWeight += w;

    metrics.push({
      label: "10Y 美债名义利率",
      valueText: `${y10.value.toFixed(2)}%`,
      subText: `20日 ${signedNum(y10.change, 2, "%")}`,
      tone: impactTone(imp),
      source: y10.source,
    });
    factors.push({
      name: "美国10Y名义美债收益率",
      value: `${y10.value.toFixed(2)}% (${signedNum(y10.change, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        y10.change < -0.1
          ? "美债收益率回落释放估值空间，助推黄金中枢抬升。"
          : y10.change > 0.1
          ? "美债名义收益率走高，对无息贵金属构成估值压制。"
          : "美债收益率窄幅波动，利率定价相对均衡。",
      source: y10.source,
    });
  } else {
    metrics.push({
      label: "10Y 美债名义利率",
      valueText: "暂未获取",
      subText: "Yahoo ^TNX / FRED",
      tone: "neutral",
      source: "未连接",
    });
  }

  // 3) US Dollar Index (DXY or ECB FX Basket Proxy)
  if (m.dxyIndex) {
    availableCount++;
    const dxy = m.dxyIndex;
    const trendImp = clamp(-dxy.changePct * 5.2, -13, 13);
    const levelImp = dxy.value < 99 ? 4 : dxy.value > 106 ? -4 : 0;
    const imp = Math.round(clamp(trendImp + levelImp, -16, 16));
    weightedImpact += imp * 1.3;
    totalWeight += 1.3;

    metrics.push({
      label: "美元指数 DXY",
      valueText: dxy.value.toFixed(2),
      subText: `20日 ${signedNum(dxy.changePct, 2, "%")}`,
      tone: impactTone(imp),
      source: dxy.source,
    });
    factors.push({
      name: "美元指数 (计价货币反向因子)",
      value: `${dxy.value.toFixed(2)} (${signedNum(dxy.changePct, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        imp >= 3
          ? "美元指数走弱，提升非美买家购买力并直接利好美元计价黄金。"
          : imp <= -3
          ? "美元偏强运行，对国际现货金价构成反向汇兑压制。"
          : "美元指数横盘震荡，汇率因子暂未形成单边驱动。",
      source: dxy.source,
    });
    if (dxy.changePct <= -1.2) tags.push("弱美元利好");
    else if (dxy.changePct >= 1.2) tags.push("强美元压制");
  } else if (m.usdFxBasket20dPct !== null) {
    availableCount++;
    const pct = m.usdFxBasket20dPct;
    const imp = Math.round(clamp(-pct * 5.0, -14, 14));
    weightedImpact += imp * 1.1;
    totalWeight += 1.1;

    metrics.push({
      label: "美元篮子20日趋势",
      valueText: signedNum(pct, 2, "%"),
      subText: "EUR/JPY/GBP/CHF 加权",
      tone: impactTone(imp),
      source: "ECB 汇率推算",
    });
    factors.push({
      name: "美元主要货币篮子强弱 (ECB代理)",
      value: `20日 ${signedNum(pct, 2, "%")}`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        imp >= 3
          ? "美元相对欧元/日元/英镑一篮子货币走弱，提振国际金价。"
          : imp <= -3
          ? "美元相对主要非美货币走强，对美元金价产生一定阻力。"
          : "美元汇率篮子基本持稳。",
      source: "Frankfurter (ECB)",
    });
  } else {
    metrics.push({
      label: "美元指数 DXY",
      valueText: "暂未获取",
      subText: "Yahoo DX-Y.NYB",
      tone: "neutral",
      source: "未连接",
    });
  }

  // 4) Inflation Expectations (10Y Breakeven)
  if (m.us10yBreakeven) {
    availableCount++;
    const be = m.us10yBreakeven;
    let imp = 0;
    if (be.value >= 2.4) imp += 6;
    else if (be.value >= 2.15) imp += 3;
    else if (be.value < 1.8) imp -= 4;
    imp += clamp(be.change * 20, -4, 4);
    imp = Math.round(clamp(imp, -10, 10));
    weightedImpact += imp * 0.85;
    totalWeight += 0.85;

    metrics.push({
      label: "10Y 通胀预期",
      valueText: `${be.value.toFixed(2)}%`,
      subText: `20日 ${signedNum(be.change, 2, "%")}`,
      tone: impactTone(imp),
      source: be.source,
    });
    factors.push({
      name: "10Y 盈亏平衡通胀预期 (T10YIE)",
      value: `${be.value.toFixed(2)}%`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        be.value >= 2.3
          ? "中长期通胀预期高于美联储2%目标，强化黄金抗通胀配置逻辑。"
          : "通胀预期整体受控，抗通胀溢价温和。",
      source: be.source,
    });
    if (be.value >= 2.35) tags.push("通胀粘性支撑");
  }

  // 5) Gold/Silver Ratio & Gold/Oil Ratio
  if (m.silverPrice && m.silverPrice.value > 0 && currentPriceUsd > 0) {
    availableCount++;
    const gsRatio = currentPriceUsd / m.silverPrice.value;
    const imp = gsRatio > 88 ? 4 : gsRatio < 62 ? -2 : 2;
    weightedImpact += imp * 0.55;
    totalWeight += 0.55;

    const goText =
      m.oilPrice && m.oilPrice.value > 0
        ? `金油比 ${(currentPriceUsd / m.oilPrice.value).toFixed(1)}`
        : `白银 $${m.silverPrice.value.toFixed(2)}`;

    metrics.push({
      label: "金银比 (Au/Ag)",
      valueText: gsRatio.toFixed(1),
      subText: goText,
      tone: gsRatio > 88 ? "gold" : "neutral",
      source: m.silverPrice.source,
    });
    factors.push({
      name: "贵金属与大宗比价 (金银比 / 金油比)",
      value: `金银比 ${gsRatio.toFixed(1)} · ${goText}`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        gsRatio > 88
          ? "金银比处于历史偏高位，反映市场防御与货币属性需求强于工业复苏需求。"
          : gsRatio < 65
          ? "金银比偏低，反映周期与工业金属情绪更占优。"
          : "金银比位于中性均衡区间，贵金属板块走势健康。",
      source: m.silverPrice.source,
    });
  }

  // 6) USD/CNY Exchange Rate Cushion (especially valuable for CNY/g pricing)
  if (m.usdCny) {
    availableCount++;
    const fx = m.usdCny;
    const imp = Math.round(clamp(fx.changePct * 3.8, -6, 7));
    weightedImpact += imp * 0.6;
    totalWeight += 0.6;

    metrics.push({
      label: "USD/CNY 汇兑因子",
      valueText: fx.value.toFixed(4),
      subText: `20日 ${signedNum(fx.changePct, 2, "%")}`,
      tone: impactTone(imp),
      source: fx.source,
    });
    factors.push({
      name: "人民币汇率对国内金价支撑",
      value: `${fx.value.toFixed(4)} (${signedNum(fx.changePct, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        fx.changePct > 0.35
          ? "人民币阶段性小幅承压，为人民币克价黄金提供额外汇兑缓冲增益。"
          : fx.changePct < -0.35
          ? "人民币阶段性升值，部分抵消国际美元金价涨幅（国内克价相对温和）。"
          : "人民币汇率双向窄幅企稳，内外盘金价联动度高。",
      source: fx.source,
    });
  } else {
    metrics.push({
      label: "USD/CNY 参考汇率",
      valueText: fxRate.toFixed(4),
      subText: "实时折算基准",
      tone: "neutral",
      source: "实时汇率",
    });
  }

  // Secular Structural Anchor: Long-term 1Y gold valuation / trend (always available if daily klines loaded)
  if (dailyTech && keyLevels) {
    const bias200 = keyLevels.biasMa200Pct;
    const secularImp =
      bias200 !== null ? Math.round(clamp(bias200 * 0.45, -8, 10)) : 0;
    const w = totalWeight < 1.5 ? 1.0 : 0.45;
    weightedImpact += secularImp * w;
    totalWeight += w;

    factors.push({
      name: "长期价格中枢与52周估值分位",
      value: `52周分位 ${keyLevels.percentile52w.toFixed(0)}%${
        bias200 !== null ? ` · 偏离年线 ${signedNum(bias200, 1, "%")}` : ""
      }`,
      impact: secularImp,
      tone: impactTone(secularImp),
      detail:
        keyLevels.percentile52w >= 80
          ? "金价运行在52周高位强势区间，反映全球央行购金与债务赤字溢价，但需警惕均值回归波动。"
          : keyLevels.percentile52w <= 30
          ? "金价回落至52周低分位区域，中长期安全边际相对充足。"
          : "金价处于年度中枢合理区间，长期配置性价比均衡。",
      source: "日线周期统计",
    });
  }

  // Normalize score around 50
  const avgImpact = totalWeight > 0 ? weightedImpact / totalWeight : 0;
  const score = Math.round(clamp(50 + avgImpact * 2.1, 14, 90));
  const { stance, label: stanceLabel } = scoreToStance(score);
  const confidence = Math.round(clamp(30 + (availableCount / totalSlots) * 65, 30, 95));

  if (tags.length === 0) {
    tags.push(score >= 58 ? "宏观偏暖" : score <= 42 ? "利率/美元压制" : "宏观多空均衡");
  }

  const summary =
    availableCount === 0
      ? "当前处于离线/预览模式，未接入外部宏观接口；基本面暂以黄金长期趋势结构与汇率中枢评估。"
      : score >= 62
      ? "实际利率与美元因子整体对黄金友好，叠加中长期通胀与配置需求，基本面形成较强底部支撑。"
      : score <= 40
      ? "美债收益率或美元指数偏强运行，抬高持有无息黄金的机会成本，基本面短期面临估值压力。"
      : "实际利率、美元指数与通胀预期多空交织，黄金基本面处于均衡拉锯状态，需结合政策与技术面确认方向。";

  return {
    key: "fundamental",
    title: "基本面",
    subtitle: "实际利率 · 美元指数 · 通胀与贵金属比价",
    score,
    stance,
    stanceLabel,
    confidence,
    summary,
    metrics: metrics.slice(0, 6),
    factors,
    tags,
  };
}

// ---------------------------------------------------------------------------
// 2. Technical Analysis (技术面)
// ---------------------------------------------------------------------------
interface TechnicalBundleResult {
  dimension: DimensionAnalysis;
  multiTimeframe: TimeframeTechSnapshot[];
  keyLevels: KeyPriceLevels | null;
  shortTechScore: number;
  mediumLongTechScore: number;
  secularTechScore: number;
  isShortOverbought: boolean;
  isShortOversold: boolean;
  atr4h: number | null;
  atr1d: number | null;
}

function analyzeTechnical(
  bundle: AnalysisBundle,
  currentPriceUsd: number,
  fallbackKlines: KlinePoint[]
): TechnicalBundleResult {
  const k15 = bundle.klines15m.length >= 20 ? bundle.klines15m : [];
  const k1h = bundle.klines1h.length >= 20 ? bundle.klines1h : fallbackKlines;
  const k4h = bundle.klines4h.length >= 20 ? bundle.klines4h : [];
  const k1d = bundle.klines1d.length >= 20 ? bundle.klines1d : [];

  // Patch live price into latest candle clone so technical metrics react to live WS ticks
  const patchLatest = (arr: KlinePoint[]): KlinePoint[] => {
    if (arr.length === 0 || !Number.isFinite(currentPriceUsd) || currentPriceUsd <= 0) return arr;
    const copy = arr.slice();
    const last = { ...copy[copy.length - 1] };
    last.close = currentPriceUsd;
    last.high = Math.max(last.high, currentPriceUsd);
    last.low = Math.min(last.low, currentPriceUsd);
    copy[copy.length - 1] = last;
    return copy;
  };

  const t15 = analyzeTimeframe(patchLatest(k15), "15m", "15分");
  const t1h = analyzeTimeframe(patchLatest(k1h), "1h", "1小时");
  const t4h = analyzeTimeframe(patchLatest(k4h), "4h", "4小时");
  const t1d = analyzeTimeframe(patchLatest(k1d), "1d", "日线");

  const multiTimeframe = [t15, t1h, t4h, t1d].filter(
    (t): t is TimeframeTechSnapshot => t !== null
  );

  const keyLevels = calcKeyPriceLevels(
    patchLatest(k1d.length >= 5 ? k1d : k4h.length >= 5 ? k4h : k1h),
    currentPriceUsd
  );

  const weightedAvg = (items: { snap: TimeframeTechSnapshot | null; w: number }[]): number => {
    let num = 0;
    let den = 0;
    for (const it of items) {
      if (it.snap) {
        num += it.snap.score * it.w;
        den += it.w;
      }
    }
    return den > 0 ? Math.round(num / den) : 50;
  };

  const overallScore = weightedAvg([
    { snap: t15, w: 0.15 },
    { snap: t1h, w: 0.25 },
    { snap: t4h, w: 0.30 },
    { snap: t1d, w: 0.30 },
  ]);

  const shortTechScore = weightedAvg([
    { snap: t15, w: 0.25 },
    { snap: t1h, w: 0.45 },
    { snap: t4h, w: 0.30 },
  ]);

  const mediumLongTechScore = weightedAvg([
    { snap: t4h, w: 0.30 },
    { snap: t1d, w: 0.70 },
  ]);

  // Secular score focuses on 1D MA60/MA200 & 52W trend
  let secularTechScore = t1d ? t1d.score : mediumLongTechScore;
  if (keyLevels?.biasMa200Pct !== null && keyLevels?.biasMa200Pct !== undefined) {
    secularTechScore = Math.round(
      clamp(55 + clamp(keyLevels.biasMa200Pct * 1.4, -22, 22) + (t1d && t1d.score > 50 ? 6 : -4), 15, 90)
    );
  }

  const primary = t4h ?? t1h ?? t1d ?? t15;
  const dailyOrPrimary = t1d ?? primary;

  const isShortOverbought =
    ((t1h?.rsi14 ?? 50) >= 73 || (t4h?.rsi14 ?? 50) >= 75) &&
    ((t1h?.bollPercentB ?? 0.5) >= 0.95 || (t4h?.bollPercentB ?? 0.5) >= 0.98);
  const isShortOversold =
    ((t1h?.rsi14 ?? 50) <= 28 || (t4h?.rsi14 ?? 50) <= 28) &&
    ((t1h?.bollPercentB ?? 0.5) <= 0.08 || (t4h?.bollPercentB ?? 0.5) <= 0.08);

  const metrics: MetricTile[] = [];
  const factors: FactorItem[] = [];
  const tags: string[] = [];

  if (primary) {
    const alignMap = {
      bullish_stack: "多头排列",
      bearish_stack: "空头排列",
      mixed: "均线交织",
    };
    const alignTone =
      primary.maAlignment === "bullish_stack"
        ? "bull"
        : primary.maAlignment === "bearish_stack"
        ? "bear"
        : "neutral";

    metrics.push({
      label: `均线结构 (${primary.label})`,
      valueText: alignMap[primary.maAlignment],
      subText: dailyOrPrimary?.ma200
        ? `年线偏离 ${signedNum(((currentPriceUsd - dailyOrPrimary.ma200) / dailyOrPrimary.ma200) * 100, 1, "%")}`
        : primary.ma20
        ? `MA20 偏离 ${signedNum(((currentPriceUsd - primary.ma20) / primary.ma20) * 100, 2, "%")}`
        : "--",
      tone: alignTone,
      source: `${bundle.source.toUpperCase()} 多周期`,
    });

    const rsi4h = t4h?.rsi14 ?? primary.rsi14;
    const rsi1d = t1d?.rsi14;
    const rsiTone =
      rsi4h === null
        ? "neutral"
        : rsi4h >= 72
        ? "gold"
        : rsi4h >= 55
        ? "bull"
        : rsi4h <= 28
        ? "gold"
        : rsi4h <= 45
        ? "bear"
        : "neutral";
    metrics.push({
      label: "RSI(14) 动量",
      valueText: rsi4h !== null ? rsi4h.toFixed(1) : "--",
      subText: `1H ${t1h?.rsi14?.toFixed(0) ?? "--"} · 日线 ${rsi1d?.toFixed(0) ?? "--"}`,
      tone: rsiTone,
      source: "Wilder RSI",
    });

    const macdMap = {
      golden: "金叉启动",
      death: "死叉转弱",
      bullish: "多头红柱",
      bearish: "空头绿柱",
      none: "零轴粘合",
    };
    const macdTone =
      primary.macdCross === "golden" || primary.macdCross === "bullish"
        ? "bull"
        : primary.macdCross === "death" || primary.macdCross === "bearish"
        ? "bear"
        : "neutral";
    metrics.push({
      label: `MACD (${primary.label})`,
      valueText: macdMap[primary.macdCross],
      subText:
        primary.macdDif !== null && primary.macdDea !== null
          ? `DIF ${primary.macdDif.toFixed(2)} / DEA ${primary.macdDea.toFixed(2)}`
          : "--",
      tone: macdTone,
      source: "12, 26, 9",
    });

    const pctB = primary.bollPercentB;
    const bw = primary.bollBandwidthPct;
    metrics.push({
      label: `布林带 %B (${primary.label})`,
      valueText: pctB !== null ? `${(pctB * 100).toFixed(0)}%` : "--",
      subText: bw !== null ? `带宽 ${bw.toFixed(2)}%${bw < 1.2 ? " (收口)" : bw > 3.5 ? " (扩张)" : ""}` : "--",
      tone: pctB !== null && pctB > 0.55 ? "bull" : pctB !== null && pctB < 0.45 ? "bear" : "neutral",
      source: "BOLL(20,2)",
    });

    metrics.push({
      label: "日线波动率 ATR(14)",
      valueText: t1d?.atrPct ? `${t1d.atrPct.toFixed(2)}%` : primary.atrPct ? `${primary.atrPct.toFixed(2)}%` : "--",
      subText: t1d?.atr14 ? `日均振幅 $${t1d.atr14.toFixed(1)}/oz` : "--",
      tone: "gold",
      source: "风险止损基准",
    });

    metrics.push({
      label: "52周价格分位",
      valueText: keyLevels ? `${keyLevels.percentile52w.toFixed(0)}%` : "--",
      subText: keyLevels
        ? `年低 $${keyLevels.low52w.toFixed(0)} ~ 年高 $${keyLevels.high52w.toFixed(0)}`
        : "--",
      tone: keyLevels && keyLevels.percentile52w > 70 ? "bull" : "neutral",
      source: "日线 260 根",
    });

    // Factors
    const bullCount = multiTimeframe.filter((t) => t.score >= 58).length;
    const bearCount = multiTimeframe.filter((t) => t.score <= 42).length;
    const mtfImp = Math.round((overallScore - 50) * 0.45);
    factors.push({
      name: "多周期趋势共振 (15m/1H/4H/1D)",
      value: `${bullCount}多 / ${multiTimeframe.length - bullCount - bearCount}震荡 / ${bearCount}空`,
      impact: mtfImp,
      tone: impactTone(mtfImp),
      detail:
        bullCount >= 3
          ? "短中长多个周期同步看多，形成较强顺势多头共振格局。"
          : bearCount >= 3
          ? "多周期共振偏空，趋势延续下行风险较高，慎盲目抄底。"
          : "大小周期信号出现分化，短线可能围绕均线震荡换手。",
      source: `${bundle.source.toUpperCase()} K线`,
    });

    if (t1d) {
      const maImp =
        t1d.maAlignment === "bullish_stack"
          ? 12
          : t1d.maAlignment === "bearish_stack"
          ? -12
          : t1d.ma20 && currentPriceUsd > t1d.ma20
          ? 5
          : -5;
      factors.push({
        name: "日线均线系统 (MA7/20/60/200)",
        value: alignMap[t1d.maAlignment],
        impact: maImp,
        tone: impactTone(maImp),
        detail:
          t1d.maAlignment === "bullish_stack"
            ? "日线呈标准多头排列，均线系统向上发散，回踩MA20/MA60具备技术支撑。"
            : t1d.maAlignment === "bearish_stack"
            ? "日线均线空头排列，上方均线逐级构成反压。"
            : "日线均线相互缠绕，趋势方向有待有效放量突破确认。",
        source: "日线 SMA/EMA",
      });
    }

    if (rsi4h !== null) {
      const rsiImp =
        rsi4h >= 75 ? -4 : rsi4h >= 55 ? 8 : rsi4h <= 25 ? 4 : rsi4h <= 45 ? -8 : 0;
      factors.push({
        name: "RSI(14) & KDJ 动量强弱",
        value: `4H RSI ${rsi4h.toFixed(1)}${primary.kdjJ !== null ? ` · J值 ${primary.kdjJ.toFixed(0)}` : ""}`,
        impact: rsiImp,
        tone: impactTone(rsiImp),
        detail: isShortOverbought
          ? "短周期 RSI 与布林带同步触及超买区，动能强劲但短线追高盈亏比下降，谨防技术回踩。"
          : isShortOversold
          ? "短周期指标进入超卖区间，存在技术性反抽修复需求。"
          : rsi4h >= 55
          ? "动量处于健康多头区间，买盘节奏稳健且尚未极端过热。"
          : rsi4h <= 45
          ? "动量指标弱于中轴，多头承接力度偏弱。"
          : "震荡指标位于50中轴附近，方向性尚不极端。",
        source: "RSI / KDJ",
      });
    }

    const macdImp =
      primary.macdCross === "golden"
        ? 11
        : primary.macdCross === "death"
        ? -11
        : primary.macdCross === "bullish"
        ? 6
        : primary.macdCross === "bearish"
        ? -6
        : 0;
    factors.push({
      name: `MACD 与布林通道 (${primary.label})`,
      value: `${macdMap[primary.macdCross]} · %B ${pctB !== null ? `${(pctB * 100).toFixed(0)}%` : "--"}`,
      impact: macdImp,
      tone: impactTone(macdImp),
      detail:
        primary.macdCross === "golden"
          ? "MACD 形成金叉，短期上行动能重新加速。"
          : primary.macdCross === "death"
          ? "MACD 出现死叉，动能由强转弱，需防范下探布林中下轨。"
          : primary.bollBandwidthPct !== null && primary.bollBandwidthPct < 1.2
          ? "布林带显著收口，波动率压缩至低位，警惕即将出现的方向性变盘突破。"
          : "MACD 与布林通道延续当前波段结构。",
      source: "MACD / BOLL",
    });

    if (isShortOverbought) tags.push("短线超买防回踩");
    if (isShortOversold) tags.push("短线超卖待反抽");
    if (t1d?.maAlignment === "bullish_stack") tags.push("日线多头排列");
    if (t1d?.maAlignment === "bearish_stack") tags.push("日线空头排列");
    if (primary.macdCross === "golden") tags.push("MACD金叉");
    if (primary.macdCross === "death") tags.push("MACD死叉");
    if (tags.length === 0) tags.push(primary.trendLabel);
  }

  const { stance, label: stanceLabel } = scoreToStance(overallScore);
  const confidence = Math.round(clamp(25 + multiTimeframe.length * 18, 25, 96));

  const summary =
    multiTimeframe.length === 0
      ? "正在等待多周期 K 线数据加载完成后生成技术面诊断。"
      : overallScore >= 65
      ? `多周期技术形态偏强（${t1d?.trendLabel ?? "上行"}），均线与MACD共振向上${
          isShortOverbought ? "，但短线已逼近超买区，建议等待回踩支撑而非盲目追高。" : "，趋势延续性良好。"
        }`
      : overallScore <= 38
      ? `技术结构偏弱，价格受压于关键均线下方${
          isShortOversold ? "，不过短线超卖可能引发弱反抽，注意严控风控止损。" : "，建议以防守观望为主。"
        }`
      : "各周期技术信号偏震荡，价格处于区间中枢整理，关注布林带上下轨及关键 Pivot 支撑阻力的突破方向。";

  return {
    dimension: {
      key: "technical",
      title: "技术面",
      subtitle: "多周期均线 · MACD · RSI · 布林带与关键位",
      score: overallScore,
      stance,
      stanceLabel,
      confidence,
      summary,
      metrics,
      factors,
      tags,
    },
    multiTimeframe,
    keyLevels,
    shortTechScore,
    mediumLongTechScore,
    secularTechScore,
    isShortOverbought,
    isShortOversold,
    atr4h: t4h?.atr14 ?? t1h?.atr14 ?? null,
    atr1d: t1d?.atr14 ?? null,
  };
}

// ---------------------------------------------------------------------------
// 3. Capital Flow Analysis (资金面 — 本土上海金溢价 · 国内外黄金ETF规模动量 · 央行购金)
// ---------------------------------------------------------------------------
function analyzeCapital(
  bundle: AnalysisBundle,
  liveBook: BookQuote | null,
  recentTrades: TradeTick[],
  dailyTech: TimeframeTechSnapshot | null,
  domestic: DomesticBenchmarkMetrics | null
): { dimension: DimensionAnalysis; summary: CapitalFlowSummary } {
  const factors: FactorItem[] = [];
  const metrics: MetricTile[] = [];
  const tags: string[] = [];

  let weightedImpact = 0;
  let totalWeight = 0;
  let availableCount = 0;
  const totalSlots = 5;

  // 1) Domestic vs. International Gold Premium Temperature (上海金 Au99.99 vs 伦敦金折算)
  let sgePremiumCnyG: number | null = null;
  let sgePremiumPct: number | null = null;
  if (domestic) {
    availableCount++;
    sgePremiumCnyG = domestic.sgePremiumCnyG;
    sgePremiumPct = domestic.sgePremiumPct;

    // For domestic bank gold / Gold ETF buyers:
    // - Moderate positive premium (+1..+7) signals healthy domestic physical & savings demand (+5).
    // - Excessive premium (> +12) warns of domestic buyer crowding & premium mean-reversion loss (-6).
    // - Discount (< -2.5) offers high domestic buying safety cushion (+7).
    let imp = 2;
    if (sgePremiumCnyG >= 14) {
      imp = -7;
      tags.push("沪伦溢价偏高");
    } else if (sgePremiumCnyG >= 8) {
      imp = -2;
      tags.push("国内温和溢价");
    } else if (sgePremiumCnyG >= 1.5) {
      imp = 5;
      tags.push("国内买盘稳健");
    } else if (sgePremiumCnyG <= -2.5) {
      imp = 7;
      tags.push("国内折价安全垫");
    }
    weightedImpact += imp * 1.15;
    totalWeight += 1.15;

    metrics.push({
      label: "沪伦金境内外溢价",
      valueText: `${signedNum(sgePremiumCnyG, 2, " ¥/g")}`,
      subText: `${domestic.premiumLabel} (${signedNum(sgePremiumPct, 2, "%")})`,
      tone: domestic.premiumTone,
      source: "上海金 vs 国际折算",
    });
    factors.push({
      name: "境内外金价价差与国内买盘拥挤度",
      value: `${signedNum(sgePremiumCnyG, 2, " 元/克")} (${signedNum(sgePremiumPct, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail: domestic.premiumAdvice,
      source: "上海金 Au99.99 / 伦敦金",
    });
  }

  // 2) Domestic On-Exchange Gold ETF Scale & Flow Momentum (华安 518880 等国内四大黄金ETF)
  const cnEtfAumYi = domestic?.cnEtfTotalAumYi ?? null;
  const cnEtfTonnes = domestic?.cnEtfTotalTonnes ?? null;
  const cnEtfVr = domestic?.cnEtfVolumeRatio ?? null;
  if (domestic && domestic.etf518880Price > 0) {
    availableCount++;
    let imp = Math.round(clamp(domestic.etf518880ChangePct * 2.2, -9, 9));
    if (cnEtfVr !== null && cnEtfVr >= 1.2 && domestic.etf518880ChangePct > 0) {
      imp += 5;
      tags.push("国内ETF放量流入");
    } else if (cnEtfVr !== null && cnEtfVr >= 1.25 && domestic.etf518880ChangePct < -0.5) {
      imp -= 4;
      tags.push("国内ETF放量换手");
    } else if (cnEtfAumYi !== null && cnEtfAumYi >= 1000) {
      imp += 2;
    }
    imp = clamp(imp, -13, 14);
    weightedImpact += imp * 1.3;
    totalWeight += 1.3;

    const aumText =
      cnEtfAumYi !== null
        ? `四大ETF规模 ${cnEtfAumYi.toFixed(0)}亿${
            cnEtfTonnes !== null ? ` (≈${cnEtfTonnes.toFixed(0)}吨)` : ""
          }`
        : `518880 成交 ${domestic.etf518880TurnoverYi.toFixed(1)}亿`;

    metrics.push({
      label: "国内黄金ETF规模动量",
      valueText: cnEtfAumYi !== null ? `${cnEtfAumYi.toFixed(0)} 亿元` : `¥${domestic.etf518880Price.toFixed(3)}`,
      subText: `${
        cnEtfTonnes !== null ? `约持金 ${cnEtfTonnes.toFixed(0)} 吨 · ` : ""
      }518880 ${signedNum(domestic.etf518880ChangePct, 2, "%")}`,
      tone: impactTone(imp),
      source: "国内四大黄金ETF",
    });
    factors.push({
      name: "国内主流黄金 ETF 配置规模与交投热度",
      value: `${aumText}${cnEtfVr !== null ? ` · 5D/20D量比 ${cnEtfVr.toFixed(2)}x` : ""}`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        imp >= 4
          ? "国内头部场内黄金 ETF（华安518880/博时/易方达/国泰）交投活跃且价格走强，反映国内机构与个人配置资金积极承接。"
          : imp <= -4
          ? "国内黄金 ETF 阶段性放量回调，短线获利盘存在兑现减仓动作，宜等缩量企稳后分批低吸。"
          : "国内场内黄金 ETF 总持仓规模稳健，资金以中长期底仓配置与温和换手为主。",
      source: "上交所/深交所黄金ETF",
    });
  }

  // 3) Global Flagship Gold ETF (SPDR GLD) Holdings & Institutional Flow
  const gld = bundle.macroData.gldEtf;
  const gldVr = bundle.macroData.gldVolumeRatio;
  const spdrTonnes = domestic?.spdrGldTonnes ?? null;
  if (gld) {
    availableCount++;
    let imp = Math.round(clamp(gld.changePct * 2.2, -12, 12));
    if (gldVr !== null && gldVr > 1.15 && gld.changePct > 0) imp += 3;
    if (gldVr !== null && gldVr > 1.15 && gld.changePct < 0) imp -= 3;
    imp = clamp(imp, -14, 14);
    weightedImpact += imp * 1.25;
    totalWeight += 1.25;

    metrics.push({
      label: "全球黄金ETF (GLD)",
      valueText: spdrTonnes !== null ? `≈${spdrTonnes.toFixed(0)} 吨` : `$${gld.value.toFixed(2)}`,
      subText: `20日 ${signedNum(gld.changePct, 2, "%")}${gldVr ? ` · 量比 ${gldVr.toFixed(2)}x` : ""}`,
      tone: impactTone(imp),
      source: "SPDR Gold Trust",
    });
    factors.push({
      name: "全球最大黄金 ETF (SPDR GLD) 海外机构动量",
      value: `${spdrTonnes !== null ? `持仓约 ${spdrTonnes.toFixed(0)} 吨 · ` : ""}20日 ${signedNum(
        gld.changePct,
        2,
        "%"
      )}${gldVr ? ` · 量比 ${gldVr.toFixed(2)}x` : ""}`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        imp >= 4
          ? "海外最大黄金 ETF 呈现量价齐升态势，反映欧美资管与机构配置盘持续回流。"
          : imp <= -4
          ? "海外黄金 ETF 走弱承压，反映欧美机构资金存在阶段性获利了结或赎回。"
          : "海外黄金 ETF 规模与量价表现平稳，机构资金以存量底仓持有为主。",
      source: "SPDR GLD",
    });
    if (imp >= 5) tags.push("海外ETF资金回流");
  }

  // 4) Daily Price-Volume Synergy
  const volumeRatio20d = dailyTech?.volumeRatio ?? cnEtfVr ?? gldVr ?? null;
  if (volumeRatio20d !== null && volumeRatio20d > 0.05 && bundle.klines1d.length >= 3) {
    availableCount++;
    const recentBars = bundle.klines1d.slice(-3);
    const priceUp = recentBars[recentBars.length - 1].close >= recentBars[0].open;
    let imp = 0;
    let pvLabel = "量价平稳";
    if (volumeRatio20d >= 1.22 && priceUp) {
      imp = 9;
      pvLabel = "放量上攻";
      tags.push("放量上攻");
    } else if (volumeRatio20d >= 1.22 && !priceUp) {
      imp = -9;
      pvLabel = "放量调整";
      tags.push("放量抛压");
    } else if (volumeRatio20d <= 0.82 && !priceUp) {
      imp = 4;
      pvLabel = "缩量惜售回调";
      tags.push("缩量回调");
    } else if (volumeRatio20d <= 0.82 && priceUp) {
      imp = 1;
      pvLabel = "温和缩量缓升";
    }
    weightedImpact += imp * 0.95;
    totalWeight += 0.95;

    metrics.push({
      label: "近期量价配合度",
      valueText: `${volumeRatio20d.toFixed(2)}x`,
      subText: pvLabel,
      tone: impactTone(imp),
      source: "5D/20D 成交量比",
    });
    factors.push({
      name: "多日量能扩张与筹码锁定度",
      value: `量比 ${volumeRatio20d.toFixed(2)}x · ${pvLabel}`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        pvLabel === "放量上攻"
          ? "成交活跃度明显高于近20日均值且金价上行，增量买盘承接扎实。"
          : pvLabel === "放量调整"
          ? "回调伴随成交放大，显示短线获利盘涌出，积存金/ETF加仓宜等待缩量企稳。"
          : pvLabel === "缩量惜售回调"
          ? "金价小幅回踩但成交明显萎缩，说明中长线底仓锁定良好、抛压有限。"
          : "市场交投维持常态换手节奏。",
      source: "日线量价结构",
    });
  }

  // 5) Central Bank Gold Reserve Accumulation (央行黄金储备底仓)
  const pbocEvent = (bundle.calendarEvents ?? []).find((e) => e.title.includes("黄金储备"));
  availableCount++;
  const cbImp = 6;
  weightedImpact += cbImp * 0.85;
  totalWeight += 0.85;
  const pbocValText =
    pbocEvent && pbocEvent.actual
      ? `${pbocEvent.actual}${pbocEvent.unit}`
      : pbocEvent && pbocEvent.previous
      ? `前值 ${pbocEvent.previous}${pbocEvent.unit}`
      : "战略增持周期";
  metrics.push({
    label: "央行购金储备趋势",
    valueText: pbocValText,
    subText: "新兴市场央行配置底盘",
    tone: "bull",
    source: pbocEvent ? "官方储备数据" : "全球央行储备趋势",
  });
  factors.push({
    name: "中国及全球央行黄金储备战略买盘",
    value: pbocValText,
    impact: cbImp,
    tone: "bull",
    detail:
      "全球多国央行持续推进外汇储备多元化配置，低价格敏感度的主权买盘为积存金与黄金ETF提供坚实的中长期底部支撑。",
    source: pbocEvent ? "央行官方日程数据" : "主权储备配置",
  });

  // 6) Optional 24H Off-Hours Market Flow (only when 24H overseas feed provides active taker data, phrased cleanly)
  const flow1h = bundle.takerFlow1h.slice(-24).filter((k) => k.quoteVolume > 0 && k.takerBuyQuote > 0);
  let buyRatio24h: number | null = null;
  let netFlow24hUsd: number | null = null;
  let netFlow24hOz: number | null = null;
  const netFlow7dUsd: number | null = null;
  if (flow1h.length >= 6) {
    const totQuote = flow1h.reduce((s, k) => s + k.quoteVolume, 0);
    const buyQuote = flow1h.reduce((s, k) => s + k.takerBuyQuote, 0);
    const totBase = flow1h.reduce((s, k) => s + k.volume, 0);
    const buyBase = flow1h.reduce((s, k) => s + k.takerBuyBase, 0);
    buyRatio24h = totQuote > 0 ? (buyQuote / totQuote) * 100 : 50;
    netFlow24hUsd = 2 * buyQuote - totQuote;
    netFlow24hOz = 2 * buyBase - totBase;

    const imp = Math.round(clamp((buyRatio24h - 50) * 1.4, -10, 10));
    weightedImpact += imp * 0.55;
    totalWeight += 0.55;

    if (metrics.length < 6) {
      metrics.push({
        label: "24H 场外实时主买比",
        valueText: `${buyRatio24h.toFixed(1)}%`,
        subText: buyRatio24h >= 52 ? "休市/全天买盘偏强" : buyRatio24h <= 48 ? "短线卖盘偏多" : "多空换手均衡",
        tone: impactTone(imp),
        source: "24H 连续行情统计",
      });
    }
    factors.push({
      name: "24H 连续交易时段主动买卖倾向",
      value: `主动买盘占比 ${buyRatio24h.toFixed(1)}%`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        buyRatio24h >= 53
          ? "全天候连续交易市场中主动买盘占优，对国内次日开盘情绪偏正面。"
          : buyRatio24h <= 47
          ? "连续交易市场短线主动卖盘偏多，需留意盘中回踩支撑力度。"
          : "连续交易市场买卖力量均衡。",
      source: "24H 实时成交",
    });
  }

  let liveTapeBuyRatio: number | null = null;
  if (recentTrades.length >= 8) {
    let buyNotional = 0;
    let sellNotional = 0;
    for (const t of recentTrades) {
      const n = t.price * t.qty;
      if (t.isSell) sellNotional += n;
      else buyNotional += n;
    }
    const tot = buyNotional + sellNotional;
    if (tot > 0) {
      liveTapeBuyRatio = (buyNotional / tot) * 100;
    }
  }

  let bookImbalancePct: number | null = null;
  if (bundle.orderbook) {
    bookImbalancePct = bundle.orderbook.imbalanceRatio * 100;
  } else if (liveBook) {
    const tot = liveBook.bidQty + liveBook.askQty;
    bookImbalancePct = tot > 0 ? ((liveBook.bidQty - liveBook.askQty) / tot) * 100 : 0;
  }

  const avgImpact = totalWeight > 0 ? weightedImpact / totalWeight : 0;
  const score = Math.round(clamp(50 + avgImpact * 2.1, 16, 92));
  const { stance, label: stanceLabel } = scoreToStance(score);
  const confidence = Math.round(clamp(32 + (availableCount / totalSlots) * 62, 32, 95));

  if (tags.length === 0) {
    tags.push(score >= 58 ? "配置资金偏流入" : score <= 42 ? "获利资金偏兑现" : "存量资金均衡");
  }

  const summary =
    score >= 62
      ? "国内外黄金 ETF 配置资金、量价承接与央行储备买盘形成正向支撑，且国内溢价未见极端过热，资金环境利好稳步持金。"
      : score <= 40
      ? "黄金 ETF 出现阶段性获利兑现或国内沪伦金溢价偏高，短期增量承接偏谨慎，宜耐心等待回踩与溢价收敛。"
      : "国内外黄金 ETF 持仓规模稳健，境内外金价联动均衡，资金面处于温和换手蓄势阶段。";

  return {
    dimension: {
      key: "capital",
      title: "资金面",
      subtitle: "沪伦金溢价温度 · 国内外黄金ETF规模动量 · 央行购金",
      score,
      stance,
      stanceLabel,
      confidence,
      summary,
      metrics: metrics.slice(0, 6),
      factors,
      tags,
    },
    summary: {
      buyRatio24h,
      netFlow24hUsd,
      netFlow24hOz,
      netFlow7dUsd,
      volumeRatio20d,
      bookImbalancePct,
      liveTapeBuyRatio,
      fundingRatePct: null,
      openInterestUsd: null,
      spreadUsd: null,
      sgePremiumCnyG,
      sgePremiumPct,
      cnEtfTotalAumYi: cnEtfAumYi,
      cnEtfTotalTonnes: cnEtfTonnes,
      cnEtfVolumeRatio: cnEtfVr,
      spdrGldTonnes: spdrTonnes,
    },
  };
}

// ---------------------------------------------------------------------------
// 4. Policy Analysis (政策面)
// ---------------------------------------------------------------------------
function analyzePolicy(
  bundle: AnalysisBundle,
  scoredHeadlines: ScoredHeadline[]
): DimensionAnalysis {
  const m = bundle.macroData;
  const factors: FactorItem[] = [];
  const metrics: MetricTile[] = [];
  const tags: string[] = [];

  let weightedImpact = 0;
  let totalWeight = 0;
  let availableCount = 0;
  const totalSlots = 5;

  // 1) Fed Policy Rate Level & Direction
  if (m.fedFundsRate) {
    availableCount++;
    const ff = m.fedFundsRate;
    let imp = 0;
    if (ff.change <= -0.15) imp = 14; // active rate cut cycle
    else if (ff.change >= 0.15) imp = -14; // active hike cycle
    else if (ff.value >= 4.75) imp = -4; // restrictive plateau
    else if (ff.value <= 2.5) imp = 8; // accommodative
    else imp = 2;

    weightedImpact += imp * 1.1;
    totalWeight += 1.1;

    metrics.push({
      label: "美联储政策利率",
      valueText: `${ff.value.toFixed(2)}%`,
      subText: `近期变动 ${signedNum(ff.change, 2, "%")}`,
      tone: impactTone(imp),
      source: ff.source,
    });
    factors.push({
      name: "美联储基准利率周期 (EFFR)",
      value: `${ff.value.toFixed(2)}% (${signedNum(ff.change, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        ff.change <= -0.15
          ? "联邦基金利率处于实质性下调通道，货币宽松周期确认利好黄金中长期重估。"
          : ff.change >= 0.15
          ? "基准利率上行周期压制无息资产估值。"
          : ff.value >= 4.5
          ? "政策利率维持相对高位平台，重点观察后续降息路径与前瞻指引。"
          : "基准利率处于温和中性区间。",
      source: ff.source,
    });
    if (ff.change <= -0.15) tags.push("实质降息周期");
  } else {
    metrics.push({
      label: "美联储政策利率",
      valueText: "暂未获取",
      subText: "NY Fed EFFR / 3M国债",
      tone: "neutral",
      source: "未连接",
    });
  }

  // 2) Market Rate-Cut Pricing (2Y Yield - Fed Funds Spread)
  if (m.us2yYield && m.fedFundsRate) {
    availableCount++;
    const spread2yFf = m.us2yYield.value - m.fedFundsRate.value;
    let imp = 0;
    let label = "政策预期中性";
    if (spread2yFf <= -0.5) {
      imp = 16;
      label = "强定价降息周期";
      tags.push("强降息定价");
    } else if (spread2yFf <= -0.15) {
      imp = 9;
      label = "温和降息预期";
      tags.push("偏鸽降息预期");
    } else if (spread2yFf >= 0.25) {
      imp = -12;
      label = "鹰派紧缩定价";
      tags.push("鹰派利率风险");
    }
    weightedImpact += imp * 1.35;
    totalWeight += 1.35;

    metrics.push({
      label: "降息预期利差 (2Y-FF)",
      valueText: `${signedNum(spread2yFf, 2, "%")}`,
      subText: label,
      tone: impactTone(imp),
      source: "债市前瞻定价",
    });
    factors.push({
      name: "债市利率预期定价 (2Y美债 - 政策利率)",
      value: `${signedNum(spread2yFf, 2, "%")} · ${label}`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        spread2yFf <= -0.15
          ? "2年期美债收益率显著低于联邦基金利率，说明债券市场正在提前交易美联储降息宽松预期。"
          : spread2yFf >= 0.25
          ? "2年期美债高于政策利率，市场押注利率长期维持高位或二次紧缩，不利黄金。"
          : "短端美债与政策利率贴合，市场定价美联储短期按兵不动。",
      source: "FRED DGS2 & DFF",
    });
  } else if (m.us2yYield) {
    availableCount++;
    const imp = Math.round(clamp(-m.us2yYield.change * 24, -12, 12));
    weightedImpact += imp * 1.0;
    totalWeight += 1.0;
    metrics.push({
      label: "美国2Y政策敏感利率",
      valueText: `${m.us2yYield.value.toFixed(2)}%`,
      subText: `20日 ${signedNum(m.us2yYield.change, 2, "%")}`,
      tone: impactTone(imp),
      source: m.us2yYield.source,
    });
  }

  // 3) 10Y-2Y Yield Curve (Macro Policy Regime)
  if (m.yieldSpread10y2y) {
    availableCount++;
    const yc = m.yieldSpread10y2y;
    let imp = 0;
    if (yc.change >= 0.12) imp = 8; // bull/recession steepening usually boosts gold
    else if (yc.value > 0 && yc.value < 0.8) imp = 4;
    else if (yc.value < -0.3 && yc.change < -0.05) imp = -5;
    weightedImpact += imp * 0.75;
    totalWeight += 0.75;

    metrics.push({
      label: "美债期限利差 (10Y-2Y)",
      valueText: `${signedNum(yc.value, 2, "%")}`,
      subText: yc.value < 0 ? "收益率曲线倒挂" : yc.change > 0.08 ? "曲线陡峭化" : "曲线正常化",
      tone: impactTone(imp),
      source: yc.source,
    });
    factors.push({
      name: "收益率曲线形态 (10Y-2Y 政策周期信号)",
      value: `${signedNum(yc.value, 2, "%")} (变动 ${signedNum(yc.change, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        yc.change >= 0.1
          ? "美债收益率曲线陡峭化，历史上常伴随宽松预期升温或财政溢价扩张，偏利好黄金。"
          : yc.value < 0
          ? "曲线仍处倒挂，反映货币政策维持限制性并蕴含远期衰退对冲需求。"
          : "收益率曲线形态平稳。",
      source: yc.source,
    });
  }

  // 4) Fed Balance Sheet (Liquidity Policy: QT vs QE)
  if (m.fedBalanceSheet) {
    availableCount++;
    const bs = m.fedBalanceSheet;
    const imp =
      bs.changePct >= 0.3
        ? 10
        : bs.changePct >= -0.6
        ? 3
        : bs.changePct <= -2.0
        ? -8
        : -3;
    weightedImpact += imp * 0.8;
    totalWeight += 0.8;

    metrics.push({
      label: "美联储资产负债表",
      valueText: `$${bs.value.toFixed(2)}T`,
      subText: `近季 ${signedNum(bs.changePct, 2, "%")}`,
      tone: impactTone(imp),
      source: bs.source,
    });
    factors.push({
      name: "美联储资产负债表 (缩表/流动性政策)",
      value: `$${bs.value.toFixed(2)}万亿 (${signedNum(bs.changePct, 2, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        bs.changePct >= 0.3
          ? "央行资产负债表重回扩张，美元流动性增量直接利好实物黄金。"
          : bs.changePct <= -1.5
          ? "美联储延续缩表节奏，基础流动性边际收紧。"
          : "缩表步伐放缓或基本持稳，流动性紧缩冲击边际减弱。",
      source: bs.source,
    });
  }

  // 5) Live Policy Headlines (Fed RSS + Central Bank / Tariff / Fiscal News)
  const policyNews = scoredHeadlines.filter(
    (h) => h.feedType === "policy" || h.category === "央行政策"
  );
  if (policyNews.length > 0) {
    availableCount++;
    let num = 0;
    let den = 0;
    let bullCnt = 0;
    let bearCnt = 0;
    for (const h of policyNews) {
      if (h.impact === "bullish") bullCnt++;
      else if (h.impact === "bearish") bearCnt++;
      if (h.sentimentScore !== 0) {
        num += h.sentimentScore * h.recencyWeight;
        den += h.recencyWeight;
      }
    }
    const avgSent = den > 0 ? num / den : 0;
    const imp = Math.round(clamp(avgSent * 0.36, -18, 18));
    weightedImpact += imp * 1.25;
    totalWeight += 1.25;

    metrics.push({
      label: "政策面舆情倾向",
      valueText: avgSent >= 10 ? "偏鸽/利好" : avgSent <= -10 ? "偏鹰/承压" : "中性观望",
      subText: `利好 ${bullCnt} · 利空 ${bearCnt} (共${policyNews.length}条)`,
      tone: impactTone(imp),
      source: "Fed RSS / 政策快讯",
    });

    const topPolicy = policyNews.find((h) => h.sentimentScore !== 0) ?? policyNews[0];
    factors.push({
      name: "央行表态、关税与财政政策动态",
      value: `${policyNews.length}条动态 (多${bullCnt}/空${bearCnt})`,
      impact: imp,
      tone: impactTone(imp),
      detail: `焦点事件：「${topPolicy.title.slice(0, 48)}${topPolicy.title.length > 48 ? "..." : ""}」${
        topPolicy.matchedSignals.length > 0 ? `（信号：${topPolicy.matchedSignals.join("、")}）` : ""
      }`,
      source: topPolicy.source,
    });
    if (imp >= 6) tags.push("政策催化利多");
    else if (imp <= -6) tags.push("鹰派政策压制");
  } else {
    metrics.push({
      label: "央行与贸易政策流",
      valueText: "待补充/离线",
      subText: "可下方添加情景推演",
      tone: "neutral",
      source: "Fed RSS / 政策库",
    });
  }

  // Structural Central Bank Reserve & De-dollarization Backdrop (long-term secular policy pillar)
  // Kept modest (+4) so live monetary/news policy swings easily override it when hawkish!
  const structuralImp = 4;
  weightedImpact += structuralImp * 0.5;
  totalWeight += 0.5;
  factors.push({
    name: "全球央行储备多元化与长期财政赤字背景",
    value: "结构性偏多底色",
    impact: structuralImp,
    tone: "bull",
    detail:
      "全球主要新兴市场央行持续推进外汇储备多元化配置，叠加发达经济体高财政赤字约束，为黄金提供长期政策底托。",
    source: "长期央行储备结构",
  });

  const avgImpact = totalWeight > 0 ? weightedImpact / totalWeight : 0;
  const score = Math.round(clamp(50 + avgImpact * 2.1, 14, 92));
  const { stance, label: stanceLabel } = scoreToStance(score);
  const confidence = Math.round(clamp(28 + (availableCount / totalSlots) * 66, 28, 94));

  if (tags.length === 0) {
    tags.push(score >= 58 ? "货币政策偏松" : score <= 42 ? "紧缩政策承压" : "政策观望窗口");
  }

  const summary =
    availableCount === 0
      ? "尚未接入 FRED / Fed RSS 实时政策源（浏览器预览受 CORS 限制）；可在桌面端查看完整利率周期定价，或在下方添加政策情景推演。"
      : score >= 62
      ? "利率周期定价偏向宽松/降息路径，叠加央行储备配置与贸易财政不确定性，政策面对黄金构成显著顺风。"
      : score <= 40
      ? "货币政策定价偏向鹰派高利率维持或紧缩预期升温，短期政策面对无息黄金形成较强阻力。"
      : "政策面处于关键数据依赖观察期（通胀与就业博弈），降息节奏摇摆导致金价易随官员表态宽幅震荡。";

  return {
    key: "policy",
    title: "政策面",
    subtitle: "美联储利率周期 · 流动性缩表 · 央行购金与关税政策",
    score,
    stance,
    stanceLabel,
    confidence,
    summary,
    metrics: metrics.slice(0, 6),
    factors,
    tags,
  };
}

// ---------------------------------------------------------------------------
// 5. News & Sentiment Analysis (消息面)
// ---------------------------------------------------------------------------
function analyzeNews(
  bundle: AnalysisBundle,
  scoredHeadlines: ScoredHeadline[],
  tech1h: TimeframeTechSnapshot | null
): DimensionAnalysis {
  const m = bundle.macroData;
  const factors: FactorItem[] = [];
  const metrics: MetricTile[] = [];
  const tags: string[] = [];

  let weightedImpact = 0;
  let totalWeight = 0;
  let availableCount = 0;
  const totalSlots = 3;

  const bullList = scoredHeadlines.filter((h) => h.impact === "bullish");
  const bearList = scoredHeadlines.filter((h) => h.impact === "bearish");
  const neutralList = scoredHeadlines.filter((h) => h.impact === "neutral");

  // 1) Recency-Weighted News Sentiment
  if (scoredHeadlines.length > 0) {
    availableCount++;
    let num = 0;
    let den = 0;
    for (const h of scoredHeadlines) {
      // Non-neutral items carry full weight; neutral items anchor gently toward 0
      const effectiveW = h.sentimentScore !== 0 ? h.recencyWeight : h.recencyWeight * 0.2;
      num += h.sentimentScore * effectiveW;
      den += effectiveW;
    }
    const weightedSent = den > 0 ? num / den : 0;
    const imp = Math.round(clamp(weightedSent * 0.48, -22, 22));
    weightedImpact += imp * 1.5;
    totalWeight += 1.5;

    metrics.push({
      label: "舆情加权情绪分",
      valueText: signedNum(weightedSent, 0),
      subText: `利多 ${bullList.length} / 中性 ${neutralList.length} / 利空 ${bearList.length}`,
      tone: impactTone(imp),
      source: `${scoredHeadlines.length} 条快讯`,
    });

    // Category dominance
    const catMap = new Map<string, number>();
    for (const h of scoredHeadlines) {
      catMap.set(h.category, (catMap.get(h.category) ?? 0) + 1);
    }
    const topCats = [...catMap.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    metrics.push({
      label: "核心催化主题",
      valueText: topCats[0]?.[0] ?? "黄金行情",
      subText: topCats.map(([c, n]) => `${c}(${n})`).join(" · "),
      tone: "gold",
      source: "事件主题聚类",
    });

    const topBull = [...bullList].sort(
      (a, b) => b.sentimentScore * b.recencyWeight - a.sentimentScore * a.recencyWeight
    )[0];
    const topBear = [...bearList].sort(
      (a, b) => a.sentimentScore * a.recencyWeight - b.sentimentScore * b.recencyWeight
    )[0];

    if (topBull) {
      factors.push({
        name: "最强利多催化消息",
        value: `+${topBull.sentimentScore} · ${topBull.category}`,
        impact: Math.round(clamp(topBull.sentimentScore * 0.35, 3, 18)),
        tone: "bull",
        detail: `${topBull.title}${topBull.matchedSignals.length ? `（${topBull.matchedSignals.join("、")}）` : ""}`,
        source: topBull.source,
      });
      if (topBull.category === "地缘避险") tags.push("地缘避险升温");
    }
    if (topBear) {
      factors.push({
        name: "主要利空压制消息",
        value: `${topBear.sentimentScore} · ${topBear.category}`,
        impact: Math.round(clamp(topBear.sentimentScore * 0.35, -18, -3)),
        tone: "bear",
        detail: `${topBear.title}${topBear.matchedSignals.length ? `（${topBear.matchedSignals.join("、")}）` : ""}`,
        source: topBear.source,
      });
    }
    if (!topBull && !topBear) {
      factors.push({
        name: "最新财经快讯概览",
        value: `中性为主 (${scoredHeadlines.length}条)`,
        impact: 0,
        tone: "neutral",
        detail: "当前捕获的新闻以常规市场综述为主，暂未出现极端突发单边冲击事件。",
        source: "实时快讯聚合",
      });
    }
  } else {
    metrics.push({
      label: "实时舆情情绪",
      valueText: "暂无实时源",
      subText: "支持下方添加突发事件",
      tone: "neutral",
      source: "等待连接",
    });
  }

  // 2) CBOE VIX Fear & Safe-Haven Sentiment
  if (m.vixIndex) {
    availableCount++;
    const vix = m.vixIndex;
    let imp = 0;
    let mood = "风险情绪平稳";
    if (vix.value >= 25) {
      imp = 12;
      mood = "市场高度恐慌·强避险";
      tags.push("VIX恐慌避险");
    } else if (vix.value >= 19) {
      imp = 6;
      mood = "避险情绪温和升温";
    } else if (vix.value < 14) {
      imp = -5;
      mood = "风险偏好高企·避险淡";
    }
    if (vix.changePct >= 20) imp += 4;
    else if (vix.changePct <= -20) imp -= 3;
    imp = clamp(imp, -12, 16);

    weightedImpact += imp * 1.1;
    totalWeight += 1.1;

    metrics.push({
      label: "恐慌指数 VIX",
      valueText: vix.value.toFixed(2),
      subText: `20日 ${signedNum(vix.changePct, 1, "%")} · ${mood}`,
      tone: impactTone(imp),
      source: vix.source,
    });
    factors.push({
      name: "CBOE 恐慌指数 VIX (避险情绪温度计)",
      value: `${vix.value.toFixed(2)} (${signedNum(vix.changePct, 1, "%")})`,
      impact: imp,
      tone: impactTone(imp),
      detail:
        vix.value >= 22
          ? "股票市场波动率显著抬升，避险资金向黄金等传统防御资产切换。"
          : vix.value < 14
          ? "市场风险偏好强劲、波动率低迷，黄金短期避险溢价相对收敛。"
          : "VIX 处于常规波动区间，避险情绪温和。",
      source: vix.source,
    });
  }

  // 3) Realized Event Volatility (1H ATR%)
  if (tech1h?.atrPct !== null && tech1h?.atrPct !== undefined) {
    availableCount++;
    const highVol = tech1h.atrPct >= 0.45;
    metrics.push({
      label: "小时级事件波动率",
      valueText: `${tech1h.atrPct.toFixed(2)}%`,
      subText: highVol ? "消息驱动波动放大" : "盘面情绪相对平稳",
      tone: highVol ? "gold" : "neutral",
      source: "1H ATR 监测",
    });
  }

  const avgImpact = totalWeight > 0 ? weightedImpact / totalWeight : 0;
  const score = Math.round(clamp(50 + avgImpact * 2.0, 12, 94));
  const { stance, label: stanceLabel } = scoreToStance(score);
  const confidence = Math.round(clamp(25 + (availableCount / totalSlots) * 68, 25, 93));

  if (tags.length === 0) {
    tags.push(score >= 58 ? "消息面偏多催化" : score <= 42 ? "消息面偏空扰动" : "舆情相对平静");
  }

  const summary =
    scoredHeadlines.length === 0 && !m.vixIndex
      ? "当前未接入实时新闻流（桌面端自动拉取华尔街见闻 / Google News / Fed RSS），您可在下方手动输入突发新闻即时推演对各周期建议的影响。"
      : score >= 62
      ? `消息与市场避险情绪偏多（利多${bullList.length}条 vs 利空${bearList.length}条），突发催化与情绪溢价有利于金价短线走强。`
      : score <= 40
      ? `消息面偏空扰动占优（利空${bearList.length}条 vs 利多${bullList.length}条），避险退潮或数据利空可能引发短线抛压。`
      : "当前消息面多空信息交错，市场情绪偏向观望，静待下一轮关键宏观数据或地缘事件落地。";

  return {
    key: "news",
    title: "消息面",
    subtitle: "实时财经快讯 · 地缘避险 · VIX 市场情绪",
    score,
    stance,
    stanceLabel,
    confidence,
    summary,
    metrics: metrics.slice(0, 6),
    factors,
    tags,
  };
}

// ---------------------------------------------------------------------------
// 6. Three-Horizon Investment Advisory Synthesizer (短期 / 中长期 / 长期)
// ---------------------------------------------------------------------------
function buildHorizonAdvices(
  dimensions: Record<DimensionKey, DimensionAnalysis>,
  tech: TechnicalBundleResult,
  capitalFlow: CapitalFlowSummary,
  currentPriceUsd: number,
  macro: AnalysisBundle["macroData"]
): Record<HorizonKey, HorizonAdvice> {
  const kl = tech.keyLevels;
  const daily = tech.multiTimeframe.find((t) => t.interval === "1d") ?? null;
  const atr4h = tech.atr4h ?? currentPriceUsd * 0.008;
  const atr1d = tech.atr1d ?? currentPriceUsd * 0.015;

  const weightedScore = (
    weights: Record<DimensionKey, number>,
    techOverride?: number
  ): number => {
    const tScore = techOverride ?? dimensions.technical.score;
    const raw =
      dimensions.fundamental.score * weights.fundamental +
      tScore * weights.technical +
      dimensions.capital.score * weights.capital +
      dimensions.policy.score * weights.policy +
      dimensions.news.score * weights.news;
    return Math.round(clamp(raw, 10, 94));
  };

  const avgConfidence = (weights: Record<DimensionKey, number>): number => {
    const raw =
      dimensions.fundamental.confidence * weights.fundamental +
      dimensions.technical.confidence * weights.technical +
      dimensions.capital.confidence * weights.capital +
      dimensions.policy.confidence * weights.policy +
      dimensions.news.confidence * weights.news;
    return Math.round(clamp(raw, 30, 95));
  };

  // ==================== 1) SHORT-TERM (1日 - 2周) ====================
  const shortWeights: Record<DimensionKey, number> = {
    technical: 0.40,
    capital: 0.25,
    news: 0.25,
    policy: 0.05,
    fundamental: 0.05,
  };
  let shortScore = weightedScore(shortWeights, tech.shortTechScore);
  // Dampen chase signal if severely overbought
  if (tech.isShortOverbought && shortScore > 66) {
    shortScore = Math.max(60, shortScore - 6);
  }
  const shortStanceInfo = scoreToStance(shortScore);

  let shortActionHeadline = "区间高抛低吸 · 控制波段仓位";
  let shortStrategy =
    "短周期技术与资金信号分化，建议围绕日内 Pivot 与布林带上下轨轻仓高抛低吸，等待放量突破后再顺势加码。";
  let shortPosition = "5% - 10%（机动试探仓）";
  let shortPace = "支撑位轻仓试单，快进快出，严格止损";

  if (shortScore >= 72) {
    shortActionHeadline = tech.isShortOverbought
      ? "强势偏多 · 忌盲目追高，回踩支撑低吸"
      : "顺势做多 · 把握波段上行动能";
    shortStrategy = tech.isShortOverbought
      ? "短线技术、资金与消息面共振强势，但小时级 RSI 与布林带已逼近超买，建议等待回踩 Pivot/均线支撑分批介入，避免在急拉高点追多。"
      : "短周期均线多头、主动买盘净流入与消息面形成顺势共振，可顺势偏多布局波段，并采用移动止盈锁定收益。";
    shortPosition = tech.isShortOverbought ? "10% - 18%（分批回踩仓）" : "15% - 25%（波段积极仓）";
    shortPace = tech.isShortOverbought ? "分2-3批于回踩支撑区低吸" : "突破确认或小幅回踩顺势介入";
  } else if (shortScore >= 58) {
    shortActionHeadline = tech.isShortOverbought
      ? "偏多震荡 · 谨防短线获利回吐"
      : "逢低偏多布局 · 顺大势抓波段";
    shortStrategy =
      "短线多头占据温和优势，资金承接尚可；建议优先在第一支撑位（S1）至中枢（Pivot）区间分批低吸，遇前高阻力分批兑现。";
    shortPosition = "10% - 18%（轻中仓波段）";
    shortPace = "回踩支撑分批介入，拒绝情绪化追涨";
  } else if (shortScore <= 30) {
    shortActionHeadline = tech.isShortOversold
      ? "空头占优 · 严控风险，仅防超卖反抽"
      : "短线回避/逢反弹减仓防守";
    shortStrategy =
      "短周期技术破位且资金净流出压力较重，建议多单及时减仓避险，保留现金等待放量止跌与日线企稳信号出现。";
    shortPosition = "0% - 5%（空仓或极轻观察仓）";
    shortPace = "以防守减仓为主，未见放量阳线止跌不盲目抄底";
  } else if (shortScore <= 42) {
    shortActionHeadline = tech.isShortOversold
      ? "偏空承压 · 留意强支撑超卖反抽"
      : "偏空谨慎 · 多看少动控制回撤";
    shortStrategy =
      "短线承压于均线下方，主动买盘意愿偏弱；持仓者可借反弹至阻力位适度降仓，未入场者耐心等待下方支撑企稳。";
    shortPosition = "0% - 8%（防守轻仓）";
    shortPace = "反弹减仓降风险，耐心等待止跌结构";
  }

  const shortEntryZone: [number, number] | null =
    currentPriceUsd > 0
      ? (() => {
          const rawLow = kl
            ? shortScore >= 58 && !tech.isShortOverbought
              ? Math.min(kl.s1, currentPriceUsd - 0.6 * atr4h)
              : Math.min(kl.s2, currentPriceUsd - 1.5 * atr4h)
            : currentPriceUsd - 1.2 * atr4h;
          const rawHigh = kl
            ? shortScore >= 58 && !tech.isShortOverbought
              ? Math.min(currentPriceUsd, Math.max(kl.pivot, currentPriceUsd - 0.15 * atr4h))
              : Math.min(currentPriceUsd, Math.max(kl.s1, currentPriceUsd - 0.35 * atr4h))
            : currentPriceUsd - 0.2 * atr4h;
          const high = Math.min(currentPriceUsd, Math.max(rawHigh, rawLow + 0.25 * atr4h));
          const low = Math.min(rawLow, high - 0.35 * atr4h);
          return [Math.max(0, low), high];
        })()
      : null;

  const shortTargetZone: [number, number] | null =
    currentPriceUsd > 0
      ? (() => {
          const baseLow = kl
            ? shortScore >= 55
              ? Math.max(kl.r1, currentPriceUsd + 0.8 * atr4h)
              : Math.max(kl.pivot, currentPriceUsd + 0.5 * atr4h)
            : currentPriceUsd + 1.0 * atr4h;
          const low = Math.max(baseLow, currentPriceUsd + 0.4 * atr4h);
          const high = Math.max(
            kl ? (shortScore >= 55 ? kl.r2 : kl.r1) : currentPriceUsd + 2.2 * atr4h,
            low + 0.8 * atr4h
          );
          return [low, high];
        })()
      : null;

  const shortStopLoss =
    shortEntryZone !== null ? Math.max(0, shortEntryZone[0] - 0.9 * atr4h) : null;

  const shortDrivers: string[] = [
    `技术面 (${tech.shortTechScore}分)：${dimensions.technical.tags.join(" / ")}，4H/1H 动量主导短线买卖节奏。`,
    `资金面 (${dimensions.capital.score}分)：${
      capitalFlow.sgePremiumCnyG !== null
        ? `沪伦金价差 ${signedNum(capitalFlow.sgePremiumCnyG, 2, "元/克")}${
            capitalFlow.cnEtfTotalAumYi !== null
              ? `，国内四大黄金ETF总规模约 ${capitalFlow.cnEtfTotalAumYi.toFixed(0)} 亿元`
              : ""
          }。`
        : "结合国内外黄金 ETF 交投活跃度与量价配合评估承接力度。"
    }`,
    `消息面 (${dimensions.news.score}分)：${dimensions.news.tags.join(" / ")}，实时快讯与市场避险情绪决定短线脉冲。`,
  ];
  const shortRisks: string[] = [
    tech.isShortOverbought
      ? "小时级指标已进入超买带，积存金与黄金ETF切忌在急涨高点一次性追买，优先等回踩分批低吸。"
      : "重要宏观数据（美国CPI / 非农 / 美联储议息）公布夜金价波动剧烈，建议数据落地后再操作。",
    capitalFlow.sgePremiumCnyG !== null && capitalFlow.sgePremiumCnyG >= 10
      ? `当前国内金价相对国际折算溢价偏高（+${capitalFlow.sgePremiumCnyG.toFixed(
          2
        )}元/克），需防范溢价收敛吃掉短线涨幅。`
      : "留意人民币汇率双向波动及交易时段差异：A股黄金ETF休市期间外盘异动可能导致次日开盘跳空。",
  ];

  // ==================== 2) MEDIUM-TO-LONG-TERM (1个月 - 12个月) ====================
  const midWeights: Record<DimensionKey, number> = {
    fundamental: 0.30,
    policy: 0.30,
    capital: 0.20,
    technical: 0.15,
    news: 0.05,
  };
  const midScore = weightedScore(midWeights, tech.mediumLongTechScore);
  const midStanceInfo = scoreToStance(midScore);

  let midActionHeadline = "中枢均衡配置 · 逢回调分批建仓";
  let midStrategy =
    "基本面与货币政策周期尚未形成极端单边，建议维持中性核心仓位，以回踩日线 MA60 附近分批定投为主。";
  let midPosition = "8% - 12%（组合均衡配置）";
  let midPace = "按月/按回调幅度分 3-4 批建仓，平滑成本";

  if (midScore >= 72) {
    midActionHeadline = "趋势多头配置 · 逢调整坚定增配";
    midStrategy =
      "实际利率回落/政策宽松预期与机构资金共振，黄金具备明确中长期上行主趋势；建议作为组合核心进攻与对冲资产逢回调分批增配并坚定持有。";
    midPosition = "15% - 22%（组合重点配置）";
    midPace = "底仓持有 + 每次回踩日线 MA20/MA60 逢低加码";
  } else if (midScore >= 58) {
    midActionHeadline = "温和看多 · 回调分批布局黄金ETF/积存金";
    midStrategy =
      "宏观基本面与政策周期整体偏向利好，日线趋势稳健；建议以逢低定投叠加波段逢回调加仓方式稳步建立中长期头寸。";
    midPosition = "10% - 16%（组合稳健配置）";
    midPace = "分 3-5 批于 MA20–MA60 支撑带阶梯介入";
  } else if (midScore <= 32) {
    midActionHeadline = "宏观逆风显著 · 降低仓位防御为主";
    midStrategy =
      "实际利率偏高、美元强势与鹰派政策预期叠加施压黄金估值中枢；建议降低中长期黄金配置权重，等待利率拐点与政策转向信号。";
    midPosition = "3% - 5%（最低防御观察仓）";
    midPace = "暂停左侧加仓，反弹逢高兑现部分仓位";
  } else if (midScore <= 42) {
    midActionHeadline = "承压整固 · 控制仓位静待政策拐点";
    midStrategy =
      "政策与基本面存在阶段性逆风，金价易进入较长时间的箱体整理或估值消化期；建议保留底仓不追高，待宏观压力释放后再择机回补。";
    midPosition = "5% - 8%（偏防御轻仓）";
    midPace = "拉长观察周期，仅在深度回撤至年线附近小幅补仓";
  }

  const ma20d = daily?.ma20 ?? currentPriceUsd * 0.98;
  const ma60d = daily?.ma60 ?? currentPriceUsd * 0.95;
  const ma120d = daily?.ma120 ?? currentPriceUsd * 0.92;
  const midSupportHigh = Math.min(
    currentPriceUsd,
    Math.max(ma20d <= currentPriceUsd ? ma20d : currentPriceUsd * 0.995, currentPriceUsd - 1.2 * atr1d)
  );
  const midSupportLow = Math.min(
    midSupportHigh - 1.0 * atr1d,
    Math.min(ma60d <= currentPriceUsd ? ma60d : currentPriceUsd - 2.2 * atr1d, kl?.low20d ?? currentPriceUsd - 2.2 * atr1d)
  );
  const midEntryZone: [number, number] | null =
    currentPriceUsd > 0 ? [Math.max(0, midSupportLow), midSupportHigh] : null;
  const midTargetLow = Math.max(
    kl?.high20d ?? currentPriceUsd,
    ma60d > currentPriceUsd ? ma60d : currentPriceUsd,
    currentPriceUsd + 2.6 * atr1d
  );
  const midTargetHigh = Math.max(
    kl?.high52w ?? currentPriceUsd,
    midTargetLow + 2.2 * atr1d,
    currentPriceUsd + 5.0 * atr1d
  );
  const midTargetZone: [number, number] | null =
    currentPriceUsd > 0 ? [midTargetLow, midTargetHigh] : null;
  const midStopLoss =
    currentPriceUsd > 0
      ? Math.max(0, Math.min(ma120d < midSupportLow ? ma120d : midSupportLow - 1.5 * atr1d, midSupportLow - 1.4 * atr1d))
      : null;

  const midDrivers: string[] = [
    `基本面 (${dimensions.fundamental.score}分)：${
      macro.us10yRealYield
        ? `美国10Y实际利率 ${macro.us10yRealYield.value.toFixed(2)}%（20日 ${signedNum(macro.us10yRealYield.change, 2, "%")}）`
        : macro.dxyIndex
        ? `美元指数 ${macro.dxyIndex.value.toFixed(2)}（20日 ${signedNum(macro.dxyIndex.changePct, 2, "%")}）`
        : dimensions.fundamental.tags.join(" / ")
    }主导中期估值中枢。`,
    `政策面 (${dimensions.policy.score}分)：${dimensions.policy.tags.join(" / ")}，美联储利率路径与流动性周期决定跨季度趋势。`,
    `资金与日线趋势 (${dimensions.capital.score}/${tech.mediumLongTechScore}分)：${
      macro.gldEtf
        ? `GLD ETF 近20日 ${signedNum(macro.gldEtf.changePct, 2, "%")}，`
        : ""
    }日线结构呈「${daily?.trendLabel ?? "整理"}」。`,
  ];
  const midRisks: string[] = [
    "若美国通胀二次超预期反弹导致美联储被迫推迟降息或重转鹰派，将显著压缩黄金中期涨幅。",
    "若美元指数持续走强并带动10Y实际利率重新突破高位，需果断下调中长期超配仓位。",
  ];

  // ==================== 3) LONG-TERM (1年 - 5年以上) ====================
  const longWeights: Record<DimensionKey, number> = {
    fundamental: 0.45,
    policy: 0.30,
    capital: 0.15,
    technical: 0.10,
    news: 0.00,
  };
  const longScore = weightedScore(longWeights, tech.secularTechScore);
  const longStanceInfo = scoreToStance(longScore);

  const pct52 = kl?.percentile52w ?? 50;
  const bias200 = kl?.biasMa200Pct ?? 0;
  const isSecularRich = pct52 >= 82 || bias200 >= 14;
  const isSecularCheap = pct52 <= 35 || bias200 <= 0;

  let longActionHeadline = "长期核心压舱石 · 纪律定投持有";
  let longStrategy =
    "黄金作为对抗法币购买力稀释、主权债务扩张与极端尾部风险的长期资产，适合作为家庭与投资组合的常备底仓，以纪律化定投穿越经济周期。";
  let longPosition = "8% - 12%（战略核心底仓）";
  let longPace = "固定月度定投 + 年度再平衡";

  if (longScore >= 60 && isSecularRich) {
    longActionHeadline = "战略看多 · 当前处于高位溢价区，拉长定投节奏";
    longStrategy = `长期基本面与央行储备多元化逻辑扎实，但金价已处 52 周 ${pct52.toFixed(
      0
    )}% 高分位${
      kl?.biasMa200Pct !== null && kl?.biasMa200Pct !== undefined
        ? `（高于年线 ${signedNum(kl.biasMa200Pct, 1, "%")}）`
        : ""
    }；切忌一次性满仓梭哈，宜保持存量底仓并采用小额高频/月度定投拉长建仓周期。`;
    longPosition = "8% - 12%（底仓持有，增量慢节奏定投）";
    longPace = "已有底仓安心持有；新增资金分 6-12 个月拉长定投";
  } else if (longScore >= 60 && isSecularCheap) {
    longActionHeadline = "战略低估吸筹 · 逢低提升核心黄金底仓";
    longStrategy =
      "长期宏观与政策结构向好且当前价格贴近/低于年线及 52 周低分位区域，长期风险收益比优异，适合逐步提高战略核心底仓权重。";
    longPosition = "10% - 15%（战略超配底仓）";
    longPace = "年线附近逢低加速分批吸筹";
  } else if (longScore >= 58) {
    longActionHeadline = "战略看多 · 稳步定投建立抗通胀底仓";
    longStrategy =
      "基本面、央行长期购金与财政赤字大背景共同抬升黄金长期价值锚；建议无视短线噪音，通过低费率工具持续定投并长期持有。";
    longPosition = "10% - 15%（长期战略底仓）";
    longPace = "定期定额配置，年度偏离目标比例超过±3%时再平衡";
  } else if (longScore <= 42) {
    longActionHeadline = "维持基础对冲底仓 · 耐心等待长周期买点";
    longStrategy =
      "当前实际利率周期偏紧对黄金估值形成中长期压制，但黄金与股债低相关的组合保险价值仍在；建议维持基础防御底仓，待宏观利率周期见顶后再加仓。";
    longPosition = "5% - 8%（基础保险底仓）";
    longPace = "保持基础配置不加杠杆，逢大级别回调再逆周期吸纳";
  }

  const ma200d = daily?.ma200 ?? currentPriceUsd * 0.88;
  const longEntryZone: [number, number] | null =
    currentPriceUsd > 0
      ? (() => {
          // If price is already trading below MA200 (deep pullback), accumulation zone sits below/at spot
          if (currentPriceUsd <= ma200d) {
            const low = Math.min(kl?.low52w ?? currentPriceUsd * 0.9, currentPriceUsd * 0.92);
            const high = currentPriceUsd;
            return [Math.max(0, Math.min(low, high * 0.95)), high];
          }
          // If price is above MA200 (secular bull), accumulation zone anchors around MA200 ~ MA60
          const low = Math.min(ma200d, kl?.low52w ? kl.low52w * 1.08 : ma200d);
          const high = Math.min(currentPriceUsd, Math.max(ma200d * 1.04, ma60d));
          return [Math.max(0, Math.min(low, high * 0.96)), high];
        })()
      : null;
  const longTargetZone: [number, number] | null =
    currentPriceUsd > 0
      ? (() => {
          const low = Math.max(currentPriceUsd * 1.1, ma200d > currentPriceUsd ? ma200d : currentPriceUsd * 1.1);
          const high = Math.max(low * 1.12, kl?.high52w ?? currentPriceUsd * 1.24, currentPriceUsd * 1.24);
          return [low, high];
        })()
      : null;
  const longStopLoss = null; // Long-term strategic allocation uses asset rebalancing rather than tight stop-loss

  const longDrivers: string[] = [
    `货币与债务周期：基本面 (${dimensions.fundamental.score}分) 与政策面 (${dimensions.policy.score}分) 反映全球高债务赤字与利率正常化进程中的硬通货重估需求。`,
    "央行储备结构：全球新兴市场央行持续多元配置黄金储备，长期买盘形成结构性底部抬升力量。",
    `估值位置参考：当前处于 52 周 ${pct52.toFixed(0)}% 分位${
      kl?.biasMa200Pct !== null && kl?.biasMa200Pct !== undefined
        ? `，相对 200 日年线乖离 ${signedNum(kl.biasMa200Pct, 1, "%")}`
        : ""
    }${macro.usdCny ? `，USD/CNY 汇率 (${macro.usdCny.value.toFixed(4)}) 提供人民币计价长期对冲属性` : ""}。`,
  ];
  const longRisks: string[] = [
    "黄金不产生现金流与股息，若全球进入长期高实际利率+低通胀+强生产力周期，黄金可能跑输权益资产多年。",
    "长期配置切忌使用高倍期货/杠杆工具，避免在剧烈回撤中被强制平仓；留意不同渠道的溢价与保管费率。",
  ];

  return {
    short: {
      key: "short",
      title: "短期投资建议",
      timeframe: "1日 – 2周 · 战术波段",
      score: shortScore,
      stance: shortStanceInfo.stance,
      stanceLabel: shortStanceInfo.label,
      confidence: avgConfidence(shortWeights),
      actionHeadline: shortActionHeadline,
      strategySummary: shortStrategy,
      positionRange: shortPosition,
      executionPace: shortPace,
      vehicles: "场内黄金ETF (518880 / 159937 · 支持T+0) · 低点差银行积存金",
      entryZoneUsd: shortEntryZone,
      targetZoneUsd: shortTargetZone,
      stopLossUsd: shortStopLoss,
      weights: shortWeights,
      drivers: shortDrivers,
      risks: shortRisks,
      invalidation: kl
        ? `若有效跌破 S2 支撑或日内放量吞没反转，短期多头逻辑即告失效，应严格执行止损/减仓。`
        : "若1H/4H均线失守并伴随放量资金流出，需立即收缩短线仓位。",
    },
    mediumLong: {
      key: "mediumLong",
      title: "中长期投资建议",
      timeframe: "1个月 – 12个月 · 趋势配置",
      score: midScore,
      stance: midStanceInfo.stance,
      stanceLabel: midStanceInfo.label,
      confidence: avgConfidence(midWeights),
      actionHeadline: midActionHeadline,
      strategySummary: midStrategy,
      positionRange: midPosition,
      executionPace: midPace,
      vehicles: "场内黄金ETF (518880 / GLD) · 银行积存金 · 联接基金",
      entryZoneUsd: midEntryZone,
      targetZoneUsd: midTargetZone,
      stopLossUsd: midStopLoss,
      weights: midWeights,
      drivers: midDrivers,
      risks: midRisks,
      invalidation:
        "证伪条件：10年期美债实际利率持续大幅回升、美联储重启鹰派紧缩，或金价连续多周有效跌破日线 MA120/MA200 支撑。",
    },
    long: {
      key: "long",
      title: "长期投资建议",
      timeframe: "1年 – 5年以上 · 战略底仓",
      score: longScore,
      stance: longStanceInfo.stance,
      stanceLabel: longStanceInfo.label,
      confidence: avgConfidence(longWeights),
      actionHeadline: longActionHeadline,
      strategySummary: longStrategy,
      positionRange: longPosition,
      executionPace: longPace,
      vehicles: "低溢价投资金条 · 低费率黄金ETF · 银行实物积存金",
      entryZoneUsd: longEntryZone,
      targetZoneUsd: longTargetZone,
      stopLossUsd: longStopLoss,
      weights: longWeights,
      drivers: longDrivers,
      risks: longRisks,
      invalidation:
        "再平衡纪律：长期底仓不设短线窄幅止损，但当黄金在总资产占比因暴涨偏离目标上限 +5% 以上，或宏观步入持续高实际利率周期时，分批止盈再平衡。",
    },
  };
}

// ---------------------------------------------------------------------------
// Master Report Builder
// ---------------------------------------------------------------------------
export function buildFullAnalysisReport(ctx: AnalysisEngineContext): FullAnalysisReport {
  const nowMs = ctx.nowMs ?? Date.now();
  const dailyLast = ctx.bundle.klines1d[ctx.bundle.klines1d.length - 1]?.close;
  const h1Last = ctx.bundle.klines1h[ctx.bundle.klines1h.length - 1]?.close;
  const fallbackLast = ctx.fallbackKlines[ctx.fallbackKlines.length - 1]?.close;
  const currentPriceUsd = ctx.livePriceUsd ?? h1Last ?? dailyLast ?? fallbackLast ?? 0;

  // 1. Score all live + custom headlines
  const scoredHeadlines = scoreAllHeadlines(ctx.bundle.headlines, ctx.customEvents, nowMs);

  // 2. Technical dimension (multi-timeframe)
  const techRes = analyzeTechnical(ctx.bundle, currentPriceUsd, ctx.fallbackKlines);
  const dailyTech = techRes.multiTimeframe.find((t) => t.interval === "1d") ?? null;
  const h1Tech = techRes.multiTimeframe.find((t) => t.interval === "1h") ?? null;

  // 2b. Compute live domestic gold benchmark & premium temperature
  const domesticQuote = ctx.liveDomesticQuote ?? ctx.bundle.domesticMarket ?? null;
  const domesticMetrics = computeDomesticBenchmarkMetrics(
    domesticQuote,
    currentPriceUsd > 0 ? currentPriceUsd : null,
    ctx.fxRate,
    nowMs
  );

  // 3. Remaining 4 dimensions
  const fundamental = analyzeFundamental(
    ctx.bundle,
    currentPriceUsd,
    domesticMetrics?.usdCnh ?? ctx.fxRate,
    dailyTech,
    techRes.keyLevels
  );
  const capitalRes = analyzeCapital(
    ctx.bundle,
    ctx.liveBook,
    ctx.recentTrades,
    dailyTech,
    domesticMetrics
  );
  const policy = analyzePolicy(ctx.bundle, scoredHeadlines);
  const news = analyzeNews(ctx.bundle, scoredHeadlines, h1Tech);

  const dimensions: Record<DimensionKey, DimensionAnalysis> = {
    fundamental,
    technical: techRes.dimension,
    capital: capitalRes.dimension,
    policy,
    news,
  };

  // Equal-balanced composite score across all 5 dimensions (slightly prioritizing fundamental/technical/policy)
  const compositeScore = Math.round(
    clamp(
      fundamental.score * 0.22 +
        techRes.dimension.score * 0.24 +
        capitalRes.dimension.score * 0.20 +
        policy.score * 0.20 +
        news.score * 0.14,
      10,
      95
    )
  );
  const { stance: compositeStance, label: compositeStanceLabel } = scoreToStance(compositeScore);

  // Determine market regime tag
  let marketRegime = "多空博弈震荡";
  if (compositeScore >= 68 && techRes.isShortOverbought) {
    marketRegime = "趋势强势 · 短线超买预警";
  } else if (compositeScore >= 68) {
    marketRegime = "五维共振 · 趋势多头扩张";
  } else if (news.score >= 68 && fundamental.score <= 50) {
    marketRegime = "避险消息驱动 · 脉冲波动";
  } else if (fundamental.score >= 62 && policy.score >= 62) {
    marketRegime = "宏观政策顺风 · 中枢上移";
  } else if (compositeScore <= 35) {
    marketRegime = "利率压制 · 弱势回调防御";
  } else if (techRes.dimension.score >= 60 && capitalRes.dimension.score <= 45) {
    marketRegime = "高位缩量整固 · 分歧换手";
  } else if (compositeScore >= 56) {
    marketRegime = "温和多头 · 震荡缓升";
  } else if (compositeScore <= 44) {
    marketRegime = "承压蓄势 · 区间探底";
  }

  // Build 3-horizon investment advices
  const horizons = buildHorizonAdvices(
    dimensions,
    techRes,
    capitalRes.summary,
    currentPriceUsd,
    ctx.bundle.macroData
  );

  // Executive synthesis
  const strongest = (Object.values(dimensions) as DimensionAnalysis[]).sort(
    (a, b) => b.score - a.score
  )[0];
  const weakest = (Object.values(dimensions) as DimensionAnalysis[]).sort(
    (a, b) => a.score - b.score
  )[0];

  const executiveSummary = `当前五维综合评分 ${compositeScore}/100（${compositeStanceLabel} · ${marketRegime}）。最强驱动来自「${strongest.title} (${strongest.score}分)」，主要约束来自「${weakest.title} (${weakest.score}分)」。策略分层：短期「${horizons.short.stanceLabel}」，中长期「${horizons.mediumLong.stanceLabel}」，长期「${horizons.long.stanceLabel}」。`;

  const okSources = ctx.bundle.sourceHealth.filter((s) => s.ok).length;
  const dataCoveragePct =
    ctx.bundle.sourceHealth.length > 0
      ? Math.round((okSources / ctx.bundle.sourceHealth.length) * 100)
      : 50;

  const backtest = computeHistoricalBacktest(ctx.bundle.klines1d);
  const calendarEvents = getUpcomingMacroEvents(nowMs, 6, ctx.bundle.calendarEvents);

  return {
    generatedAtMs: nowMs,
    source: ctx.source,
    currentPriceUsd,
    compositeScore,
    compositeStance,
    compositeStanceLabel,
    marketRegime,
    executiveSummary,
    dimensions,
    horizons,
    multiTimeframe: techRes.multiTimeframe,
    keyLevels: techRes.keyLevels,
    capitalFlow: capitalRes.summary,
    scoredHeadlines,
    sourceHealth: ctx.bundle.sourceHealth,
    dataCoveragePct,
    backtest,
    domesticMetrics,
    calendarEvents,
  };
}
