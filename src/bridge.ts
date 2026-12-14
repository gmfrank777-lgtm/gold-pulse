import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  AdvisorReportRecord,
  AiChatRequest,
  AiMessageRecord,
  AiModelConfig,
  AiModelProfile,
  AiPersistedState,
  AiSessionRecord,
  AiStreamEvent,
  AiTestResult,
  AnalysisBundle,
  AppBackupSnapshot,
  BackgroundAlertCheckResult,
  BookQuote,
  CachedAnalysisBundle,
  CrossMarketPrice,
  DerivativesSnapshot,
  DomesticGoldQuote,
  FeedSource,
  FxRateResponse,
  IntervalKey,
  KlinePoint,
  MacroSnapshot,
  MarketCallbacks,
  OrderBookSnapshot,
  PriceAlertRecord,
  RichKlinePoint,
  SourceHealth,
  StreamStatus,
  ThemeMode,
  Ticker24h,
  TradeTick,
  UserPortfolio,
} from "./types";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function openExternalUrl(url: string): Promise<void> {
  const trimmed = url.trim();
  if (!/^https?:\/\//i.test(trimmed)) return;
  if (isTauriRuntime()) {
    await invoke("open_external_url", { url: trimmed });
    return;
  }
  window.open(trimmed, "_blank", "noopener,noreferrer");
}

function intervalSecs(interval: IntervalKey): number {
  const map: Record<IntervalKey, number> = {
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
  };
  return map[interval];
}

function okxBar(interval: IntervalKey): string {
  const map: Record<IntervalKey, string> = {
    "1m": "1m",
    "5m": "5m",
    "15m": "15m",
    "1h": "1H",
    "4h": "4H",
    "1d": "1Dutc",
  };
  return map[interval];
}

export async function fetchHistoryKlines(
  source: FeedSource,
  interval: IntervalKey,
  limit = 260
): Promise<KlinePoint[]> {
  if (isTauriRuntime()) {
    return invoke<KlinePoint[]>("get_history_klines", { source, interval, limit });
  }

  // Fallback for pure Vite browser preview
  if (source === "okx") {
    const resp = await fetch(
      `https://www.okx.com/api/v5/market/candles?instId=XAUT-USDT&bar=${okxBar(interval)}&limit=${limit}`
    );
    const json = await resp.json();
    const rows: string[][] = json.data ?? [];
    return rows
      .map((r) => ({
        time: Math.floor(Number(r[0]) / 1000),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[5]),
      }))
      .sort((a, b) => a.time - b.time);
  }

  const resp = await fetch(
    `https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=${interval}&limit=${limit}`
  );
  const rows: (number | string)[][] = await resp.json();
  return rows
    .map((r) => ({
      time: Math.floor(Number(r[0]) / 1000),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]),
    }))
    .sort((a, b) => a.time - b.time);
}

export async function fetchDomesticGoldQuote(): Promise<DomesticGoldQuote | null> {
  if (isTauriRuntime()) {
    try {
      return await invoke<DomesticGoldQuote>("get_domestic_quote");
    } catch {
      return null;
    }
  }
  return null;
}

export async function fetchUsdCnyRate(): Promise<FxRateResponse> {
  if (isTauriRuntime()) {
    return invoke<FxRateResponse>("get_usd_cny_rate");
  }
  try {
    const resp = await fetch("https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY");
    const json = await resp.json();
    const rate = Number(json?.rates?.CNY);
    if (Number.isFinite(rate) && rate > 0) {
      return {
        pair: "USD/CNY",
        rate,
        date: String(json.date ?? ""),
        provider: "Frankfurter (ECB)",
      };
    }
  } catch {
    // ignore fallback below
  }
  return { pair: "USD/CNY", rate: 7.2, date: "fallback", provider: "Fallback" };
}

async function fetchBrowserRichKlines(
  source: FeedSource,
  interval: IntervalKey,
  limit: number
): Promise<RichKlinePoint[]> {
  try {
    if (source === "okx") {
      const resp = await fetch(
        `https://www.okx.com/api/v5/market/candles?instId=XAUT-USDT&bar=${okxBar(interval)}&limit=${limit}`
      );
      if (!resp.ok) return [];
      const json = await resp.json();
      const rows: string[][] = json.data ?? [];
      return rows
        .map((r) => {
          const close = Number(r[4]);
          const volume = Number(r[5]);
          return {
            time: Math.floor(Number(r[0]) / 1000),
            open: Number(r[1]),
            high: Number(r[2]),
            low: Number(r[3]),
            close,
            volume,
            quoteVolume: Number(r[7] ?? r[6] ?? volume * close),
            takerBuyBase: 0,
            takerBuyQuote: 0,
          };
        })
        .sort((a, b) => a.time - b.time);
    }

    const resp = await fetch(
      `https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=${interval}&limit=${limit}`
    );
    if (!resp.ok) return [];
    const rows: (number | string)[][] = await resp.json();
    return rows
      .map((r) => {
        const close = Number(r[4]);
        const volume = Number(r[5]);
        const takerBuyBase = Number(r[9] ?? volume * 0.5);
        return {
          time: Math.floor(Number(r[0]) / 1000),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close,
          volume,
          quoteVolume: Number(r[7] ?? volume * close),
          takerBuyBase,
          takerBuyQuote: Number(r[10] ?? takerBuyBase * close),
        };
      })
      .sort((a, b) => a.time - b.time);
  } catch {
    return [];
  }
}

async function fetchBrowserOrderBook(source: FeedSource): Promise<OrderBookSnapshot | null> {
  try {
    let bids: string[][] = [];
    let asks: string[][] = [];
    if (source === "okx") {
      const resp = await fetch("https://www.okx.com/api/v5/market/books?instId=XAUT-USDT&sz=20");
      if (!resp.ok) return null;
      const json = await resp.json();
      bids = json?.data?.[0]?.bids ?? [];
      asks = json?.data?.[0]?.asks ?? [];
    } else {
      const resp = await fetch("https://data-api.binance.vision/api/v3/depth?symbol=PAXGUSDT&limit=20");
      if (!resp.ok) return null;
      const json = await resp.json();
      bids = json?.bids ?? [];
      asks = json?.asks ?? [];
    }
    let bidNotional = 0;
    let bidQtySum = 0;
    let askNotional = 0;
    let askQtySum = 0;
    for (const [p, q] of bids) {
      bidNotional += Number(p) * Number(q);
      bidQtySum += Number(q);
    }
    for (const [p, q] of asks) {
      askNotional += Number(p) * Number(q);
      askQtySum += Number(q);
    }
    const total = bidNotional + askNotional;
    if (total <= 0) return null;
    return {
      source,
      bidNotional,
      askNotional,
      bidQtySum,
      askQtySum,
      imbalanceRatio: (bidNotional - askNotional) / total,
      bestBid: Number(bids[0]?.[0] ?? 0),
      bestAsk: Number(asks[0]?.[0] ?? 0),
      levels: Math.min(bids.length, asks.length),
    };
  } catch {
    return null;
  }
}

async function fetchBrowserCrossMarket(): Promise<CrossMarketPrice | null> {
  try {
    const [bResp, oResp] = await Promise.all([
      fetch("https://data-api.binance.vision/api/v3/ticker/24hr?symbol=PAXGUSDT"),
      fetch("https://www.okx.com/api/v5/market/ticker?instId=XAUT-USDT"),
    ]);
    if (!bResp.ok || !oResp.ok) return null;
    const b = await bResp.json();
    const oJson = await oResp.json();
    const o = oJson?.data?.[0];
    const paxgPrice = Number(b?.lastPrice);
    const xautPrice = Number(o?.last);
    if (!Number.isFinite(paxgPrice) || !Number.isFinite(xautPrice) || xautPrice <= 0) return null;
    const open24h = Number(o?.open24h || xautPrice);
    const spreadUsd = paxgPrice - xautPrice;
    return {
      paxgPrice,
      paxgChangePct: Number(b?.priceChangePercent ?? 0),
      paxgVolUsd: Number(b?.quoteVolume ?? 0),
      xautPrice,
      xautChangePct: open24h > 0 ? ((xautPrice - open24h) / open24h) * 100 : 0,
      xautVolUsd: Number(o?.volCcy24h ?? 0),
      spreadUsd,
      spreadPct: (spreadUsd / xautPrice) * 100,
    };
  } catch {
    return null;
  }
}

async function fetchBrowserDerivatives(): Promise<DerivativesSnapshot | null> {
  try {
    const [fResp, oiResp] = await Promise.all([
      fetch("https://www.okx.com/api/v5/public/funding-rate?instId=XAUT-USDT-SWAP"),
      fetch("https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=XAUT-USDT-SWAP"),
    ]);
    if (!fResp.ok) return null;
    const fJson = await fResp.json();
    const fItem = fJson?.data?.[0];
    const fundingRate = Number(fItem?.fundingRate);
    if (!Number.isFinite(fundingRate)) return null;
    let oiOz = 0;
    let oiUsd = 0;
    if (oiResp.ok) {
      const oiJson = await oiResp.json();
      const oiItem = oiJson?.data?.[0];
      oiOz = Number(oiItem?.oiCcy ?? 0);
      oiUsd = Number(oiItem?.oiUsd ?? 0);
    }
    return {
      instId: "XAUT-USDT-SWAP",
      fundingRate,
      nextFundingRate: Number.isFinite(Number(fItem?.nextFundingRate))
        ? Number(fItem.nextFundingRate)
        : null,
      openInterestOz: oiOz,
      openInterestUsd: oiUsd,
      fetchedAtMs: Date.now(),
    };
  } catch {
    return null;
  }
}

async function fetchBrowserFxMacro(): Promise<MacroSnapshot> {
  const empty: MacroSnapshot = {
    us10yYield: null,
    us2yYield: null,
    us10yRealYield: null,
    us10yBreakeven: null,
    fedFundsRate: null,
    yieldSpread10y2y: null,
    fedBalanceSheet: null,
    dxyIndex: null,
    vixIndex: null,
    silverPrice: null,
    oilPrice: null,
    gldEtf: null,
    gldVolumeRatio: null,
    usdCny: null,
    usdFxBasket20dPct: null,
  };
  try {
    const d = new Date(Date.now() - 45 * 86400_000);
    const start = d.toISOString().slice(0, 10);
    const resp = await fetch(
      `https://api.frankfurter.dev/v1/${start}..?base=USD&symbols=CNY,EUR,JPY,GBP,CHF`
    );
    if (!resp.ok) return empty;
    const json = await resp.json();
    const rates = (json?.rates ?? {}) as Record<string, Record<string, number>>;
    const dates = Object.keys(rates).sort();
    if (dates.length === 0) return empty;
    const lastDate = dates[dates.length - 1];
    const prevDate = dates[Math.max(0, dates.length - 21)];
    const lastObj = rates[lastDate];
    const prevObj = rates[prevDate];
    if (Number.isFinite(lastObj?.CNY) && Number.isFinite(prevObj?.CNY)) {
      const val = lastObj.CNY;
      const prev = prevObj.CNY;
      empty.usdCny = {
        id: "usd_cny",
        label: "USD/CNY 汇率",
        value: val,
        prevValue: prev,
        change: val - prev,
        changePct: prev > 0 ? ((val - prev) / prev) * 100 : 0,
        unit: "",
        asOf: lastDate,
        source: "Frankfurter (ECB)",
      };
    }
    if (
      lastObj?.EUR &&
      prevObj?.EUR &&
      lastObj?.JPY &&
      prevObj?.JPY &&
      lastObj?.GBP &&
      prevObj?.GBP &&
      lastObj?.CHF &&
      prevObj?.CHF
    ) {
      const dEur = (lastObj.EUR / prevObj.EUR - 1) * 100;
      const dJpy = (lastObj.JPY / prevObj.JPY - 1) * 100;
      const dGbp = (lastObj.GBP / prevObj.GBP - 1) * 100;
      const dChf = (lastObj.CHF / prevObj.CHF - 1) * 100;
      empty.usdFxBasket20dPct = (dEur * 57.6 + dJpy * 13.6 + dGbp * 11.9 + dChf * 3.6) / 86.7;
    }
  } catch {
    // ignore
  }
  return empty;
}

export async function fetchAnalysisBundle(source: FeedSource): Promise<AnalysisBundle> {
  if (isTauriRuntime()) {
    return invoke<AnalysisBundle>("get_analysis_bundle", { source });
  }

  // Browser preview mode: fetch all CORS-accessible live endpoints concurrently
  const [klines15m, klines1h, klines4h, klines1d, taker1hOpt, taker1dOpt, orderbook, crossMarket, derivatives, macroData] =
    await Promise.all([
      fetchBrowserRichKlines(source, "15m", 120),
      fetchBrowserRichKlines(source, "1h", 200),
      fetchBrowserRichKlines(source, "4h", 200),
      fetchBrowserRichKlines(source, "1d", 260),
      source === "okx" ? fetchBrowserRichKlines("binance", "1h", 48) : Promise.resolve([]),
      source === "okx" ? fetchBrowserRichKlines("binance", "1d", 30) : Promise.resolve([]),
      fetchBrowserOrderBook(source),
      fetchBrowserCrossMarket(),
      fetchBrowserDerivatives(),
      fetchBrowserFxMacro(),
    ]);

  const takerFlow1h = source === "okx" ? taker1hOpt : klines1h.slice(-48);
  const takerFlow1d = source === "okx" ? taker1dOpt : klines1d.slice(-30);

  const sourceHealth: SourceHealth[] = [
    {
      name: "多周期技术 K 线",
      ok: klines1d.length > 0 && klines1h.length > 0,
      detail: `${source.toUpperCase()} 15m(${klines15m.length})/1h(${klines1h.length})/4h(${klines4h.length})/1d(${klines1d.length})`,
    },
    {
      name: "盘口深度与资金流",
      ok: Boolean(orderbook) || takerFlow1h.length > 0,
      detail: `20档盘口${orderbook ? "✓" : "✗"} · 主动买卖流${takerFlow1h.length > 0 ? "✓" : "✗"} · 合约费率${derivatives ? "✓" : "✗"}`,
    },
    {
      name: "ECB 外汇汇率",
      ok: Boolean(macroData.usdCny),
      detail: macroData.usdCny ? "USD/CNY 及美元货币篮子趋势" : "暂未获取",
    },
    {
      name: "FRED / Yahoo / 财经 RSS",
      ok: false,
      detail: "浏览器预览受 CORS 限制，启动 Tauri 桌面端自动解锁全量宏观与实时快讯",
    },
  ];

  return {
    fetchedAtMs: Date.now(),
    source,
    klines15m,
    klines1h,
    klines4h,
    klines1d,
    takerFlow1h,
    takerFlow1d,
    orderbook,
    crossMarket,
    derivatives,
    macroData,
    headlines: [],
    sourceHealth,
  };
}

export class MarketStreamClient {
  private unlisteners: UnlistenFn[] = [];
  private browserWs: WebSocket | null = null;
  private reconnectTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private callbacks: MarketCallbacks;
  private tauriListenersReady = false;

  constructor(callbacks: MarketCallbacks) {
    this.callbacks = callbacks;
  }

  async connect(source: FeedSource, interval: IntervalKey): Promise<void> {
    if (isTauriRuntime()) {
      await this.ensureTauriListeners();
      await invoke("start_stream", { source, interval });
      return;
    }

    this.disconnectBrowserWs();
    this.connectBrowserWs(source, interval);
  }

  private async ensureTauriListeners(): Promise<void> {
    if (this.tauriListenersReady) return;
    this.tauriListenersReady = true;
    this.unlisteners = await Promise.all([
      listen<StreamStatus>("gold:status", (e) => this.callbacks.onStatus(e.payload)),
      listen<KlinePoint>("gold:kline", (e) => this.callbacks.onKline(e.payload)),
      listen<TradeTick>("gold:trade", (e) => this.callbacks.onTrade(e.payload)),
      listen<BookQuote>("gold:book", (e) => this.callbacks.onBook(e.payload)),
      listen<Ticker24h>("gold:ticker", (e) => this.callbacks.onTicker(e.payload)),
      listen<DomesticGoldQuote>("gold:domestic", (e) => this.callbacks.onDomestic?.(e.payload)),
    ]);
  }

  private disconnectBrowserWs(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      window.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.browserWs) {
      this.browserWs.onclose = null;
      this.browserWs.onerror = null;
      this.browserWs.onmessage = null;
      this.browserWs.close();
      this.browserWs = null;
    }
  }

  private connectBrowserWs(source: FeedSource, interval: IntervalKey): void {
    const endpoint =
      source === "okx"
        ? "wss://ws.okx.com/ws/v5/public"
        : `wss://data-stream.binance.vision/stream?streams=paxgusdt@bookTicker/paxgusdt@aggTrade/paxgusdt@ticker/paxgusdt@kline_${interval}`;

    this.callbacks.onStatus({
      state: "connecting",
      source,
      interval,
      endpoint,
      message: `浏览器预览模式连接 ${source.toUpperCase()}...`,
    });

    const ws = new WebSocket(endpoint);
    this.browserWs = ws;
    const bucketSecs = intervalSecs(interval);

    ws.onopen = () => {
      if (source === "okx") {
        ws.send(
          JSON.stringify({
            op: "subscribe",
            args: [
              { channel: "tickers", instId: "XAUT-USDT" },
              { channel: "trades", instId: "XAUT-USDT" },
            ],
          })
        );
        this.heartbeatTimer = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send("ping");
        }, 20000);
      }
      this.callbacks.onStatus({
        state: "connected",
        source,
        interval,
        endpoint: source === "okx" ? "wss://ws.okx.com/ws/v5/public" : "wss://data-stream.binance.vision",
        message: "WebSocket 已连接",
      });
    };

    ws.onmessage = (evt) => {
      const raw = String(evt.data);
      if (raw === "pong") return;
      const recv = Date.now();
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (source === "binance" || source === "sge_spot") {
        const stream = String(msg.stream ?? "");
        const d = (msg.data ?? {}) as Record<string, unknown>;
        if (stream.endsWith("@bookTicker")) {
          const bid = Number(d.b);
          const ask = Number(d.a);
          this.callbacks.onBook({
            source: "binance",
            bid,
            bidQty: Number(d.B),
            ask,
            askQty: Number(d.A),
            spread: Math.max(0, ask - bid),
            recvTimeMs: recv,
          });
        } else if (stream.endsWith("@aggTrade")) {
          const tradeTimeMs = Number(d.T ?? d.E ?? recv);
          this.callbacks.onTrade({
            source: "binance",
            symbol: "PAXG/USDT",
            price: Number(d.p),
            qty: Number(d.q),
            isSell: Boolean(d.m),
            tradeTimeMs,
            recvTimeMs: recv,
            latencyMs: Math.max(0, Math.min(60000, recv - tradeTimeMs)),
          });
        } else if (stream.endsWith("@ticker")) {
          this.callbacks.onTicker({
            source: "binance",
            lastPrice: Number(d.c),
            open24h: Number(d.o),
            high24h: Number(d.h),
            low24h: Number(d.l),
            change24h: Number(d.p),
            changePct24h: Number(d.P),
            volume24h: Number(d.v),
            recvTimeMs: recv,
          });
        } else if (stream.includes("@kline_")) {
          const k = (d.k ?? {}) as Record<string, unknown>;
          this.callbacks.onKline({
            time: Math.floor(Number(k.t) / 1000),
            open: Number(k.o),
            high: Number(k.h),
            low: Number(k.l),
            close: Number(k.c),
            volume: Number(k.v),
          });
        }
      } else {
        const arg = (msg.arg ?? {}) as Record<string, unknown>;
        const items = (msg.data ?? []) as Record<string, unknown>[];
        if (arg.channel === "tickers") {
          for (const item of items) {
            const bid = Number(item.bidPx);
            const ask = Number(item.askPx);
            const last = Number(item.last);
            const open = Number(item.open24h);
            const ts = Number(item.ts ?? recv);
            this.callbacks.onBook({
              source: "okx",
              bid,
              bidQty: Number(item.bidSz),
              ask,
              askQty: Number(item.askSz),
              spread: Math.max(0, ask - bid),
              recvTimeMs: recv,
            });
            this.callbacks.onTicker({
              source: "okx",
              lastPrice: last,
              open24h: open,
              high24h: Number(item.high24h),
              low24h: Number(item.low24h),
              change24h: last - open,
              changePct24h: open > 0 ? ((last - open) / open) * 100 : 0,
              volume24h: Number(item.vol24h),
              recvTimeMs: recv,
            });
            const bucketTime = Math.floor(ts / 1000 / bucketSecs) * bucketSecs;
            this.callbacks.onKline({
              time: bucketTime,
              open: last,
              high: last,
              low: last,
              close: last,
              volume: 0,
            });
          }
        } else if (arg.channel === "trades") {
          for (const item of items) {
            const price = Number(item.px);
            const qty = Number(item.sz);
            const ts = Number(item.ts ?? recv);
            this.callbacks.onTrade({
              source: "okx",
              symbol: "XAUT/USDT",
              price,
              qty,
              isSell: item.side === "sell",
              tradeTimeMs: ts,
              recvTimeMs: recv,
              latencyMs: Math.max(0, Math.min(60000, recv - ts)),
            });
          }
        }
      }
    };

    ws.onclose = () => {
      this.callbacks.onStatus({
        state: "reconnecting",
        source,
        interval,
        endpoint,
        message: "连接中断，3 秒后重连...",
      });
      this.reconnectTimer = window.setTimeout(() => this.connectBrowserWs(source, interval), 3000);
    };
  }

  dispose(): void {
    this.disconnectBrowserWs();
    for (const unlisten of this.unlisteners) {
      unlisten();
    }
    this.unlisteners = [];
  }
}

// ---------------------------------------------------------------------------
// Custom AI Model Bridge (Tauri Native Rust Streaming + Browser Fallback)
// ---------------------------------------------------------------------------
export async function testAiConnection(config: AiModelConfig): Promise<AiTestResult> {
  if (isTauriRuntime()) {
    return invoke<AiTestResult>("ai_test_connection", { config });
  }
  const t0 = performance.now();
  try {
    const base = config.baseUrl.trim().replace(/\/+$/, "");
    if (!base) {
      return { ok: false, latencyMs: 0, message: "请填写 API Base URL", replyPreview: "" };
    }
    const isGemini = config.provider === "gemini";
    const cleanModel = config.model.trim().replace(/^models\//, "");
    const url = isGemini
      ? `${base}/models/${cleanModel}:generateContent`
      : base.endsWith("/chat/completions")
      ? base
      : `${base}/chat/completions`;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (isGemini) {
      headers["x-goog-api-key"] = config.apiKey.trim();
    } else if (config.apiKey.trim()) {
      headers["Authorization"] = `Bearer ${config.apiKey.trim()}`;
    }
    const body = isGemini
      ? {
          contents: [{ role: "user", parts: [{ text: "请仅回复 OK" }] }],
          generationConfig: { maxOutputTokens: 20, temperature: 0 },
        }
      : {
          model: config.model.trim(),
          messages: [{ role: "user", content: "请仅回复 OK" }],
          max_tokens: 20,
          temperature: 0,
          stream: false,
        };
    const resp = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
    const latencyMs = Math.round(performance.now() - t0);
    if (!resp.ok) {
      return {
        ok: false,
        latencyMs,
        message: `HTTP ${resp.status}（浏览器预览若遇 CORS 请在 Tauri 桌面端使用）`,
        replyPreview: "",
      };
    }
    return {
      ok: true,
      latencyMs,
      message: `连接成功 (${latencyMs} ms)`,
      replyPreview: "模型正常响应",
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - t0),
      message: `连接失败（浏览器预览可能受 CORS 限制，建议在 Tauri 桌面端测试）：${String(err)}`,
      replyPreview: "",
    };
  }
}

export async function listAiModels(config: AiModelConfig): Promise<string[]> {
  if (isTauriRuntime()) {
    return invoke<string[]>("ai_list_models", { config });
  }
  const base = config.baseUrl.trim().replace(/\/+$/, "");
  if (!base) throw new Error("请先填写 API Base URL");
  const isGemini = config.provider === "gemini";
  const url = isGemini
    ? `${base}/models`
    : base.endsWith("/chat/completions")
    ? base.replace(/\/chat\/completions$/, "/models")
    : `${base}/models`;
  const headers: Record<string, string> = {};
  if (isGemini) {
    headers["x-goog-api-key"] = config.apiKey.trim();
  } else if (config.apiKey.trim()) {
    headers["Authorization"] = `Bearer ${config.apiKey.trim()}`;
  }
  const resp = await fetch(url, { headers });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} 拉取失败`);
  }
  const json = await resp.json();
  if (isGemini) {
    return ((json?.models ?? []) as { name?: string }[])
      .map((m) => String(m.name ?? "").replace(/^models\//, ""))
      .filter(Boolean)
      .sort();
  }
  return ((json?.data ?? []) as { id?: string }[])
    .map((m) => String(m.id ?? ""))
    .filter(Boolean)
    .sort();
}

export class AiChatStreamClient {
  private unlisten: UnlistenFn | null = null;
  private browserAbort: AbortController | null = null;
  private onEvent: (evt: AiStreamEvent) => void;

  constructor(onEvent: (evt: AiStreamEvent) => void) {
    this.onEvent = onEvent;
  }

  async start(request: AiChatRequest): Promise<void> {
    if (isTauriRuntime()) {
      if (!this.unlisten) {
        this.unlisten = await listen<AiStreamEvent>("ai:stream", (e) => {
          this.onEvent(e.payload);
        });
      }
      await invoke("start_ai_chat", { request });
      return;
    }

    // Browser preview SSE fallback (works with CORS-enabled endpoints like Ollama / Gemini / OpenRouter)
    this.stopBrowser();
    const ctrl = new AbortController();
    this.browserAbort = ctrl;
    void this.runBrowserStream(request, ctrl.signal);
  }

  async stop(requestId?: string): Promise<void> {
    if (isTauriRuntime()) {
      await invoke("stop_ai_chat", { requestId: requestId ?? null });
      return;
    }
    this.stopBrowser();
  }

  private stopBrowser(): void {
    if (this.browserAbort) {
      this.browserAbort.abort();
      this.browserAbort = null;
    }
  }

  private async runBrowserStream(req: AiChatRequest, signal: AbortSignal): Promise<void> {
    try {
      const base = req.config.baseUrl.trim().replace(/\/+$/, "");
      if (req.config.provider === "anthropic") {
        throw new Error("Anthropic 原生协议在浏览器受 CORS 限制，请在 Tauri 桌面端使用");
      }
      const isGemini = req.config.provider === "gemini";
      const cleanModel = req.config.model.trim().replace(/^models\//, "");
      const url = isGemini
        ? `${base}/models/${cleanModel}:streamGenerateContent?alt=sse`
        : base.endsWith("/chat/completions")
        ? base
        : `${base}/chat/completions`;
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (isGemini) {
        headers["x-goog-api-key"] = req.config.apiKey.trim();
      } else if (req.config.apiKey.trim()) {
        headers["Authorization"] = `Bearer ${req.config.apiKey.trim()}`;
      }

      const payload = isGemini
        ? {
            contents: req.messages
              .filter((m) => m.role !== "system")
              .map((m) => ({
                role: m.role === "assistant" ? "model" : "user",
                parts: [{ text: m.content }],
              })),
            ...(req.systemPrompt
              ? { systemInstruction: { parts: [{ text: req.systemPrompt }] } }
              : {}),
            generationConfig: {
              temperature: req.config.temperature,
              maxOutputTokens: req.config.maxTokens,
            },
          }
        : {
            model: req.config.model.trim(),
            messages: [
              ...(req.systemPrompt ? [{ role: "system", content: req.systemPrompt }] : []),
              ...req.messages,
            ],
            temperature: req.config.temperature,
            max_tokens: req.config.maxTokens,
            stream: true,
          };

      const resp = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const raw of lines) {
          const line = raw.trim();
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (!data || data === "[DONE]") {
            if (data === "[DONE]") {
              this.onEvent({
                requestId: req.requestId,
                delta: "",
                reasoningDelta: "",
                done: true,
                error: null,
              });
              return;
            }
            continue;
          }
          try {
            const j = JSON.parse(data);
            if (isGemini) {
              const parts = j?.candidates?.[0]?.content?.parts ?? [];
              for (const p of parts) {
                if (typeof p?.text === "string" && p.text) {
                  this.onEvent({
                    requestId: req.requestId,
                    delta: p.thought ? "" : p.text,
                    reasoningDelta: p.thought ? p.text : "",
                    done: false,
                    error: null,
                  });
                }
              }
            } else {
              const d = j?.choices?.[0]?.delta;
              const delta = typeof d?.content === "string" ? d.content : "";
              const reasoningDelta =
                typeof d?.reasoning_content === "string"
                  ? d.reasoning_content
                  : typeof d?.reasoning === "string"
                  ? d.reasoning
                  : "";
              if (delta || reasoningDelta) {
                this.onEvent({
                  requestId: req.requestId,
                  delta,
                  reasoningDelta,
                  done: false,
                  error: null,
                });
              }
            }
          } catch {
            // ignore partial SSE JSON
          }
        }
      }
      this.onEvent({
        requestId: req.requestId,
        delta: "",
        reasoningDelta: "",
        done: true,
        error: null,
      });
    } catch (err) {
      if ((err as Error)?.name === "AbortError") {
        this.onEvent({
          requestId: req.requestId,
          delta: "",
          reasoningDelta: "",
          done: true,
          error: null,
        });
        return;
      }
      this.onEvent({
        requestId: req.requestId,
        delta: "",
        reasoningDelta: "",
        done: true,
        error: `请求失败（浏览器预览可能受 CORS 限制，建议在 Tauri 桌面端使用）：${String(err)}`,
      });
    }
  }

  dispose(): void {
    this.stopBrowser();
    if (this.unlisten) {
      this.unlisten();
      this.unlisten = null;
    }
  }
}

// ---------------------------------------------------------------------------
// SQLite Persistence Bridge (Tauri Rust SQLite + Browser localStorage Fallback)
// ---------------------------------------------------------------------------
const BROWSER_DB_KEY = "gold_pulse_browser_ai_db_v2";

interface BrowserFallbackDb {
  profiles: AiModelProfile[];
  activeProfileId: string;
  includeMarketContext: boolean;
  sessions: AiSessionRecord[];
  messages: Record<string, AiMessageRecord[]>;
}

function readBrowserDb(): BrowserFallbackDb {
  try {
    const raw = localStorage.getItem(BROWSER_DB_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<BrowserFallbackDb>;
      return {
        profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
        activeProfileId: typeof parsed.activeProfileId === "string" ? parsed.activeProfileId : "",
        includeMarketContext: parsed.includeMarketContext !== false,
        sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
        messages: parsed.messages && typeof parsed.messages === "object" ? parsed.messages : {},
      };
    }
  } catch {
    // ignore
  }
  return {
    profiles: [],
    activeProfileId: "",
    includeMarketContext: true,
    sessions: [],
    messages: {},
  };
}

function writeBrowserDb(db: BrowserFallbackDb): void {
  try {
    localStorage.setItem(BROWSER_DB_KEY, JSON.stringify(db));
  } catch {
    // ignore
  }
}

export async function dbGetAiState(): Promise<AiPersistedState> {
  if (isTauriRuntime()) {
    return invoke<AiPersistedState>("db_get_ai_state");
  }
  const db = readBrowserDb();
  const sessions = db.sessions
    .map((s) => ({
      ...s,
      messageCount: (db.messages[s.id] ?? []).length,
    }))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  return {
    dbPath: "Browser LocalStorage (预览降级)",
    profiles: db.profiles,
    activeProfileId: db.activeProfileId,
    includeMarketContext: db.includeMarketContext,
    sessions,
  };
}

export async function dbSaveAiProfiles(
  profiles: AiModelProfile[],
  activeProfileId: string
): Promise<void> {
  const normalized = profiles.map((p) => ({
    ...p,
    presetId: p.presetId ?? "custom",
    customInstruction: p.customInstruction ?? "",
  }));
  if (isTauriRuntime()) {
    await invoke("db_save_ai_profiles", { profiles: normalized, activeProfileId });
    return;
  }
  const db = readBrowserDb();
  db.profiles = normalized;
  db.activeProfileId = activeProfileId;
  writeBrowserDb(db);
}

export async function dbSetAiSetting(key: string, value: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_set_ai_setting", { key, value });
    return;
  }
  const db = readBrowserDb();
  if (key === "include_market_context") {
    db.includeMarketContext = value !== "false";
  }
  writeBrowserDb(db);
}

export async function dbListSessions(): Promise<AiSessionRecord[]> {
  if (isTauriRuntime()) {
    return invoke<AiSessionRecord[]>("db_list_sessions");
  }
  const db = readBrowserDb();
  return db.sessions
    .map((s) => ({
      ...s,
      messageCount: (db.messages[s.id] ?? []).length,
    }))
    .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export async function dbGetSessionMessages(sessionId: string): Promise<AiMessageRecord[]> {
  if (isTauriRuntime()) {
    return invoke<AiMessageRecord[]>("db_get_session_messages", { sessionId });
  }
  const db = readBrowserDb();
  return (db.messages[sessionId] ?? []).slice().sort((a, b) => a.createdAtMs - b.createdAtMs);
}

export async function dbUpsertSession(session: AiSessionRecord): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_upsert_session", { session });
    return;
  }
  const db = readBrowserDb();
  const idx = db.sessions.findIndex((s) => s.id === session.id);
  if (idx >= 0) {
    db.sessions[idx] = { ...db.sessions[idx], ...session };
  } else {
    db.sessions.unshift(session);
  }
  writeBrowserDb(db);
}

export async function dbRenameSession(sessionId: string, title: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_rename_session", { sessionId, title });
    return;
  }
  const db = readBrowserDb();
  const found = db.sessions.find((s) => s.id === sessionId);
  if (found) {
    found.title = title.trim();
    writeBrowserDb(db);
  }
}

export async function dbDeleteSession(sessionId: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_delete_session", { sessionId });
    return;
  }
  const db = readBrowserDb();
  db.sessions = db.sessions.filter((s) => s.id !== sessionId);
  delete db.messages[sessionId];
  writeBrowserDb(db);
}

export async function dbClearAllSessions(): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_clear_all_sessions");
    return;
  }
  const db = readBrowserDb();
  db.sessions = [];
  db.messages = {};
  writeBrowserDb(db);
}

export async function dbSaveMessage(message: AiMessageRecord): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_save_message", { message });
    return;
  }
  const db = readBrowserDb();
  const arr = db.messages[message.sessionId] ?? [];
  const idx = arr.findIndex((m) => m.id === message.id);
  if (idx >= 0) arr[idx] = message;
  else arr.push(message);
  db.messages[message.sessionId] = arr;
  const sess = db.sessions.find((s) => s.id === message.sessionId);
  if (sess) {
    sess.updatedAtMs = Math.max(sess.updatedAtMs, Date.now(), message.createdAtMs);
    const preview = message.content.replace(/\s+/g, " ").trim().slice(0, 64);
    if (preview) sess.preview = preview;
    if (message.modelLabel) sess.modelLabel = message.modelLabel;
    sess.messageCount = arr.length;
  }
  writeBrowserDb(db);
}

export async function dbDeleteMessage(messageId: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_delete_message", { messageId });
    return;
  }
  const db = readBrowserDb();
  for (const sid of Object.keys(db.messages)) {
    db.messages[sid] = db.messages[sid].filter((m) => m.id !== messageId);
  }
  writeBrowserDb(db);
}

const BROWSER_PORTFOLIO_KEY = "gold_pulse_user_portfolio_v1";

function defaultPortfolioRecord(): UserPortfolio {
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

export async function dbGetPortfolio(): Promise<UserPortfolio> {
  if (isTauriRuntime()) {
    const raw = await invoke<UserPortfolio>("db_get_portfolio");
    return {
      ...defaultPortfolioRecord(),
      ...raw,
      domesticPremiumCnyG: Number.isFinite(raw?.domesticPremiumCnyG)
        ? raw.domesticPremiumCnyG
        : 0,
      autoPremium: typeof raw?.autoPremium === "boolean" ? raw.autoPremium : true,
      customFeeCnyG:
        raw?.customFeeCnyG !== null &&
        raw?.customFeeCnyG !== undefined &&
        Number.isFinite(Number(raw.customFeeCnyG))
          ? Number(raw.customFeeCnyG)
          : null,
      lots: Array.isArray(raw?.lots) ? raw.lots : [],
    };
  }
  try {
    const raw = localStorage.getItem(BROWSER_PORTFOLIO_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserPortfolio>;
      return {
        ...defaultPortfolioRecord(),
        ...parsed,
        domesticPremiumCnyG: Number.isFinite(parsed.domesticPremiumCnyG)
          ? Number(parsed.domesticPremiumCnyG)
          : 0,
        autoPremium: typeof parsed.autoPremium === "boolean" ? parsed.autoPremium : true,
        customFeeCnyG:
          parsed.customFeeCnyG !== null &&
          parsed.customFeeCnyG !== undefined &&
          Number.isFinite(Number(parsed.customFeeCnyG))
            ? Number(parsed.customFeeCnyG)
            : null,
        lots: Array.isArray(parsed.lots) ? parsed.lots : [],
      };
    }
  } catch {
    // ignore parse error
  }
  return defaultPortfolioRecord();
}

export async function dbSavePortfolio(portfolio: UserPortfolio): Promise<void> {
  const clean: UserPortfolio = {
    grams: Math.max(0, Number.isFinite(portfolio.grams) ? portfolio.grams : 0),
    avgCostCnyG: Math.max(0, Number.isFinite(portfolio.avgCostCnyG) ? portfolio.avgCostCnyG : 0),
    availableCashCny: Math.max(
      0,
      Number.isFinite(portfolio.availableCashCny) ? portfolio.availableCashCny : 0
    ),
    channel: portfolio.channel || "bank_acc",
    holdingHorizon: portfolio.holdingHorizon || "medium",
    note: portfolio.note ?? "",
    domesticPremiumCnyG: Number.isFinite(portfolio.domesticPremiumCnyG)
      ? Math.max(-100, Math.min(200, portfolio.domesticPremiumCnyG))
      : 0,
    autoPremium: typeof portfolio.autoPremium === "boolean" ? portfolio.autoPremium : true,
    customFeeCnyG:
      portfolio.customFeeCnyG !== null &&
      portfolio.customFeeCnyG !== undefined &&
      Number.isFinite(Number(portfolio.customFeeCnyG))
        ? Math.max(0, Math.min(200, Number(portfolio.customFeeCnyG)))
        : null,
    lots: Array.isArray(portfolio.lots) ? portfolio.lots.slice(0, 50) : [],
    updatedAtMs: Date.now(),
  };
  if (isTauriRuntime()) {
    await invoke("db_save_portfolio", { portfolio: clean });
    return;
  }
  try {
    localStorage.setItem(BROWSER_PORTFOLIO_KEY, JSON.stringify(clean));
  } catch {
    // ignore storage quota error
  }
}

// ---------------------------------------------------------------------------
// Desktop Native Integration (Titlebar Theme, Tray, Notifications)
// ---------------------------------------------------------------------------
export async function setNativeWindowTheme(theme: ThemeMode): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_window_theme", { theme });
  } catch {
    // ignore if unsupported platform
  }
}

export async function updateTrayQuote(text: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("update_tray_quote", { text });
  } catch {
    // ignore
  }
}

export async function setNativeCloseToTray(enabled: boolean): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("set_close_to_tray", { enabled });
  } catch {
    // ignore
  }
}

export async function sendDesktopNotification(title: string, body: string): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke("send_desktop_notification", { title, body });
    } catch {
      // ignore
    }
    return;
  }
  if (typeof Notification !== "undefined") {
    if (Notification.permission === "granted") {
      new Notification(title, { body });
    } else if (Notification.permission !== "denied") {
      void Notification.requestPermission().then((perm) => {
        if (perm === "granted") new Notification(title, { body });
      });
    }
  }
}

export async function getRuntimePlatform(): Promise<string> {
  if (isTauriRuntime()) {
    try {
      return await invoke<string>("get_runtime_platform");
    } catch {
      return "desktop";
    }
  }
  if (typeof navigator !== "undefined" && /iPhone|iPad|iPod/i.test(navigator.userAgent)) {
    return "ios";
  }
  return "web";
}

export async function checkAlertsOnce(source: FeedSource): Promise<BackgroundAlertCheckResult | null> {
  if (!isTauriRuntime()) return null;
  try {
    return await invoke<BackgroundAlertCheckResult>("check_alerts_once", { source });
  } catch {
    return null;
  }
}

/**
 * Cross-platform file export helper: uses iOS/mobile native Share Sheet (navigator.share)
 * when available on touch/mobile platforms, and standard Blob download on desktop.
 */
export async function exportTextFile(
  filename: string,
  content: string,
  mimeType: string
): Promise<boolean> {
  const isMobileUa =
    typeof navigator !== "undefined" && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);
  if (isMobileUa && typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      const file = new File([content], filename, { type: mimeType });
      if (typeof navigator.canShare === "function" && navigator.canShare({ files: [file] })) {
        await navigator.share({ title: filename, files: [file] });
        return true;
      }
      await navigator.share({ title: filename, text: content.slice(0, 4000) });
      return true;
    } catch {
      // user cancelled or share unsupported -> fall back to download
    }
  }
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return true;
}

// ---------------------------------------------------------------------------
// SQLite Multi-Alerts, Analysis Cache, Advisor Reports & Backup
// ---------------------------------------------------------------------------
const BROWSER_ALERTS_KEY = "gold_pulse_alerts_v1";
const BROWSER_CACHE_PREFIX = "gold_pulse_analysis_cache_v1_";
const BROWSER_ADVISOR_REPORTS_KEY = "gold_pulse_advisor_reports_v1";

export async function dbListAlerts(): Promise<PriceAlertRecord[]> {
  if (isTauriRuntime()) {
    return invoke<PriceAlertRecord[]>("db_list_alerts");
  }
  try {
    const raw = localStorage.getItem(BROWSER_ALERTS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as PriceAlertRecord[];
      if (Array.isArray(arr)) return arr;
    }
  } catch {
    // ignore
  }
  return [];
}

export async function dbUpsertAlert(alert: PriceAlertRecord): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_upsert_alert", { alert });
    return;
  }
  const list = await dbListAlerts();
  const idx = list.findIndex((a) => a.id === alert.id);
  if (idx >= 0) list[idx] = alert;
  else list.unshift(alert);
  try {
    localStorage.setItem(BROWSER_ALERTS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export async function dbDeleteAlert(id: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_delete_alert", { id });
    return;
  }
  const list = (await dbListAlerts()).filter((a) => a.id !== id);
  try {
    localStorage.setItem(BROWSER_ALERTS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export async function dbGetAnalysisCache(source: string): Promise<CachedAnalysisBundle | null> {
  if (isTauriRuntime()) {
    try {
      return await invoke<CachedAnalysisBundle | null>("db_get_analysis_cache", { source });
    } catch {
      return null;
    }
  }
  try {
    const raw = localStorage.getItem(`${BROWSER_CACHE_PREFIX}${source}`);
    if (raw) return JSON.parse(raw) as CachedAnalysisBundle;
  } catch {
    // ignore
  }
  return null;
}

export async function dbSaveAnalysisCache(source: string, bundle: AnalysisBundle): Promise<void> {
  if (isTauriRuntime()) {
    try {
      await invoke("db_save_analysis_cache", { source, bundle });
    } catch {
      // ignore
    }
    return;
  }
  try {
    const item: CachedAnalysisBundle = {
      source,
      updatedAtMs: bundle.fetchedAtMs || Date.now(),
      bundle,
    };
    localStorage.setItem(`${BROWSER_CACHE_PREFIX}${source}`, JSON.stringify(item));
  } catch {
    // ignore quota
  }
}

export async function dbListAdvisorReports(): Promise<AdvisorReportRecord[]> {
  if (isTauriRuntime()) {
    try {
      return await invoke<AdvisorReportRecord[]>("db_list_advisor_reports");
    } catch {
      return [];
    }
  }
  try {
    const raw = localStorage.getItem(BROWSER_ADVISOR_REPORTS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as AdvisorReportRecord[];
      if (Array.isArray(arr)) return arr;
    }
  } catch {
    // ignore
  }
  return [];
}

export async function dbSaveAdvisorReport(report: AdvisorReportRecord): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_save_advisor_report", { report });
    return;
  }
  const list = await dbListAdvisorReports();
  const idx = list.findIndex((r) => r.id === report.id);
  if (idx >= 0) list[idx] = report;
  else list.unshift(report);
  try {
    localStorage.setItem(BROWSER_ADVISOR_REPORTS_KEY, JSON.stringify(list.slice(0, 24)));
  } catch {
    // ignore
  }
}

export async function dbDeleteAdvisorReport(id: string): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_delete_advisor_report", { id });
    return;
  }
  const list = (await dbListAdvisorReports()).filter((r) => r.id !== id);
  try {
    localStorage.setItem(BROWSER_ADVISOR_REPORTS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export async function dbExportBackup(): Promise<AppBackupSnapshot> {
  if (isTauriRuntime()) {
    return invoke<AppBackupSnapshot>("db_export_backup");
  }
  const state = await dbGetAiState();
  const portfolio = await dbGetPortfolio();
  const alerts = await dbListAlerts();
  const advisorReports = await dbListAdvisorReports();
  return {
    version: 1,
    exportedAtMs: Date.now(),
    profiles: state.profiles,
    activeProfileId: state.activeProfileId,
    portfolio,
    alerts,
    advisorReports,
  };
}

export async function dbImportBackup(snapshot: AppBackupSnapshot): Promise<void> {
  if (isTauriRuntime()) {
    await invoke("db_import_backup", { snapshot });
    return;
  }
  if (Array.isArray(snapshot.profiles) && snapshot.profiles.length > 0) {
    await dbSaveAiProfiles(snapshot.profiles, snapshot.activeProfileId || snapshot.profiles[0].id);
  }
  if (snapshot.portfolio) {
    await dbSavePortfolio(snapshot.portfolio);
  }
  if (Array.isArray(snapshot.alerts)) {
    for (const a of snapshot.alerts) await dbUpsertAlert(a);
  }
  if (Array.isArray(snapshot.advisorReports)) {
    for (const r of snapshot.advisorReports) await dbSaveAdvisorReport(r);
  }
}
