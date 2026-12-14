use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KlinePoint {
    pub time: i64, // Unix timestamp in seconds
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeTick {
    pub source: String,
    pub symbol: String,
    pub price: f64,
    pub qty: f64,
    pub is_sell: bool,
    pub trade_time_ms: i64,
    pub recv_time_ms: i64,
    pub latency_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookQuote {
    pub source: String,
    pub bid: f64,
    pub bid_qty: f64,
    pub ask: f64,
    pub ask_qty: f64,
    pub spread: f64,
    pub recv_time_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ticker24h {
    pub source: String,
    pub last_price: f64,
    pub open_24h: f64,
    pub high_24h: f64,
    pub low_24h: f64,
    pub change_24h: f64,
    pub change_pct_24h: f64,
    pub volume_24h: f64,
    pub recv_time_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamStatus {
    pub state: String, // connecting | connected | reconnecting | error
    pub source: String,
    pub interval: String,
    pub endpoint: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FxRateResponse {
    pub pair: String,
    pub rate: f64,
    pub date: String,
    pub provider: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RichKlinePoint {
    pub time: i64,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
    pub quote_volume: f64,
    pub taker_buy_base: f64,
    pub taker_buy_quote: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderBookSnapshot {
    pub source: String,
    pub bid_notional: f64,
    pub ask_notional: f64,
    pub bid_qty_sum: f64,
    pub ask_qty_sum: f64,
    pub imbalance_ratio: f64, // -1.0 .. +1.0
    pub best_bid: f64,
    pub best_ask: f64,
    pub levels: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DerivativesSnapshot {
    pub inst_id: String,
    pub funding_rate: f64,
    pub next_funding_rate: Option<f64>,
    pub open_interest_oz: f64,
    pub open_interest_usd: f64,
    pub fetched_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossMarketPrice {
    pub paxg_price: f64,
    pub paxg_change_pct: f64,
    pub paxg_vol_usd: f64,
    pub xaut_price: f64,
    pub xaut_change_pct: f64,
    pub xaut_vol_usd: f64,
    pub spread_usd: f64, // paxg - xaut
    pub spread_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacroMetricPoint {
    pub id: String,
    pub label: String,
    pub value: f64,
    pub prev_value: f64,
    pub change: f64,
    pub change_pct: f64,
    pub unit: String,
    pub as_of: String,
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MacroSnapshot {
    #[serde(rename = "us10yYield")]
    pub us_10y_yield: Option<MacroMetricPoint>,
    #[serde(rename = "us2yYield")]
    pub us_2y_yield: Option<MacroMetricPoint>,
    #[serde(rename = "us10yRealYield")]
    pub us_10y_real_yield: Option<MacroMetricPoint>,
    #[serde(rename = "us10yBreakeven")]
    pub us_10y_breakeven: Option<MacroMetricPoint>,
    pub fed_funds_rate: Option<MacroMetricPoint>,
    #[serde(rename = "yieldSpread10y2y")]
    pub yield_spread_10y_2y: Option<MacroMetricPoint>,
    pub fed_balance_sheet: Option<MacroMetricPoint>,
    pub dxy_index: Option<MacroMetricPoint>,
    pub vix_index: Option<MacroMetricPoint>,
    pub silver_price: Option<MacroMetricPoint>,
    pub oil_price: Option<MacroMetricPoint>,
    pub gld_etf: Option<MacroMetricPoint>,
    pub gld_volume_ratio: Option<f64>,
    pub usd_cny: Option<MacroMetricPoint>,
    #[serde(rename = "usdFxBasket20dPct")]
    pub usd_fx_basket_20d_pct: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewsHeadline {
    pub id: String,
    pub title: String,
    pub summary: String,
    pub source: String,
    pub url: String,
    pub published_at_ms: i64,
    pub lang: String,
    pub feed_type: String, // "policy" | "news"
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceHealth {
    pub name: String,
    pub ok: bool,
    pub detail: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomesticGoldQuote {
    pub au9999_price: f64,
    pub au9999_change: f64,
    pub au9999_change_pct: f64,
    pub au9999_high: f64,
    pub au9999_low: f64,
    pub au9999_preclose: f64,
    pub au9999_status: String,
    pub au9999_updated_at_ms: i64,
    pub autd_price: f64,
    pub autd_change: f64,
    pub autd_change_pct: f64,
    pub autd_status: String,
    pub autd_updated_at_ms: i64,
    pub xau_spot_usd: f64,
    pub xau_change: f64,
    pub xau_change_pct: f64,
    pub xau_high: f64,
    pub xau_low: f64,
    pub xau_open: f64,
    pub xau_preclose: f64,
    pub xau_status: String,
    pub xau_updated_at_ms: i64,
    pub usd_cnh: f64,
    pub usd_cnh_change_pct: f64,
    pub usd_cny: f64,
    pub etf_518880_price: f64,
    pub etf_518880_change_pct: f64,
    pub etf_518880_turnover_cny: f64,
    pub etf_518880_status: String,
    pub etf_518880_updated_at_ms: i64,
    pub cn_etf_total_aum_yi: Option<f64>,
    pub cn_etf_total_tonnes: Option<f64>,
    pub cn_etf_volume_ratio: Option<f64>,
    pub spdr_gld_tonnes: Option<f64>,
    pub xau_at_sge_close: Option<f64>,
    pub fetched_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveMacroCalendarItem {
    pub id: String,
    pub title: String,
    pub country: String,
    pub importance: u8,
    pub scheduled_at_ms: i64,
    pub actual: String,
    pub forecast: String,
    pub previous: String,
    pub unit: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalysisBundle {
    pub fetched_at_ms: i64,
    pub source: String,
    #[serde(rename = "klines15m")]
    pub klines_15m: Vec<RichKlinePoint>,
    #[serde(rename = "klines1h")]
    pub klines_1h: Vec<RichKlinePoint>,
    #[serde(rename = "klines4h")]
    pub klines_4h: Vec<RichKlinePoint>,
    #[serde(rename = "klines1d")]
    pub klines_1d: Vec<RichKlinePoint>,
    #[serde(rename = "takerFlow1h")]
    pub taker_flow_1h: Vec<RichKlinePoint>,
    #[serde(rename = "takerFlow1d")]
    pub taker_flow_1d: Vec<RichKlinePoint>,
    pub orderbook: Option<OrderBookSnapshot>,
    pub cross_market: Option<CrossMarketPrice>,
    pub derivatives: Option<DerivativesSnapshot>,
    pub macro_data: MacroSnapshot,
    pub headlines: Vec<NewsHeadline>,
    pub source_health: Vec<SourceHealth>,
    #[serde(default)]
    pub domestic_market: Option<DomesticGoldQuote>,
    #[serde(default)]
    pub calendar_events: Vec<LiveMacroCalendarItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelConfig {
    pub provider: String, // "openai_compat" | "gemini" | "anthropic"
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub temperature: Option<f64>,
    pub max_tokens: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatMessage {
    pub role: String, // "user" | "assistant" | "system"
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiChatRequest {
    pub request_id: String,
    pub config: AiModelConfig,
    pub system_prompt: String,
    pub messages: Vec<AiChatMessage>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamEvent {
    pub request_id: String,
    pub delta: String,
    pub reasoning_delta: String,
    pub done: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub message: String,
    pub reply_preview: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelProfileRecord {
    pub id: String,
    pub name: String,
    pub preset_id: String,
    pub provider: String,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
    pub temperature: f64,
    pub max_tokens: u32,
    pub custom_instruction: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSessionRecord {
    pub id: String,
    pub title: String,
    pub preview: String,
    pub model_label: String,
    pub created_at_ms: i64,
    pub updated_at_ms: i64,
    pub message_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiMessageRecord {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    pub reasoning: String,
    pub created_at_ms: i64,
    pub model_label: String,
    pub with_context: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPersistedState {
    pub db_path: String,
    pub profiles: Vec<AiModelProfileRecord>,
    pub active_profile_id: String,
    pub include_market_context: bool,
    pub sessions: Vec<AiSessionRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortfolioTradeLot {
    pub id: String,
    pub side: String, // "buy" | "sell"
    pub grams: f64,
    pub price_cny_g: f64,
    pub note: String,
    pub created_at_ms: i64,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPortfolioRecord {
    pub grams: f64,
    pub avg_cost_cny_g: f64,
    pub available_cash_cny: f64,
    pub channel: String,         // "bank_acc" | "gold_etf" | "physical" | "spot"
    pub holding_horizon: String, // "short" | "medium" | "long"
    pub note: String,
    #[serde(default)]
    pub domestic_premium_cny_g: f64,
    #[serde(default = "default_true")]
    pub auto_premium: bool,
    #[serde(default)]
    pub custom_fee_cny_g: Option<f64>,
    pub lots: Vec<PortfolioTradeLot>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceAlertRecord {
    pub id: String,
    pub kind: String,      // "price" | "pct_move"
    pub direction: String, // "above" | "below" | "either"
    pub target_usd: f64,
    pub pct_threshold: f64,
    pub window_mins: u32,
    pub note: String,
    pub enabled: bool,
    pub triggered: bool,
    pub triggered_at_ms: Option<i64>,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdvisorReportRecord {
    pub id: String,
    pub model_label: String,
    pub price_cny_g: f64,
    pub grams: f64,
    pub avg_cost_cny_g: f64,
    pub content: String,
    pub reasoning: String,
    pub created_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CachedAnalysisBundle {
    pub source: String,
    pub updated_at_ms: i64,
    pub bundle: AnalysisBundle,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppBackupSnapshot {
    pub version: u32,
    pub exported_at_ms: i64,
    pub profiles: Vec<AiModelProfileRecord>,
    pub active_profile_id: String,
    pub portfolio: UserPortfolioRecord,
    pub alerts: Vec<PriceAlertRecord>,
    pub advisor_reports: Vec<AdvisorReportRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundAlertCheckResult {
    pub source: String,
    pub spot_price_usd: f64,
    pub checked_count: usize,
    pub triggered_ids: Vec<String>,
    pub checked_at_ms: i64,
}
