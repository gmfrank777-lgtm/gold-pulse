import type { DomesticBenchmarkMetrics, DomesticGoldQuote } from "./types";

const GRAMS_PER_TROY_OUNCE = 31.1034768;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getBeijingClock(nowMs: number): {
  dow: number; // 0=Sun..6=Sat
  minutesOfDay: number;
} {
  // UTC+8 offset
  const bj = new Date(nowMs + 8 * 3600_000);
  return {
    dow: bj.getUTCDay(),
    minutesOfDay: bj.getUTCHours() * 60 + bj.getUTCMinutes(),
  };
}

/**
 * Computes real-time domestic gold benchmarks (Shanghai Gold Au99.99 / Au(T+D),
 * HuaAn Gold ETF 518880, live USD/CNH parity, domestic-international premium temperature,
 * and off-hours next-session implied open price).
 */
export function computeDomesticBenchmarkMetrics(
  quote: DomesticGoldQuote | null | undefined,
  livePriceUsd: number | null,
  fxFallback: number,
  nowMs = Date.now()
): DomesticBenchmarkMetrics | null {
  if (!quote || (quote.au9999Price <= 50 && quote.autdPrice <= 50)) {
    return null;
  }

  const usdCnh =
    quote.usdCnh > 4.0
      ? quote.usdCnh
      : quote.usdCny > 4.0
      ? quote.usdCny
      : fxFallback > 4.0
      ? fxFallback
      : 7.15;

  const au9999 = quote.au9999Price > 50 ? quote.au9999Price : quote.autdPrice;
  const autd = quote.autdPrice > 50 ? quote.autdPrice : au9999;

  const au9999Trading = quote.au9999Status === "TRADE";
  const autdTrading = quote.autdStatus === "TRADE";
  const sgeIsOpen = au9999Trading || autdTrading;
  const etfIsOpen = quote.etf518880Status === "TRADE";

  // During SGE night session (20:00-02:30), Au(T+D) is actively trading even if Au99.99 is quieter
  const sgeActivePriceCnyG = au9999Trading ? au9999 : autdTrading ? autd : au9999;
  const sgeActiveLabel = au9999Trading
    ? "上海金 Au99.99 实时"
    : autdTrading
    ? "上海金 T+D 夜盘实时"
    : "上海金 Au99.99 收盘";

  // Active international USD/oz right now:
  // - If XAU/USD OTC is actively trading, prefer livePriceUsd (if streaming) or quote.xauSpotUsd.
  // - On weekends when XAU/USD OTC is closed, if user is on 24H PAXG/XAUT stream, livePriceUsd captures live weekend moves!
  const currentIntlUsd =
    livePriceUsd !== null && livePriceUsd > 100
      ? livePriceUsd
      : quote.xauSpotUsd > 100
      ? quote.xauSpotUsd
      : 0;

  if (currentIntlUsd <= 100) {
    return null;
  }

  // Simultaneous XAU/USD reference when SGE was last open (eliminates false premium drift when SGE is closed!)
  const xauAtSgeRefUsd = sgeIsOpen
    ? quote.xauSpotUsd > 100
      ? quote.xauSpotUsd
      : currentIntlUsd
    : quote.xauAtSgeClose && quote.xauAtSgeClose > 100
    ? quote.xauAtSgeClose
    : quote.xauSpotUsd > 100
    ? quote.xauSpotUsd
    : currentIntlUsd;

  const parityAtSgeCnyG = (xauAtSgeRefUsd * usdCnh) / GRAMS_PER_TROY_OUNCE;
  const intlParityCnyG = (currentIntlUsd * usdCnh) / GRAMS_PER_TROY_OUNCE;

  const sgePremiumCnyG = clamp(sgeActivePriceCnyG - parityAtSgeCnyG, -65, 85);
  const sgePremiumPct = parityAtSgeCnyG > 0 ? (sgePremiumCnyG / parityAtSgeCnyG) * 100 : 0;

  // Off-hours international drift since SGE close -> implied next domestic open
  const offHoursMovePct = sgeIsOpen
    ? 0
    : xauAtSgeRefUsd > 0
    ? ((currentIntlUsd - xauAtSgeRefUsd) / xauAtSgeRefUsd) * 100
    : 0;
  const impliedOpenCnyG = sgeIsOpen ? sgeActivePriceCnyG : intlParityCnyG + sgePremiumCnyG;
  const offHoursDeltaCnyG = sgeIsOpen ? 0 : impliedOpenCnyG - sgeActivePriceCnyG;
  const etfImpliedOpenPct = etfIsOpen ? 0 : offHoursMovePct;

  // Classify domestic premium temperature for bank gold / Gold ETF buyers
  let premiumLabel = "境内外贴合";
  let premiumTone: DomesticBenchmarkMetrics["premiumTone"] = "neutral";
  let premiumAdvice =
    "当前上海金与国际伦敦金折算价贴合度高，买入银行积存金或国内黄金 ETF 无明显溢价损耗。";

  if (sgePremiumCnyG >= 12) {
    premiumLabel = "高溢价预警";
    premiumTone = "bear";
    premiumAdvice = `国内金价较国际现货每克溢价 +¥${sgePremiumCnyG.toFixed(
      2
    )}（+${sgePremiumPct.toFixed(
      2
    )}%），国内买盘拥挤或进口配额偏紧；此时重仓追高需防溢价回落损耗，宜拉长定投或等溢价收敛。`;
  } else if (sgePremiumCnyG >= 6) {
    premiumLabel = "温和正溢价";
    premiumTone = "gold";
    premiumAdvice = `国内金价较国际折算价溢价 +¥${sgePremiumCnyG.toFixed(
      2
    )}/克，处于国内旺季常见温和溢价带，适合分批定投，不宜一次性满仓。`;
  } else if (sgePremiumCnyG <= -2.5) {
    premiumLabel = "国内折价优势";
    premiumTone = "bull";
    premiumAdvice = `国内金价低于国际现货折算价（${sgePremiumCnyG.toFixed(
      2
    )} ¥/克），具有明显的本土折价安全垫，配置国内黄金 ETF 与银行积存金性价比突出。`;
  }

  // Beijing trading session labels
  const { dow, minutesOfDay } = getBeijingClock(nowMs);
  const isWeekend = dow === 0 || dow === 6;

  let sgeSessionText = "上金所休市中";
  if (au9999Trading) {
    sgeSessionText = "上金所日盘交易中";
  } else if (autdTrading) {
    sgeSessionText = "上金所夜盘交易中";
  } else if (isWeekend || (dow === 1 && minutesOfDay < 9 * 60)) {
    sgeSessionText = "周末休市 · 周一 09:00 开盘";
  } else if (minutesOfDay >= 15 * 60 + 30 && minutesOfDay < 20 * 60) {
    sgeSessionText = dow === 5 ? "周五日盘已收盘" : "日盘收盘 · 20:00 夜盘开盘";
  } else if (minutesOfDay >= 2 * 60 + 30 && minutesOfDay < 9 * 60) {
    sgeSessionText = "夜盘已收盘 · 09:00 日盘开盘";
  }

  let etfSessionText = "A股 ETF 已收盘";
  if (etfIsOpen) {
    etfSessionText = "A股交易中 (支持T+0)";
  } else if (isWeekend) {
    etfSessionText = "A股周末休市";
  } else if (minutesOfDay >= 11 * 60 + 30 && minutesOfDay < 13 * 60) {
    etfSessionText = "午间休市 · 13:00 复牌";
  } else if (minutesOfDay < 9 * 60 + 30) {
    etfSessionText = "盘前待开市 · 09:30 开盘";
  }

  let bankSessionText = "银行积存金正常报价";
  if (dow === 0 || (dow === 6 && minutesOfDay >= 2 * 60 + 30)) {
    bankSessionText = "周末多数银行暂停主动积存或点差扩大";
  } else if (dow === 1 && minutesOfDay < 7 * 60) {
    bankSessionText = "周一早盘银行积存即将开市";
  }

  return {
    au9999Price: au9999,
    au9999ChangePct: quote.au9999ChangePct,
    autdPrice: autd,
    autdChangePct: quote.autdChangePct,
    sgeActivePriceCnyG,
    sgeActiveLabel,
    sgeIsOpen,
    sgeSessionText,
    etf518880Price: quote.etf518880Price,
    etf518880ChangePct: quote.etf518880ChangePct,
    etf518880TurnoverYi: quote.etf518880TurnoverCny > 0 ? quote.etf518880TurnoverCny / 1e8 : 0,
    etfIsOpen,
    etfSessionText,
    bankSessionText,
    xauSpotUsd: currentIntlUsd,
    usdCnh,
    intlParityCnyG,
    sgePremiumCnyG,
    sgePremiumPct,
    premiumLabel,
    premiumTone,
    premiumAdvice,
    offHoursMovePct,
    offHoursDeltaCnyG,
    impliedOpenCnyG,
    etfImpliedOpenPct,
    cnEtfTotalAumYi: quote.cnEtfTotalAumYi ?? null,
    cnEtfTotalTonnes: quote.cnEtfTotalTonnes ?? null,
    cnEtfVolumeRatio: quote.cnEtfVolumeRatio ?? null,
    spdrGldTonnes: quote.spdrGldTonnes ?? null,
  };
}
