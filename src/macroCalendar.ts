import type { LiveMacroCalendarItem, MacroCalendarEvent } from "./types";

function nthWeekdayOfMonthUtc(
  year: number,
  monthZeroBased: number,
  weekday: number,
  nth: number,
  hourUtc: number,
  minuteUtc: number
): number {
  const firstDow = new Date(Date.UTC(year, monthZeroBased, 1)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return Date.UTC(year, monthZeroBased, day, hourUtc, minuteUtc, 0, 0);
}

function lastWeekdayOfMonthUtc(
  year: number,
  monthZeroBased: number,
  weekday: number,
  hourUtc: number,
  minuteUtc: number
): number {
  const lastDate = new Date(Date.UTC(year, monthZeroBased + 1, 0));
  const lastDay = lastDate.getUTCDate();
  const lastDow = lastDate.getUTCDay();
  const back = (lastDow - weekday + 7) % 7;
  return Date.UTC(year, monthZeroBased, lastDay - back, hourUtc, minuteUtc, 0, 0);
}

function secondWeekTargetDayUtc(
  year: number,
  monthZeroBased: number,
  dayTarget: number,
  hourUtc: number,
  minuteUtc: number
): number {
  const d = new Date(Date.UTC(year, monthZeroBased, dayTarget, hourUtc, minuteUtc, 0, 0));
  const dow = d.getUTCDay();
  if (dow === 6) d.setUTCDate(d.getUTCDate() - 1);
  else if (dow === 0) d.setUTCDate(d.getUTCDate() + 1);
  return d.getTime();
}

function formatCountdown(diffMs: number, released: boolean): string {
  if (released || diffMs <= 0) {
    const agoMins = Math.max(0, Math.floor(-diffMs / 60_000));
    if (agoMins < 60) return released ? "刚公布" : "公布窗口期";
    const agoHours = Math.floor(agoMins / 60);
    return released ? `${agoHours}小时前公布` : "待公布数据";
  }
  const hoursUntil = diffMs / 3600_000;
  if (hoursUntil < 1) {
    return `${Math.max(1, Math.round(diffMs / 60_000))} 分钟后`;
  }
  if (hoursUntil < 24) {
    return `${Math.max(1, Math.round(hoursUntil))} 小时后`;
  }
  const days = Math.floor(hoursUntil / 24);
  const remHours = Math.round(hoursUntil % 24);
  return remHours > 0 && days <= 3 ? `${days}天${remHours}小时后` : `${days} 天后`;
}

function buildShortName(title: string): string {
  const lower = title.toLowerCase();
  if (lower.includes("非农")) return "美国非农";
  if (lower.includes("失业率")) return "美国失业率";
  if (lower.includes("核心cpi")) return "美国核心CPI";
  if (lower.includes("cpi")) return title.includes("中国") ? "中国 CPI" : "美国 CPI";
  if (lower.includes("核心pce")) return "核心 PCE";
  if (lower.includes("pce")) return "美国 PCE";
  if (lower.includes("ppi")) return "美国 PPI";
  if (lower.includes("fomc") || lower.includes("利率决议")) return "央行利率决议";
  if (lower.includes("鲍威尔")) return "鲍威尔讲话";
  if (lower.includes("黄金储备")) return "央行黄金储备";
  if (lower.includes("初请失业金")) return "初请失业金";
  if (lower.includes("零售销售")) return "美国零售销售";
  if (lower.includes("gdp")) return title.includes("中国") ? "中国 GDP" : "美国 GDP";
  if (lower.includes("adp")) return "小非农 ADP";
  if (lower.includes("pmi")) return "PMI 景气度";
  return title.slice(0, 10);
}

function buildGoldTipForEvent(item: LiveMacroCalendarItem): string {
  const lower = item.title.toLowerCase();
  const actualNum = parseFloat(item.actual);
  const forecastNum = parseFloat(item.forecast);
  const hasSurprise =
    item.actual !== "" &&
    item.forecast !== "" &&
    Number.isFinite(actualNum) &&
    Number.isFinite(forecastNum);

  if (lower.includes("黄金储备")) {
    return "央行连续增持黄金储备是积存金与黄金ETF长期底部抬升的核心定海神针。";
  }
  if (lower.includes("fomc") || lower.includes("利率决议") || lower.includes("鲍威尔")) {
    return "议息声明与点阵图直接主导美债实际利率方向；积存金/ETF波段仓在决议夜前不宜重仓追高。";
  }
  if (lower.includes("cpi") || lower.includes("pce") || lower.includes("ppi")) {
    if (hasSurprise) {
      if (actualNum < forecastNum) {
        return `实际公布 (${item.actual}${item.unit}) 低于市场预期 (${item.forecast}${item.unit})，通胀降温强化宽松预期，偏利多黄金。`;
      }
      if (actualNum > forecastNum) {
        return `实际公布 (${item.actual}${item.unit}) 高于预期 (${item.forecast}${item.unit})，通胀粘性压制降息空间，短线防金价承压震荡。`;
      }
      return `公布值 (${item.actual}${item.unit}) 符合市场预期，情绪冲击温和，回归技术趋势主导。`;
    }
    return "通胀数据低于预期利好金价走强，超预期升温易引发盘中急跌回踩，定投用户可等数据落地后择机买入。";
  }
  if (lower.includes("非农") || lower.includes("adp") || lower.includes("零售销售") || lower.includes("gdp")) {
    if (hasSurprise) {
      if (actualNum < forecastNum) {
        return `公布值 (${item.actual}${item.unit}) 弱于预期 (${item.forecast}${item.unit})，经济放缓信号压低美债收益率，偏利多黄金。`;
      }
      if (actualNum > forecastNum) {
        return `公布值 (${item.actual}${item.unit}) 强于预期 (${item.forecast}${item.unit})，美元与美债利率短线走强，警惕金价回吐涨幅。`;
      }
    }
    return "经济/就业降温通常强化美联储降息预期并利好金价；数据过热则短线压制金价，创造逢低分批买点。";
  }
  if (lower.includes("失业率") || lower.includes("初请失业金")) {
    if (hasSurprise) {
      if (actualNum > forecastNum) {
        return `公布值 (${item.actual}${item.unit}) 高于预期，就业市场边际走弱利好降息预期与金价。`;
      }
      if (actualNum < forecastNum) {
        return `公布值 (${item.actual}${item.unit}) 低于预期，就业韧性偏强令美元短线获支撑。`;
      }
    }
    return "失业率或初请人数抬升往往催化避险与宽松预期，对金价构成支撑。";
  }
  return "重磅宏观数据发布窗口前后金价波动易显著放大，建议优先在支撑位分批操作而非追涨杀跌。";
}

/**
 * Converts live official economic calendar items (when online) into gold-focused countdown cards,
 * falling back cleanly to estimated recurring US release windows only when offline.
 */
export function getUpcomingMacroEvents(
  nowMs = Date.now(),
  limit = 6,
  liveItems?: LiveMacroCalendarItem[] | null
): MacroCalendarEvent[] {
  if (liveItems && liveItems.length > 0) {
    const valid = liveItems
      .filter((it) => it.scheduledAtMs >= nowMs - 18 * 3600_000)
      .sort((a, b) => a.scheduledAtMs - b.scheduledAtMs);

    // Show up to 2 recent just-released items + upcoming official items
    const released = valid.filter((it) => it.scheduledAtMs <= nowMs && it.actual !== "").slice(-2);
    const upcoming = valid.filter((it) => it.scheduledAtMs > nowMs || it.actual === "");
    const picked = [...released, ...upcoming].slice(0, limit);

    if (picked.length > 0) {
      return picked.map((it) => {
        const diffMs = it.scheduledAtMs - nowMs;
        const hoursUntil = diffMs / 3600_000;
        const isReleased = it.scheduledAtMs <= nowMs && it.actual !== "";
        const unitSuffix = it.unit && !it.actual.endsWith(it.unit) ? it.unit : "";
        return {
          id: it.id,
          name: it.title,
          shortName: buildShortName(it.title),
          impact: it.importance >= 3 ? "high" : "medium",
          scheduledAtMs: it.scheduledAtMs,
          hoursUntil,
          countdownText: formatCountdown(diffMs, isReleased),
          imminent: !isReleased && hoursUntil <= 48 && hoursUntil >= -4,
          goldTip: buildGoldTipForEvent(it),
          country: it.country,
          actual: it.actual ? `${it.actual}${unitSuffix}` : "",
          forecast: it.forecast ? `${it.forecast}${it.unit && !it.forecast.endsWith(it.unit) ? it.unit : ""}` : "",
          previous: it.previous ? `${it.previous}${it.unit && !it.previous.endsWith(it.unit) ? it.unit : ""}` : "",
          unit: it.unit,
          released: isReleased,
          isOfficial: true,
        };
      });
    }
  }

  // Offline / Browser-preview fallback (explicitly marked isOfficial: false)
  const base = new Date(nowMs);
  const startYear = base.getUTCFullYear();
  const startMonth = base.getUTCMonth();

  const raw: Omit<MacroCalendarEvent, "hoursUntil" | "countdownText" | "imminent">[] = [];
  const fomcMonths = new Set([0, 2, 4, 5, 6, 8, 10, 11]);

  for (let mOffset = 0; mOffset <= 3; mOffset++) {
    const dt = new Date(Date.UTC(startYear, startMonth + mOffset, 1));
    const y = dt.getUTCFullYear();
    const m = dt.getUTCMonth();
    const monthLabel = `${m + 1}月`;

    const nfpTs = nthWeekdayOfMonthUtc(y, m, 5, 1, 13, 30);
    raw.push({
      id: `nfp_${y}_${m}`,
      name: `美国 ${monthLabel}非农就业 (常规月度窗口)`,
      shortName: "美国非农",
      impact: "high",
      scheduledAtMs: nfpTs,
      goldTip: "非农弱于预期通常推升降息预期利多黄金；超预期强劲易引发短线回踩买点。",
      isOfficial: false,
    });

    const cpiTs = secondWeekTargetDayUtc(y, m, 13, 13, 30);
    raw.push({
      id: `cpi_${y}_${m}`,
      name: `美国 ${monthLabel} CPI 通胀数据 (预估窗口)`,
      shortName: "美国 CPI",
      impact: "high",
      scheduledAtMs: cpiTs,
      goldTip: "CPI 公布前后金价波动显著放大，积存金与黄金ETF用户宜等数据落地后分批操作。",
      isOfficial: false,
    });

    if (fomcMonths.has(m)) {
      const fomcTs = nthWeekdayOfMonthUtc(y, m, 3, 3, 19, 0);
      raw.push({
        id: `fomc_${y}_${m}`,
        name: `美联储 ${monthLabel}议息窗口 (预估排期)`,
        shortName: "美联储议息",
        impact: "high",
        scheduledAtMs: fomcTs,
        goldTip: "决议声明与利率点阵图主导实际利率趋势，重大决议前建议控制单次加仓比例。",
        isOfficial: false,
      });
    }

    const pceTs = lastWeekdayOfMonthUtc(y, m, 5, 13, 30);
    raw.push({
      id: `pce_${y}_${m}`,
      name: `美国 ${monthLabel}核心 PCE 物价指数 (预估窗口)`,
      shortName: "核心 PCE",
      impact: "medium",
      scheduledAtMs: pceTs,
      goldTip: "美联储最看重的通胀指标，数据温和回落有利于压低实际利率并支撑金价中枢。",
      isOfficial: false,
    });
  }

  return raw
    .filter((ev) => ev.scheduledAtMs >= nowMs - 4 * 3600_000)
    .sort((a, b) => a.scheduledAtMs - b.scheduledAtMs)
    .slice(0, limit)
    .map((ev) => {
      const diffMs = ev.scheduledAtMs - nowMs;
      const hoursUntil = diffMs / 3600_000;
      return {
        ...ev,
        hoursUntil,
        countdownText: formatCountdown(diffMs, false),
        imminent: hoursUntil <= 48,
      };
    });
}
