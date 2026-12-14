import type {
  HistoricalBacktestSummary,
  KeyPriceLevels,
  KlinePoint,
  TimeframeTechSnapshot,
} from "./types";

export function calcSMA(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) {
      sum -= values[i - period];
    }
    if (i >= period - 1) {
      out[i] = sum / period;
    }
  }
  return out;
}

export function calcEMA(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (period <= 0 || values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

export function calcRSI(closes: number[], period = 14): number | null {
  if (closes.length <= period) return null;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;

  for (let i = period + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
  }

  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export interface MacdResult {
  dif: number;
  dea: number;
  hist: number;
  prevHist: number;
  cross: "golden" | "death" | "bullish" | "bearish" | "none";
}

export function calcMACD(
  closes: number[],
  fast = 12,
  slow = 26,
  signal = 9
): MacdResult | null {
  if (closes.length < slow + signal) return null;
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);
  const difSeries: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    const f = emaFast[i];
    const s = emaSlow[i];
    if (f !== null && s !== null) {
      difSeries.push(f - s);
    }
  }
  if (difSeries.length < signal + 1) return null;
  const deaSeries = calcEMA(difSeries, signal);
  const lastIdx = difSeries.length - 1;
  const prevIdx = lastIdx - 1;
  const dif = difSeries[lastIdx];
  const dea = deaSeries[lastIdx];
  const prevDif = difSeries[prevIdx];
  const prevDea = deaSeries[prevIdx];
  if (dea === null || prevDea === null) return null;

  const hist = dif - dea;
  const prevHist = prevDif - prevDea;

  let cross: MacdResult["cross"] = "none";
  if (prevHist <= 0 && hist > 0) cross = "golden";
  else if (prevHist >= 0 && hist < 0) cross = "death";
  else if (hist > 0) cross = "bullish";
  else if (hist < 0) cross = "bearish";

  return { dif, dea, hist, prevHist, cross };
}

export interface BollingerResult {
  upper: number;
  mid: number;
  lower: number;
  percentB: number;
  bandwidthPct: number;
}

export function calcBollinger(
  closes: number[],
  period = 20,
  mult = 2
): BollingerResult | null {
  if (closes.length < period) return null;
  const slice = closes.slice(-period);
  const mid = slice.reduce((acc, v) => acc + v, 0) / period;
  const variance = slice.reduce((acc, v) => acc + (v - mid) ** 2, 0) / period;
  const sd = Math.sqrt(variance);
  const upper = mid + mult * sd;
  const lower = mid - mult * sd;
  const last = closes[closes.length - 1];
  const span = upper - lower;
  const percentB = span > 1e-9 ? (last - lower) / span : 0.5;
  const bandwidthPct = mid > 1e-9 ? (span / mid) * 100 : 0;
  return { upper, mid, lower, percentB, bandwidthPct };
}

export function calcKDJ(
  klines: KlinePoint[],
  period = 9
): { k: number; d: number; j: number } | null {
  if (klines.length < period) return null;
  let k = 50;
  let d = 50;
  for (let i = period - 1; i < klines.length; i++) {
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (klines[j].high > highest) highest = klines[j].high;
      if (klines[j].low < lowest) lowest = klines[j].low;
    }
    const range = highest - lowest;
    const rsv = range > 1e-9 ? ((klines[i].close - lowest) / range) * 100 : 50;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
  }
  const j = 3 * k - 2 * d;
  return { k, d, j };
}

export function calcATR(klines: KlinePoint[], period = 14): number | null {
  if (klines.length <= period) return null;
  const trs: number[] = [];
  for (let i = 1; i < klines.length; i++) {
    const cur = klines[i];
    const prevClose = klines[i - 1].close;
    const tr = Math.max(
      cur.high - cur.low,
      Math.abs(cur.high - prevClose),
      Math.abs(cur.low - prevClose)
    );
    trs.push(tr);
  }
  if (trs.length < period) return null;
  let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < trs.length; i++) {
    atr = (atr * (period - 1) + trs[i]) / period;
  }
  return atr;
}

export function calcVolumeRatio(klines: KlinePoint[], lookback = 20): number | null {
  if (klines.length < lookback + 2) return null;
  // Use last completed candle vs previous lookback completed candles
  const completed = klines.slice(0, -1);
  const recent = completed.slice(-3);
  const base = completed.slice(-(lookback + 1), -1);
  const avgBase = base.reduce((a, k) => a + k.volume, 0) / base.length;
  const avgRecent = recent.reduce((a, k) => a + k.volume, 0) / recent.length;
  if (avgBase <= 1e-9) return null;
  return avgRecent / avgBase;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function lastNonNull(arr: (number | null)[]): number | null {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (arr[i] !== null) return arr[i];
  }
  return null;
}

export function analyzeTimeframe(
  klines: KlinePoint[],
  interval: "15m" | "1h" | "4h" | "1d",
  label: string
): TimeframeTechSnapshot | null {
  if (klines.length < 20) return null;
  const closes = klines.map((k) => k.close);
  const lastClose = closes[closes.length - 1];

  const ma7 = lastNonNull(calcSMA(closes, 7));
  const ma20 = lastNonNull(calcSMA(closes, 20));
  const ma60 = lastNonNull(calcSMA(closes, 60));
  const ma120 = lastNonNull(calcSMA(closes, 120));
  const ma200 = lastNonNull(calcSMA(closes, 200));
  const ema12 = lastNonNull(calcEMA(closes, 12));
  const ema26 = lastNonNull(calcEMA(closes, 26));
  const rsi14 = calcRSI(closes, 14);
  const macd = calcMACD(closes, 12, 26, 9);
  const boll = calcBollinger(closes, 20, 2);
  const kdj = calcKDJ(klines, 9);
  const atr14 = calcATR(klines, 14);
  const atrPct = atr14 !== null && lastClose > 0 ? (atr14 / lastClose) * 100 : null;
  const volumeRatio = calcVolumeRatio(klines, 20);

  let maAlignment: TimeframeTechSnapshot["maAlignment"] = "mixed";
  if (ma7 !== null && ma20 !== null && ma60 !== null) {
    if (lastClose > ma7 && ma7 > ma20 && ma20 > ma60) {
      maAlignment = "bullish_stack";
    } else if (lastClose < ma7 && ma7 < ma20 && ma20 < ma60) {
      maAlignment = "bearish_stack";
    }
  } else if (ma7 !== null && ma20 !== null) {
    if (lastClose > ma7 && ma7 > ma20) maAlignment = "bullish_stack";
    else if (lastClose < ma7 && ma7 < ma20) maAlignment = "bearish_stack";
  }

  // Quantitative Technical Score (0..100, baseline = 50)
  let score = 50;

  // 1) Moving average trend (+/- 22)
  if (ma20 !== null) {
    const diff20 = (lastClose - ma20) / ma20;
    score += clamp(diff20 * 240, -10, 10);
  }
  if (ma60 !== null) {
    score += lastClose > ma60 ? 6 : -6;
  }
  if (ma200 !== null) {
    score += lastClose > ma200 ? 6 : -6;
  }
  if (maAlignment === "bullish_stack") score += 6;
  else if (maAlignment === "bearish_stack") score -= 6;

  // 2) MACD momentum (+/- 14)
  if (macd) {
    if (macd.cross === "golden") score += 12;
    else if (macd.cross === "death") score -= 12;
    else if (macd.cross === "bullish") {
      score += macd.hist > macd.prevHist ? 8 : 4;
    } else if (macd.cross === "bearish") {
      score -= macd.hist < macd.prevHist ? 8 : 4;
    }
    if (macd.dif > 0 && macd.dea > 0) score += 3;
    else if (macd.dif < 0 && macd.dea < 0) score -= 3;
  }

  // 3) RSI(14) momentum with extreme overbought/oversold mean-reversion damping (+/- 10)
  if (rsi14 !== null) {
    if (rsi14 >= 55 && rsi14 <= 72) score += 7;
    else if (rsi14 > 72 && rsi14 <= 80) score += 3; // bullish but stretched
    else if (rsi14 > 80) score -= 3; // extreme overbought risk
    else if (rsi14 <= 45 && rsi14 >= 28) score -= 7;
    else if (rsi14 < 28 && rsi14 >= 20) score -= 3;
    else if (rsi14 < 20) score += 3; // extreme oversold bounce
  }

  // 4) Bollinger position (+/- 6)
  if (boll) {
    if (boll.percentB > 0.55 && boll.percentB <= 0.92) score += 4;
    else if (boll.percentB < 0.45 && boll.percentB >= 0.08) score -= 4;
    else if (boll.percentB > 1.05) score -= 2; // stretched above upper band
    else if (boll.percentB < -0.05) score += 2; // stretched below lower band
  }

  // 5) KDJ short-term timing (+/- 4)
  if (kdj) {
    if (kdj.k > kdj.d && kdj.j < 95) score += 3;
    else if (kdj.k < kdj.d && kdj.j > 5) score -= 3;
  }

  score = Math.round(clamp(score, 8, 94));

  let trendLabel = "震荡整理";
  if (score >= 70) trendLabel = "强势多头";
  else if (score >= 58) trendLabel = "偏多上行";
  else if (score <= 30) trendLabel = "弱势空头";
  else if (score <= 42) trendLabel = "偏空承压";

  return {
    label,
    interval,
    barsCount: klines.length,
    lastClose,
    ma7,
    ma20,
    ma60,
    ma120,
    ma200,
    ema12,
    ema26,
    rsi14,
    macdDif: macd?.dif ?? null,
    macdDea: macd?.dea ?? null,
    macdHist: macd?.hist ?? null,
    macdCross: macd?.cross ?? "none",
    bollUpper: boll?.upper ?? null,
    bollMid: boll?.mid ?? null,
    bollLower: boll?.lower ?? null,
    bollPercentB: boll?.percentB ?? null,
    bollBandwidthPct: boll?.bandwidthPct ?? null,
    kdjK: kdj?.k ?? null,
    kdjD: kdj?.d ?? null,
    kdjJ: kdj?.j ?? null,
    atr14,
    atrPct,
    volumeRatio,
    maAlignment,
    trendLabel,
    score,
  };
}

export function calcKeyPriceLevels(
  dailyKlines: KlinePoint[],
  currentPrice: number
): KeyPriceLevels | null {
  if (dailyKlines.length < 3) return null;
  // Previous completed daily bar for classic Floor Pivot Points
  const prevBar = dailyKlines[dailyKlines.length - 2];
  const pivot = (prevBar.high + prevBar.low + prevBar.close) / 3;
  const r1 = 2 * pivot - prevBar.low;
  const s1 = 2 * pivot - prevBar.high;
  const r2 = pivot + (prevBar.high - prevBar.low);
  const s2 = pivot - (prevBar.high - prevBar.low);

  const slice20 = dailyKlines.slice(-20);
  const high20d = Math.max(...slice20.map((k) => k.high));
  const low20d = Math.min(...slice20.map((k) => k.low));

  const slice52w = dailyKlines.slice(-260);
  const high52w = Math.max(...slice52w.map((k) => k.high));
  const low52w = Math.min(...slice52w.map((k) => k.low));
  const range52w = high52w - low52w;
  const percentile52w =
    range52w > 1e-6 ? clamp(((currentPrice - low52w) / range52w) * 100, 0, 100) : 50;

  const closes = dailyKlines.map((k) => k.close);
  const ma20 = lastNonNull(calcSMA(closes, 20));
  const ma200 = lastNonNull(calcSMA(closes, 200));

  const biasMa20Pct = ma20 && ma20 > 0 ? ((currentPrice - ma20) / ma20) * 100 : null;
  const biasMa200Pct = ma200 && ma200 > 0 ? ((currentPrice - ma200) / ma200) * 100 : null;

  return {
    pivot,
    r1,
    r2,
    s1,
    s2,
    high20d,
    low20d,
    high52w,
    low52w,
    percentile52w,
    biasMa20Pct,
    biasMa200Pct,
  };
}

export interface ChartOverlaySeries {
  ma20: { time: number; value: number }[];
  ma60: { time: number; value: number }[];
  bollUpper: { time: number; value: number }[];
  bollLower: { time: number; value: number }[];
}

export function computeChartOverlays(klines: KlinePoint[]): ChartOverlaySeries {
  const closes = klines.map((k) => k.close);
  const ma20Arr = calcSMA(closes, 20);
  const ma60Arr = calcSMA(closes, 60);

  const ma20: { time: number; value: number }[] = [];
  const ma60: { time: number; value: number }[] = [];
  const bollUpper: { time: number; value: number }[] = [];
  const bollLower: { time: number; value: number }[] = [];

  for (let i = 0; i < klines.length; i++) {
    const t = klines[i].time;
    const m20 = ma20Arr[i];
    const m60 = ma60Arr[i];
    if (m20 !== null) {
      ma20.push({ time: t, value: m20 });
      // Rolling 20-bar standard deviation for Bollinger Bands
      let sq = 0;
      for (let j = i - 19; j <= i; j++) {
        sq += (closes[j] - m20) ** 2;
      }
      const sd = Math.sqrt(sq / 20);
      bollUpper.push({ time: t, value: m20 + 2 * sd });
      bollLower.push({ time: t, value: m20 - 2 * sd });
    }
    if (m60 !== null) {
      ma60.push({ time: t, value: m60 });
    }
  }

  return { ma20, ma60, bollUpper, bollLower };
}

export interface SubIndicatorSeries {
  rsi14: { time: number; value: number }[];
  macdDif: { time: number; value: number }[];
  macdDea: { time: number; value: number }[];
  macdHist: { time: number; value: number }[];
}

export function computeSubIndicators(klines: KlinePoint[]): SubIndicatorSeries {
  const closes = klines.map((k) => k.close);
  const rsi14: { time: number; value: number }[] = [];
  const macdDif: { time: number; value: number }[] = [];
  const macdDea: { time: number; value: number }[] = [];
  const macdHist: { time: number; value: number }[] = [];

  // Rolling Wilder RSI(14)
  const period = 14;
  if (closes.length > period) {
    let gainSum = 0;
    let lossSum = 0;
    for (let i = 1; i <= period; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gainSum += diff;
      else lossSum += -diff;
    }
    let avgGain = gainSum / period;
    let avgLoss = lossSum / period;
    const toRsi = (g: number, l: number) => (l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l));
    rsi14.push({ time: klines[period].time, value: toRsi(avgGain, avgLoss) });
    for (let i = period + 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      const gain = diff > 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      rsi14.push({ time: klines[i].time, value: toRsi(avgGain, avgLoss) });
    }
  }

  // Rolling MACD(12, 26, 9)
  const ema12 = calcEMA(closes, 12);
  const ema26 = calcEMA(closes, 26);
  const difVals: number[] = [];
  const difTimes: number[] = [];
  for (let i = 0; i < klines.length; i++) {
    const f = ema12[i];
    const s = ema26[i];
    if (f !== null && s !== null) {
      difVals.push(f - s);
      difTimes.push(klines[i].time);
    }
  }
  const deaVals = calcEMA(difVals, 9);
  for (let i = 0; i < difVals.length; i++) {
    const t = difTimes[i];
    const d = difVals[i];
    const sig = deaVals[i];
    macdDif.push({ time: t, value: d });
    if (sig !== null) {
      macdDea.push({ time: t, value: sig });
      macdHist.push({ time: t, value: d - sig });
    }
  }

  return { rsi14, macdDif, macdDea, macdHist };
}

/**
 * Lightweight 260-day daily regime backtest: finds historical bars with similar RSI(14) & MA20
 * positioning as today, and measures empirical 5-day and 20-day forward returns & win rate.
 */
export function computeHistoricalBacktest(dailyKlines: KlinePoint[]): HistoricalBacktestSummary | null {
  if (dailyKlines.length < 60) return null;
  const closes = dailyKlines.map((k) => k.close);
  const ma20 = calcSMA(closes, 20);
  const sub = computeSubIndicators(dailyKlines);
  const rsiByTime = new Map<number, number>();
  for (const pt of sub.rsi14) rsiByTime.set(pt.time, pt.value);

  const lastIdx = dailyKlines.length - 1;
  const curClose = closes[lastIdx];
  const curMa20 = ma20[lastIdx];
  const curRsi = rsiByTime.get(dailyKlines[lastIdx].time) ?? 50;
  const curAboveMa20 = curMa20 !== null ? curClose >= curMa20 : true;

  const regimeBucket = (rsi: number, above: boolean): { key: string; label: string } => {
    if (rsi <= 38) return { key: "oversold", label: "日线低位超卖区 (RSI≤38)" };
    if (rsi >= 68) return { key: "overbought", label: "日线高位偏热区 (RSI≥68)" };
    if (above) return { key: "bull_trend", label: "均线上方健康多头 (收盘≥MA20)" };
    return { key: "pullback", label: "均线下方回踩震荡 (收盘<MA20)" };
  };

  const curBucket = regimeBucket(curRsi, curAboveMa20);

  let effectiveLabel = curBucket.label;
  const collectEpisodes = (
    matchFn: (rsi: number, above: boolean) => boolean,
    minGapBars: number
  ): { f5: number[]; f20: number[] } => {
    const f5: number[] = [];
    const f20: number[] = [];
    let lastPicked = -999;
    for (let i = 20; i < dailyKlines.length - 20; i++) {
      if (i - lastPicked < minGapBars) continue;
      const r = rsiByTime.get(dailyKlines[i].time);
      const m = ma20[i];
      if (r === undefined || m === null || closes[i] <= 0) continue;
      if (!matchFn(r, closes[i] >= m)) continue;
      f5.push(((closes[i + 5] - closes[i]) / closes[i]) * 100);
      f20.push(((closes[i + 20] - closes[i]) / closes[i]) * 100);
      lastPicked = i;
    }
    return { f5, f20 };
  };

  // De-cluster consecutive daily bars (min 3-day spacing) to reduce overlapping window autocorrelation
  let { f5: fwd5, f20: fwd20 } = collectEpisodes(
    (r, above) => regimeBucket(r, above).key === curBucket.key,
    3
  );

  // If extreme regime has < 4 independent episodes in 260d, widen neighbor band honestly instead of silent full-sample dump
  if (fwd5.length < 4) {
    if (curBucket.key === "overbought") {
      effectiveLabel = "日线偏强偏热区间 (RSI≥62 扩展样本)";
      ({ f5: fwd5, f20: fwd20 } = collectEpisodes((r) => r >= 62, 2));
    } else if (curBucket.key === "oversold") {
      effectiveLabel = "日线偏弱低位区间 (RSI≤43 扩展样本)";
      ({ f5: fwd5, f20: fwd20 } = collectEpisodes((r) => r <= 43, 2));
    }
  }

  if (fwd5.length < 4) {
    effectiveLabel = `${curBucket.label} · 近一年全样本基准`;
    ({ f5: fwd5, f20: fwd20 } = collectEpisodes(() => true, 4));
  }

  const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  // Require > +0.08% net return to cover baseline Gold ETF round-trip friction
  const winRate = (arr: number[]) =>
    arr.length > 0 ? (arr.filter((v) => v > 0.08).length / arr.length) * 100 : 50;

  // Max drawdown and annualized volatility over the sample
  let peak = closes[0];
  let maxDd = 0;
  const dailyRets: number[] = [];
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > peak) peak = closes[i];
    const dd = peak > 0 ? ((peak - closes[i]) / peak) * 100 : 0;
    if (dd > maxDd) maxDd = dd;
    if (closes[i - 1] > 0) {
      dailyRets.push((closes[i] - closes[i - 1]) / closes[i - 1]);
    }
  }
  const meanRet = avg(dailyRets);
  const variance =
    dailyRets.length > 1
      ? dailyRets.reduce((acc, r) => acc + (r - meanRet) ** 2, 0) / (dailyRets.length - 1)
      : 0;
  const realizedVolAnnualPct = Math.sqrt(variance) * Math.sqrt(252) * 100;

  return {
    sampleBars: dailyKlines.length,
    currentRegimeLabel: effectiveLabel,
    matchedCount: fwd5.length,
    fwd5dWinRatePct: Math.round(winRate(fwd5)),
    fwd5dAvgPct: avg(fwd5),
    fwd20dWinRatePct: Math.round(winRate(fwd20)),
    fwd20dAvgPct: avg(fwd20),
    maxDrawdown260dPct: maxDd,
    realizedVolAnnualPct,
  };
}
