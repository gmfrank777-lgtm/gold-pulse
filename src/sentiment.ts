import type { CustomEventInput, NewsHeadline, ScoredHeadline } from "./types";

interface SignalRule {
  pattern: RegExp;
  weight: number; // positive = bullish for gold, negative = bearish for gold
  label: string;
}

// Ordered from specific/negated multi-word expressions to general terms.
// Matched spans are masked out so compound phrases like "推迟降息" never trigger "降息".
const GOLD_SENTIMENT_RULES: SignalRule[] = [
  // --- Negated / Reversed Policy Phrases (must run before plain "降息"/"加息") ---
  {
    pattern: /(推迟降息|暂缓降息|放弃降息|停止降息|不急于降息|降息预期降温|降息预期回落|降息空间收窄|fewer rate cuts|delay(?:s|ed|ing)? rate cut|push(?:es|ed)? back rate cut|no rush to cut|cuts? off the table)/i,
    weight: -26,
    label: "降息预期降温",
  },
  {
    pattern: /(暂停加息|结束加息|停止加息|加息周期结束|pause(?:s|d)? (?:rate )?hike|end of rate hikes|halt(?:s|ed)? tightening)/i,
    weight: 22,
    label: "暂停/结束加息",
  },
  {
    pattern: /(地缘(?:局势|冲突)?(?:大幅)?缓和|达成停火|停火协议|和平协议|贸易缓和|取消关税|tensions? ease|ceasefire|peace deal|truce|tariff(?:s)? (?:eased|lifted|paused))/i,
    weight: -24,
    label: "避险/摩擦缓和",
  },
  // --- Strong Bullish Catalysts for Gold ---
  {
    pattern: /(大幅降息|超预期降息|降息50|紧急降息|开启降息|重启降息|emergency cut|jumbo cut|50\s?bps? cut|dovish pivot|restart(?:s|ed)? qe|quantitative easing)/i,
    weight: 34,
    label: "强宽松/超预期降息",
  },
  {
    pattern: /(央行(?:连续)?增持黄金|央行(?:大举)?购金|增持黄金储备|去美元化|central bank(?:s)? (?:buy|bought|buying|add|boost).*gold|de-?dollarization|gold reserves? (?:rise|jump|surge))/i,
    weight: 30,
    label: "央行购金/储备多元化",
  },
  {
    pattern: /(地缘冲突升级|中东局势升级|战争升级|突发冲突|军事打击|避险情绪飙升|避险买盘涌入|geopolitical escalation|military strike|missile|war escalat|safe-?haven surge|flight to safety)/i,
    weight: 30,
    label: "地缘升级/强避险",
  },
  {
    pattern: /(创历史新高|突破历史新高|历史新高|all-?time high|record high|fresh record)/i,
    weight: 24,
    label: "金价创新高",
  },
  {
    pattern: /(关税升级|加征关税|贸易战|金融制裁|债务危机|主权债务|滞胀|tariff escalation|new tariffs|trade war|sanctions?|debt crisis|stagflation|fiscal deficit)/i,
    weight: 22,
    label: "关税/赤字/滞胀风险",
  },
  {
    pattern: /(美元暴跌|美元大跌|美债收益率暴跌|美债收益率大跌|实际利率下行|dollar tumbles|dollar plunges|yields plunge|yields tumble|real yields fall)/i,
    weight: 24,
    label: "美元/美债利率回落",
  },
  {
    pattern: /(黄金etf(?:大幅)?(?:净)?流入|资金大幅流入黄金|上调金价目标|gold etf inflows?|strong inflows?|raises? gold (?:target|forecast))/i,
    weight: 22,
    label: "ETF净流入/机构看多",
  },
  // --- Moderate Bullish ---
  {
    pattern: /(降息预期升温|降息|鸽派|宽松|流动性释放|rate cut|dovish|easing cycle)/i,
    weight: 18,
    label: "降息/鸽派信号",
  },
  {
    pattern: /(避险需求|避险升温|避险资产|不确定性升温|冲突|safe-?haven|geopolitical|uncertainty)/i,
    weight: 15,
    label: "避险需求支撑",
  },
  {
    pattern: /(通胀粘性|通胀反弹|通胀升温|物价上涨|cpi超预期|sticky inflation|hot inflation|inflation rebounds?)/i,
    weight: 12,
    label: "通胀粘性抗通胀",
  },
  {
    pattern: /(美元走弱|美元承压|美元回落|美债收益率回落|美债收益率下行|dollar weakens|dollar slips|dollar drops|yields ease|yields slip|yields fall)/i,
    weight: 15,
    label: "美元/收益率走弱",
  },
  {
    pattern: /(衰退风险|经济放缓|就业走弱|失业率上升|recession risk|economic slowdown|weak payrolls|unemployment rises)/i,
    weight: 16,
    label: "衰退担忧利好避险",
  },
  {
    pattern: /(上涨|反弹|走强|突破|看涨|增持|buy gold|gold rises|gold climbs|gold rallies|bullish)/i,
    weight: 10,
    label: "市场情绪偏多",
  },
  // --- Strong Bearish Headwinds for Gold ---
  {
    pattern: /(重启加息|意外加息|大幅加息|鹰派超预期|rate hike|hawkish surprise|higher for longer|tighten(?:s|ing)? policy)/i,
    weight: -32,
    label: "鹰派/加息施压",
  },
  {
    pattern: /(美元飙升|美元大涨|美债收益率飙升|美债收益率大涨|美债收益率突破|dollar surges|dollar jumps|yields surge|yields spike|yields soar)/i,
    weight: -26,
    label: "美元/美债利率飙升",
  },
  {
    pattern: /(黄金etf(?:大幅)?(?:净)?流出|大规模抛售|金价暴跌|金价重挫|闪崩|gold etf outflows?|heavy outflows?|gold plunges|gold tumbles|sell-?off)/i,
    weight: -26,
    label: "资金流出/大幅回调",
  },
  // --- Moderate Bearish ---
  {
    pattern: /(维持利率不变|按兵不动|鹰派|缩表|加息|hawkish|hold(?:s|ing)? rates steady|keep(?:s)? rates unchanged|quantitative tightening)/i,
    weight: -16,
    label: "政策偏鹰/维持高利率",
  },
  {
    pattern: /(非农超预期|就业强劲|经济韧性|消费强劲|strong payrolls?|hot jobs|resilient economy|beats? estimates)/i,
    weight: -15,
    label: "美国经济强劲压制降息",
  },
  {
    pattern: /(美元走强|美元反弹|美债收益率走高|美债收益率上升|dollar strengthens|dollar rallies|yields rise|yields climb)/i,
    weight: -15,
    label: "美元/美债走强",
  },
  {
    pattern: /(获利了结|获利回吐|高位回调|承压回落|下调目标价|profit-?taking|pullback|gold retreats|gold dips|gold slips|bearish)/i,
    weight: -12,
    label: "获利回吐/短线承压",
  },
];

function classifyCategory(text: string, feedType: string): string {
  const t = text.toLowerCase();
  if (/(中东|战争|冲突|地缘|避险|导弹|停火|制裁|geopolit|war|conflict|missile|safe-?haven|ceasefire|sanction)/i.test(t)) {
    return "地缘避险";
  }
  if (
    feedType === "policy" ||
    /(美联储|央行|降息|加息|鲍威尔|货币政策|关税|财政|赤字|利率决议|fomc|federal reserve|powell|central bank|rate cut|rate hike|tariff|fiscal|pboc|ecb)/i.test(
      t
    )
  ) {
    return "央行政策";
  }
  if (/(cpi|pce|通胀|非农|失业率|gdp|滞胀|衰退|inflation|payroll|unemployment|recession|stagflation)/i.test(t)) {
    return "通胀宏观";
  }
  if (/(美元|dxy|美债|收益率|实际利率|treasury|yield|dollar)/i.test(t)) {
    return "美元美债";
  }
  if (/(etf|spdr|gld|持仓|净流入|净流出|高盛|摩根|瑞银|机构|inflow|outflow|goldman|jpmorgan|ubs)/i.test(t)) {
    return "资金机构";
  }
  return "黄金行情";
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function scoreHeadline(
  item: NewsHeadline,
  nowMs: number,
  isCustom = false
): ScoredHeadline {
  const combined = `${item.title} ${item.summary ?? ""}`.trim();
  let workingText = combined;
  let rawScore = 0;
  const matchedSignals: string[] = [];

  for (const rule of GOLD_SENTIMENT_RULES) {
    if (rule.pattern.test(workingText)) {
      rawScore += rule.weight;
      if (!matchedSignals.includes(rule.label)) {
        matchedSignals.push(rule.label);
      }
      // Mask matched span so shorter fallback tokens don't double-count
      workingText = workingText.replace(new RegExp(rule.pattern.source, "gi"), " ");
    }
  }

  // Emphasize title matches slightly more than summary-only matches
  const sentimentScore = Math.round(clamp(rawScore, -90, 90));
  const impact: ScoredHeadline["impact"] =
    sentimentScore >= 10 ? "bullish" : sentimentScore <= -10 ? "bearish" : "neutral";

  const ageHours = Math.max(0, (nowMs - item.publishedAtMs) / 3_600_000);
  // Recency decay: fresh news (<6h) ~1.0, 24h ~0.62, 72h ~0.24, custom events get 1.35x weight
  const recencyWeight = isCustom ? 1.35 : Math.max(0.2, Math.exp(-ageHours / 42));

  return {
    ...item,
    category: classifyCategory(combined, item.feedType),
    sentimentScore,
    impact,
    recencyWeight,
    matchedSignals: matchedSignals.slice(0, 3),
    isCustom,
  };
}

export function scoreAllHeadlines(
  headlines: NewsHeadline[],
  customEvents: CustomEventInput[],
  nowMs = Date.now()
): ScoredHeadline[] {
  const customScored = customEvents.map((ev) =>
    scoreHeadline(
      {
        id: ev.id,
        title: ev.title,
        summary: "",
        source: "自定义情景",
        url: "",
        publishedAtMs: ev.createdAtMs,
        lang: "zh",
        feedType: ev.feedType,
      },
      nowMs,
      true
    )
  );

  const liveScored = headlines.map((h) => scoreHeadline(h, nowMs, false));
  return [...customScored, ...liveScored].sort((a, b) => {
    if (Boolean(a.isCustom) !== Boolean(b.isCustom)) {
      return a.isCustom ? -1 : 1;
    }
    return b.publishedAtMs - a.publishedAtMs;
  });
}

export const PRESET_SCENARIO_EVENTS: { label: string; title: string; feedType: "policy" | "news" }[] = [
  {
    label: "+超预期降息",
    title: "美联储意外宣布超预期降息50基点，释放鸽派宽松信号",
    feedType: "policy",
  },
  {
    label: "+地缘避险升级",
    title: "中东地缘冲突升级引发全球避险情绪飙升，资金涌入黄金",
    feedType: "news",
  },
  {
    label: "+央行增持黄金",
    title: "多国央行连续增持黄金储备，去美元化趋势强化金价中枢",
    feedType: "policy",
  },
  {
    label: "-鹰派推迟降息",
    title: "非农就业超预期强劲，美联储鹰派表态推迟降息，美元与美债收益率飙升",
    feedType: "policy",
  },
  {
    label: "-地缘停火缓和",
    title: "地缘局势大幅缓和并达成停火协议，黄金遭遇短线获利回吐",
    feedType: "news",
  },
];
