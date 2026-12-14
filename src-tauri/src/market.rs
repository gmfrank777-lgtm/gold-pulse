use crate::models::{
    BookQuote, DomesticGoldQuote, FxRateResponse, KlinePoint, StreamStatus, Ticker24h, TradeTick,
};
use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{async_runtime::JoinHandle, AppHandle, Emitter};
use tokio_tungstenite::{connect_async, tungstenite::Message};

pub struct StreamManager {
    active_task: Mutex<Option<JoinHandle<()>>>,
}

impl StreamManager {
    pub fn new() -> Self {
        Self {
            active_task: Mutex::new(None),
        }
    }

    pub fn start(&self, app: AppHandle, source: String, interval: String) {
        let mut guard = self.active_task.lock().expect("stream manager lock poisoned");
        if let Some(handle) = guard.take() {
            handle.abort();
        }

        let task = tauri::async_runtime::spawn(async move {
            run_stream_loop(app, source, interval).await;
        });
        *guard = Some(task);
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn parse_f64(val: Option<&Value>) -> Option<f64> {
    match val? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.parse::<f64>().ok(),
        _ => None,
    }
}

fn parse_i64(val: Option<&Value>) -> Option<i64> {
    match val? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.parse::<i64>().ok(),
        _ => None,
    }
}

fn interval_seconds(interval: &str) -> i64 {
    match interval {
        "1m" => 60,
        "5m" => 300,
        "15m" => 900,
        "1h" => 3600,
        "4h" => 14400,
        "1d" => 86400,
        _ => 60,
    }
}

fn okx_bar(interval: &str) -> &'static str {
    match interval {
        "1m" => "1m",
        "5m" => "5m",
        "15m" => "15m",
        "1h" => "1H",
        "4h" => "4H",
        "1d" => "1Dutc",
        _ => "1m",
    }
}

fn wscn_field_index(fields: &[Value], name: &str) -> Option<usize> {
    fields.iter().position(|v| v.as_str() == Some(name))
}

pub async fn fetch_wscn_klines(
    client: &reqwest::Client,
    prod_code: &str,
    interval: &str,
    limit: usize,
) -> Result<Vec<KlinePoint>, String> {
    let clamped = limit.clamp(10, 500);
    let period_secs = interval_seconds(interval);
    let url = format!(
        "https://api-ddc-wscn.awtmt.com/market/kline?prod_code={prod_code}&tick_count={clamped}&period_type={period_secs}&fields=tick_at,open_px,close_px,high_px,low_px,turnover_volume"
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("沪伦现货 K 线请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("沪伦现货 K 线 HTTP {}", resp.status()));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("沪伦现货 K 线解析失败: {e}"))?;
    let data = json
        .get("data")
        .ok_or_else(|| "沪伦现货 K 线返回无 data".to_string())?;
    let fields = data
        .get("fields")
        .and_then(|f| f.as_array())
        .ok_or_else(|| "沪伦现货 K 线无 fields".to_string())?;

    let i_open = wscn_field_index(fields, "open_px").ok_or("缺少 open_px")?;
    let i_close = wscn_field_index(fields, "close_px").ok_or("缺少 close_px")?;
    let i_high = wscn_field_index(fields, "high_px").ok_or("缺少 high_px")?;
    let i_low = wscn_field_index(fields, "low_px").ok_or("缺少 low_px")?;
    let i_vol = wscn_field_index(fields, "turnover_volume");
    let i_time = wscn_field_index(fields, "tick_at").ok_or("缺少 tick_at")?;

    let lines = data
        .get("candle")
        .and_then(|c| c.get(prod_code))
        .and_then(|p| p.get("lines"))
        .and_then(|l| l.as_array())
        .ok_or_else(|| format!("未获取到 {prod_code} K 线数据"))?;

    let mut out = Vec::with_capacity(lines.len());
    for row in lines {
        if let Some(arr) = row.as_array() {
            if let (Some(ts), Some(o), Some(h), Some(l), Some(c)) = (
                parse_i64(arr.get(i_time)),
                parse_f64(arr.get(i_open)),
                parse_f64(arr.get(i_high)),
                parse_f64(arr.get(i_low)),
                parse_f64(arr.get(i_close)),
            ) {
                if c > 0.0 {
                    let v = i_vol.and_then(|idx| parse_f64(arr.get(idx))).unwrap_or(0.0);
                    out.push(KlinePoint {
                        time: ts,
                        open: o,
                        high: h,
                        low: l,
                        close: c,
                        volume: v,
                    });
                }
            }
        }
    }
    if out.is_empty() {
        return Err(format!("{prod_code} K 线为空"));
    }
    out.sort_by_key(|k| k.time);
    out.dedup_by_key(|k| k.time);
    Ok(out)
}

pub async fn fetch_domestic_gold_quote_with_client(
    client: &reqwest::Client,
) -> Result<DomesticGoldQuote, String> {
    let url = "https://api-ddc-wscn.awtmt.com/market/real?prod_code=XAUUSD.OTC,AU9999.SGE,AUTD.SGE,USDCNH.OTC,USDCNY.OTC,518880.SS&fields=prod_name,last_px,px_change,px_change_rate,high_px,low_px,open_px,preclose_px,update_time,trade_status,turnover_volume,turnover_value";
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("国内金价快照请求失败: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("国内金价快照 HTTP {}", resp.status()));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("国内金价快照解析失败: {e}"))?;
    let data = json
        .get("data")
        .ok_or_else(|| "国内金价快照缺少 data".to_string())?;
    let fields = data
        .get("fields")
        .and_then(|f| f.as_array())
        .ok_or_else(|| "国内金价快照缺少 fields".to_string())?;
    let snap = data
        .get("snapshot")
        .and_then(|s| s.as_object())
        .ok_or_else(|| "国内金价快照缺少 snapshot".to_string())?;

    let i_last = wscn_field_index(fields, "last_px").unwrap_or(1);
    let i_chg = wscn_field_index(fields, "px_change").unwrap_or(2);
    let i_pct = wscn_field_index(fields, "px_change_rate").unwrap_or(3);
    let i_high = wscn_field_index(fields, "high_px").unwrap_or(4);
    let i_low = wscn_field_index(fields, "low_px").unwrap_or(5);
    let i_open = wscn_field_index(fields, "open_px").unwrap_or(6);
    let i_pre = wscn_field_index(fields, "preclose_px").unwrap_or(7);
    let i_time = wscn_field_index(fields, "update_time").unwrap_or(8);
    let i_status = wscn_field_index(fields, "trade_status").unwrap_or(9);
    let i_val = wscn_field_index(fields, "turnover_value").unwrap_or(11);

    let mut q = DomesticGoldQuote {
        fetched_at_ms: now_ms(),
        ..Default::default()
    };

    if let Some(arr) = snap.get("XAUUSD.OTC").and_then(|v| v.as_array()) {
        q.xau_spot_usd = parse_f64(arr.get(i_last)).unwrap_or(0.0);
        q.xau_change = parse_f64(arr.get(i_chg)).unwrap_or(0.0);
        q.xau_change_pct = parse_f64(arr.get(i_pct)).unwrap_or(0.0);
        q.xau_high = parse_f64(arr.get(i_high)).unwrap_or(q.xau_spot_usd);
        q.xau_low = parse_f64(arr.get(i_low)).unwrap_or(q.xau_spot_usd);
        q.xau_open = parse_f64(arr.get(i_open)).unwrap_or(q.xau_spot_usd);
        q.xau_preclose = parse_f64(arr.get(i_pre)).unwrap_or(q.xau_open);
        q.xau_updated_at_ms = parse_i64(arr.get(i_time)).unwrap_or(0) * 1000;
        q.xau_status = arr
            .get(i_status)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }

    if let Some(arr) = snap.get("AU9999.SGE").and_then(|v| v.as_array()) {
        q.au9999_price = parse_f64(arr.get(i_last)).unwrap_or(0.0);
        q.au9999_change = parse_f64(arr.get(i_chg)).unwrap_or(0.0);
        q.au9999_change_pct = parse_f64(arr.get(i_pct)).unwrap_or(0.0);
        q.au9999_high = parse_f64(arr.get(i_high)).unwrap_or(q.au9999_price);
        q.au9999_low = parse_f64(arr.get(i_low)).unwrap_or(q.au9999_price);
        q.au9999_preclose = parse_f64(arr.get(i_pre)).unwrap_or(q.au9999_price);
        q.au9999_updated_at_ms = parse_i64(arr.get(i_time)).unwrap_or(0) * 1000;
        q.au9999_status = arr
            .get(i_status)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }

    if let Some(arr) = snap.get("AUTD.SGE").and_then(|v| v.as_array()) {
        q.autd_price = parse_f64(arr.get(i_last)).unwrap_or(0.0);
        q.autd_change = parse_f64(arr.get(i_chg)).unwrap_or(0.0);
        q.autd_change_pct = parse_f64(arr.get(i_pct)).unwrap_or(0.0);
        q.autd_updated_at_ms = parse_i64(arr.get(i_time)).unwrap_or(0) * 1000;
        q.autd_status = arr
            .get(i_status)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }

    if let Some(arr) = snap.get("USDCNH.OTC").and_then(|v| v.as_array()) {
        q.usd_cnh = parse_f64(arr.get(i_last)).unwrap_or(0.0);
        q.usd_cnh_change_pct = parse_f64(arr.get(i_pct)).unwrap_or(0.0);
    }

    if let Some(arr) = snap.get("USDCNY.OTC").and_then(|v| v.as_array()) {
        q.usd_cny = parse_f64(arr.get(i_last)).unwrap_or(0.0);
    }
    if q.usd_cnh <= 0.0 && q.usd_cny > 0.0 {
        q.usd_cnh = q.usd_cny;
    }
    if q.usd_cny <= 0.0 && q.usd_cnh > 0.0 {
        q.usd_cny = q.usd_cnh;
    }

    if let Some(arr) = snap.get("518880.SS").and_then(|v| v.as_array()) {
        q.etf_518880_price = parse_f64(arr.get(i_last)).unwrap_or(0.0);
        q.etf_518880_change_pct = parse_f64(arr.get(i_pct)).unwrap_or(0.0);
        q.etf_518880_turnover_cny = parse_f64(arr.get(i_val)).unwrap_or(0.0);
        q.etf_518880_updated_at_ms = parse_i64(arr.get(i_time)).unwrap_or(0) * 1000;
        q.etf_518880_status = arr
            .get(i_status)
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
    }

    if (q.au9999_status == "TRADE" || q.autd_status == "TRADE") && q.xau_spot_usd > 100.0 {
        q.xau_at_sge_close = Some(q.xau_spot_usd);
    }

    if q.xau_spot_usd <= 100.0 && q.au9999_price <= 50.0 {
        return Err("国内与现货金价快照无效".to_string());
    }

    Ok(q)
}

pub async fn fetch_domestic_gold_quote() -> Result<DomesticGoldQuote, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("GoldPulseTauri/0.1")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let mut q = fetch_domestic_gold_quote_with_client(&client).await?;
    if q.xau_at_sge_close.is_none() {
        let sge_ts_sec = (q.au9999_updated_at_ms.max(q.autd_updated_at_ms)) / 1000;
        if sge_ts_sec > 0 {
            if let Ok(klines) = fetch_wscn_klines(&client, "XAUUSD.OTC", "15m", 120).await {
                if let Some(bar) = klines
                    .iter()
                    .rev()
                    .find(|k| k.time <= sge_ts_sec + 900)
                    .or_else(|| klines.last())
                {
                    q.xau_at_sge_close = Some(bar.close);
                }
            }
        }
    }
    Ok(q)
}

pub async fn fetch_spot_price_usd(source: &str) -> Result<f64, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("GoldPulseTauri/0.1")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    if source == "sge_spot" {
        if let Ok(q) = fetch_domestic_gold_quote_with_client(&client).await {
            if q.xau_spot_usd > 100.0 {
                return Ok(q.xau_spot_usd);
            }
        }
    }

    if source == "okx" {
        if let Ok(resp) = client
            .get("https://www.okx.com/api/v5/market/ticker?instId=XAUT-USDT")
            .send()
            .await
        {
            if let Ok(json) = resp.json::<Value>().await {
                if let Some(px) = json
                    .get("data")
                    .and_then(|d| d.as_array())
                    .and_then(|a| a.first())
                    .and_then(|item| parse_f64(item.get("last")))
                    .filter(|v| v.is_finite() && *v > 100.0)
                {
                    return Ok(px);
                }
            }
        }
    } else {
        let endpoints = [
            "https://data-api.binance.vision/api/v3/ticker/price?symbol=PAXGUSDT",
            "https://api.binance.com/api/v3/ticker/price?symbol=PAXGUSDT",
        ];
        for url in endpoints {
            if let Ok(resp) = client.get(url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<Value>().await {
                        if let Some(px) =
                            parse_f64(json.get("price")).filter(|v| v.is_finite() && *v > 100.0)
                        {
                            return Ok(px);
                        }
                    }
                }
            }
        }
    }

    // Domestic direct-connect fallback so alerts never fail without overseas proxy
    if let Ok(q) = fetch_domestic_gold_quote_with_client(&client).await {
        if q.xau_spot_usd > 100.0 {
            return Ok(q.xau_spot_usd);
        }
    }
    Err("实时金价获取失败，请检查网络连接".to_string())
}

pub async fn fetch_history_klines(
    source: &str,
    interval: &str,
    limit: usize,
) -> Result<Vec<KlinePoint>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .user_agent("GoldPulseTauri/0.1")
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let clamped_limit = limit.clamp(30, 500);

    match source {
        "sge_spot" => fetch_wscn_klines(&client, "XAUUSD.OTC", interval, clamped_limit).await,
        "okx" => {
            let bar = okx_bar(interval);
            let okx_limit = clamped_limit.min(300);
            let endpoints = [
                format!(
                    "https://www.okx.com/api/v5/market/candles?instId=XAUT-USDT&bar={bar}&limit={okx_limit}"
                ),
                format!(
                    "https://aws.okx.com/api/v5/market/candles?instId=XAUT-USDT&bar={bar}&limit={okx_limit}"
                ),
            ];
            let mut last_err = String::new();
            for url in endpoints {
                match client.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        match resp.json::<Value>().await {
                            Ok(json) => {
                                if let Some(rows) = json.get("data").and_then(|d| d.as_array()) {
                                    let mut out = Vec::with_capacity(rows.len());
                                    for row in rows {
                                        if let Some(arr) = row.as_array() {
                                            if let (Some(ts), Some(o), Some(h), Some(l), Some(c), Some(v)) = (
                                                parse_i64(arr.first()),
                                                parse_f64(arr.get(1)),
                                                parse_f64(arr.get(2)),
                                                parse_f64(arr.get(3)),
                                                parse_f64(arr.get(4)),
                                                parse_f64(arr.get(5)),
                                            ) {
                                                out.push(KlinePoint {
                                                    time: ts / 1000,
                                                    open: o,
                                                    high: h,
                                                    low: l,
                                                    close: c,
                                                    volume: v,
                                                });
                                            }
                                        }
                                    }
                                    if !out.is_empty() {
                                        out.sort_by_key(|k| k.time);
                                        out.dedup_by_key(|k| k.time);
                                        return Ok(out);
                                    }
                                    last_err = "OKX 返回 K 线为空".to_string();
                                } else {
                                    last_err = "OKX 返回数据为空".to_string();
                                }
                            }
                            Err(e) => last_err = format!("响应解析失败: {e}"),
                        }
                    }
                    Ok(resp) => last_err = format!("HTTP {}", resp.status()),
                    Err(e) => last_err = e.to_string(),
                }
            }
            Err(format!("OKX 历史接口连接失败 ({last_err})"))
        }
        _ => {
            let endpoints = [
                format!("https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval={interval}&limit={clamped_limit}"),
                format!("https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval={interval}&limit={clamped_limit}"),
            ];

            let mut last_err = String::new();
            for url in endpoints {
                match client.get(&url).send().await {
                    Ok(resp) if resp.status().is_success() => {
                        let json: Value = resp
                            .json()
                            .await
                            .map_err(|e| format!("Binance 响应解析失败: {e}"))?;
                        let rows = json
                            .as_array()
                            .ok_or_else(|| "Binance K线格式异常".to_string())?;
                        let mut out = Vec::with_capacity(rows.len());
                        for row in rows {
                            if let Some(arr) = row.as_array() {
                                if let (Some(ts), Some(o), Some(h), Some(l), Some(c), Some(v)) = (
                                    parse_i64(arr.first()),
                                    parse_f64(arr.get(1)),
                                    parse_f64(arr.get(2)),
                                    parse_f64(arr.get(3)),
                                    parse_f64(arr.get(4)),
                                    parse_f64(arr.get(5)),
                                ) {
                                    out.push(KlinePoint {
                                        time: ts / 1000,
                                        open: o,
                                        high: h,
                                        low: l,
                                        close: c,
                                        volume: v,
                                    });
                                }
                            }
                        }
                        out.sort_by_key(|k| k.time);
                        out.dedup_by_key(|k| k.time);
                        return Ok(out);
                    }
                    Ok(resp) => {
                        last_err = format!("HTTP {}", resp.status());
                    }
                    Err(e) => {
                        last_err = e.to_string();
                    }
                }
            }
            Err(format!("Binance 历史 K 线获取失败: {last_err}"))
        }
    }
}

pub async fn fetch_usd_cny_rate() -> FxRateResponse {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("GoldPulseTauri/0.1")
        .build();

    if let Ok(client) = client {
        // 1. Primary: Real-time intraday offshore/onshore RMB rate (direct China access, sub-100ms)
        if let Ok(q) = fetch_domestic_gold_quote_with_client(&client).await {
            let rate = if q.usd_cnh > 4.0 { q.usd_cnh } else { q.usd_cny };
            if (4.5..=12.0).contains(&rate) {
                return FxRateResponse {
                    pair: "USD/CNH".to_string(),
                    rate,
                    date: "实时".to_string(),
                    provider: "实时离岸汇率".to_string(),
                };
            }
        }

        // 2. Fallback: ECB daily reference rate
        if let Ok(resp) = client
            .get("https://api.frankfurter.dev/v1/latest?base=USD&symbols=CNY")
            .send()
            .await
        {
            if let Ok(json) = resp.json::<Value>().await {
                if let Some(rate) = json
                    .get("rates")
                    .and_then(|r| r.get("CNY"))
                    .and_then(|v| v.as_f64())
                {
                    let date = json
                        .get("date")
                        .and_then(|d| d.as_str())
                        .unwrap_or("")
                        .to_string();
                    return FxRateResponse {
                        pair: "USD/CNY".to_string(),
                        rate,
                        date,
                        provider: "ECB 参考汇率".to_string(),
                    };
                }
            }
        }
    }

    FxRateResponse {
        pair: "USD/CNH".to_string(),
        rate: 7.15,
        date: "fallback".to_string(),
        provider: "离线默认".to_string(),
    }
}

fn emit_status(app: &AppHandle, state: &str, source: &str, interval: &str, endpoint: &str, msg: &str) {
    let _ = app.emit(
        "gold:status",
        StreamStatus {
            state: state.to_string(),
            source: source.to_string(),
            interval: interval.to_string(),
            endpoint: endpoint.to_string(),
            message: msg.to_string(),
        },
    );
}

struct AbortOnDrop(JoinHandle<()>);

impl Drop for AbortOnDrop {
    fn drop(&mut self) {
        self.0.abort();
    }
}

async fn run_stream_loop(app: AppHandle, source: String, interval: String) {
    // Background domestic benchmark watcher when running 24h PAXG/XAUT streams,
    // so SGE Au99.99, 518880 ETF, and live USD/CNH stay updated across all modes.
    let _bg_guard = if source != "sge_spot" {
        let app_bg = app.clone();
        Some(AbortOnDrop(tauri::async_runtime::spawn(async move {
            let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_secs(6))
                .user_agent("GoldPulseTauri/0.1")
                .build()
            else {
                return;
            };
            let mut cached_close_xau: Option<f64> = None;
            let mut ticker = tokio::time::interval(Duration::from_secs(8));
            loop {
                ticker.tick().await;
                if let Ok(mut q) = fetch_domestic_gold_quote_with_client(&client).await {
                    if q.xau_at_sge_close.is_some() {
                        cached_close_xau = q.xau_at_sge_close;
                    } else if cached_close_xau.is_none() {
                        let sge_ts_sec = (q.au9999_updated_at_ms.max(q.autd_updated_at_ms)) / 1000;
                        if sge_ts_sec > 0 {
                            if let Ok(kl) = fetch_wscn_klines(&client, "XAUUSD.OTC", "15m", 120).await {
                                cached_close_xau = kl
                                    .iter()
                                    .rev()
                                    .find(|k| k.time <= sge_ts_sec + 900)
                                    .or_else(|| kl.last())
                                    .map(|k| k.close);
                            }
                        }
                    }
                    if q.xau_at_sge_close.is_none() {
                        q.xau_at_sge_close = cached_close_xau;
                    }
                    let _ = app_bg.emit("gold:domestic", q);
                }
            }
        })))
    } else {
        None
    };

    let mut attempt: u32 = 0;

    loop {
        let backoff = (1u64 << attempt.min(3)).min(8);
        let result = if source == "sge_spot" {
            run_sge_spot_stream(&app, &interval).await
        } else if source == "okx" {
            run_okx_stream(&app, &interval).await
        } else {
            run_binance_stream(&app, &interval, attempt % 2 == 1).await
        };

        attempt = attempt.saturating_add(1);
        let err_msg = match result {
            Ok(()) => "连接被对端关闭，正在自动重连...".to_string(),
            Err(e) => format!("连接中断 ({e})，{backoff}s 后重连..."),
        };

        emit_status(
            &app,
            "reconnecting",
            &source,
            &interval,
            "",
            &err_msg,
        );
        tokio::time::sleep(Duration::from_secs(backoff)).await;
    }
}

async fn run_sge_spot_stream(app: &AppHandle, interval: &str) -> Result<(), String> {
    let endpoint = "沪伦现货直连 (伦敦金 XAU/USD · 上海金 Au99.99 · USD/CNH)";
    emit_status(
        app,
        "connecting",
        "sge_spot",
        interval,
        endpoint,
        "正在连接沪伦现货与上海金实时行情...",
    );

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .user_agent("GoldPulseTauri/0.1")
        .build()
        .map_err(|e| format!("HTTP 初始化失败: {e}"))?;

    let bucket_secs = interval_seconds(interval);
    let mut active_candle: Option<KlinePoint> = None;
    let mut cached_close_xau: Option<f64> = None;
    let mut last_xau_px: f64 = 0.0;
    let mut connected_emitted = false;
    let mut consecutive_failures = 0u32;
    let mut poll_timer = tokio::time::interval(Duration::from_millis(2500));

    loop {
        poll_timer.tick().await;
        let t0 = now_ms();
        match fetch_domestic_gold_quote_with_client(&client).await {
            Ok(mut q) => {
                let rtt_ms = (now_ms() - t0).clamp(5, 10_000);
                consecutive_failures = 0;

                if q.xau_at_sge_close.is_some() {
                    cached_close_xau = q.xau_at_sge_close;
                } else if cached_close_xau.is_none() {
                    let sge_ts_sec = (q.au9999_updated_at_ms.max(q.autd_updated_at_ms)) / 1000;
                    if sge_ts_sec > 0 {
                        if let Ok(kl) = fetch_wscn_klines(&client, "XAUUSD.OTC", "15m", 120).await {
                            cached_close_xau = kl
                                .iter()
                                .rev()
                                .find(|k| k.time <= sge_ts_sec + 900)
                                .or_else(|| kl.last())
                                .map(|k| k.close);
                        }
                    }
                }
                if q.xau_at_sge_close.is_none() {
                    q.xau_at_sge_close = cached_close_xau;
                }

                if !connected_emitted {
                    connected_emitted = true;
                    let mode_msg = if q.xau_status == "TRADE" {
                        "已连接沪伦现货直连 · 实时追踪上海金与国际现货"
                    } else {
                        "当前处于周末/国际休市时段 · 展示最新收盘快照（可切换 24H 先行源）"
                    };
                    emit_status(app, "connected", "sge_spot", interval, endpoint, mode_msg);
                }

                let px = q.xau_spot_usd;
                let recv = q.fetched_at_ms;
                let _ = app.emit("gold:domestic", q.clone());

                if px > 100.0 {
                    let half_spread = 0.18;
                    let _ = app.emit(
                        "gold:book",
                        BookQuote {
                            source: "sge_spot".to_string(),
                            bid: px - half_spread,
                            bid_qty: 50.0,
                            ask: px + half_spread,
                            ask_qty: 50.0,
                            spread: half_spread * 2.0,
                            recv_time_ms: recv,
                        },
                    );

                    let _ = app.emit(
                        "gold:ticker",
                        Ticker24h {
                            source: "sge_spot".to_string(),
                            last_price: px,
                            open_24h: if q.xau_preclose > 0.0 {
                                q.xau_preclose
                            } else {
                                q.xau_open
                            },
                            high_24h: q.xau_high.max(px),
                            low_24h: if q.xau_low > 0.0 {
                                q.xau_low.min(px)
                            } else {
                                px
                            },
                            change_24h: q.xau_change,
                            change_pct_24h: q.xau_change_pct,
                            volume_24h: if q.au9999_price > 0.0 && q.etf_518880_turnover_cny > 0.0 {
                                // Convert 518880 turnover into equivalent troy ounces for intuitive liquidity display
                                (q.etf_518880_turnover_cny / q.au9999_price) / 31.1034768
                            } else {
                                0.0
                            },
                            recv_time_ms: recv,
                        },
                    );

                    let is_changed = (px - last_xau_px).abs() >= 0.005;
                    if is_changed || last_xau_px <= 0.0 {
                        let is_sell = last_xau_px > 0.0 && px < last_xau_px;
                        last_xau_px = px;
                        let _ = app.emit(
                            "gold:trade",
                            TradeTick {
                                source: "sge_spot".to_string(),
                                symbol: "XAU/USD".to_string(),
                                price: px,
                                qty: 1.0,
                                is_sell,
                                trade_time_ms: if q.xau_updated_at_ms > 0 {
                                    q.xau_updated_at_ms
                                } else {
                                    recv
                                },
                                recv_time_ms: recv,
                                latency_ms: rtt_ms,
                            },
                        );
                        if q.xau_status == "TRADE" {
                            update_synthetic_candle(
                                app,
                                &mut active_candle,
                                recv,
                                px,
                                0.0,
                                bucket_secs,
                            );
                        }
                    }
                }
            }
            Err(e) => {
                consecutive_failures += 1;
                if consecutive_failures >= 3 {
                    return Err(e);
                }
            }
        }
    }
}

async fn run_binance_stream(
    app: &AppHandle,
    interval: &str,
    use_backup_host: bool,
) -> Result<(), String> {
    let host = if use_backup_host {
        "wss://stream.binance.com:9443"
    } else {
        "wss://data-stream.binance.vision"
    };
    let endpoint = format!(
        "{host}/stream?streams=paxgusdt@bookTicker/paxgusdt@aggTrade/paxgusdt@ticker/paxgusdt@kline_{interval}"
    );

    emit_status(app, "connecting", "binance", interval, host, "正在连接 Binance 公共行情流...");

    let (ws_stream, _) = connect_async(&endpoint)
        .await
        .map_err(|e| format!("握手失败: {e}"))?;

    emit_status(
        app,
        "connected",
        "binance",
        interval,
        host,
        "已连接 Binance PAXG/USDT 毫秒级 WebSocket",
    );

    let (mut write, mut read) = ws_stream.split();

    while let Some(frame) = read.next().await {
        match frame {
            Ok(Message::Text(text)) => {
                handle_binance_message(app, &text);
            }
            Ok(Message::Ping(payload)) => {
                if let Err(e) = write.send(Message::Pong(payload)).await {
                    return Err(format!("Pong 发送失败: {e}"));
                }
            }
            Ok(Message::Close(_)) => return Ok(()),
            Err(e) => return Err(format!("读取失败: {e}")),
            _ => {}
        }
    }

    Ok(())
}

fn handle_binance_message(app: &AppHandle, raw: &str) {
    let Ok(json) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let Some(stream) = json.get("stream").and_then(|s| s.as_str()) else {
        return;
    };
    let Some(data) = json.get("data") else {
        return;
    };
    let recv = now_ms();

    if stream.ends_with("@bookTicker") {
        if let (Some(bid), Some(bid_qty), Some(ask), Some(ask_qty)) = (
            parse_f64(data.get("b")),
            parse_f64(data.get("B")),
            parse_f64(data.get("a")),
            parse_f64(data.get("A")),
        ) {
            let _ = app.emit(
                "gold:book",
                BookQuote {
                    source: "binance".to_string(),
                    bid,
                    bid_qty,
                    ask,
                    ask_qty,
                    spread: (ask - bid).max(0.0),
                    recv_time_ms: recv,
                },
            );
        }
    } else if stream.ends_with("@aggTrade") {
        if let (Some(price), Some(qty), Some(trade_time)) = (
            parse_f64(data.get("p")),
            parse_f64(data.get("q")),
            parse_i64(data.get("T")).or_else(|| parse_i64(data.get("E"))),
        ) {
            let is_sell = data.get("m").and_then(|v| v.as_bool()).unwrap_or(false);
            let latency_ms = (recv - trade_time).clamp(0, 60_000);
            let _ = app.emit(
                "gold:trade",
                TradeTick {
                    source: "binance".to_string(),
                    symbol: "PAXG/USDT".to_string(),
                    price,
                    qty,
                    is_sell,
                    trade_time_ms: trade_time,
                    recv_time_ms: recv,
                    latency_ms,
                },
            );
        }
    } else if stream.ends_with("@ticker") {
        if let (Some(last), Some(open), Some(high), Some(low), Some(chg), Some(pct), Some(vol)) = (
            parse_f64(data.get("c")),
            parse_f64(data.get("o")),
            parse_f64(data.get("h")),
            parse_f64(data.get("l")),
            parse_f64(data.get("p")),
            parse_f64(data.get("P")),
            parse_f64(data.get("v")),
        ) {
            let _ = app.emit(
                "gold:ticker",
                Ticker24h {
                    source: "binance".to_string(),
                    last_price: last,
                    open_24h: open,
                    high_24h: high,
                    low_24h: low,
                    change_24h: chg,
                    change_pct_24h: pct,
                    volume_24h: vol,
                    recv_time_ms: recv,
                },
            );
        }
    } else if stream.contains("@kline_") {
        if let Some(k) = data.get("k") {
            if let (Some(t), Some(o), Some(h), Some(l), Some(c), Some(v)) = (
                parse_i64(k.get("t")),
                parse_f64(k.get("o")),
                parse_f64(k.get("h")),
                parse_f64(k.get("l")),
                parse_f64(k.get("c")),
                parse_f64(k.get("v")),
            ) {
                let _ = app.emit(
                    "gold:kline",
                    KlinePoint {
                        time: t / 1000,
                        open: o,
                        high: h,
                        low: l,
                        close: c,
                        volume: v,
                    },
                );
            }
        }
    }
}

async fn run_okx_stream(app: &AppHandle, interval: &str) -> Result<(), String> {
    let endpoint = "wss://ws.okx.com/ws/v5/public";
    emit_status(app, "connecting", "okx", interval, endpoint, "正在连接 OKX 公共行情流...");

    let (ws_stream, _) = connect_async(endpoint)
        .await
        .map_err(|e| format!("握手失败: {e}"))?;

    let (mut write, mut read) = ws_stream.split();

    let sub_msg = serde_json::json!({
        "op": "subscribe",
        "args": [
            { "channel": "tickers", "instId": "XAUT-USDT" },
            { "channel": "trades", "instId": "XAUT-USDT" }
        ]
    });

    write
        .send(Message::Text(sub_msg.to_string().into()))
        .await
        .map_err(|e| format!("订阅发送失败: {e}"))?;

    emit_status(
        app,
        "connected",
        "okx",
        interval,
        endpoint,
        "已连接 OKX XAUT/USDT 毫秒级 WebSocket",
    );

    let bucket_secs = interval_seconds(interval);
    let mut active_candle: Option<KlinePoint> = None;
    let mut heartbeat = tokio::time::interval(Duration::from_secs(20));

    loop {
        tokio::select! {
            _ = heartbeat.tick() => {
                if let Err(e) = write.send(Message::Text("ping".into())).await {
                    return Err(format!("心跳发送失败: {e}"));
                }
            }
            maybe_frame = read.next() => {
                match maybe_frame {
                    Some(Ok(Message::Text(text))) => {
                        if text == "pong" {
                            continue;
                        }
                        handle_okx_message(app, &text, bucket_secs, &mut active_candle);
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        if let Err(e) = write.send(Message::Pong(payload)).await {
                            return Err(format!("Pong 发送失败: {e}"));
                        }
                    }
                    Some(Ok(Message::Close(_))) | None => return Ok(()),
                    Some(Err(e)) => return Err(format!("读取失败: {e}")),
                    _ => {}
                }
            }
        }
    }
}

fn update_synthetic_candle(
    app: &AppHandle,
    active: &mut Option<KlinePoint>,
    ts_ms: i64,
    price: f64,
    qty: f64,
    bucket_secs: i64,
) {
    let bucket_time = (ts_ms / 1000 / bucket_secs) * bucket_secs;
    let point = match active {
        Some(c) if c.time == bucket_time => {
            c.high = c.high.max(price);
            c.low = c.low.min(price);
            c.close = price;
            c.volume += qty;
            // Emit incremental trade volume delta so frontend accumulates cleanly without double-counting
            KlinePoint {
                time: c.time,
                open: c.open,
                high: c.high,
                low: c.low,
                close: c.close,
                volume: qty,
            }
        }
        _ => {
            let fresh = KlinePoint {
                time: bucket_time,
                open: price,
                high: price,
                low: price,
                close: price,
                volume: qty,
            };
            *active = Some(fresh.clone());
            fresh
        }
    };
    let _ = app.emit("gold:kline", point);
}

fn handle_okx_message(
    app: &AppHandle,
    raw: &str,
    bucket_secs: i64,
    active_candle: &mut Option<KlinePoint>,
) {
    let Ok(json) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    let Some(channel) = json
        .get("arg")
        .and_then(|a| a.get("channel"))
        .and_then(|c| c.as_str())
    else {
        return;
    };
    let Some(items) = json.get("data").and_then(|d| d.as_array()) else {
        return;
    };
    let recv = now_ms();

    if channel == "tickers" {
        for item in items {
            if let (Some(bid), Some(bid_qty), Some(ask), Some(ask_qty)) = (
                parse_f64(item.get("bidPx")),
                parse_f64(item.get("bidSz")),
                parse_f64(item.get("askPx")),
                parse_f64(item.get("askSz")),
            ) {
                let _ = app.emit(
                    "gold:book",
                    BookQuote {
                        source: "okx".to_string(),
                        bid,
                        bid_qty,
                        ask,
                        ask_qty,
                        spread: (ask - bid).max(0.0),
                        recv_time_ms: recv,
                    },
                );
            }

            if let (Some(last), Some(open), Some(high), Some(low), Some(vol)) = (
                parse_f64(item.get("last")),
                parse_f64(item.get("open24h")),
                parse_f64(item.get("high24h")),
                parse_f64(item.get("low24h")),
                parse_f64(item.get("vol24h")),
            ) {
                let change = last - open;
                let pct = if open > 0.0 { (change / open) * 100.0 } else { 0.0 };
                let _ = app.emit(
                    "gold:ticker",
                    Ticker24h {
                        source: "okx".to_string(),
                        last_price: last,
                        open_24h: open,
                        high_24h: high,
                        low_24h: low,
                        change_24h: change,
                        change_pct_24h: pct,
                        volume_24h: vol,
                        recv_time_ms: recv,
                    },
                );
                let ts = parse_i64(item.get("ts")).unwrap_or(recv);
                update_synthetic_candle(app, active_candle, ts, last, 0.0, bucket_secs);
            }
        }
    } else if channel == "trades" {
        for item in items {
            if let (Some(price), Some(qty), Some(ts)) = (
                parse_f64(item.get("px")),
                parse_f64(item.get("sz")),
                parse_i64(item.get("ts")),
            ) {
                let is_sell = item.get("side").and_then(|s| s.as_str()) == Some("sell");
                let latency_ms = (recv - ts).clamp(0, 60_000);
                let _ = app.emit(
                    "gold:trade",
                    TradeTick {
                        source: "okx".to_string(),
                        symbol: "XAUT/USDT".to_string(),
                        price,
                        qty,
                        is_sell,
                        trade_time_ms: ts,
                        recv_time_ms: recv,
                        latency_ms,
                    },
                );
                update_synthetic_candle(app, active_candle, ts, price, qty, bucket_secs);
            }
        }
    }
}
