import "./styles.css";
import "./macos.css";
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  createSeriesMarkers,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts";
import { AiChatStudioView } from "./aiChatView";
import { QUICK_DECISION_PROMPTS } from "./aiContext";
import { buildFullAnalysisReport } from "./analysisEngine";
import { AnalysisDashboardView } from "./analysisView";
import {
  MarketStreamClient,
  checkAlertsOnce,
  dbDeleteAlert,
  dbExportBackup,
  dbGetAnalysisCache,
  dbGetPortfolio,
  dbImportBackup,
  dbListAlerts,
  dbSaveAnalysisCache,
  dbSavePortfolio,
  dbUpsertAlert,
  exportTextFile,
  fetchAnalysisBundle,
  fetchDomesticGoldQuote,
  fetchHistoryKlines,
  fetchUsdCnyRate,
  getRuntimePlatform,
  isTauriRuntime,
  openExternalUrl,
  sendDesktopNotification,
  setNativeCloseToTray,
  setNativeWindowTheme,
  updateTrayQuote,
} from "./bridge";
import { computeDomesticBenchmarkMetrics } from "./domesticGoldEngine";
import { computeChartOverlays, computeSubIndicators } from "./indicators";
import { buildTradeAdvicePlan, createDefaultPortfolio } from "./tradeAdvisorEngine";
import { TradeAdvisorView } from "./tradeAdvisorView";
import type {
  AnalysisBundle,
  AppBackupSnapshot,
  AppView,
  BookQuote,
  ChartMode,
  CustomEventInput,
  DomesticBenchmarkMetrics,
  DomesticGoldQuote,
  FeedSource,
  FullAnalysisReport,
  FxRateResponse,
  HorizonKey,
  IntervalKey,
  KlinePoint,
  OverlayConfig,
  PriceAlertRecord,
  PriceColorScheme,
  PriceUnit,
  ResolvedThemeMode,
  SettingsSection,
  StanceLevel,
  StrategyChartOverlaySpec,
  StreamStatus,
  SubIndicatorMode,
  ThemeMode,
  Ticker24h,
  TradeAdvicePlan,
  TradeTick,
  UiDensity,
  UserPortfolio,
  UserPreferences,
} from "./types";

const GRAMS_PER_TROY_OUNCE = 31.1034768;
const THEME_STORAGE_KEY = "gold_pulse_theme_v1";
const PREFS_STORAGE_KEY = "gold_pulse_prefs_v1";
const SIDEBAR_STORAGE_KEY = "gold_pulse_sidebar_collapsed_v1";
const SGE_MIGRATION_KEY = "gold_pulse_sge_migrated_v1";

function resolveThemeMode(mode: ThemeMode): ResolvedThemeMode {
  if (mode === "light" || mode === "dark") return mode;
  if (typeof window !== "undefined" && window.matchMedia) {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

interface ChartThemePalette {
  bg: string;
  text: string;
  grid: string;
  border: string;
  crosshair: string;
  crosshairLabelBg: string;
  areaLine: string;
  areaTop: string;
  areaBottom: string;
  priceLine: string;
  up: string;
  down: string;
  volUp: string;
  volDown: string;
  ma20: string;
  ma60: string;
  boll: string;
  r1: string;
  pivot: string;
  s1: string;
  stratCost: string;
  stratBuy: string;
  stratTp: string;
  stratSl: string;
  alertActive: string;
  alertHit: string;
}

const CHART_THEMES: Record<ResolvedThemeMode, ChartThemePalette> = {
  dark: {
    bg: "#212124",
    text: "#9a9aa2",
    grid: "rgba(235, 235, 245, 0.055)",
    border: "rgba(255, 255, 255, 0.095)",
    crosshair: "rgba(228, 169, 60, 0.48)",
    crosshairLabelBg: "#39393e",
    areaLine: "#e4a93c",
    areaTop: "rgba(228, 169, 60, 0.24)",
    areaBottom: "rgba(228, 169, 60, 0.01)",
    priceLine: "#f2c464",
    up: "#32d75b",
    down: "#ff6961",
    volUp: "rgba(50, 215, 91, 0.26)",
    volDown: "rgba(255, 105, 97, 0.26)",
    ma20: "#e4a93c",
    ma60: "#4da3ff",
    boll: "rgba(197, 138, 249, 0.65)",
    r1: "rgba(255, 105, 97, 0.72)",
    pivot: "rgba(228, 169, 60, 0.78)",
    s1: "rgba(50, 215, 91, 0.75)",
    stratCost: "#4da3ff",
    stratBuy: "#32d75b",
    stratTp: "#e4a93c",
    stratSl: "#ff6961",
    alertActive: "#e4a93c",
    alertHit: "#32d75b",
  },
  light: {
    bg: "#ffffff",
    text: "#626268",
    grid: "rgba(28, 28, 30, 0.055)",
    border: "rgba(28, 28, 30, 0.095)",
    crosshair: "rgba(138, 84, 0, 0.42)",
    crosshairLabelBg: "#1c1c1e",
    areaLine: "#8a5400",
    areaTop: "rgba(138, 84, 0, 0.18)",
    areaBottom: "rgba(138, 84, 0, 0.01)",
    priceLine: "#754500",
    up: "#147030",
    down: "#c21c1c",
    volUp: "rgba(20, 112, 48, 0.2)",
    volDown: "rgba(194, 28, 28, 0.2)",
    ma20: "#8a5400",
    ma60: "#0062c4",
    boll: "rgba(124, 58, 237, 0.56)",
    r1: "rgba(194, 28, 28, 0.72)",
    pivot: "rgba(138, 84, 0, 0.78)",
    s1: "rgba(20, 112, 48, 0.75)",
    stratCost: "#0062c4",
    stratBuy: "#147030",
    stratTp: "#8a5400",
    stratSl: "#c21c1c",
    alertActive: "#8a5400",
    alertHit: "#147030",
  },
};

function loadInitialPrefs(): UserPreferences {
  const prefAttr = document.documentElement.dataset.themePref;
  const defaults: UserPreferences = {
    theme: prefAttr === "light" || prefAttr === "dark" || prefAttr === "auto" ? prefAttr : "auto",
    colorScheme: document.documentElement.dataset.colorScheme === "intl" ? "intl" : "cn",
    density:
      document.documentElement.dataset.density === "compact" ||
      document.documentElement.dataset.density === "large"
        ? (document.documentElement.dataset.density as UiDensity)
        : "normal",
    source: isTauriRuntime() ? "sge_spot" : "binance",
    interval: "15m",
    unit: "cny_g",
    chartMode: "area",
    subIndicator: "volume",
    view: "market",
    overlays: { ma: false, boll: false, levels: false, strategy: false, lots: false },
    closeToTray: true,
    domesticPremiumCnyG: 0,
    autoPremium: true,
  };
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<UserPreferences>;
      const migrated = localStorage.getItem(SGE_MIGRATION_KEY) === "1";
      let resolvedSource: FeedSource =
        p.source === "sge_spot" || p.source === "okx" || p.source === "binance"
          ? p.source
          : defaults.source;
      let resolvedUnit: PriceUnit =
        p.unit === "cny_g" || p.unit === "usd_oz" ? p.unit : defaults.unit;
      if (!migrated && isTauriRuntime()) {
        resolvedSource = "sge_spot";
        resolvedUnit = "cny_g";
        localStorage.setItem(SGE_MIGRATION_KEY, "1");
      }
      return {
        theme:
          p.theme === "light" || p.theme === "dark" || p.theme === "auto"
            ? p.theme
            : defaults.theme,
        colorScheme: p.colorScheme === "cn" || p.colorScheme === "intl" ? p.colorScheme : defaults.colorScheme,
        density:
          p.density === "compact" || p.density === "large" || p.density === "normal"
            ? p.density
            : defaults.density,
        source: resolvedSource,
        interval:
          p.interval && ["1m", "5m", "15m", "1h", "4h", "1d"].includes(p.interval)
            ? p.interval
            : defaults.interval,
        unit: resolvedUnit,
        chartMode: p.chartMode === "candle" || p.chartMode === "area" ? p.chartMode : defaults.chartMode,
        subIndicator:
          p.subIndicator === "rsi" || p.subIndicator === "macd" || p.subIndicator === "volume"
            ? p.subIndicator
            : defaults.subIndicator,
        view:
          p.view && ["market", "analysis", "advisor", "ai"].includes(p.view)
            ? p.view
            : defaults.view,
        overlays: {
          ma: Boolean(p.overlays?.ma),
          boll: Boolean(p.overlays?.boll),
          levels: Boolean(p.overlays?.levels),
          strategy: Boolean(p.overlays?.strategy),
          lots: Boolean(p.overlays?.lots),
        },
        closeToTray: typeof p.closeToTray === "boolean" ? p.closeToTray : true,
        domesticPremiumCnyG: Number.isFinite(p.domesticPremiumCnyG)
          ? Number(p.domesticPremiumCnyG)
          : 0,
        autoPremium: typeof p.autoPremium === "boolean" ? p.autoPremium : true,
      };
    }
    if (isTauriRuntime()) {
      localStorage.setItem(SGE_MIGRATION_KEY, "1");
    }
    const legacyTheme = localStorage.getItem(THEME_STORAGE_KEY);
    if (legacyTheme === "light" || legacyTheme === "dark" || legacyTheme === "auto") {
      defaults.theme = legacyTheme;
    }
  } catch {
    // ignore storage access issues
  }
  return defaults;
}

const initialPrefs = loadInitialPrefs();

// App state (all raw market prices stored in USD/oz; converted on display/chart)
let activeTheme: ThemeMode = initialPrefs.theme;
let activeColorScheme: PriceColorScheme = initialPrefs.colorScheme;
let activeDensity: UiDensity = initialPrefs.density;
let activeView: AppView = initialPrefs.view;
let lastNonSettingsView: Exclude<AppView, "settings"> =
  activeView === "settings" ? "market" : activeView;
let activeSettingsSection: SettingsSection = "appearance";
let activeSource: FeedSource = initialPrefs.source;
let activeInterval: IntervalKey = initialPrefs.interval;
let activeChartMode: ChartMode = initialPrefs.chartMode;
let activeSubIndicator: SubIndicatorMode = initialPrefs.subIndicator;
let activeUnit: PriceUnit = initialPrefs.unit;
let closeToTrayEnabled = initialPrefs.closeToTray;
let domesticPremiumCnyG = initialPrefs.domesticPremiumCnyG;
let autoPremiumEnabled = initialPrefs.autoPremium !== false;

function saveUserPrefs(): void {
  const payload: UserPreferences = {
    theme: activeTheme,
    colorScheme: activeColorScheme,
    density: activeDensity,
    source: activeSource,
    interval: activeInterval,
    unit: activeUnit,
    chartMode: activeChartMode,
    subIndicator: activeSubIndicator,
    view: activeView === "settings" ? lastNonSettingsView : activeView,
    overlays: { ...overlayConfig },
    closeToTray: closeToTrayEnabled,
    domesticPremiumCnyG,
    autoPremium: autoPremiumEnabled,
  };
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(payload));
    localStorage.setItem(THEME_STORAGE_KEY, activeTheme);
  } catch {
    // ignore storage failure
  }
}

let fxInfo: FxRateResponse = {
  pair: "USD/CNH",
  rate: 7.15,
  date: "--",
  provider: "同步中",
};

let rawKlines: KlinePoint[] = [];
let feedRequestToken = 0;
let lastLoadedFeedSource: FeedSource | null = null;
let latestPriceUsd: number | null = null;
let latestTicker: Ticker24h | null = null;
let latestBook: BookQuote | null = null;
let latestDomesticQuote: DomesticGoldQuote | null = null;
let latestDomesticMetrics: DomesticBenchmarkMetrics | null = null;
let recentTrades: TradeTick[] = [];
let recentPriceWindow: { ts: number; priceUsd: number }[] = [];
let lastTrayUpdateMs = 0;

// Analysis & Overlay state
let analysisBundle: AnalysisBundle | null = null;
let analysisReport: FullAnalysisReport | null = null;
let customEvents: CustomEventInput[] = [];
let analysisRequestToken = 0;
let lastRecomputeAtMs = 0;
let lastViewAutoRenderAtMs = 0;
let recomputeTimer: number | null = null;

const overlayConfig: OverlayConfig = { ...initialPrefs.overlays };

// Portfolio & AI Trade Advisor state
let userPortfolio: UserPortfolio = {
  ...createDefaultPortfolio(),
  domesticPremiumCnyG,
};
let tradePlan: TradeAdvicePlan | null = null;
let activeStrategyOverlay: StrategyChartOverlaySpec | null = null;
let savePortfolioTimer: number | null = null;
let lastAdvisorAutoRenderAtMs = 0;

// Telemetry counters
let tickTimestamps: number[] = [];
let lastLatencyMs: number | null = null;

// Multi-Alert state (persisted in SQLite)
let priceAlerts: PriceAlertRecord[] = [];
let alertPriceLines: IPriceLine[] = [];

// Chart instances
let chart!: IChartApi;
let mainSeries: ISeriesApi<"Area"> | ISeriesApi<"Candlestick"> | null = null;
let seriesMarkersPlugin: ISeriesMarkersPluginApi<Time> | null = null;
let volumeSeries!: ISeriesApi<"Histogram">;
let rsiSeries: ISeriesApi<"Line"> | null = null;
let macdDifSeries: ISeriesApi<"Line"> | null = null;
let macdDeaSeries: ISeriesApi<"Line"> | null = null;
let macdHistSeries: ISeriesApi<"Histogram"> | null = null;
let ma20Series: ISeriesApi<"Line"> | null = null;
let ma60Series: ISeriesApi<"Line"> | null = null;
let bollUpperSeries: ISeriesApi<"Line"> | null = null;
let bollLowerSeries: ISeriesApi<"Line"> | null = null;
let levelPriceLines: IPriceLine[] = [];
let strategyPriceLines: IPriceLine[] = [];

// Analysis, Advisor & AI view instances
let analysisView!: AnalysisDashboardView;
let tradeAdvisorView!: TradeAdvisorView;
let aiChatView!: AiChatStudioView;

// DOM helpers
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const statusPill = $<HTMLDivElement>("status-pill");
const activityBrandBtn = $<HTMLButtonElement>("activity-brand-btn");
const sidebarToggleBtn = $<HTMLButtonElement>("btn-toggle-sidebar");
const chartHistoryNotice = $<HTMLDivElement>("chart-history-notice");
const chartHistoryNoticeText = $<HTMLSpanElement>("chart-history-notice-text");
const btnRetryHistory = $<HTMLButtonElement>("btn-retry-history");
const btnSwitchBinance = $<HTMLButtonElement>("btn-switch-binance");
const wbViewTitle = $<HTMLHeadingElement>("wb-view-title");
const wbViewSub = $<HTMLSpanElement>("wb-view-sub");
const hdrLiveTicker = $<HTMLButtonElement>("hdr-live-ticker");
const hdrLivePrice = $<HTMLElement>("hdr-live-price");
const hdrLiveUnit = $<HTMLSpanElement>("hdr-live-unit");
const hdrLiveChange = $<HTMLSpanElement>("hdr-live-change");
const settingsAutoPremiumInput = $<HTMLInputElement>("settings-auto-premium");
const settingsPremiumInput = $<HTMLInputElement>("settings-premium-input");
const premiumPreviewBadge = $<HTMLSpanElement>("premium-preview-badge");
const btnResetPremium = $<HTMLButtonElement>("btn-reset-premium");
const sessionStatusBadge = $<HTMLSpanElement>("session-status-badge");
const etfSessionBadge = $<HTMLSpanElement>("etf-session-badge");
const statVolLabel = $<HTMLSpanElement>("stat-vol-label");
const statBboLabel = $<HTMLSpanElement>("stat-bbo-label");
const bookPanelTitle = $<HTMLHeadingElement>("book-panel-title");
const domesticRadarBox = $<HTMLDivElement>("domestic-radar-box");
const cryptoBboBox = $<HTMLDivElement>("crypto-bbo-box");
const domAu9999Px = $<HTMLElement>("dom-au9999-px");
const domAu9999Sub = $<HTMLSpanElement>("dom-au9999-sub");
const domAutdPx = $<HTMLElement>("dom-autd-px");
const domAutdSub = $<HTMLSpanElement>("dom-autd-sub");
const domEtfPx = $<HTMLElement>("dom-etf-px");
const domEtfSub = $<HTMLSpanElement>("dom-etf-sub");
const domParityPx = $<HTMLElement>("dom-parity-px");
const domParitySub = $<HTMLSpanElement>("dom-parity-sub");
const domPremiumVal = $<HTMLSpanElement>("dom-premium-val");
const domImpliedVal = $<HTMLSpanElement>("dom-implied-val");
const tapeQtyColHead = $<HTMLSpanElement>("tape-qty-col-head");
const settingsCloseTrayInput = $<HTMLInputElement>("settings-close-tray");
const btnExportBackup = $<HTMLButtonElement>("btn-export-backup");
const btnImportBackup = $<HTMLButtonElement>("btn-import-backup");
const inputImportBackup = $<HTMLInputElement>("input-import-backup");
const settingsToast = $<HTMLDivElement>("settings-toast");
const btnSettingsBack = $<HTMLButtonElement>("btn-settings-back");
const settingsAiMount = $<HTMLDivElement>("settings-ai-mount");
const statusText = $<HTMLSpanElement>("status-text");
const latencyBadge = $<HTMLSpanElement>("latency-badge");
const rateBadge = $<HTMLSpanElement>("rate-badge");
const activePairLabel = $<HTMLSpanElement>("active-pair-label");
const runtimeBadge = $<HTMLSpanElement>("runtime-badge");

const navScoreBadge = $<HTMLSpanElement>("nav-score-badge");
const mobileScoreDot = $<HTMLElement>("mobile-score-dot");
const navAdvisorBadge = $<HTMLSpanElement>("nav-advisor-badge");
const marketSideColumn = $<HTMLElement>("market-side-column");
const marketView = $<HTMLDivElement>("market-view");
const analysisWorkspace = $<HTMLElement>("analysis-workspace");
const advisorWorkspace = $<HTMLElement>("advisor-workspace");
const aiWorkspace = $<HTMLElement>("ai-workspace");
const settingsWorkspace = $<HTMLElement>("settings-workspace");

const qaComposite = $<HTMLSpanElement>("qa-composite");
const qaRegime = $<HTMLSpanElement>("qa-regime");
const qaShortVal = $<HTMLElement>("qa-short-val");
const qaMidVal = $<HTMLElement>("qa-mid-val");
const qaLongVal = $<HTMLElement>("qa-long-val");
const qaAdvisorChip = $<HTMLButtonElement>("qa-advisor-chip");
const qaAdvisorVal = $<HTMLElement>("qa-advisor-val");
const qaOpenReportBtn = $<HTMLButtonElement>("qa-open-report");

const mainPriceEl = $<HTMLSpanElement>("main-price");
const mainUnitEl = $<HTMLSpanElement>("main-unit");
const changeBadgeEl = $<HTMLSpanElement>("change-badge");
const altPriceText = $<HTMLSpanElement>("alt-price-text");
const fxRateText = $<HTMLSpanElement>("fx-rate-text");
const heroRangeLowEl = $<HTMLSpanElement>("hero-range-low");
const heroRangeHighEl = $<HTMLSpanElement>("hero-range-high");
const heroRangeFillEl = $<HTMLDivElement>("hero-range-fill");
const heroRangePinEl = $<HTMLSpanElement>("hero-range-pin");
const heroRangePctEl = $<HTMLSpanElement>("hero-range-pct");

const statHighEl = $<HTMLElement>("stat-high");
const statLowEl = $<HTMLElement>("stat-low");
const statVolEl = $<HTMLElement>("stat-vol");
const statBboEl = $<HTMLElement>("stat-bbo");

const ohlcO = $<HTMLElement>("ohlc-o");
const ohlcH = $<HTMLElement>("ohlc-h");
const ohlcL = $<HTMLElement>("ohlc-l");
const ohlcC = $<HTMLElement>("ohlc-c");

const chartContainer = $<HTMLDivElement>("chart-container");
const chartLoading = $<HTMLDivElement>("chart-loading");

const spreadText = $<HTMLSpanElement>("spread-text");
const bidPriceEl = $<HTMLElement>("bid-price");
const bidQtyEl = $<HTMLSpanElement>("bid-qty");
const askPriceEl = $<HTMLElement>("ask-price");
const askQtyEl = $<HTMLSpanElement>("ask-qty");
const depthBidFill = $<HTMLDivElement>("depth-bid-fill");
const depthAskFill = $<HTMLDivElement>("depth-ask-fill");

const alertPanel = $<HTMLElement>("alert-panel");
const alertStatus = $<HTMLSpanElement>("alert-status");
const alertDirSelect = $<HTMLSelectElement>("alert-dir");
const alertInput = $<HTMLInputElement>("alert-input");
const alertToggleBtn = $<HTMLButtonElement>("alert-toggle");
const alertHint = $<HTMLParagraphElement>("alert-hint");
const alertListEl = $<HTMLUListElement>("alert-list");

const tradeTapeEl = $<HTMLUListElement>("trade-tape");
const endpointInfo = $<HTMLSpanElement>("endpoint-info");

function toDisplayPrice(usdPerOz: number): number {
  if (activeUnit === "cny_g") {
    return (usdPerOz * fxInfo.rate) / GRAMS_PER_TROY_OUNCE + domesticPremiumCnyG;
  }
  return usdPerOz;
}

function toDisplayDelta(usdDelta: number): number {
  if (activeUnit === "cny_g") {
    return (usdDelta * fxInfo.rate) / GRAMS_PER_TROY_OUNCE;
  }
  return usdDelta;
}

function fromDisplayPriceToUsd(displayVal: number): number {
  if (activeUnit === "cny_g") {
    return Math.max(0, (displayVal - domesticPremiumCnyG) * GRAMS_PER_TROY_OUNCE) / fxInfo.rate;
  }
  return displayVal;
}

function renderFxRateLine(): void {
  const modeNote = autoPremiumEnabled && latestDomesticMetrics ? "沪伦溢价" : "自定义溢价";
  const premTag =
    Math.abs(domesticPremiumCnyG) >= 0.01
      ? ` · ${modeNote} ${domesticPremiumCnyG > 0 ? "+" : ""}${domesticPremiumCnyG.toFixed(2)} ¥/g`
      : autoPremiumEnabled && latestDomesticMetrics
      ? " · 沪伦平价"
      : "";
  fxRateText.textContent = `${fxInfo.pair}: ${fxInfo.rate.toFixed(4)} (${fxInfo.provider})${premTag}`;
}

function syncPremiumSettingsControls(): void {
  if (settingsAutoPremiumInput) {
    settingsAutoPremiumInput.checked = autoPremiumEnabled;
  }
  if (settingsPremiumInput) {
    settingsPremiumInput.disabled = autoPremiumEnabled;
    settingsPremiumInput.value = domesticPremiumCnyG.toFixed(2);
  }
  if (premiumPreviewBadge) {
    const sign = domesticPremiumCnyG > 0 ? "+" : "";
    premiumPreviewBadge.textContent = autoPremiumEnabled
      ? `自动 ${sign}${domesticPremiumCnyG.toFixed(2)} ¥/g`
      : `手动 ${sign}${domesticPremiumCnyG.toFixed(2)} ¥/g`;
  }
}

function renderDomesticBenchmarkUi(): void {
  const isSgeMode = activeSource === "sge_spot";
  const dm = latestDomesticMetrics;

  domesticRadarBox?.classList.toggle("view-hidden", !isSgeMode);
  cryptoBboBox?.classList.toggle("view-hidden", isSgeMode);
  if (bookPanelTitle) {
    bookPanelTitle.textContent = isSgeMode ? "国内金价与溢价雷达" : "24H 连续盘口深度";
  }
  if (tapeQtyColHead) {
    tapeQtyColHead.textContent = isSgeMode ? "折算参考" : "数量(oz)";
  }

  if (!dm) {
    if (sessionStatusBadge) {
      sessionStatusBadge.textContent = isSgeMode ? "直连同步中" : "24H 连续行情";
      sessionStatusBadge.classList.toggle("is-live", !isSgeMode);
    }
    return;
  }

  if (sessionStatusBadge) {
    sessionStatusBadge.textContent = dm.sgeSessionText;
    sessionStatusBadge.classList.toggle("is-live", dm.sgeIsOpen);
  }
  if (etfSessionBadge) {
    if (dm.etf518880Price > 0) {
      etfSessionBadge.classList.remove("view-hidden");
      const etfSign = dm.etf518880ChangePct >= 0 ? "+" : "";
      etfSessionBadge.textContent = dm.etfIsOpen
        ? `518880 ¥${dm.etf518880Price.toFixed(3)} (${etfSign}${dm.etf518880ChangePct.toFixed(2)}%)`
        : Math.abs(dm.etfImpliedOpenPct) >= 0.05
        ? `518880 预估开盘 ${dm.etfImpliedOpenPct >= 0 ? "+" : ""}${dm.etfImpliedOpenPct.toFixed(2)}%`
        : `518880 收 ¥${dm.etf518880Price.toFixed(3)}`;
    } else {
      etfSessionBadge.classList.add("view-hidden");
    }
  }

  // Hero stat cards 3 & 4 show Shanghai Gold Au99.99 and Domestic Premium / Implied Open
  if (statVolLabel && statVolEl) {
    statVolLabel.textContent = dm.sgeIsOpen ? "上海金 Au99.99" : "上海金 / 预估开盘";
    statVolEl.textContent = dm.sgeIsOpen
      ? `¥${dm.au9999Price.toFixed(2)}`
      : `¥${dm.au9999Price.toFixed(2)} → ¥${dm.impliedOpenCnyG.toFixed(2)}`;
  }
  if (statBboLabel && statBboEl && (isSgeMode || !latestBook)) {
    statBboLabel.textContent = "沪伦金实时溢价";
    const pSign = dm.sgePremiumCnyG >= 0 ? "+" : "";
    statBboEl.textContent = `${pSign}¥${dm.sgePremiumCnyG.toFixed(2)}/g (${dm.premiumLabel})`;
  }

  if (isSgeMode && spreadText) {
    spreadText.textContent = dm.sgeIsOpen ? "上金所实时" : "休市推演";
  }

  if (domAu9999Px) {
    domAu9999Px.textContent = `¥${dm.au9999Price.toFixed(2)}/g`;
  }
  if (domAu9999Sub) {
    const s = dm.au9999ChangePct >= 0 ? "+" : "";
    domAu9999Sub.textContent = `${s}${dm.au9999ChangePct.toFixed(2)}% · ${
      dm.sgeIsOpen ? "实时交易" : "最近收盘"
    }`;
  }
  if (domAutdPx) {
    domAutdPx.textContent = `¥${dm.autdPrice.toFixed(2)}/g`;
  }
  if (domAutdSub) {
    const s = dm.autdChangePct >= 0 ? "+" : "";
    domAutdSub.textContent = `${s}${dm.autdChangePct.toFixed(2)}% · 20:00夜盘连续`;
  }
  if (domEtfPx) {
    domEtfPx.textContent = dm.etf518880Price > 0 ? `¥${dm.etf518880Price.toFixed(3)}` : "--";
  }
  if (domEtfSub) {
    const s = dm.etf518880ChangePct >= 0 ? "+" : "";
    domEtfSub.textContent =
      dm.etf518880Price > 0
        ? dm.etfIsOpen
          ? `${s}${dm.etf518880ChangePct.toFixed(2)}% · 成交${dm.etf518880TurnoverYi.toFixed(1)}亿`
          : `收 ${s}${dm.etf518880ChangePct.toFixed(2)}% · 预估 ${
              dm.etfImpliedOpenPct >= 0 ? "+" : ""
            }${dm.etfImpliedOpenPct.toFixed(2)}%`
        : "华安黄金ETF";
  }
  if (domParityPx) {
    domParityPx.textContent = `¥${dm.intlParityCnyG.toFixed(2)}/g`;
  }
  if (domParitySub) {
    domParitySub.textContent = `$${dm.xauSpotUsd.toFixed(1)} · CNH ${dm.usdCnh.toFixed(4)}`;
  }
  if (domPremiumVal) {
    const pSign = dm.sgePremiumCnyG >= 0 ? "+" : "";
    domPremiumVal.textContent = `沪伦溢价 ${pSign}¥${dm.sgePremiumCnyG.toFixed(2)}/g (${dm.premiumLabel})`;
  }
  if (domImpliedVal) {
    domImpliedVal.textContent = dm.sgeIsOpen
      ? dm.bankSessionText
      : `预估开盘 ≈ ¥${dm.impliedOpenCnyG.toFixed(2)}/g`;
  }
}

function ingestDomesticQuote(quote: DomesticGoldQuote | null | undefined): void {
  if (!quote) return;
  latestDomesticQuote = quote;
  const prevFx = fxInfo.rate;
  if (quote.usdCnh > 4.0) {
    fxInfo = {
      pair: "USD/CNH",
      rate: quote.usdCnh,
      date: "实时",
      provider: "实时离岸汇率",
    };
  }
  latestDomesticMetrics = computeDomesticBenchmarkMetrics(
    quote,
    latestPriceUsd,
    fxInfo.rate
  );

  let needsUnitRefresh = Math.abs(fxInfo.rate - prevFx) >= 0.0015;
  if (autoPremiumEnabled && latestDomesticMetrics) {
    const nextPrem = Math.round(latestDomesticMetrics.sgePremiumCnyG * 100) / 100;
    if (Math.abs(nextPrem - domesticPremiumCnyG) >= 0.03) {
      domesticPremiumCnyG = nextPrem;
      userPortfolio = {
        ...userPortfolio,
        domesticPremiumCnyG: nextPrem,
        autoPremium: true,
      };
      needsUnitRefresh = true;
    }
  }

  syncPremiumSettingsControls();
  renderFxRateLine();
  renderDomesticBenchmarkUi();

  if (needsUnitRefresh && latestPriceUsd !== null) {
    rerenderAllForUnit();
  }
}

function formatPrice(usdPerOz: number): string {
  const v = toDisplayPrice(usdPerOz);
  return v.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function getUnitLabel(): string {
  return activeUnit === "usd_oz" ? "USD/oz" : "CNY/g";
}

function formatTimeHMS(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function formatLocalChartTime(unixSec: number): string {
  const d = new Date(unixSec * 1000);
  const mo = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return activeInterval === "1d" ? `${mo}-${da}` : `${mo}-${da} ${hh}:${mm}`;
}

function playAlertChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [880, 1174.66].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.14);
      gain.gain.setValueAtTime(0.001, now + idx * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + idx * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.14 + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.14);
      osc.stop(now + idx * 0.14 + 0.28);
    });
  } catch {
    // ignore audio block
  }
}

function getChartTheme(): ChartThemePalette {
  const base = CHART_THEMES[resolveThemeMode(activeTheme)];
  if (activeColorScheme !== "cn") return base;
  // 红涨绿跌 (CN domestic convention): swap up/down semantics cleanly
  return {
    ...base,
    up: base.down,
    down: base.up,
    volUp: base.volDown,
    volDown: base.volUp,
    r1: base.s1,
    s1: base.r1,
    stratBuy: base.stratSl,
    stratSl: base.stratBuy,
  };
}

function applyThemeToChart(): void {
  if (!chart) return;
  const ct = getChartTheme();
  chart.applyOptions({
    layout: {
      background: { type: ColorType.Solid, color: ct.bg },
      textColor: ct.text,
    },
    grid: {
      vertLines: { color: ct.grid },
      horzLines: { color: ct.grid },
    },
    crosshair: {
      vertLine: {
        color: ct.crosshair,
        labelBackgroundColor: ct.crosshairLabelBg,
      },
      horzLine: {
        color: ct.crosshair,
        labelBackgroundColor: ct.crosshairLabelBg,
      },
    },
    rightPriceScale: {
      borderColor: ct.border,
    },
    timeScale: {
      borderColor: ct.border,
    },
  });

  ma20Series?.applyOptions({ color: ct.ma20 });
  ma60Series?.applyOptions({ color: ct.ma60 });
  bollUpperSeries?.applyOptions({ color: ct.boll });
  bollLowerSeries?.applyOptions({ color: ct.boll });
  rsiSeries?.applyOptions({ color: ct.ma60 });
  macdDifSeries?.applyOptions({ color: ct.ma20 });
  macdDeaSeries?.applyOptions({ color: ct.ma60 });

  if (mainSeries) {
    if (activeChartMode === "area") {
      (mainSeries as ISeriesApi<"Area">).applyOptions({
        lineColor: ct.areaLine,
        topColor: ct.areaTop,
        bottomColor: ct.areaBottom,
        priceLineColor: ct.priceLine,
      });
    } else {
      (mainSeries as ISeriesApi<"Candlestick">).applyOptions({
        upColor: ct.up,
        downColor: ct.down,
        borderUpColor: ct.up,
        borderDownColor: ct.down,
        wickUpColor: ct.up,
        wickDownColor: ct.down,
      });
    }
  }

  syncSubIndicatorSeries();
  syncChartOverlays();
  syncAlertLines();
}

function applyTheme(next: ThemeMode, persist = true): void {
  activeTheme = next;
  const resolved = resolveThemeMode(next);
  document.documentElement.dataset.themePref = next;
  document.documentElement.dataset.theme = resolved;
  document
    .querySelectorAll<HTMLButtonElement>("#theme-card-switch .theme-choice-card")
    .forEach((card) => {
      const isActive = card.dataset.themeChoice === next;
      card.classList.toggle("active", isActive);
      card.setAttribute("aria-pressed", String(isActive));
    });

  void setNativeWindowTheme(next);
  if (persist) {
    saveUserPrefs();
  }
  applyThemeToChart();
}

function setSidebarCollapsed(collapsed: boolean, persist = true): void {
  if (collapsed) {
    document.documentElement.dataset.sidebar = "collapsed";
  } else {
    delete document.documentElement.dataset.sidebar;
  }
  sidebarToggleBtn?.setAttribute("aria-expanded", String(!collapsed));
  if (persist) {
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      // ignore storage failure
    }
  }
  window.setTimeout(() => {
    if (chart && activeView === "market") {
      const rect = chartContainer.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        chart.applyOptions({ width: rect.width, height: rect.height });
      }
    }
  }, 240);
}

function applyColorScheme(next: PriceColorScheme, persist = true): void {
  activeColorScheme = next;
  document.documentElement.dataset.colorScheme = next;
  document.querySelectorAll<HTMLButtonElement>("#color-scheme-switch .seg-btn").forEach((b) => {
    const isActive = b.dataset.scheme === next;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", String(isActive));
  });
  if (persist) saveUserPrefs();
  applyThemeToChart();
}

function applyDensity(next: UiDensity, persist = true): void {
  activeDensity = next;
  document.documentElement.dataset.density = next;
  document.querySelectorAll<HTMLButtonElement>("#density-switch .seg-btn").forEach((b) => {
    const isActive = b.dataset.density === next;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", String(isActive));
  });
  if (persist) saveUserPrefs();
}

function applyDomesticPremium(val: number, persist = true, isManualOverride = false): void {
  if (isManualOverride) {
    autoPremiumEnabled = false;
  }
  const clean = Number.isFinite(val) ? Math.max(-50, Math.min(150, Math.round(val * 100) / 100)) : 0;
  domesticPremiumCnyG = clean;
  userPortfolio = {
    ...userPortfolio,
    domesticPremiumCnyG: clean,
    autoPremium: autoPremiumEnabled,
  };
  syncPremiumSettingsControls();
  renderFxRateLine();
  if (persist) {
    saveUserPrefs();
    scheduleSavePortfolio();
  }
  if (latestPriceUsd !== null) {
    rerenderAllForUnit();
  } else {
    recomputeTradeAdvice(true, false);
  }
}

function setAutoPremiumMode(enabled: boolean, persist = true): void {
  autoPremiumEnabled = enabled;
  if (enabled && latestDomesticMetrics) {
    domesticPremiumCnyG = Math.round(latestDomesticMetrics.sgePremiumCnyG * 100) / 100;
  }
  userPortfolio = {
    ...userPortfolio,
    domesticPremiumCnyG,
    autoPremium: enabled,
  };
  syncPremiumSettingsControls();
  renderFxRateLine();
  if (persist) {
    saveUserPrefs();
    scheduleSavePortfolio();
  }
  if (latestPriceUsd !== null) {
    rerenderAllForUnit();
  } else {
    recomputeTradeAdvice(true, false);
  }
}

function showSettingsToast(msg: string, isErr = false): void {
  settingsToast.textContent = msg;
  settingsToast.classList.remove("view-hidden", "is-err");
  if (isErr) settingsToast.classList.add("is-err");
  window.setTimeout(() => {
    settingsToast.classList.add("view-hidden");
  }, 3000);
}

function initChart(): void {
  const ct = getChartTheme();
  chart = createChart(chartContainer, {
    layout: {
      background: { type: ColorType.Solid, color: ct.bg },
      textColor: ct.text,
      fontFamily: '"SF Mono", ui-monospace, Menlo, Monaco, "JetBrains Mono", monospace',
      fontSize: 11,
    },
    grid: {
      vertLines: { color: ct.grid },
      horzLines: { color: ct.grid },
    },
    crosshair: {
      mode: CrosshairMode.Normal,
      vertLine: {
        color: ct.crosshair,
        labelBackgroundColor: ct.crosshairLabelBg,
      },
      horzLine: {
        color: ct.crosshair,
        labelBackgroundColor: ct.crosshairLabelBg,
      },
    },
    rightPriceScale: {
      borderColor: ct.border,
      scaleMargins: { top: 0.08, bottom: 0.25 },
    },
    timeScale: {
      borderColor: ct.border,
      timeVisible: true,
      secondsVisible: false,
      rightOffset: 6,
      tickMarkFormatter: (time: UTCTimestamp) => formatLocalChartTime(Number(time)),
    },
    localization: {
      timeFormatter: (time: UTCTimestamp) => formatLocalChartTime(Number(time)),
      priceFormatter: (price: number) =>
        price.toLocaleString("en-US", {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        }),
    },
  });

  volumeSeries = chart.addSeries(HistogramSeries, {
    priceFormat: { type: "volume" },
    priceScaleId: "sub_vol",
    priceLineVisible: false,
    lastValueVisible: false,
    visible: activeSubIndicator === "volume",
  });
  volumeSeries.priceScale().applyOptions({
    scaleMargins: { top: 0.8, bottom: 0 },
  });

  rsiSeries = chart.addSeries(LineSeries, {
    color: ct.ma60,
    lineWidth: 1,
    priceScaleId: "sub_rsi",
    priceLineVisible: false,
    lastValueVisible: true,
    visible: activeSubIndicator === "rsi",
  });
  rsiSeries.priceScale().applyOptions({
    scaleMargins: { top: 0.78, bottom: 0.02 },
  });

  macdHistSeries = chart.addSeries(HistogramSeries, {
    priceScaleId: "sub_macd",
    priceLineVisible: false,
    lastValueVisible: false,
    visible: activeSubIndicator === "macd",
  });
  macdDifSeries = chart.addSeries(LineSeries, {
    color: ct.ma20,
    lineWidth: 1,
    priceScaleId: "sub_macd",
    priceLineVisible: false,
    lastValueVisible: false,
    visible: activeSubIndicator === "macd",
  });
  macdDeaSeries = chart.addSeries(LineSeries, {
    color: ct.ma60,
    lineWidth: 1,
    priceScaleId: "sub_macd",
    priceLineVisible: false,
    lastValueVisible: false,
    visible: activeSubIndicator === "macd",
  });
  macdHistSeries.priceScale().applyOptions({
    scaleMargins: { top: 0.78, bottom: 0.02 },
  });

  ma20Series = chart.addSeries(LineSeries, {
    color: ct.ma20,
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    visible: false,
  });
  ma60Series = chart.addSeries(LineSeries, {
    color: ct.ma60,
    lineWidth: 1,
    priceLineVisible: false,
    lastValueVisible: false,
    visible: false,
  });
  bollUpperSeries = chart.addSeries(LineSeries, {
    color: ct.boll,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    visible: false,
  });
  bollLowerSeries = chart.addSeries(LineSeries, {
    color: ct.boll,
    lineWidth: 1,
    lineStyle: LineStyle.Dashed,
    priceLineVisible: false,
    lastValueVisible: false,
    visible: false,
  });

  rebuildMainSeries();

  chart.subscribeCrosshairMove((param) => {
    if (!param.time) {
      renderOhlcBar(rawKlines[rawKlines.length - 1] ?? null);
      return;
    }
    const targetSec = Number(param.time);
    const bar = rawKlines.find((k) => k.time === targetSec) ?? null;
    renderOhlcBar(bar);
  });

  const ro = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) {
        chart.applyOptions({ width, height });
      }
    }
  });
  ro.observe(chartContainer);
}

function clearLevelPriceLines(): void {
  if (!mainSeries) {
    levelPriceLines = [];
    strategyPriceLines = [];
    return;
  }
  for (const line of levelPriceLines) {
    try {
      mainSeries.removePriceLine(line);
    } catch {
      // ignore if already removed
    }
  }
  levelPriceLines = [];
  for (const line of strategyPriceLines) {
    try {
      mainSeries.removePriceLine(line);
    } catch {
      // ignore if already removed
    }
  }
  strategyPriceLines = [];
}

function syncChartOverlays(): void {
  const overlays = computeChartOverlays(rawKlines);

  ma20Series?.applyOptions({ visible: overlayConfig.ma });
  ma60Series?.applyOptions({ visible: overlayConfig.ma });
  bollUpperSeries?.applyOptions({ visible: overlayConfig.boll });
  bollLowerSeries?.applyOptions({ visible: overlayConfig.boll });

  if (overlayConfig.ma) {
    ma20Series?.setData(
      overlays.ma20.map((p) => ({
        time: p.time as UTCTimestamp,
        value: toDisplayPrice(p.value),
      }))
    );
    ma60Series?.setData(
      overlays.ma60.map((p) => ({
        time: p.time as UTCTimestamp,
        value: toDisplayPrice(p.value),
      }))
    );
  }
  if (overlayConfig.boll) {
    bollUpperSeries?.setData(
      overlays.bollUpper.map((p) => ({
        time: p.time as UTCTimestamp,
        value: toDisplayPrice(p.value),
      }))
    );
    bollLowerSeries?.setData(
      overlays.bollLower.map((p) => ({
        time: p.time as UTCTimestamp,
        value: toDisplayPrice(p.value),
      }))
    );
  }

  clearLevelPriceLines();
  const ct = getChartTheme();
  const kl = analysisReport?.keyLevels;
  if (overlayConfig.levels && mainSeries && kl) {
    const defs = [
      { price: kl.r1, color: ct.r1, title: "R1 阻力" },
      { price: kl.pivot, color: ct.pivot, title: "Pivot 中枢" },
      { price: kl.s1, color: ct.s1, title: "S1 支撑" },
    ];
    for (const d of defs) {
      levelPriceLines.push(
        mainSeries.createPriceLine({
          price: toDisplayPrice(d.price),
          color: d.color,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          title: d.title,
        })
      );
    }
  }

  const stratSpec =
    activeStrategyOverlay ??
    (tradePlan
      ? (Object.values(tradePlan.strategies).find((s) => s.recommended) ??
          tradePlan.strategies.balanced).overlaySpec
      : null);

  if (overlayConfig.strategy && mainSeries && stratSpec) {
    const stratDefs: { price: number; color: string; title: string; style: LineStyle }[] = [];
    if (stratSpec.costPriceUsd !== null && stratSpec.costPriceUsd > 0) {
      stratDefs.push({
        price: stratSpec.costPriceUsd,
        color: ct.stratCost,
        title: "持仓均价",
        style: LineStyle.Solid,
      });
    }
    if (stratSpec.buyPriceUsd !== null && stratSpec.buyPriceUsd > 0) {
      stratDefs.push({
        price: stratSpec.buyPriceUsd,
        color: ct.stratBuy,
        title: `${stratSpec.tierLabel}·买点`,
        style: LineStyle.Dashed,
      });
    }
    if (stratSpec.takeProfitUsd !== null && stratSpec.takeProfitUsd > 0) {
      stratDefs.push({
        price: stratSpec.takeProfitUsd,
        color: ct.stratTp,
        title: `${stratSpec.tierLabel}·止盈`,
        style: LineStyle.Dashed,
      });
    }
    if (stratSpec.stopLossUsd !== null && stratSpec.stopLossUsd > 0) {
      stratDefs.push({
        price: stratSpec.stopLossUsd,
        color: ct.stratSl,
        title: `${stratSpec.tierLabel}·止损`,
        style: LineStyle.Dashed,
      });
    }
    for (const d of stratDefs) {
      strategyPriceLines.push(
        mainSeries.createPriceLine({
          price: toDisplayPrice(d.price),
          color: d.color,
          lineWidth: 1,
          lineStyle: d.style,
          axisLabelVisible: true,
          title: d.title,
        })
      );
    }
  }

  syncLotMarkers();

  document.querySelectorAll<HTMLButtonElement>("#overlay-switch .overlay-btn").forEach((btn) => {
    const k = btn.dataset.overlay as keyof OverlayConfig;
    if (k in overlayConfig) {
      btn.classList.toggle("active", overlayConfig[k]);
      btn.setAttribute("aria-pressed", String(overlayConfig[k]));
    }
  });
}

function syncLotMarkers(): void {
  if (!seriesMarkersPlugin) return;
  if (!overlayConfig.lots || rawKlines.length === 0 || userPortfolio.lots.length === 0) {
    seriesMarkersPlugin.setMarkers([]);
    return;
  }
  const ct = getChartTheme();
  const minT = rawKlines[0].time;
  const maxT = rawKlines[rawKlines.length - 1].time;
  const markers: SeriesMarker<Time>[] = [];

  for (const lot of userPortfolio.lots) {
    const lotSec = Math.floor(lot.createdAtMs / 1000);
    if (lotSec < minT - 86400 * 3 || lotSec > maxT + 86400) continue;
    // Find nearest candle timestamp
    let bestTime = rawKlines[0].time;
    let bestDist = Math.abs(bestTime - lotSec);
    for (const k of rawKlines) {
      const dist = Math.abs(k.time - lotSec);
      if (dist < bestDist) {
        bestDist = dist;
        bestTime = k.time;
      }
    }
    const isBuy = lot.side === "buy";
    markers.push({
      time: bestTime as UTCTimestamp,
      position: isBuy ? "belowBar" : "aboveBar",
      color: isBuy ? ct.up : ct.down,
      shape: isBuy ? "arrowUp" : "arrowDown",
      text: `${isBuy ? "买" : "卖"} ${lot.grams.toFixed(1)}g`,
    });
  }
  markers.sort((a, b) => Number(a.time) - Number(b.time));
  seriesMarkersPlugin.setMarkers(markers);
}

function syncSubIndicatorSeries(): void {
  if (!chart) return;
  const ct = getChartTheme();
  volumeSeries.applyOptions({ visible: activeSubIndicator === "volume" });
  rsiSeries?.applyOptions({ visible: activeSubIndicator === "rsi" });
  macdHistSeries?.applyOptions({ visible: activeSubIndicator === "macd" });
  macdDifSeries?.applyOptions({ visible: activeSubIndicator === "macd" });
  macdDeaSeries?.applyOptions({ visible: activeSubIndicator === "macd" });

  document.querySelectorAll<HTMLButtonElement>("#sub-ind-switch .overlay-btn").forEach((btn) => {
    const isActive = btn.dataset.sub === activeSubIndicator;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  });

  if (rawKlines.length === 0) return;

  if (activeSubIndicator === "volume") {
    volumeSeries.setData(
      rawKlines.map((k) => ({
        time: k.time as UTCTimestamp,
        value: k.volume,
        color: k.close >= k.open ? ct.volUp : ct.volDown,
      }))
    );
  } else {
    const sub = computeSubIndicators(rawKlines);
    if (activeSubIndicator === "rsi") {
      rsiSeries?.setData(
        sub.rsi14.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
      );
    } else if (activeSubIndicator === "macd") {
      macdDifSeries?.setData(
        sub.macdDif.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
      );
      macdDeaSeries?.setData(
        sub.macdDea.map((p) => ({ time: p.time as UTCTimestamp, value: p.value }))
      );
      macdHistSeries?.setData(
        sub.macdHist.map((p) => ({
          time: p.time as UTCTimestamp,
          value: p.value,
          color: p.value >= 0 ? ct.volUp : ct.volDown,
        }))
      );
    }
  }
}

function rebuildMainSeries(): void {
  if (mainSeries) {
    clearLevelPriceLines();
    clearAlertPriceLines();
    if (seriesMarkersPlugin) {
      seriesMarkersPlugin.setMarkers([]);
      seriesMarkersPlugin = null;
    }
    chart.removeSeries(mainSeries);
    mainSeries = null;
  }

  const ct = getChartTheme();
  if (activeChartMode === "area") {
    mainSeries = chart.addSeries(AreaSeries, {
      lineColor: ct.areaLine,
      topColor: ct.areaTop,
      bottomColor: ct.areaBottom,
      lineWidth: 2,
      priceLineColor: ct.priceLine,
      lastValueVisible: true,
      crosshairMarkerRadius: 4,
    });
  } else {
    mainSeries = chart.addSeries(CandlestickSeries, {
      upColor: ct.up,
      downColor: ct.down,
      borderUpColor: ct.up,
      borderDownColor: ct.down,
      wickUpColor: ct.up,
      wickDownColor: ct.down,
    });
  }

  seriesMarkersPlugin = createSeriesMarkers(mainSeries, []);
  syncChartData(true);
  syncAlertLines();
}

function syncChartData(fitContent: boolean): void {
  if (!mainSeries) return;

  if (activeChartMode === "area") {
    const areaSeries = mainSeries as ISeriesApi<"Area">;
    areaSeries.setData(
      rawKlines.map((k) => ({
        time: k.time as UTCTimestamp,
        value: toDisplayPrice(k.close),
      }))
    );
  } else {
    const candleSeries = mainSeries as ISeriesApi<"Candlestick">;
    candleSeries.setData(
      rawKlines.map((k) => ({
        time: k.time as UTCTimestamp,
        open: toDisplayPrice(k.open),
        high: toDisplayPrice(k.high),
        low: toDisplayPrice(k.low),
        close: toDisplayPrice(k.close),
      }))
    );
  }

  syncSubIndicatorSeries();
  syncChartOverlays();
  renderOhlcBar(rawKlines[rawKlines.length - 1] ?? null);
  if (fitContent) {
    chart.timeScale().fitContent();
  }
}

function pushSingleCandleToChart(bar: KlinePoint): void {
  if (!mainSeries) return;
  const ct = getChartTheme();
  if (activeChartMode === "area") {
    (mainSeries as ISeriesApi<"Area">).update({
      time: bar.time as UTCTimestamp,
      value: toDisplayPrice(bar.close),
    });
  } else {
    (mainSeries as ISeriesApi<"Candlestick">).update({
      time: bar.time as UTCTimestamp,
      open: toDisplayPrice(bar.open),
      high: toDisplayPrice(bar.high),
      low: toDisplayPrice(bar.low),
      close: toDisplayPrice(bar.close),
    });
  }
  if (activeSubIndicator === "volume") {
    volumeSeries.update({
      time: bar.time as UTCTimestamp,
      value: bar.volume,
      color: bar.close >= bar.open ? ct.volUp : ct.volDown,
    });
  } else {
    syncSubIndicatorSeries();
  }
  if (overlayConfig.ma || overlayConfig.boll) {
    syncChartOverlays();
  }
}

function renderOhlcBar(bar: KlinePoint | null): void {
  if (!bar) {
    ohlcO.textContent = "--";
    ohlcH.textContent = "--";
    ohlcL.textContent = "--";
    ohlcC.textContent = "--";
    return;
  }
  ohlcO.textContent = formatPrice(bar.open);
  ohlcH.textContent = formatPrice(bar.high);
  ohlcL.textContent = formatPrice(bar.low);
  ohlcC.textContent = formatPrice(bar.close);
}

function renderHeroRangeGauge(): void {
  if (!heroRangeLowEl || !heroRangeHighEl || !heroRangeFillEl || !heroRangePinEl || !heroRangePctEl) {
    return;
  }
  if (!latestTicker || latestTicker.high24h <= latestTicker.low24h) {
    heroRangeLowEl.textContent = "--";
    heroRangeHighEl.textContent = "--";
    heroRangePctEl.textContent = "--";
    return;
  }
  const low = latestTicker.low24h;
  const high = latestTicker.high24h;
  const spot = latestPriceUsd ?? latestTicker.lastPrice;
  const pct = Math.max(0, Math.min(100, ((spot - low) / (high - low)) * 100));
  heroRangeLowEl.textContent = formatPrice(low);
  heroRangeHighEl.textContent = formatPrice(high);
  heroRangeFillEl.style.width = `${pct.toFixed(1)}%`;
  heroRangePinEl.style.left = `${pct.toFixed(1)}%`;
  heroRangePctEl.textContent = `${Math.round(pct)}%`;
}

function updateChartAriaLabel(): void {
  const pair =
    activeSource === "sge_spot"
      ? "上海金 Au99.99 / 伦敦金 XAU"
      : activeSource === "binance"
      ? "24H PAXG"
      : "24H XAUT";
  const modeLabel = activeChartMode === "candle" ? "K 线图" : "分时趋势图";
  const pxLabel = latestPriceUsd !== null ? `${formatPrice(latestPriceUsd)} ${getUnitLabel()}` : "加载中";
  chartContainer.setAttribute(
    "aria-label",
    `${pair} ${activeInterval} ${modeLabel}，当前黄金报价 ${pxLabel}`
  );
}

let flashTimer: number | null = null;
function updateMainPrice(newUsd: number): void {
  const prevUsd = latestPriceUsd;
  latestPriceUsd = newUsd;

  const formatted = formatPrice(newUsd);
  const unitLbl = getUnitLabel();
  mainPriceEl.textContent = formatted;
  mainUnitEl.textContent = unitLbl;
  hdrLivePrice.textContent = formatted;
  hdrLiveUnit.textContent = unitLbl;

  const reduceMotion =
    typeof window !== "undefined" &&
    window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduceMotion && prevUsd !== null && newUsd !== prevUsd) {
    mainPriceEl.classList.remove("flash-up", "flash-down");
    mainPriceEl.classList.add(newUsd > prevUsd ? "flash-up" : "flash-down");
    if (flashTimer !== null) window.clearTimeout(flashTimer);
    flashTimer = window.setTimeout(() => {
      mainPriceEl.classList.remove("flash-up", "flash-down");
    }, 240);
  }

  const cnyPerGram = (newUsd * fxInfo.rate) / GRAMS_PER_TROY_OUNCE + domesticPremiumCnyG;
  if (latestDomesticQuote) {
    latestDomesticMetrics = computeDomesticBenchmarkMetrics(
      latestDomesticQuote,
      newUsd,
      fxInfo.rate
    );
    renderDomesticBenchmarkUi();
  }
  if (activeUnit === "usd_oz") {
    const premNote =
      autoPremiumEnabled && latestDomesticMetrics
        ? " (对齐上海金基准)"
        : Math.abs(domesticPremiumCnyG) >= 0.01
        ? " (含溢价)"
        : "";
    altPriceText.textContent = `国内参考克价: ¥${cnyPerGram.toFixed(2)} / 克${premNote}`;
  } else {
    altPriceText.textContent = `伦敦现货基准: $${newUsd.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} / 盎司`;
  }

  renderHeroRangeGauge();
  updateChartAriaLabel();
  if (alertDirSelect.value !== "pct" && document.activeElement !== alertInput) {
    alertInput.placeholder = `现价约 ${toDisplayPrice(newUsd).toFixed(2)}`;
  }

  // Rolling 15-minute window for rapid volatility alerts
  const now = Date.now();
  recentPriceWindow.push({ ts: now, priceUsd: newUsd });
  const cutoff = now - 16 * 60_000;
  if (recentPriceWindow.length > 600 || (recentPriceWindow.length > 2 && recentPriceWindow[0].ts < cutoff)) {
    recentPriceWindow = recentPriceWindow.filter((p) => p.ts >= cutoff);
  }

  // Update System Tray tooltip throttled every ~2.5s
  if (now - lastTrayUpdateMs >= 2500) {
    lastTrayUpdateMs = now;
    void updateTrayQuote(
      `Gold Pulse · ¥${cnyPerGram.toFixed(2)}/g ($${newUsd.toFixed(1)}/oz)`
    );
  }

  checkAlertTriggers(newUsd);
  scheduleAnalysisRecompute();
  recomputeTradeAdvice(false, true);
}

function renderTickerStats(): void {
  if (!latestTicker) return;
  const t = latestTicker;
  const isUp = t.change24h >= 0;
  const sign = isUp ? "+" : "";
  const arrow = isUp ? "▲" : "▼";
  const dispChange = toDisplayDelta(Math.abs(t.change24h)) * (isUp ? 1 : -1);
  changeBadgeEl.textContent = `${arrow} ${sign}${dispChange.toFixed(2)} (${sign}${t.changePct24h.toFixed(2)}%)`;
  changeBadgeEl.classList.toggle("up", isUp);
  changeBadgeEl.classList.toggle("down", !isUp);
  hdrLiveChange.textContent = `${arrow} ${sign}${t.changePct24h.toFixed(2)}%`;
  hdrLiveChange.classList.toggle("up", isUp);
  hdrLiveChange.classList.toggle("down", !isUp);

  statHighEl.textContent = formatPrice(t.high24h);
  statLowEl.textContent = formatPrice(t.low24h);
  if (!latestDomesticMetrics) {
    if (statVolLabel) statVolLabel.textContent = "24H 成交量 (oz)";
    statVolEl.textContent = t.volume24h.toLocaleString("en-US", { maximumFractionDigits: 1 });
  } else {
    renderDomesticBenchmarkUi();
  }
  renderHeroRangeGauge();
}

function renderBook(): void {
  if (!latestBook) return;
  if (activeSource === "sge_spot") {
    renderDomesticBenchmarkUi();
    return;
  }
  const b = latestBook;
  bidPriceEl.textContent = formatPrice(b.bid);
  askPriceEl.textContent = formatPrice(b.ask);
  bidQtyEl.textContent = `${b.bidQty.toFixed(3)} oz`;
  askQtyEl.textContent = `${b.askQty.toFixed(3)} oz`;

  const dispSpread = toDisplayDelta(b.spread);
  spreadText.textContent = `点差 ${dispSpread.toFixed(2)}`;
  if (!latestDomesticMetrics) {
    if (statBboLabel) statBboLabel.textContent = "最新买一 / 卖一";
    statBboEl.textContent = `${formatPrice(b.bid)} / ${formatPrice(b.ask)}`;
  }

  const total = b.bidQty + b.askQty;
  const bidPct = total > 0 ? Math.max(8, Math.min(92, (b.bidQty / total) * 100)) : 50;
  depthBidFill.style.width = `${bidPct.toFixed(1)}%`;
  depthAskFill.style.width = `${(100 - bidPct).toFixed(1)}%`;
}

function renderTradeTape(): void {
  const frag = document.createDocumentFragment();
  if (recentTrades.length === 0) {
    const empty = document.createElement("li");
    empty.className = "trade-empty";
    empty.textContent = "等待实时报价流水推送...";
    frag.appendChild(empty);
    tradeTapeEl.replaceChildren(frag);
    return;
  }
  const isSge = activeSource === "sge_spot";
  for (const t of recentTrades) {
    const li = document.createElement("li");
    li.className = "trade-row";
    const altCol = isSge
      ? activeUnit === "cny_g"
        ? `$${t.price.toFixed(1)}`
        : `¥${((t.price * fxInfo.rate) / GRAMS_PER_TROY_OUNCE + domesticPremiumCnyG).toFixed(2)}`
      : t.qty.toFixed(4);
    li.innerHTML = `
      <span class="trade-time">${formatTimeHMS(t.tradeTimeMs)}</span>
      <span class="${t.isSell ? "trade-sell" : "trade-buy"}" aria-label="${t.isSell ? "回落" : "上行"} ${formatPrice(t.price)}">${t.isSell ? "▼" : "▲"} ${formatPrice(t.price)}</span>
      <span class="trade-qty">${altCol}</span>
      <span class="trade-lat">${t.latencyMs}ms</span>
    `;
    frag.appendChild(li);
  }
  tradeTapeEl.replaceChildren(frag);
}

function clearAlertPriceLines(): void {
  if (!mainSeries) {
    alertPriceLines = [];
    return;
  }
  for (const line of alertPriceLines) {
    try {
      mainSeries.removePriceLine(line);
    } catch {
      // ignore already removed
    }
  }
  alertPriceLines = [];
}

function syncAlertLines(): void {
  clearAlertPriceLines();
  if (!mainSeries) return;
  const ct = getChartTheme();
  for (const rule of priceAlerts) {
    if (!rule.enabled || rule.kind !== "price" || rule.targetUsd <= 0) continue;
    const prefix = rule.note ? `${rule.note}·` : "";
    alertPriceLines.push(
      mainSeries.createPriceLine({
        price: toDisplayPrice(rule.targetUsd),
        color: rule.triggered ? ct.alertHit : ct.alertActive,
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: `${prefix}${rule.direction === "above" ? "突破" : "跌破"}`,
      })
    );
  }
}

function escapeAlertHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderAlertList(): void {
  const activeCnt = priceAlerts.filter((a) => a.enabled && !a.triggered).length;
  const hitCnt = priceAlerts.filter((a) => a.triggered).length;
  alertStatus.textContent = hitCnt > 0 ? `${activeCnt}监控 · ${hitCnt}已触发` : `${activeCnt} 条监控`;
  alertPanel.classList.toggle("triggered", hitCnt > 0);

  if (priceAlerts.length === 0) {
    alertListEl.innerHTML = `<li class="alert-empty">暂无预警，可添加价格线或 15 分钟异动提醒。</li>`;
    return;
  }

  alertListEl.innerHTML = priceAlerts
    .map((a) => {
      const desc =
        a.kind === "pct_move"
          ? `${a.windowMins}分涨跌 ≥ ${a.pctThreshold.toFixed(1)}%`
          : `${a.direction === "above" ? "突破 ≥" : "跌破 ≤"} ${formatPrice(a.targetUsd)} ${getUnitLabel()}`;
      const statusCls = a.triggered ? "is-hit" : a.enabled ? "is-on" : "is-off";
      const statusBadge = a.triggered ? "已触发" : a.enabled ? "监控中" : "已暂停";
      return `
        <li class="alert-item ${statusCls}" data-alert-id="${escapeAlertHtml(a.id)}">
          <div class="alert-item-main">
            <span class="alert-item-cond mono">${escapeAlertHtml(desc)}</span>
            <span class="alert-item-meta">
              <span class="alert-item-badge">${statusBadge}</span>
              ${a.note ? `<span class="alert-item-note">${escapeAlertHtml(a.note)}</span>` : ""}
            </span>
          </div>
          <div class="alert-item-ops">
            ${
              a.triggered
                ? `<button type="button" class="alert-op-btn" data-alert-reset="${escapeAlertHtml(a.id)}" title="重新激活预警">↻</button>`
                : `<button type="button" class="alert-op-btn" data-alert-toggle="${escapeAlertHtml(a.id)}" title="${a.enabled ? "暂停" : "启用"}">${a.enabled ? "⏸" : "▶"}</button>`
            }
            <button type="button" class="alert-op-btn danger" data-alert-del="${escapeAlertHtml(a.id)}" title="删除预警">×</button>
          </div>
        </li>
      `;
    })
    .join("");
}

function addPriceAlert(priceUsd: number, dir: "above" | "below", note = ""): void {
  const rule: PriceAlertRecord = {
    id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "price",
    direction: dir,
    targetUsd: priceUsd,
    pctThreshold: 0,
    windowMins: 15,
    note: note.trim().slice(0, 18),
    enabled: true,
    triggered: false,
    triggeredAtMs: null,
    createdAtMs: Date.now(),
  };
  priceAlerts.unshift(rule);
  void dbUpsertAlert(rule);
  renderAlertList();
  syncAlertLines();
  alertHint.textContent = `已添加：${dir === "above" ? "突破 ≥" : "跌破 ≤"} ${formatPrice(priceUsd)} ${getUnitLabel()}`;
}

function addPctMoveAlert(pctThreshold: number): void {
  const rule: PriceAlertRecord = {
    id: `al_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: "pct_move",
    direction: "either",
    targetUsd: 0,
    pctThreshold: Math.max(0.2, Math.min(15, pctThreshold)),
    windowMins: 15,
    note: "短线急涨急跌",
    enabled: true,
    triggered: false,
    triggeredAtMs: null,
    createdAtMs: Date.now(),
  };
  priceAlerts.unshift(rule);
  void dbUpsertAlert(rule);
  renderAlertList();
  alertHint.textContent = `已添加 15 分钟涨跌 ≥ ${rule.pctThreshold.toFixed(1)}% 异动预警。`;
}

function checkAlertTriggers(priceUsd: number): void {
  if (priceAlerts.length === 0) return;
  let changed = false;
  const now = Date.now();

  for (const rule of priceAlerts) {
    if (!rule.enabled || rule.triggered) continue;
    let hit = false;
    let toastBody = "";

    if (rule.kind === "price" && rule.targetUsd > 0) {
      hit =
        (rule.direction === "above" && priceUsd >= rule.targetUsd) ||
        (rule.direction === "below" && priceUsd <= rule.targetUsd);
      if (hit) {
        toastBody = `金价已于 ${formatTimeHMS(now)} ${
          rule.direction === "above" ? "突破" : "跌破"
        } ${formatPrice(rule.targetUsd)} ${getUnitLabel()}（现价 ${formatPrice(priceUsd)}）${
          rule.note ? ` · ${rule.note}` : ""
        }`;
      }
    } else if (rule.kind === "pct_move" && rule.pctThreshold > 0 && recentPriceWindow.length >= 2) {
      const winCutoff = now - rule.windowMins * 60_000;
      const basePt = recentPriceWindow.find((p) => p.ts >= winCutoff) ?? recentPriceWindow[0];
      if (basePt && basePt.priceUsd > 0) {
        const pct = ((priceUsd - basePt.priceUsd) / basePt.priceUsd) * 100;
        if (Math.abs(pct) >= rule.pctThreshold) {
          hit = true;
          toastBody = `黄金 ${rule.windowMins} 分钟内${pct >= 0 ? "急涨" : "急跌"} ${
            pct >= 0 ? "+" : ""
          }${pct.toFixed(2)}%，现价 ${formatPrice(priceUsd)} ${getUnitLabel()}！`;
        }
      }
    }

    if (hit) {
      rule.triggered = true;
      rule.triggeredAtMs = now;
      changed = true;
      void dbUpsertAlert(rule);
      alertHint.textContent = toastBody;
      playAlertChime();
      void sendDesktopNotification("Gold Pulse 黄金预警触发", toastBody);
    }
  }

  if (changed) {
    renderAlertList();
    syncAlertLines();
  }
}

function recordTick(latencyMs?: number): void {
  const now = Date.now();
  tickTimestamps.push(now);
  if (typeof latencyMs === "number") {
    lastLatencyMs = latencyMs;
  }
}

function handleIncomingKline(incoming: KlinePoint): void {
  recordTick();
  const last = rawKlines[rawKlines.length - 1];
  if (!last) {
    rawKlines.push(incoming);
    syncChartData(true);
    return;
  }

  if (incoming.time < last.time) {
    return;
  }

  if (incoming.time === last.time) {
    if (activeSource !== "binance") {
      last.high = Math.max(last.high, incoming.high);
      last.low = Math.min(last.low, incoming.low);
      last.close = incoming.close;
      last.volume += incoming.volume;
    } else {
      rawKlines[rawKlines.length - 1] = incoming;
    }
    pushSingleCandleToChart(rawKlines[rawKlines.length - 1]);
  } else {
    rawKlines.push(incoming);
    if (rawKlines.length > 500) rawKlines.shift();
    pushSingleCandleToChart(incoming);
  }

  renderOhlcBar(rawKlines[rawKlines.length - 1]);
  updateMainPrice(rawKlines[rawKlines.length - 1].close);
}

function handleIncomingTrade(trade: TradeTick): void {
  recordTick(trade.latencyMs);
  recentTrades.unshift(trade);
  if (recentTrades.length > 40) recentTrades.pop();
  renderTradeTape();
  updateMainPrice(trade.price);
}

function handleIncomingBook(book: BookQuote): void {
  recordTick();
  latestBook = book;
  renderBook();
  if (latestPriceUsd === null) {
    updateMainPrice((book.bid + book.ask) / 2);
  }
}

function handleIncomingTicker(ticker: Ticker24h): void {
  recordTick();
  latestTicker = ticker;
  renderTickerStats();
  if (latestPriceUsd === null) {
    updateMainPrice(ticker.lastPrice);
  }
}

function handleStreamStatus(status: StreamStatus): void {
  statusPill.dataset.state = status.state;
  const labelMap: Record<StreamStatus["state"], string> = {
    connecting: "连接中...",
    connected: "实时推送中",
    reconnecting: "重连中...",
    error: "连接异常",
  };
  statusText.textContent = labelMap[status.state] ?? status.state;
  if (status.endpoint) {
    endpointInfo.textContent = `数据源: ${status.endpoint} (${status.source.toUpperCase()} · ${status.interval})`;
  } else {
    endpointInfo.textContent = status.message;
  }
}

// ---------------------------------------------------------------------------
// 5-Dimension Analysis Orchestration
// ---------------------------------------------------------------------------
function stanceToneClass(stance: StanceLevel): string {
  if (stance === "strong_bull" || stance === "bull") return "qa-bull";
  if (stance === "strong_bear" || stance === "bear") return "qa-bear";
  return "qa-neutral";
}

function renderQuickAdviceStrip(report: FullAnalysisReport): void {
  navScoreBadge.textContent = String(report.compositeScore);
  navScoreBadge.className = `activity-badge nav-score-badge mono ${stanceToneClass(report.compositeStance)}`;
  if (mobileScoreDot) {
    mobileScoreDot.textContent = String(report.compositeScore);
    mobileScoreDot.className = `mobile-tab-badge mono ${stanceToneClass(report.compositeStance)}`;
  }

  qaComposite.textContent = `${report.compositeScore}/100 · ${report.compositeStanceLabel}`;
  qaComposite.className = `qa-composite mono ${stanceToneClass(report.compositeStance)}`;
  qaRegime.textContent = report.marketRegime;

  const setChip = (el: HTMLElement, stance: StanceLevel, label: string, score: number) => {
    el.textContent = `${label} ${score}`;
    el.className = `mono ${stanceToneClass(stance)}`;
  };
  setChip(
    qaShortVal,
    report.horizons.short.stance,
    report.horizons.short.stanceLabel,
    report.horizons.short.score
  );
  setChip(
    qaMidVal,
    report.horizons.mediumLong.stance,
    report.horizons.mediumLong.stanceLabel,
    report.horizons.mediumLong.score
  );
  setChip(
    qaLongVal,
    report.horizons.long.stance,
    report.horizons.long.stanceLabel,
    report.horizons.long.score
  );
}

function recomputeAnalysis(forceRender = false, isBackgroundTick = false): void {
  if (!analysisBundle) return;
  const now = Date.now();
  lastRecomputeAtMs = now;
  const prevScore = analysisReport?.compositeScore ?? null;
  analysisReport = buildFullAnalysisReport({
    bundle: analysisBundle,
    source: activeSource,
    livePriceUsd: latestPriceUsd,
    liveBook: latestBook,
    recentTrades,
    fallbackKlines: rawKlines,
    fxRate: fxInfo.rate,
    customEvents,
    liveDomesticQuote: latestDomesticQuote,
  });

  renderQuickAdviceStrip(analysisReport);
  recomputeTradeAdvice(forceRender, isBackgroundTick);
  aiChatView?.syncLiveMarketMeta();
  if (overlayConfig.levels || overlayConfig.strategy) {
    syncChartOverlays();
  }
  if (forceRender) {
    lastViewAutoRenderAtMs = now;
    analysisView.render(analysisReport, customEvents, { isBackgroundTick: false });
  } else if (activeView === "analysis") {
    const scoreChanged = prevScore !== analysisReport.compositeScore;
    if (!isBackgroundTick || scoreChanged || now - lastViewAutoRenderAtMs >= 10_000) {
      lastViewAutoRenderAtMs = now;
      analysisView.render(analysisReport, customEvents, { isBackgroundTick });
    }
  }
}

function scheduleAnalysisRecompute(): void {
  if (!analysisBundle) return;
  const elapsed = Date.now() - lastRecomputeAtMs;
  if (elapsed >= 3500) {
    recomputeAnalysis(false, true);
    return;
  }
  if (recomputeTimer === null) {
    recomputeTimer = window.setTimeout(() => {
      recomputeTimer = null;
      recomputeAnalysis(false, true);
    }, 3500 - elapsed);
  }
}

async function loadCachedAnalysisFirst(source: FeedSource): Promise<void> {
  const cached = await dbGetAnalysisCache(source);
  if (!cached || analysisBundle?.source === source) return;
  analysisBundle = cached.bundle;
  if (cached.bundle.domesticMarket) {
    ingestDomesticQuote(cached.bundle.domesticMarket);
  } else if (cached.bundle.macroData.usdCny && cached.bundle.macroData.usdCny.value > 0) {
    fxInfo = {
      pair: "USD/CNH",
      rate: cached.bundle.macroData.usdCny.value,
      date: cached.bundle.macroData.usdCny.asOf,
      provider: cached.bundle.macroData.usdCny.source,
    };
    renderFxRateLine();
  }
  analysisView.setCacheTimestamp(cached.updatedAtMs);
  recomputeAnalysis(true);
}

async function refreshAnalysisBundle(): Promise<void> {
  const token = ++analysisRequestToken;
  const reqSource = activeSource;
  if (!analysisBundle) {
    analysisView.setLoading(true);
  }
  try {
    const bundle = await fetchAnalysisBundle(reqSource);
    if (token !== analysisRequestToken) return;
    analysisBundle = bundle;
    if (bundle.domesticMarket) {
      ingestDomesticQuote(bundle.domesticMarket);
    } else if (bundle.macroData.usdCny && bundle.macroData.usdCny.value > 0) {
      fxInfo = {
        pair: "USD/CNH",
        rate: bundle.macroData.usdCny.value,
        date: bundle.macroData.usdCny.asOf,
        provider: bundle.macroData.usdCny.source,
      };
      renderFxRateLine();
    }
    analysisView.setCacheTimestamp(null);
    analysisView.setLoading(false);
    void dbSaveAnalysisCache(reqSource, bundle);
    recomputeAnalysis(true);
  } catch (err) {
    if (token !== analysisRequestToken) return;
    analysisView.setLoading(false);
    if (!analysisBundle) {
      qaRegime.textContent = `五维数据拉取异常: ${String(err)}`;
    }
  }
}

function scheduleSavePortfolio(): void {
  if (savePortfolioTimer !== null) {
    window.clearTimeout(savePortfolioTimer);
  }
  savePortfolioTimer = window.setTimeout(() => {
    savePortfolioTimer = null;
    void dbSavePortfolio(userPortfolio);
  }, 260);
}

function renderAdvisorBadges(plan: TradeAdvicePlan | null): void {
  if (!plan) {
    navAdvisorBadge.textContent = "--";
    navAdvisorBadge.className = "activity-badge nav-advisor-badge mono";
    qaAdvisorVal.textContent = "配置持仓";
    qaAdvisorVal.className = "mono";
    return;
  }

  const shortTagMap: Record<TradeAdvicePlan["primaryActionCode"], string> = {
    buy_now: "买入",
    buy_dip: "低吸",
    add_position: "加仓",
    hold_watch: "观望",
    take_profit: "止盈",
    trim_risk: "控险",
    wait_empty: "观望",
  };
  const toneCls =
    plan.primaryActionCode === "buy_now" ||
    plan.primaryActionCode === "buy_dip" ||
    plan.primaryActionCode === "add_position"
      ? "qa-bull"
      : plan.primaryActionCode === "trim_risk"
      ? "qa-bear"
      : "qa-neutral";

  navAdvisorBadge.textContent = shortTagMap[plan.primaryActionCode];
  navAdvisorBadge.className = `activity-badge nav-advisor-badge mono ${toneCls}`;

  const d = plan.diagnosis;
  if (d.hasPosition) {
    const sign = d.unrealizedPnlPct >= 0 ? "+" : "";
    qaAdvisorVal.textContent = `${d.grams.toFixed(1)}g (${sign}${d.unrealizedPnlPct.toFixed(1)}%) · ${
      shortTagMap[plan.primaryActionCode]
    }`;
    qaAdvisorVal.className = `mono ${d.unrealizedPnlCny >= 0 ? "qa-bull" : "qa-bear"}`;
  } else {
    qaAdvisorVal.textContent = `空仓 · ${shortTagMap[plan.primaryActionCode]}`;
    qaAdvisorVal.className = `mono ${toneCls}`;
  }
}

function recomputeTradeAdvice(forceRender = false, isBackgroundTick = false): void {
  const now = Date.now();
  const nextPlan = buildTradeAdvicePlan({
    portfolio: userPortfolio,
    source: activeSource,
    livePriceUsd: latestPriceUsd,
    fxRate: fxInfo.rate,
    report: analysisReport,
    fallbackKlines: rawKlines,
  });
  tradePlan = nextPlan;
  if (nextPlan && activeStrategyOverlay) {
    activeStrategyOverlay = nextPlan.strategies[activeStrategyOverlay.tier].overlaySpec;
  }
  renderAdvisorBadges(nextPlan);

  if (forceRender) {
    lastAdvisorAutoRenderAtMs = now;
    tradeAdvisorView?.render(nextPlan, { isBackgroundTick: false });
    if (overlayConfig.strategy) {
      syncChartOverlays();
    }
  } else if (activeView === "advisor") {
    if (!isBackgroundTick || now - lastAdvisorAutoRenderAtMs >= 1500) {
      lastAdvisorAutoRenderAtMs = now;
      tradeAdvisorView?.render(nextPlan, { isBackgroundTick: true });
    }
  }
}

function updateWorkbenchHeaderTitle(view: AppView): void {
  const metaMap: Record<AppView, [string, string]> = {
    market: ["实时行情", "上海金 Au99.99 · 黄金ETF · 伦敦现货实时报价"],
    analysis: ["五维全景分析", "基本面 · 技术面 · 资金面 · 政策面 · 消息面"],
    advisor: ["交易建议", "积存金 / 黄金ETF / 实物金持仓诊断与买卖点位"],
    ai: ["AI 决策", "结合国内金价、沪伦溢价与持仓的智能顾问"],
    settings: ["设置", "外观 · 溢价校准 · AI 模型 · 备份"],
  };
  const [title, sub] = metaMap[view];
  wbViewTitle.textContent = title;
  wbViewSub.textContent = sub;
  hdrLiveTicker.classList.toggle("view-hidden", view === "market");
}

function switchSettingsSection(section: SettingsSection): void {
  activeSettingsSection = section;
  document.querySelectorAll<HTMLButtonElement>("#settings-nav-list [data-settings-tab]").forEach((btn) => {
    const isActive = btn.dataset.settingsTab === section;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  document.querySelectorAll<HTMLElement>("[data-settings-pane]").forEach((pane) => {
    pane.classList.toggle("view-hidden", pane.dataset.settingsPane !== section);
  });
  if (section === "ai") {
    aiChatView?.refreshSettingsConfigPanel();
  }
}

function switchView(next: AppView, focusHorizon?: HorizonKey, settingsTab?: SettingsSection): void {
  if (next !== "settings") {
    lastNonSettingsView = next;
  }
  activeView = next;
  saveUserPrefs();

  document.querySelectorAll<HTMLButtonElement>("#activity-bar .activity-btn[data-view]").forEach((btn) => {
    const isActive = btn.dataset.view === next;
    btn.classList.toggle("active", isActive);
    if (btn.getAttribute("role") === "tab") {
      btn.setAttribute("aria-selected", String(isActive));
    } else {
      btn.setAttribute("aria-current", isActive ? "page" : "false");
    }
  });
  document.querySelectorAll<HTMLButtonElement>("#mobile-tabbar .mobile-tab-btn").forEach((btn) => {
    const isActive = btn.dataset.view === next;
    btn.classList.toggle("active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  const mobSettingsBtn = document.getElementById("mobile-settings-btn");
  mobSettingsBtn?.classList.toggle("active", next === "settings");
  mobSettingsBtn?.setAttribute("aria-pressed", String(next === "settings"));

  marketView.classList.toggle("view-hidden", next !== "market");
  analysisWorkspace.classList.toggle("view-hidden", next !== "analysis");
  advisorWorkspace.classList.toggle("view-hidden", next !== "advisor");
  aiWorkspace.classList.toggle("view-hidden", next !== "ai");
  settingsWorkspace.classList.toggle("view-hidden", next !== "settings");
  updateWorkbenchHeaderTitle(next);
  qaOpenReportBtn.textContent = next === "analysis" ? "返回实时图表 →" : "查看完整报告 →";

  if (next === "settings") {
    switchSettingsSection(settingsTab ?? activeSettingsSection);
  } else if (next === "analysis") {
    if (analysisReport) {
      analysisView.render(analysisReport, customEvents);
      if (focusHorizon) {
        window.requestAnimationFrame(() => analysisView.focusHorizon(focusHorizon));
      }
    } else {
      void refreshAnalysisBundle();
    }
  } else if (next === "advisor") {
    recomputeTradeAdvice(true, false);
  } else if (next === "ai") {
    aiChatView.syncLiveMarketMeta();
  } else {
    // Trigger chart resize fit after unhiding
    window.requestAnimationFrame(() => {
      const rect = chartContainer.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        chart.applyOptions({ width: rect.width, height: rect.height });
      }
    });
  }
}

const streamClient = new MarketStreamClient({
  onStatus: handleStreamStatus,
  onKline: handleIncomingKline,
  onTrade: handleIncomingTrade,
  onBook: handleIncomingBook,
  onTicker: handleIncomingTicker,
  onDomestic: (q) => ingestDomesticQuote(q),
});

async function loadFeed(source: FeedSource, interval: IntervalKey): Promise<void> {
  const reqToken = ++feedRequestToken;
  const sourceChanged = lastLoadedFeedSource !== source;
  lastLoadedFeedSource = source;
  activeSource = source;
  activeInterval = interval;
  activePairLabel.textContent =
    source === "sge_spot"
      ? "上海金 Au99.99 / 伦敦现货 XAU · 实时汇率基准"
      : source === "binance"
      ? "24H 连续黄金参考 (PAXG · 周末休市风向标)"
      : "24H 连续黄金参考 (XAUT · 周末休市备用源)";
  renderDomesticBenchmarkUi();
  if (activeView === "market") {
    updateWorkbenchHeaderTitle("market");
  }

  chartHistoryNotice?.classList.add("view-hidden");
  const srcTitle =
    source === "sge_spot" ? "沪伦现货" : source === "okx" ? "24H XAUT" : "24H PAXG";
  chartLoading.textContent = `正在加载 ${srcTitle} ${interval} 历史趋势...`;
  chartLoading.classList.remove("hidden");

  // Clear stale candles immediately so an old timeframe never corrupts or blocks the new timeframe
  rawKlines = [];
  syncChartData(false);

  if (sourceChanged) {
    recentTrades = [];
    renderTradeTape();
    latestTicker = null;
    latestBook = null;
  }

  try {
    const fetched = await fetchHistoryKlines(source, interval, 260);
    if (reqToken !== feedRequestToken) return;
    rawKlines = fetched;
    syncChartData(true);
    const last = rawKlines[rawKlines.length - 1];
    if (last) {
      updateMainPrice(last.close);
    }
    chartLoading.classList.add("hidden");
  } catch (err) {
    if (reqToken !== feedRequestToken) return;
    chartLoading.classList.add("hidden");
    if (chartHistoryNotice && chartHistoryNoticeText) {
      const srcName =
        source === "sge_spot" ? "沪伦现货" : source === "okx" ? "24H · XAUT" : "24H · PAXG";
      chartHistoryNoticeText.textContent = `${srcName} ${interval} 历史 K 线连接受限（${String(err).slice(0, 64)}），可一键切换免代理沪伦现货直连。`;
      btnSwitchBinance?.classList.toggle("view-hidden", source === "sge_spot");
      chartHistoryNotice.classList.remove("view-hidden");
    }
  }

  if (reqToken !== feedRequestToken) return;
  await streamClient.connect(source, interval);
}

function rerenderAllForUnit(): void {
  syncChartData(false);
  syncAlertLines();
  renderAlertList();
  if (latestPriceUsd !== null) updateMainPrice(latestPriceUsd);
  renderTickerStats();
  renderBook();
  renderTradeTape();
  if (analysisReport && activeView === "analysis") {
    analysisView.render(analysisReport, customEvents);
  }
  if (activeView === "advisor") {
    recomputeTradeAdvice(true, false);
  }
}

function bindEvents(): void {
  // Global keyboard shortcuts
  window.addEventListener("keydown", (evt) => {
    const target = evt.target as HTMLElement | null;
    const isInput =
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);

    const mod = evt.metaKey || evt.ctrlKey;

    if (evt.key === "Escape" && !isInput) {
      if (activeView === "settings") {
        switchView(lastNonSettingsView);
      }
      return;
    }

    if (mod && !evt.shiftKey && !evt.altKey && evt.key === ",") {
      evt.preventDefault();
      if (activeView === "settings") {
        switchView(lastNonSettingsView);
      } else {
        switchView("settings");
      }
      return;
    }

    if (
      (evt.metaKey && !evt.shiftKey && !evt.altKey && evt.key === "\\") ||
      (evt.ctrlKey && !evt.shiftKey && !evt.altKey && evt.key.toLowerCase() === "b" && !isInput)
    ) {
      evt.preventDefault();
      setSidebarCollapsed(document.documentElement.dataset.sidebar !== "collapsed", true);
      return;
    }

    if (mod && evt.shiftKey && evt.key.toLowerCase() === "t") {
      evt.preventDefault();
      const resolved = resolveThemeMode(activeTheme);
      applyTheme(resolved === "dark" ? "light" : "dark", true);
      return;
    }

    if (
      (evt.altKey && !evt.ctrlKey && !evt.metaKey) ||
      (evt.metaKey && !evt.ctrlKey && !evt.altKey && !evt.shiftKey && !isInput)
    ) {
      if (evt.key === "1") {
        evt.preventDefault();
        switchView("market");
        return;
      } else if (evt.key === "2") {
        evt.preventDefault();
        switchView("analysis");
        return;
      } else if (evt.key === "3") {
        evt.preventDefault();
        switchView("advisor");
        return;
      } else if (evt.key === "4") {
        evt.preventDefault();
        switchView("ai");
        return;
      }
    }

    if (mod && !evt.shiftKey && !evt.altKey && evt.key.toLowerCase() === "n" && !isInput) {
      if (activeView === "ai") {
        evt.preventDefault();
        aiChatView.startNewConversation();
      }
    }
  });

  // Live OS Appearance sync when Appearance is set to Auto
  if (window.matchMedia) {
    const colorSchemeQuery = window.matchMedia("(prefers-color-scheme: dark)");
    colorSchemeQuery.addEventListener("change", () => {
      if (activeTheme === "auto") {
        applyTheme("auto", false);
      }
    });
  }

  // macOS Sidebar collapse/expand button
  sidebarToggleBtn?.addEventListener("click", () => {
    setSidebarCollapsed(document.documentElement.dataset.sidebar !== "collapsed", true);
  });
  sidebarToggleBtn?.setAttribute(
    "aria-expanded",
    String(document.documentElement.dataset.sidebar !== "collapsed")
  );

  // Chart history fallback actions (Retry / Quick switch to domestic direct-connect SGE Spot)
  btnRetryHistory?.addEventListener("click", () => {
    void loadFeed(activeSource, activeInterval);
  });
  btnSwitchBinance?.addEventListener("click", () => {
    const targetSrc: FeedSource = isTauriRuntime() ? "sge_spot" : "binance";
    if (activeSource === targetSrc) {
      void loadFeed(targetSrc, activeInterval);
      return;
    }
    activeSource = targetSrc;
    saveUserPrefs();
    document.querySelectorAll<HTMLButtonElement>("#source-switch .seg-btn").forEach((b) => {
      const isAct = b.dataset.source === targetSrc;
      b.classList.toggle("active", isAct);
      b.setAttribute("aria-pressed", String(isAct));
    });
    void loadFeed(targetSrc, activeInterval);
    void refreshAnalysisBundle();
  });

  // Workbench brand & header live ticker jump back to Market
  activityBrandBtn.addEventListener("click", () => {
    switchView("market");
  });
  hdrLiveTicker.addEventListener("click", () => {
    switchView("market");
  });
  btnSettingsBack.addEventListener("click", () => {
    switchView(lastNonSettingsView);
  });

  // Settings Center left category navigation
  document.querySelectorAll<HTMLButtonElement>("#settings-nav-list [data-settings-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sec = btn.dataset.settingsTab as SettingsSection;
      if (sec) switchSettingsSection(sec);
    });
  });

  // Theme choice cards inside Settings -> Appearance
  document.querySelectorAll<HTMLButtonElement>("#theme-card-switch .theme-choice-card").forEach((card) => {
    card.addEventListener("click", () => {
      const next = card.dataset.themeChoice as ThemeMode;
      if (next && next !== activeTheme) {
        applyTheme(next, true);
      }
    });
  });

  // Color scheme switch (intl green-up / cn red-up)
  document.querySelectorAll<HTMLButtonElement>("#color-scheme-switch .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.scheme as PriceColorScheme;
      if (next && next !== activeColorScheme) {
        applyColorScheme(next, true);
      }
    });
  });

  // UI density switch
  document.querySelectorAll<HTMLButtonElement>("#density-switch .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.density as UiDensity;
      if (next && next !== activeDensity) {
        applyDensity(next, true);
      }
    });
  });

  // Automatic vs. Manual Domestic Gold Premium Calibration
  settingsAutoPremiumInput?.addEventListener("change", () => {
    setAutoPremiumMode(settingsAutoPremiumInput.checked, true);
  });

  settingsPremiumInput.addEventListener("input", () => {
    const v = Number(settingsPremiumInput.value);
    if (Number.isFinite(v)) {
      applyDomesticPremium(v, true, true);
    }
  });

  btnResetPremium.addEventListener("click", () => {
    setAutoPremiumMode(true, true);
  });

  // Close-to-tray switch
  settingsCloseTrayInput.addEventListener("change", () => {
    closeToTrayEnabled = settingsCloseTrayInput.checked;
    void setNativeCloseToTray(closeToTrayEnabled);
    saveUserPrefs();
  });

  // Export & Import JSON backup (iOS native Share Sheet on mobile, Blob download on desktop)
  btnExportBackup.addEventListener("click", () => {
    void dbExportBackup()
      .then(async (snap) => {
        const day = new Date().toISOString().slice(0, 10);
        await exportTextFile(
          `gold-pulse-backup-${day}.json`,
          JSON.stringify(snap, null, 2),
          "application/json"
        );
        showSettingsToast(`备份已导出（${snap.profiles.length} 模型 · ${snap.alerts.length} 预警）`);
      })
      .catch((err) => showSettingsToast(`导出失败：${String(err)}`, true));
  });

  btnImportBackup.addEventListener("click", () => {
    inputImportBackup.click();
  });

  inputImportBackup.addEventListener("change", () => {
    const file = inputImportBackup.files?.[0];
    inputImportBackup.value = "";
    if (!file) return;
    void file
      .text()
      .then(async (txt) => {
        const parsed = JSON.parse(txt) as AppBackupSnapshot;
        if (!parsed || typeof parsed !== "object" || !parsed.portfolio) {
          throw new Error("备份文件格式无效");
        }
        await dbImportBackup(parsed);
        const [loadedPortfolio, loadedAlerts] = await Promise.all([dbGetPortfolio(), dbListAlerts()]);
        userPortfolio = loadedPortfolio;
        priceAlerts = loadedAlerts;
        if (typeof loadedPortfolio.autoPremium === "boolean") {
          autoPremiumEnabled = loadedPortfolio.autoPremium;
        }
        applyDomesticPremium(loadedPortfolio.domesticPremiumCnyG ?? 0, false);
        tradeAdvisorView.syncPortfolioFormFromState();
        void tradeAdvisorView.reloadReportsFromSqlite();
        void aiChatView.reloadFromSqlite();
        recomputeTradeAdvice(true, false);
        renderAlertList();
        syncAlertLines();
        showSettingsToast("数据备份已成功恢复！");
      })
      .catch((err) => showSettingsToast(`导入失败：${String(err)}`, true));
  });

  // View switcher (VS Code Left Activity Bar + Mobile Bottom TabBar + Mobile Settings btn)
  document
    .querySelectorAll<HTMLButtonElement>(
      "#activity-bar .activity-btn[data-view], #mobile-tabbar .mobile-tab-btn, #mobile-settings-btn"
    )
    .forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.dataset.view as AppView;
        if (!next) return;
        if (next === "settings" && activeView === "settings") {
          switchView(lastNonSettingsView);
          return;
        }
        if (next !== activeView) {
          switchView(next);
        }
      });
    });

  // Mobile Market 3-tab panel switcher (Book / Alerts / Tape)
  document.querySelectorAll<HTMLButtonElement>("#mobile-side-tabs .mobile-side-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const panel = btn.dataset.sideTab;
      if (!panel) return;
      marketSideColumn.dataset.mobilePanel = panel;
      document
        .querySelectorAll<HTMLButtonElement>("#mobile-side-tabs .mobile-side-tab")
        .forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-selected", String(isActive));
        });
    });
  });

  // Pure-local resume catch-up check (when waking iOS/mobile app from background)
  let lastResumeCheckMs = 0;
  const runResumeAlertCatchup = () => {
    const now = Date.now();
    if (now - lastResumeCheckMs < 20_000) return;
    lastResumeCheckMs = now;
    void checkAlertsOnce(activeSource).then(async (res) => {
      if (res && res.triggeredIds.length > 0) {
        priceAlerts = await dbListAlerts();
        renderAlertList();
        syncAlertLines();
      }
    });
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") {
      runResumeAlertCatchup();
    }
  });

  // iOS soft keyboard viewport height adjustment
  if (window.visualViewport) {
    const syncVv = () => {
      const vv = window.visualViewport;
      if (!vv) return;
      const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.documentElement.style.setProperty("--ios-kb-offset", `${Math.round(kb)}px`);
    };
    window.visualViewport.addEventListener("resize", syncVv);
  }

  // Quick advice strip buttons
  document.querySelectorAll<HTMLButtonElement>("[data-open-horizon]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const h = btn.dataset.openHorizon as HorizonKey;
      switchView("analysis", h);
    });
  });

  qaAdvisorChip.addEventListener("click", () => {
    switchView("advisor");
  });

  qaOpenReportBtn.addEventListener("click", () => {
    switchView(activeView === "analysis" ? "market" : "analysis");
  });

  // Source switch
  document.querySelectorAll<HTMLButtonElement>("#source-switch .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.source as FeedSource;
      if (next === activeSource) return;
      document
        .querySelectorAll<HTMLButtonElement>("#source-switch .seg-btn")
        .forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", String(isActive));
        });
      activeSource = next;
      saveUserPrefs();
      latestPriceUsd = null;
      analysisBundle = null;
      updateChartAriaLabel();
      void loadFeed(next, activeInterval);
      void loadCachedAnalysisFirst(next);
      void refreshAnalysisBundle();
    });
  });

  // Unit switch
  document.querySelectorAll<HTMLButtonElement>("#unit-switch .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.unit as PriceUnit;
      if (next === activeUnit) return;
      activeUnit = next;
      saveUserPrefs();
      document
        .querySelectorAll<HTMLButtonElement>("#unit-switch .seg-btn")
        .forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", String(isActive));
        });
      rerenderAllForUnit();
    });
  });

  // Chart mode switch
  document.querySelectorAll<HTMLButtonElement>("#chart-mode-switch .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.mode as ChartMode;
      if (next === activeChartMode) return;
      activeChartMode = next;
      saveUserPrefs();
      document
        .querySelectorAll<HTMLButtonElement>("#chart-mode-switch .seg-btn")
        .forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", String(isActive));
        });
      updateChartAriaLabel();
      rebuildMainSeries();
    });
  });

  // Timeframe switch
  document.querySelectorAll<HTMLButtonElement>("#tf-switch .tf-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.tf as IntervalKey;
      if (next === activeInterval) return;
      activeInterval = next;
      saveUserPrefs();
      document
        .querySelectorAll<HTMLButtonElement>("#tf-switch .tf-btn")
        .forEach((b) => {
          const isActive = b === btn;
          b.classList.toggle("active", isActive);
          b.setAttribute("aria-pressed", String(isActive));
        });
      updateChartAriaLabel();
      void loadFeed(activeSource, next);
    });
  });

  // Technical Overlays toggle
  document.querySelectorAll<HTMLButtonElement>("#overlay-switch .overlay-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.overlay as keyof OverlayConfig;
      if (key in overlayConfig) {
        overlayConfig[key] = !overlayConfig[key];
        saveUserPrefs();
        syncChartOverlays();
      }
    });
  });

  // Sub-chart indicator switch (VOL / RSI / MACD)
  document.querySelectorAll<HTMLButtonElement>("#sub-ind-switch .overlay-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = btn.dataset.sub as SubIndicatorMode;
      if (next && next !== activeSubIndicator) {
        activeSubIndicator = next;
        saveUserPrefs();
        syncSubIndicatorSeries();
      }
    });
  });

  // Fit content button
  $<HTMLButtonElement>("fit-btn").addEventListener("click", () => {
    chart.timeScale().fitContent();
  });

  // Alert type placeholder hint
  alertDirSelect.addEventListener("change", () => {
    if (alertDirSelect.value === "pct") {
      alertInput.placeholder = "如 1.2 (%)";
      alertInput.step = "0.1";
    } else {
      alertInput.placeholder =
        latestPriceUsd !== null ? `现价约 ${toDisplayPrice(latestPriceUsd).toFixed(2)}` : "输入目标价";
      alertInput.step = "0.1";
    }
  });

  const submitAlertInput = () => {
    const val = Number(alertInput.value);
    if (!Number.isFinite(val) || val <= 0) {
      alertHint.textContent = "请输入有效的正数目标价或波动比例。";
      return;
    }
    if (alertDirSelect.value === "pct") {
      addPctMoveAlert(val);
    } else {
      const dir = alertDirSelect.value === "below" ? "below" : "above";
      addPriceAlert(fromDisplayPriceToUsd(val), dir);
    }
    alertInput.value = "";
  };

  // Add Multi-Alert button & Enter key support
  alertToggleBtn.addEventListener("click", submitAlertInput);
  alertInput.addEventListener("keydown", (evt) => {
    if (evt.key === "Enter") {
      evt.preventDefault();
      submitAlertInput();
    }
  });

  // One-click quick offset target price buttons (-1% / -0.5% / +0.5% / +1%)
  document.querySelectorAll<HTMLButtonElement>("#alert-quick-row .alert-quick-chip").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (latestPriceUsd === null) {
        alertHint.textContent = "正在等待实时金价，请稍后再试。";
        return;
      }
      const pct = Number(btn.dataset.alertPct ?? 0);
      if (!Number.isFinite(pct) || pct === 0) return;
      const targetDisplay = toDisplayPrice(latestPriceUsd) * (1 + pct / 100);
      alertDirSelect.value = pct > 0 ? "above" : "below";
      alertInput.value = targetDisplay.toFixed(2);
      alertInput.focus();
      alertHint.textContent = `已按现价 ${pct > 0 ? "+" : ""}${pct}% 填入参考价，按 Enter 或点击「+ 添加」生效。`;
    });
  });

  // Multi-Alert list delegation (toggle / reset / delete)
  alertListEl.addEventListener("click", (evt) => {
    const target = evt.target as HTMLElement | null;
    if (!target) return;

    const delBtn = target.closest<HTMLButtonElement>("[data-alert-del]");
    if (delBtn?.dataset.alertDel) {
      const id = delBtn.dataset.alertDel;
      priceAlerts = priceAlerts.filter((a) => a.id !== id);
      void dbDeleteAlert(id);
      renderAlertList();
      syncAlertLines();
      return;
    }

    const togBtn = target.closest<HTMLButtonElement>("[data-alert-toggle]");
    if (togBtn?.dataset.alertToggle) {
      const rule = priceAlerts.find((a) => a.id === togBtn.dataset.alertToggle);
      if (rule) {
        rule.enabled = !rule.enabled;
        void dbUpsertAlert(rule);
        renderAlertList();
        syncAlertLines();
      }
      return;
    }

    const rstBtn = target.closest<HTMLButtonElement>("[data-alert-reset]");
    if (rstBtn?.dataset.alertReset) {
      const rule = priceAlerts.find((a) => a.id === rstBtn.dataset.alertReset);
      if (rule) {
        rule.triggered = false;
        rule.triggeredAtMs = null;
        rule.enabled = true;
        void dbUpsertAlert(rule);
        renderAlertList();
        syncAlertLines();
      }
    }
  });

  // Telemetry updater
  window.setInterval(() => {
    const cutoff = Date.now() - 1000;
    tickTimestamps = tickTimestamps.filter((ts) => ts >= cutoff);
    rateBadge.textContent = `${tickTimestamps.length} t/s`;
    latencyBadge.textContent = lastLatencyMs !== null ? `${lastLatencyMs} ms` : "-- ms";
  }, 500);

  // Periodic background refresh for 5-dimension macro/news/multi-TF data (every 3 min)
  window.setInterval(() => {
    void refreshAnalysisBundle();
  }, 180_000);
}

function syncTopbarButtonsToPrefs(): void {
  document.querySelectorAll<HTMLButtonElement>("#source-switch .seg-btn").forEach((b) => {
    const isActive = b.dataset.source === activeSource;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", String(isActive));
  });
  document.querySelectorAll<HTMLButtonElement>("#unit-switch .seg-btn").forEach((b) => {
    const isActive = b.dataset.unit === activeUnit;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", String(isActive));
  });
  document.querySelectorAll<HTMLButtonElement>("#chart-mode-switch .seg-btn").forEach((b) => {
    const isActive = b.dataset.mode === activeChartMode;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", String(isActive));
  });
  document.querySelectorAll<HTMLButtonElement>("#tf-switch .tf-btn").forEach((b) => {
    const isActive = b.dataset.tf === activeInterval;
    b.classList.toggle("active", isActive);
    b.setAttribute("aria-pressed", String(isActive));
  });
  settingsCloseTrayInput.checked = closeToTrayEnabled;
  syncPremiumSettingsControls();
  renderDomesticBenchmarkUi();
}

async function bootstrap(): Promise<void> {
  applyTheme(activeTheme, false);
  applyColorScheme(activeColorScheme, false);
  applyDensity(activeDensity, false);
  syncTopbarButtonsToPrefs();
  void setNativeCloseToTray(closeToTrayEnabled);
  runtimeBadge.textContent = isTauriRuntime() ? "实时直连" : "浏览器预览";

  void getRuntimePlatform().then((plat) => {
    document.documentElement.dataset.platform = plat;
    if (plat === "ios" || plat === "android") {
      alertHint.textContent =
        "预警保存在本机，回到应用或后台刷新时自动核对金价并推送系统提醒。";
    }
  });

  const triggerAlertFromChild = (usdPrice: number, dir: "above" | "below", note?: string) => {
    addPriceAlert(usdPrice, dir, note);
    marketSideColumn.dataset.mobilePanel = "alerts";
    document
      .querySelectorAll<HTMLButtonElement>("#mobile-side-tabs .mobile-side-tab")
      .forEach((b) => b.classList.toggle("active", b.dataset.sideTab === "alerts"));
    switchView("market");
    alertPanel.classList.add("pulse-highlight");
    window.setTimeout(() => alertPanel.classList.remove("pulse-highlight"), 1200);
  };

  analysisView = new AnalysisDashboardView(analysisWorkspace, {
    formatPrice,
    getUnitLabel,
    getActiveUnit: () => activeUnit,
    onRefresh: () => void refreshAnalysisBundle(),
    onApplyChartOverlays: () => {
      overlayConfig.ma = true;
      overlayConfig.levels = true;
      saveUserPrefs();
      switchView("market");
      syncChartOverlays();
    },
    onSetAlertFromPrice: (usdPrice, dir) => triggerAlertFromChild(usdPrice, dir, "五维参考位"),
    onAddCustomEvent: (title, feedType) => {
      customEvents = [
        {
          id: `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          title,
          feedType,
          createdAtMs: Date.now(),
        },
        ...customEvents,
      ].slice(0, 10);
      recomputeAnalysis(true);
    },
    onRemoveCustomEvent: (id) => {
      customEvents = customEvents.filter((c) => c.id !== id);
      recomputeAnalysis(true);
    },
    onClearCustomEvents: () => {
      customEvents = [];
      recomputeAnalysis(true);
    },
    onOpenExternalUrl: (url) => openExternalUrl(url),
    onAskAiInterpret: () => {
      switchView("ai");
      aiChatView.askWithPrompt(QUICK_DECISION_PROMPTS[0].prompt);
    },
  });

  const buildSnapshotInput = () => ({
    source: activeSource,
    activeUnit,
    livePriceUsd: latestPriceUsd,
    fxInfo,
    latestTicker,
    latestBook,
    report: analysisReport,
    portfolio: userPortfolio,
    tradePlan,
    domesticMetrics: latestDomesticMetrics,
  });

  aiChatView = new AiChatStudioView(aiWorkspace, {
    getMarketSnapshotInput: buildSnapshotInput,
    onSetAlertFromPrice: (usdPrice, dir, note) => triggerAlertFromChild(usdPrice, dir, note ?? "AI 建议"),
    onApplyAiLevelsToChart: (spec) => {
      activeStrategyOverlay = spec;
      overlayConfig.strategy = true;
      saveUserPrefs();
      switchView("market");
      syncChartOverlays();
    },
    settingsConfigMount: settingsAiMount,
    onOpenAiSettings: () => switchView("settings", undefined, "ai"),
    onReturnToAiChat: () => switchView("ai"),
  });

  tradeAdvisorView = new TradeAdvisorView(advisorWorkspace, {
    getPortfolio: () => userPortfolio,
    onPortfolioChange: (next) => {
      userPortfolio = next;
      if (Math.abs((next.domesticPremiumCnyG ?? 0) - domesticPremiumCnyG) >= 0.005) {
        domesticPremiumCnyG = next.domesticPremiumCnyG ?? 0;
        syncPremiumSettingsControls();
        saveUserPrefs();
        renderFxRateLine();
      }
      scheduleSavePortfolio();
      recomputeTradeAdvice(true, false);
      if (overlayConfig.lots) syncLotMarkers();
    },
    getMarketSnapshotInput: buildSnapshotInput,
    getActiveUnit: () => activeUnit,
    getActiveAiModel: () => aiChatView.getActiveModelProfile(),
    onOpenAiConfig: () => {
      switchView("settings", undefined, "ai");
    },
    onContinueInAiChat: (prompt) => {
      switchView("ai");
      aiChatView.askWithPrompt(prompt);
    },
    onApplyStrategyToChart: (spec) => {
      activeStrategyOverlay = spec;
      overlayConfig.strategy = true;
      saveUserPrefs();
      tradeAdvisorView.setActiveMappedTier(spec.tier);
      switchView("market");
      syncChartOverlays();
    },
    onSetAlertFromPrice: (usdPrice, dir) => triggerAlertFromChild(usdPrice, dir, "策略点位"),
  });

  void dbGetPortfolio().then((loaded) => {
    userPortfolio = loaded;
    if (typeof loaded.autoPremium === "boolean") {
      autoPremiumEnabled = loaded.autoPremium;
    }
    if (!autoPremiumEnabled && Math.abs((loaded.domesticPremiumCnyG ?? 0) - domesticPremiumCnyG) >= 0.005) {
      domesticPremiumCnyG = loaded.domesticPremiumCnyG ?? 0;
    } else if (autoPremiumEnabled && latestDomesticMetrics) {
      domesticPremiumCnyG = Math.round(latestDomesticMetrics.sgePremiumCnyG * 100) / 100;
      userPortfolio.domesticPremiumCnyG = domesticPremiumCnyG;
    }
    syncPremiumSettingsControls();
    renderFxRateLine();
    tradeAdvisorView.syncPortfolioFormFromState();
    recomputeTradeAdvice(true, false);
    if (overlayConfig.lots) syncLotMarkers();
  });

  void dbListAlerts().then((loaded) => {
    priceAlerts = loaded;
    renderAlertList();
    syncAlertLines();
  });

  initChart();
  bindEvents();

  updateWorkbenchHeaderTitle(activeView);
  if (activeView !== "market") {
    switchView(activeView);
  }

  // Fetch live domestic gold benchmark & USD/CNH rate immediately on launch
  void fetchDomesticGoldQuote().then((q) => {
    if (q) ingestDomesticQuote(q);
  });
  void fetchUsdCnyRate().then((fx) => {
    if (!latestDomesticQuote || latestDomesticQuote.usdCnh <= 4.0) {
      fxInfo = fx;
      renderFxRateLine();
      if (latestPriceUsd !== null) {
        rerenderAllForUnit();
      }
    }
  });

  // Load cached 5D bundle immediately for instant cold start, then refresh fresh data concurrently
  void loadCachedAnalysisFirst(activeSource);
  void refreshAnalysisBundle();
  await loadFeed(activeSource, activeInterval);
}

void bootstrap();
