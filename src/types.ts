export type FeedSource = "sge_spot" | "binance" | "okx";
export type IntervalKey = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
export type ChartMode = "area" | "candle";
export type SubIndicatorMode = "volume" | "rsi" | "macd";
export type PriceUnit = "usd_oz" | "cny_g";
export type ThemeMode = "auto" | "dark" | "light";
export type ResolvedThemeMode = "dark" | "light";
export type PriceColorScheme = "intl" | "cn"; // intl: 绿涨红跌, cn: 红涨绿跌
export type UiDensity = "normal" | "compact" | "large";

export interface KlinePoint {
  time: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface TradeTick {
  source: string;
  symbol: string;
  price: number;
  qty: number;
  isSell: boolean;
  tradeTimeMs: number;
  recvTimeMs: number;
  latencyMs: number;
}

export interface BookQuote {
  source: string;
  bid: number;
  bidQty: number;
  ask: number;
  askQty: number;
  spread: number;
  recvTimeMs: number;
}

export interface Ticker24h {
  source: string;
  lastPrice: number;
  open24h: number;
  high24h: number;
  low24h: number;
  change24h: number;
  changePct24h: number;
  volume24h: number;
  recvTimeMs: number;
}

export interface StreamStatus {
  state: "connecting" | "connected" | "reconnecting" | "error";
  source: string;
  interval: string;
  endpoint: string;
  message: string;
}

export interface FxRateResponse {
  pair: string;
  rate: number;
  date: string;
  provider: string;
}

export interface DomesticGoldQuote {
  au9999Price: number;
  au9999Change: number;
  au9999ChangePct: number;
  au9999High: number;
  au9999Low: number;
  au9999Preclose: number;
  au9999Status: string;
  au9999UpdatedAtMs: number;
  autdPrice: number;
  autdChange: number;
  autdChangePct: number;
  autdStatus: string;
  autdUpdatedAtMs: number;
  xauSpotUsd: number;
  xauChange: number;
  xauChangePct: number;
  xauHigh: number;
  xauLow: number;
  xauOpen: number;
  xauPreclose: number;
  xauStatus: string;
  xauUpdatedAtMs: number;
  usdCnh: number;
  usdCnhChangePct: number;
  usdCny: number;
  etf518880Price: number;
  etf518880ChangePct: number;
  etf518880TurnoverCny: number;
  etf518880Status: string;
  etf518880UpdatedAtMs: number;
  cnEtfTotalAumYi: number | null;
  cnEtfTotalTonnes: number | null;
  cnEtfVolumeRatio: number | null;
  spdrGldTonnes: number | null;
  xauAtSgeClose: number | null;
  fetchedAtMs: number;
}

export interface LiveMacroCalendarItem {
  id: string;
  title: string;
  country: string;
  importance: number;
  scheduledAtMs: number;
  actual: string;
  forecast: string;
  previous: string;
  unit: string;
}

export interface DomesticBenchmarkMetrics {
  au9999Price: number;
  au9999ChangePct: number;
  autdPrice: number;
  autdChangePct: number;
  sgeActivePriceCnyG: number;
  sgeActiveLabel: string;
  sgeIsOpen: boolean;
  sgeSessionText: string;
  etf518880Price: number;
  etf518880ChangePct: number;
  etf518880TurnoverYi: number;
  etfIsOpen: boolean;
  etfSessionText: string;
  bankSessionText: string;
  xauSpotUsd: number;
  usdCnh: number;
  intlParityCnyG: number;
  sgePremiumCnyG: number;
  sgePremiumPct: number;
  premiumLabel: string;
  premiumTone: "bull" | "bear" | "neutral" | "gold";
  premiumAdvice: string;
  offHoursMovePct: number;
  offHoursDeltaCnyG: number;
  impliedOpenCnyG: number;
  etfImpliedOpenPct: number;
  cnEtfTotalAumYi: number | null;
  cnEtfTotalTonnes: number | null;
  cnEtfVolumeRatio: number | null;
  spdrGldTonnes: number | null;
}

export interface MarketCallbacks {
  onStatus: (status: StreamStatus) => void;
  onKline: (kline: KlinePoint) => void;
  onTrade: (trade: TradeTick) => void;
  onBook: (book: BookQuote) => void;
  onTicker: (ticker: Ticker24h) => void;
  onDomestic?: (quote: DomesticGoldQuote) => void;
}

export type AppView = "market" | "analysis" | "advisor" | "ai" | "settings";
export type SettingsSection = "appearance" | "preferences" | "ai" | "data";
export type DimensionKey = "fundamental" | "technical" | "capital" | "policy" | "news";
export type HorizonKey = "short" | "mediumLong" | "long";
export type StanceLevel = "strong_bull" | "bull" | "neutral" | "bear" | "strong_bear";

export interface RichKlinePoint extends KlinePoint {
  quoteVolume: number;
  takerBuyBase: number;
  takerBuyQuote: number;
}

export interface OrderBookSnapshot {
  source: string;
  bidNotional: number;
  askNotional: number;
  bidQtySum: number;
  askQtySum: number;
  imbalanceRatio: number;
  bestBid: number;
  bestAsk: number;
  levels: number;
}

export interface DerivativesSnapshot {
  instId: string;
  fundingRate: number;
  nextFundingRate: number | null;
  openInterestOz: number;
  openInterestUsd: number;
  fetchedAtMs: number;
}

export interface CrossMarketPrice {
  paxgPrice: number;
  paxgChangePct: number;
  paxgVolUsd: number;
  xautPrice: number;
  xautChangePct: number;
  xautVolUsd: number;
  spreadUsd: number;
  spreadPct: number;
}

export interface MacroMetricPoint {
  id: string;
  label: string;
  value: number;
  prevValue: number;
  change: number;
  changePct: number;
  unit: string;
  asOf: string;
  source: string;
}

export interface MacroSnapshot {
  us10yYield: MacroMetricPoint | null;
  us2yYield: MacroMetricPoint | null;
  us10yRealYield: MacroMetricPoint | null;
  us10yBreakeven: MacroMetricPoint | null;
  fedFundsRate: MacroMetricPoint | null;
  yieldSpread10y2y: MacroMetricPoint | null;
  fedBalanceSheet: MacroMetricPoint | null;
  dxyIndex: MacroMetricPoint | null;
  vixIndex: MacroMetricPoint | null;
  silverPrice: MacroMetricPoint | null;
  oilPrice: MacroMetricPoint | null;
  gldEtf: MacroMetricPoint | null;
  gldVolumeRatio: number | null;
  usdCny: MacroMetricPoint | null;
  usdFxBasket20dPct: number | null;
}

export interface NewsHeadline {
  id: string;
  title: string;
  summary: string;
  source: string;
  url: string;
  publishedAtMs: number;
  lang: string;
  feedType: "policy" | "news" | string;
}

export interface SourceHealth {
  name: string;
  ok: boolean;
  detail: string;
}

export interface AnalysisBundle {
  fetchedAtMs: number;
  source: string;
  klines15m: RichKlinePoint[];
  klines1h: RichKlinePoint[];
  klines4h: RichKlinePoint[];
  klines1d: RichKlinePoint[];
  takerFlow1h: RichKlinePoint[];
  takerFlow1d: RichKlinePoint[];
  orderbook: OrderBookSnapshot | null;
  crossMarket: CrossMarketPrice | null;
  derivatives: DerivativesSnapshot | null;
  macroData: MacroSnapshot;
  headlines: NewsHeadline[];
  sourceHealth: SourceHealth[];
  domesticMarket?: DomesticGoldQuote | null;
  calendarEvents?: LiveMacroCalendarItem[];
}

export interface TimeframeTechSnapshot {
  label: string;
  interval: "15m" | "1h" | "4h" | "1d";
  barsCount: number;
  lastClose: number;
  ma7: number | null;
  ma20: number | null;
  ma60: number | null;
  ma120: number | null;
  ma200: number | null;
  ema12: number | null;
  ema26: number | null;
  rsi14: number | null;
  macdDif: number | null;
  macdDea: number | null;
  macdHist: number | null;
  macdCross: "golden" | "death" | "bullish" | "bearish" | "none";
  bollUpper: number | null;
  bollMid: number | null;
  bollLower: number | null;
  bollPercentB: number | null;
  bollBandwidthPct: number | null;
  kdjK: number | null;
  kdjD: number | null;
  kdjJ: number | null;
  atr14: number | null;
  atrPct: number | null;
  volumeRatio: number | null;
  maAlignment: "bullish_stack" | "bearish_stack" | "mixed";
  trendLabel: string;
  score: number;
}

export interface KeyPriceLevels {
  pivot: number;
  r1: number;
  r2: number;
  s1: number;
  s2: number;
  high20d: number;
  low20d: number;
  high52w: number;
  low52w: number;
  percentile52w: number;
  biasMa20Pct: number | null;
  biasMa200Pct: number | null;
}

export interface ScoredHeadline extends NewsHeadline {
  category: string;
  sentimentScore: number; // -100 .. +100
  impact: "bullish" | "neutral" | "bearish";
  recencyWeight: number;
  matchedSignals: string[];
  isCustom?: boolean;
}

export interface CustomEventInput {
  id: string;
  title: string;
  feedType: "policy" | "news";
  createdAtMs: number;
}

export interface MetricTile {
  label: string;
  valueText: string;
  subText: string;
  tone: "bull" | "bear" | "neutral" | "gold";
  source?: string;
}

export interface FactorItem {
  name: string;
  value: string;
  impact: number;
  tone: "bull" | "bear" | "neutral";
  detail: string;
  source: string;
}

export interface DimensionAnalysis {
  key: DimensionKey;
  title: string;
  subtitle: string;
  score: number;
  stance: StanceLevel;
  stanceLabel: string;
  confidence: number;
  summary: string;
  metrics: MetricTile[];
  factors: FactorItem[];
  tags: string[];
}

export interface HorizonAdvice {
  key: HorizonKey;
  title: string;
  timeframe: string;
  score: number;
  stance: StanceLevel;
  stanceLabel: string;
  confidence: number;
  actionHeadline: string;
  strategySummary: string;
  positionRange: string;
  executionPace: string;
  vehicles: string;
  entryZoneUsd: [number, number] | null;
  targetZoneUsd: [number, number] | null;
  stopLossUsd: number | null;
  weights: Record<DimensionKey, number>;
  drivers: string[];
  risks: string[];
  invalidation: string;
}

export interface CapitalFlowSummary {
  buyRatio24h: number | null;
  netFlow24hUsd: number | null;
  netFlow24hOz: number | null;
  netFlow7dUsd: number | null;
  volumeRatio20d: number | null;
  bookImbalancePct: number | null;
  liveTapeBuyRatio: number | null;
  fundingRatePct: number | null;
  openInterestUsd: number | null;
  spreadUsd: number | null;
  sgePremiumCnyG: number | null;
  sgePremiumPct: number | null;
  cnEtfTotalAumYi: number | null;
  cnEtfTotalTonnes: number | null;
  cnEtfVolumeRatio: number | null;
  spdrGldTonnes: number | null;
}

export interface HistoricalBacktestSummary {
  sampleBars: number;
  currentRegimeLabel: string;
  matchedCount: number;
  fwd5dWinRatePct: number;
  fwd5dAvgPct: number;
  fwd20dWinRatePct: number;
  fwd20dAvgPct: number;
  maxDrawdown260dPct: number;
  realizedVolAnnualPct: number;
}

export interface FullAnalysisReport {
  generatedAtMs: number;
  source: FeedSource;
  currentPriceUsd: number;
  compositeScore: number;
  compositeStance: StanceLevel;
  compositeStanceLabel: string;
  marketRegime: string;
  executiveSummary: string;
  dimensions: Record<DimensionKey, DimensionAnalysis>;
  horizons: Record<HorizonKey, HorizonAdvice>;
  multiTimeframe: TimeframeTechSnapshot[];
  keyLevels: KeyPriceLevels | null;
  capitalFlow: CapitalFlowSummary;
  scoredHeadlines: ScoredHeadline[];
  sourceHealth: SourceHealth[];
  dataCoveragePct: number;
  backtest: HistoricalBacktestSummary | null;
  domesticMetrics?: DomesticBenchmarkMetrics | null;
  calendarEvents?: MacroCalendarEvent[];
}

export interface OverlayConfig {
  ma: boolean;
  boll: boolean;
  levels: boolean;
  strategy: boolean;
  lots: boolean;
}

export type AiProviderType = "openai_compat" | "gemini" | "anthropic";

export interface AiModelConfig {
  provider: AiProviderType;
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
}

export interface AiModelProfile extends AiModelConfig {
  id: string;
  name: string;
  presetId?: string;
  customInstruction: string;
}

export interface AiChatMessage {
  role: "user" | "assistant" | "system";
  content: string;
}

export interface AiConversationEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
  reasoning?: string;
  createdAtMs: number;
  modelLabel?: string;
  withContext?: boolean;
  streaming?: boolean;
  error?: string;
}

export interface AiChatRequest {
  requestId: string;
  config: AiModelConfig;
  systemPrompt: string;
  messages: AiChatMessage[];
}

export interface AiStreamEvent {
  requestId: string;
  delta: string;
  reasoningDelta: string;
  done: boolean;
  error: string | null;
}

export interface AiTestResult {
  ok: boolean;
  latencyMs: number;
  message: string;
  replyPreview: string;
}

export interface AiSessionRecord {
  id: string;
  title: string;
  preview: string;
  modelLabel: string;
  createdAtMs: number;
  updatedAtMs: number;
  messageCount: number;
}

export interface AiMessageRecord {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  content: string;
  reasoning: string;
  createdAtMs: number;
  modelLabel: string;
  withContext: boolean;
  error: string | null;
}

export interface AiPersistedState {
  dbPath: string;
  profiles: AiModelProfile[];
  activeProfileId: string;
  includeMarketContext: boolean;
  sessions: AiSessionRecord[];
}

export type GoldChannelType = "bank_acc" | "gold_etf" | "physical" | "spot";
export type HoldingHorizonType = "short" | "medium" | "long";
export type RiskTierKey = "conservative" | "balanced" | "aggressive";
export type TradeActionCode =
  | "buy_now"
  | "buy_dip"
  | "add_position"
  | "hold_watch"
  | "take_profit"
  | "trim_risk"
  | "wait_empty";

export interface PortfolioTradeLot {
  id: string;
  side: "buy" | "sell";
  grams: number;
  priceCnyG: number;
  note: string;
  createdAtMs: number;
}

export interface UserPortfolio {
  grams: number;
  avgCostCnyG: number;
  availableCashCny: number;
  channel: GoldChannelType;
  holdingHorizon: HoldingHorizonType;
  note: string;
  domesticPremiumCnyG: number;
  autoPremium?: boolean;
  customFeeCnyG?: number | null;
  lots: PortfolioTradeLot[];
  updatedAtMs: number;
}

export interface PositionDiagnosis {
  hasPosition: boolean;
  currentPriceUsd: number;
  currentPriceCnyG: number;
  fxRate: number;
  grams: number;
  avgCostCnyG: number;
  avgCostUsdOz: number;
  costTotalCny: number;
  marketValueCny: number;
  availableCashCny: number;
  totalCapitalCny: number;
  allocationPct: number;
  unrealizedPnlCny: number;
  unrealizedPnlPct: number;
  estimatedFeeRatePct: number;
  estimatedFeeCnyG?: number;
  netPnlAfterFeeCny: number;
  breakevenPriceCnyG: number;
  breakevenGapCnyG: number;
  breakevenNeededPct: number;
  stateCode: "empty" | "deep_profit" | "profit" | "breakeven" | "drawdown" | "trapped";
  stateLabel: string;
  stateSummary: string;
}

export interface StrategyScenarioForecast {
  label: string;
  targetPriceCnyG: number;
  targetPriceUsd: number;
  projectedPnlCny: number;
  projectedReturnPct: number;
  deltaFromNowCny: number;
}

export interface StrategyChartOverlaySpec {
  tier: RiskTierKey;
  tierLabel: string;
  costPriceUsd: number | null;
  buyPriceUsd: number | null;
  takeProfitUsd: number | null;
  stopLossUsd: number | null;
}

export interface RiskTierStrategy {
  tier: RiskTierKey;
  title: string;
  subtitle: string;
  riskTag: string;
  riskScore: number; // 1..10
  recommended: boolean;
  actionCode: TradeActionCode;
  actionLabel: string;
  actionVerb: "买入" | "加仓" | "观望" | "止盈" | "减仓";
  headline: string;
  whenToAct: string;
  suggestedGrams: number; // >0 means buy/add grams or sell/trim grams depending on actionVerb
  suggestedAmountCny: number;
  tranchesText: string;
  buyZoneUsd: [number, number] | null;
  buyZoneCnyG: [number, number] | null;
  sellTarget1Usd: number;
  sellTarget1CnyG: number;
  sellTarget2Usd: number;
  sellTarget2CnyG: number;
  stopLossUsd: number;
  stopLossCnyG: number;
  postActionGrams: number;
  postActionAvgCostCnyG: number;
  postActionSummary: string;
  expectedHorizon: string;
  riskRewardRatio: number;
  winBiasPct: number; // illustrative probability/bias 30..80 based on 5D score
  scenarios: {
    optimistic: StrategyScenarioForecast;
    base: StrategyScenarioForecast;
    pessimistic: StrategyScenarioForecast;
  };
  rationale: string[];
  riskWarning: string;
  overlaySpec: StrategyChartOverlaySpec;
}

export interface TradeAdvicePlan {
  generatedAtMs: number;
  source: FeedSource;
  marketScore: number;
  marketStanceLabel: string;
  marketRegime: string;
  diagnosis: PositionDiagnosis;
  primaryActionCode: TradeActionCode;
  primaryActionLabel: string;
  primaryHeadline: string;
  primaryTimingHint: string;
  confidence: number;
  keyReasons: string[];
  watchSignals: string[];
  strategies: Record<RiskTierKey, RiskTierStrategy>;
  atrCnyG: number;
  atrPct: number;
}

export interface PriceAlertRecord {
  id: string;
  kind: "price" | "pct_move";
  direction: "above" | "below" | "either";
  targetUsd: number;
  pctThreshold: number;
  windowMins: number;
  note: string;
  enabled: boolean;
  triggered: boolean;
  triggeredAtMs: number | null;
  createdAtMs: number;
}

export interface AdvisorReportRecord {
  id: string;
  modelLabel: string;
  priceCnyG: number;
  grams: number;
  avgCostCnyG: number;
  content: string;
  reasoning: string;
  createdAtMs: number;
}

export interface CachedAnalysisBundle {
  source: string;
  updatedAtMs: number;
  bundle: AnalysisBundle;
}

export interface AppBackupSnapshot {
  version: number;
  exportedAtMs: number;
  profiles: AiModelProfile[];
  activeProfileId: string;
  portfolio: UserPortfolio;
  alerts: PriceAlertRecord[];
  advisorReports: AdvisorReportRecord[];
}

export interface BackgroundAlertCheckResult {
  source: string;
  spotPriceUsd: number;
  checkedCount: number;
  triggeredIds: string[];
  checkedAtMs: number;
}

export interface MacroCalendarEvent {
  id: string;
  name: string;
  shortName: string;
  impact: "high" | "medium";
  scheduledAtMs: number;
  hoursUntil: number;
  countdownText: string;
  imminent: boolean;
  goldTip: string;
  country?: string;
  actual?: string;
  forecast?: string;
  previous?: string;
  unit?: string;
  released?: boolean;
  isOfficial?: boolean;
}

export interface AiExtractedAction {
  buyCnyG?: number;
  buyUsd?: number;
  takeProfitCnyG?: number;
  takeProfitUsd?: number;
  stopLossCnyG?: number;
  stopLossUsd?: number;
  label?: string;
}

export interface UserPreferences {
  theme: ThemeMode;
  colorScheme: PriceColorScheme;
  density: UiDensity;
  source: FeedSource;
  interval: IntervalKey;
  unit: PriceUnit;
  chartMode: ChartMode;
  subIndicator: SubIndicatorMode;
  view: AppView;
  overlays: OverlayConfig;
  closeToTray: boolean;
  domesticPremiumCnyG: number;
  autoPremium?: boolean;
}
