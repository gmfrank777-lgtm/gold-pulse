use crate::market::{fetch_domestic_gold_quote_with_client, fetch_wscn_klines};
use crate::models::{
    AnalysisBundle, CrossMarketPrice, DerivativesSnapshot, DomesticGoldQuote,
    LiveMacroCalendarItem, MacroMetricPoint, MacroSnapshot, NewsHeadline, OrderBookSnapshot,
    RichKlinePoint, SourceHealth,
};
use serde_json::Value;
use std::collections::HashSet;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn parse_f64(val: Option<&Value>) -> Option<f64> {
    match val? {
        Value::Number(n) => n.as_f64().filter(|v| v.is_finite()),
        Value::String(s) => s.trim().parse::<f64>().ok().filter(|v| v.is_finite()),
        _ => None,
    }
}

fn parse_i64(val: Option<&Value>) -> Option<i64> {
    match val? {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse::<i64>().ok(),
        _ => None,
    }
}

/// Howard Hinnant civil-from-days algorithm (days since 1970-01-01 -> (Y, M, D)).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

/// Howard Hinnant days-from-civil algorithm ((Y, M, D) -> days since 1970-01-01).
fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m_adj = if m > 2 { m - 3 } else { m + 9 } as u64;
    let doy = (153 * m_adj + 2) / 5 + (d as u64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + (doe as i64) - 719468
}

fn date_days_ago(days_ago: i64) -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let target_days = secs / 86400 - days_ago;
    let (y, m, d) = civil_from_days(target_days);
    format!("{y:04}-{m:02}-{d:02}")
}

fn date_from_unix_secs(secs: i64) -> String {
    let (y, m, d) = civil_from_days(secs.div_euclid(86400));
    format!("{y:04}-{m:02}-{d:02}")
}

fn parse_month_abbr(s: &str) -> Option<u32> {
    match s.to_ascii_lowercase().as_str() {
        "jan" => Some(1),
        "feb" => Some(2),
        "mar" => Some(3),
        "apr" => Some(4),
        "may" => Some(5),
        "jun" => Some(6),
        "jul" => Some(7),
        "aug" => Some(8),
        "sep" => Some(9),
        "oct" => Some(10),
        "nov" => Some(11),
        "dec" => Some(12),
        _ => None,
    }
}

/// Parses RFC 2822 ("Mon, 23 Nov 2026 14:30:00 GMT") or ISO 8601 ("2026-11-23T14:30:00Z") into Unix ms.
fn parse_pub_date_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }

    // ISO 8601: YYYY-MM-DD[T| ]HH:MM:SS
    if s.len() >= 10 && s.as_bytes().get(4) == Some(&b'-') && s.as_bytes().get(7) == Some(&b'-') {
        let y: i64 = s.get(0..4)?.parse().ok()?;
        let m: u32 = s.get(5..7)?.parse().ok()?;
        let d: u32 = s.get(8..10)?.parse().ok()?;
        let mut hh: i64 = 0;
        let mut mm: i64 = 0;
        let mut ss: i64 = 0;
        if s.len() >= 19 {
            hh = s.get(11..13).and_then(|v| v.parse().ok()).unwrap_or(0);
            mm = s.get(14..16).and_then(|v| v.parse().ok()).unwrap_or(0);
            ss = s.get(17..19).and_then(|v| v.parse().ok()).unwrap_or(0);
        }
        let days = days_from_civil(y, m, d);
        return Some((days * 86400 + hh * 3600 + mm * 60 + ss) * 1000);
    }

    // RFC 2822: "[Day,] DD Mon YYYY HH:MM:SS [TZ]"
    let trimmed = if let Some((_, rest)) = s.split_once(',') {
        rest.trim()
    } else {
        s
    };
    let parts: Vec<&str> = trimmed.split_whitespace().collect();
    if parts.len() >= 4 {
        let d: u32 = parts[0].parse().ok()?;
        let m: u32 = parse_month_abbr(parts[1])?;
        let y: i64 = parts[2].parse().ok()?;
        let time_parts: Vec<&str> = parts[3].split(':').collect();
        let hh: i64 = time_parts.first().and_then(|v| v.parse().ok()).unwrap_or(0);
        let mm: i64 = time_parts.get(1).and_then(|v| v.parse().ok()).unwrap_or(0);
        let ss: i64 = time_parts.get(2).and_then(|v| v.parse().ok()).unwrap_or(0);
        let mut offset_secs: i64 = 0;
        if let Some(tz) = parts.get(4) {
            if tz.len() == 5 && (tz.starts_with('+') || tz.starts_with('-')) {
                let sign = if tz.starts_with('-') { -1 } else { 1 };
                let oh: i64 = tz.get(1..3).and_then(|v| v.parse().ok()).unwrap_or(0);
                let om: i64 = tz.get(3..5).and_then(|v| v.parse().ok()).unwrap_or(0);
                offset_secs = sign * (oh * 3600 + om * 60);
            } else if *tz == "EST" {
                offset_secs = -5 * 3600;
            } else if *tz == "EDT" {
                offset_secs = -4 * 3600;
            }
        }
        let days = days_from_civil(y, m, d);
        let unix_secs = days * 86400 + hh * 3600 + mm * 60 + ss - offset_secs;
        return Some(unix_secs * 1000);
    }

    None
}

fn okx_bar(interval: &str) -> &'static str {
    match interval {
        "1m" => "1m",
        "5m" => "5m",
        "15m" => "15m",
        "1h" => "1H",
        "4h" => "4H",
        "1d" => "1Dutc",
        _ => "1H",
    }
}

async fn fetch_binance_rich_klines(
    client: &reqwest::Client,
    interval: &str,
    limit: usize,
) -> Result<Vec<RichKlinePoint>, String> {
    let clamped = limit.clamp(30, 365);
    let endpoints = [
        format!(
            "https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval={interval}&limit={clamped}"
        ),
        format!(
            "https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval={interval}&limit={clamped}"
        ),
    ];

    let mut last_err = String::new();
    for url in endpoints {
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                let json: Value = resp
                    .json()
                    .await
                    .map_err(|e| format!("Binance kline JSON error: {e}"))?;
                let rows = json
                    .as_array()
                    .ok_or_else(|| "Binance kline format invalid".to_string())?;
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
                            let quote_vol = parse_f64(arr.get(7)).unwrap_or(v * c);
                            let taker_buy_base = parse_f64(arr.get(9)).unwrap_or(v * 0.5);
                            let taker_buy_quote =
                                parse_f64(arr.get(10)).unwrap_or(taker_buy_base * c);
                            out.push(RichKlinePoint {
                                time: ts / 1000,
                                open: o,
                                high: h,
                                low: l,
                                close: c,
                                volume: v,
                                quote_volume: quote_vol,
                                taker_buy_base,
                                taker_buy_quote,
                            });
                        }
                    }
                }
                out.sort_by_key(|k| k.time);
                out.dedup_by_key(|k| k.time);
                return Ok(out);
            }
            Ok(resp) => last_err = format!("HTTP {}", resp.status()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("Binance rich klines failed: {last_err}"))
}

async fn fetch_okx_rich_klines(
    client: &reqwest::Client,
    interval: &str,
    limit: usize,
) -> Result<Vec<RichKlinePoint>, String> {
    let clamped = limit.clamp(30, 300);
    let bar = okx_bar(interval);
    let url = format!(
        "https://www.okx.com/api/v5/market/candles?instId=XAUT-USDT&bar={bar}&limit={clamped}"
    );
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("OKX kline request failed: {e}"))?;
    let json: Value = resp
        .json()
        .await
        .map_err(|e| format!("OKX kline JSON error: {e}"))?;
    let rows = json
        .get("data")
        .and_then(|d| d.as_array())
        .ok_or_else(|| "OKX klines empty".to_string())?;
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
                let quote_vol = parse_f64(arr.get(7))
                    .or_else(|| parse_f64(arr.get(6)))
                    .unwrap_or(v * c);
                out.push(RichKlinePoint {
                    time: ts / 1000,
                    open: o,
                    high: h,
                    low: l,
                    close: c,
                    volume: v,
                    quote_volume: quote_vol,
                    taker_buy_base: 0.0,
                    taker_buy_quote: 0.0,
                });
            }
        }
    }
    out.sort_by_key(|k| k.time);
    out.dedup_by_key(|k| k.time);
    Ok(out)
}

async fn fetch_wscn_rich_klines(
    client: &reqwest::Client,
    prod_code: &str,
    interval: &str,
    limit: usize,
) -> Result<Vec<RichKlinePoint>, String> {
    let pts = fetch_wscn_klines(client, prod_code, interval, limit).await?;
    Ok(pts
        .into_iter()
        .map(|k| RichKlinePoint {
            time: k.time,
            open: k.open,
            high: k.high,
            low: k.low,
            close: k.close,
            volume: k.volume,
            quote_volume: k.volume * k.close,
            taker_buy_base: 0.0,
            taker_buy_quote: 0.0,
        })
        .collect())
}

async fn fetch_rich_klines_for_source(
    client: &reqwest::Client,
    source: &str,
    interval: &str,
    limit: usize,
) -> Result<Vec<RichKlinePoint>, String> {
    if source == "sge_spot" {
        return fetch_wscn_rich_klines(client, "XAUUSD.OTC", interval, limit).await;
    }
    let primary = if source == "okx" {
        fetch_okx_rich_klines(client, interval, limit).await
    } else {
        fetch_binance_rich_klines(client, interval, limit).await
    };
    match primary {
        Ok(rows) if !rows.is_empty() => Ok(rows),
        Err(e) => {
            // Automatic domestic direct-connect fallback when overseas exchange is blocked
            fetch_wscn_rich_klines(client, "XAUUSD.OTC", interval, limit)
                .await
                .map_err(|_| e)
        }
        Ok(_) => fetch_wscn_rich_klines(client, "XAUUSD.OTC", interval, limit).await,
    }
}

async fn fetch_orderbook(client: &reqwest::Client, source: &str) -> Option<OrderBookSnapshot> {
    if source == "sge_spot" {
        return None;
    }
    if source == "okx" {
        let resp = client
            .get("https://www.okx.com/api/v5/market/books?instId=XAUT-USDT&sz=20")
            .send()
            .await
            .ok()?;
        let json: Value = resp.json().await.ok()?;
        let item = json.get("data")?.as_array()?.first()?;
        let bids = item.get("bids")?.as_array()?;
        let asks = item.get("asks")?.as_array()?;
        return compute_orderbook_snapshot("okx", bids, asks);
    }

    for url in [
        "https://data-api.binance.vision/api/v3/depth?symbol=PAXGUSDT&limit=20",
        "https://api.binance.com/api/v3/depth?symbol=PAXGUSDT&limit=20",
    ] {
        if let Ok(resp) = client.get(url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<Value>().await {
                    if let (Some(bids), Some(asks)) = (
                        json.get("bids").and_then(|v| v.as_array()),
                        json.get("asks").and_then(|v| v.as_array()),
                    ) {
                        if let Some(snap) = compute_orderbook_snapshot("binance", bids, asks) {
                            return Some(snap);
                        }
                    }
                }
            }
        }
    }
    None
}

fn compute_orderbook_snapshot(
    source: &str,
    bids: &[Value],
    asks: &[Value],
) -> Option<OrderBookSnapshot> {
    let mut bid_notional = 0.0;
    let mut bid_qty_sum = 0.0;
    let mut best_bid = 0.0;
    for (idx, row) in bids.iter().enumerate() {
        let arr = row.as_array()?;
        let px = parse_f64(arr.first())?;
        let qty = parse_f64(arr.get(1))?;
        if idx == 0 {
            best_bid = px;
        }
        bid_qty_sum += qty;
        bid_notional += px * qty;
    }

    let mut ask_notional = 0.0;
    let mut ask_qty_sum = 0.0;
    let mut best_ask = 0.0;
    for (idx, row) in asks.iter().enumerate() {
        let arr = row.as_array()?;
        let px = parse_f64(arr.first())?;
        let qty = parse_f64(arr.get(1))?;
        if idx == 0 {
            best_ask = px;
        }
        ask_qty_sum += qty;
        ask_notional += px * qty;
    }

    let total = bid_notional + ask_notional;
    if total <= 0.0 {
        return None;
    }
    Some(OrderBookSnapshot {
        source: source.to_string(),
        bid_notional,
        ask_notional,
        bid_qty_sum,
        ask_qty_sum,
        imbalance_ratio: (bid_notional - ask_notional) / total,
        best_bid,
        best_ask,
        levels: bids.len().min(asks.len()),
    })
}

async fn fetch_cross_market(client: &reqwest::Client) -> Option<CrossMarketPrice> {
    let binance_fut = async {
        for url in [
            "https://data-api.binance.vision/api/v3/ticker/24hr?symbol=PAXGUSDT",
            "https://api.binance.com/api/v3/ticker/24hr?symbol=PAXGUSDT",
        ] {
            if let Ok(resp) = client.get(url).send().await {
                if resp.status().is_success() {
                    if let Ok(json) = resp.json::<Value>().await {
                        let px = parse_f64(json.get("lastPrice"));
                        let pct = parse_f64(json.get("priceChangePercent")).unwrap_or(0.0);
                        let qv = parse_f64(json.get("quoteVolume")).unwrap_or(0.0);
                        if let Some(p) = px {
                            return Some((p, pct, qv));
                        }
                    }
                }
            }
        }
        None
    };

    let okx_fut = async {
        let resp = client
            .get("https://www.okx.com/api/v5/market/ticker?instId=XAUT-USDT")
            .send()
            .await
            .ok()?;
        let json: Value = resp.json().await.ok()?;
        let item = json.get("data")?.as_array()?.first()?;
        let px = parse_f64(item.get("last"))?;
        let open = parse_f64(item.get("open24h")).unwrap_or(px);
        let pct = if open > 0.0 {
            (px - open) / open * 100.0
        } else {
            0.0
        };
        let qv = parse_f64(item.get("volCcy24h")).unwrap_or(0.0);
        Some((px, pct, qv))
    };

    let (b, o) = tokio::join!(binance_fut, okx_fut);
    let (paxg_price, paxg_change_pct, paxg_vol_usd) = b?;
    let (xaut_price, xaut_change_pct, xaut_vol_usd) = o?;
    let spread_usd = paxg_price - xaut_price;
    let spread_pct = if xaut_price > 0.0 {
        spread_usd / xaut_price * 100.0
    } else {
        0.0
    };
    Some(CrossMarketPrice {
        paxg_price,
        paxg_change_pct,
        paxg_vol_usd,
        xaut_price,
        xaut_change_pct,
        xaut_vol_usd,
        spread_usd,
        spread_pct,
    })
}

async fn fetch_okx_derivatives(client: &reqwest::Client) -> Option<DerivativesSnapshot> {
    let funding_fut = async {
        let resp = client
            .get("https://www.okx.com/api/v5/public/funding-rate?instId=XAUT-USDT-SWAP")
            .send()
            .await
            .ok()?;
        let json: Value = resp.json().await.ok()?;
        let item = json.get("data")?.as_array()?.first()?;
        let rate = parse_f64(item.get("fundingRate"))?;
        let next = parse_f64(item.get("nextFundingRate"));
        Some((rate, next))
    };

    let oi_fut = async {
        let resp = client
            .get("https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=XAUT-USDT-SWAP")
            .send()
            .await
            .ok()?;
        let json: Value = resp.json().await.ok()?;
        let item = json.get("data")?.as_array()?.first()?;
        let oi_oz = parse_f64(item.get("oiCcy")).unwrap_or(0.0);
        let oi_usd = parse_f64(item.get("oiUsd")).unwrap_or(0.0);
        Some((oi_oz, oi_usd))
    };

    let (funding, oi) = tokio::join!(funding_fut, oi_fut);
    let (funding_rate, next_funding_rate) = funding?;
    let (open_interest_oz, open_interest_usd) = oi.unwrap_or((0.0, 0.0));
    Some(DerivativesSnapshot {
        inst_id: "XAUT-USDT-SWAP".to_string(),
        funding_rate,
        next_funding_rate,
        open_interest_oz,
        open_interest_usd,
        fetched_at_ms: now_ms(),
    })
}

struct YahooSeries {
    metric: MacroMetricPoint,
    volume_ratio_5_20: Option<f64>,
}

async fn fetch_yahoo_metric(
    client: &reqwest::Client,
    symbol: &str,
    id: &str,
    label: &str,
    unit: &str,
    min_valid: f64,
    max_valid: f64,
) -> Option<YahooSeries> {
    let encoded = symbol.replace('^', "%5E").replace('=', "%3D");
    let url = format!(
        "https://query1.finance.yahoo.com/v8/finance/chart/{encoded}?range=3mo&interval=1d"
    );
    let resp = client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let result = json.get("chart")?.get("result")?.as_array()?.first()?;
    let timestamps = result.get("timestamp")?.as_array()?;
    let quote = result
        .get("indicators")?
        .get("quote")?
        .as_array()?
        .first()?;
    let closes = quote.get("close")?.as_array()?;
    let volumes = quote.get("volume").and_then(|v| v.as_array());

    let mut valid_points: Vec<(i64, f64, f64)> = Vec::new();
    for (idx, c_val) in closes.iter().enumerate() {
        if let Some(c) = parse_f64(Some(c_val)) {
            if c >= min_valid && c <= max_valid {
                let ts = timestamps
                    .get(idx)
                    .and_then(|t| parse_i64(Some(t)))
                    .unwrap_or(0);
                let vol = volumes
                    .and_then(|vs| vs.get(idx))
                    .and_then(|v| parse_f64(Some(v)))
                    .unwrap_or(0.0);
                valid_points.push((ts, c, vol));
            }
        }
    }

    if valid_points.is_empty() {
        return None;
    }

    let (latest_ts, latest_val, _) = *valid_points.last()?;
    let lookback_idx = valid_points.len().saturating_sub(21);
    let (_, prev_val, _) = valid_points[lookback_idx];
    let change = latest_val - prev_val;
    let change_pct = if prev_val.abs() > 1e-9 {
        change / prev_val * 100.0
    } else {
        0.0
    };

    // Optional 5d vs 20d volume ratio (useful for GLD ETF flow)
    let volume_ratio_5_20 = if valid_points.len() >= 20 {
        let last_20: Vec<f64> = valid_points[valid_points.len() - 20..]
            .iter()
            .map(|p| p.2)
            .filter(|v| *v > 0.0)
            .collect();
        let last_5: Vec<f64> = valid_points[valid_points.len() - 5..]
            .iter()
            .map(|p| p.2)
            .filter(|v| *v > 0.0)
            .collect();
        if !last_20.is_empty() && !last_5.is_empty() {
            let avg20 = last_20.iter().sum::<f64>() / last_20.len() as f64;
            let avg5 = last_5.iter().sum::<f64>() / last_5.len() as f64;
            if avg20 > 0.0 {
                Some(avg5 / avg20)
            } else {
                None
            }
        } else {
            None
        }
    } else {
        None
    };

    let as_of = if latest_ts > 0 {
        date_from_unix_secs(latest_ts)
    } else {
        date_days_ago(0)
    };

    Some(YahooSeries {
        metric: MacroMetricPoint {
            id: id.to_string(),
            label: label.to_string(),
            value: latest_val,
            prev_value: prev_val,
            change,
            change_pct,
            unit: unit.to_string(),
            as_of,
            source: "Yahoo Finance".to_string(),
        },
        volume_ratio_5_20,
    })
}

/// Fetches 45-day ECB FX history from Frankfurter to compute USD/CNY trend & DXY currency basket proxy.
async fn fetch_frankfurter_fx_history(
    client: &reqwest::Client,
) -> Option<(MacroMetricPoint, Option<f64>)> {
    let start_date = date_days_ago(45);
    let url = format!(
        "https://api.frankfurter.dev/v1/{start_date}..?base=USD&symbols=CNY,EUR,JPY,GBP,CHF"
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let rates_obj = json.get("rates")?.as_object()?;
    let mut entries: Vec<(&String, &Value)> = rates_obj.iter().collect();
    entries.sort_by(|a, b| a.0.cmp(b.0));

    let mut cny_series: Vec<(String, f64)> = Vec::new();
    let mut basket_series: Vec<(f64, f64, f64, f64)> = Vec::new();

    for (date, obj) in entries {
        if let Some(cny) = parse_f64(obj.get("CNY")) {
            if (5.0..=10.0).contains(&cny) {
                cny_series.push((date.clone(), cny));
            }
        }
        if let (Some(eur), Some(jpy), Some(gbp), Some(chf)) = (
            parse_f64(obj.get("EUR")),
            parse_f64(obj.get("JPY")),
            parse_f64(obj.get("GBP")),
            parse_f64(obj.get("CHF")),
        ) {
            if eur > 0.0 && jpy > 0.0 && gbp > 0.0 && chf > 0.0 {
                basket_series.push((eur, jpy, gbp, chf));
            }
        }
    }

    let (as_of, latest_cny) = cny_series.last()?.clone();
    let prev_idx = cny_series.len().saturating_sub(21);
    let prev_cny = cny_series[prev_idx].1;
    let change = latest_cny - prev_cny;
    let change_pct = if prev_cny > 0.0 {
        change / prev_cny * 100.0
    } else {
        0.0
    };

    // Normalized DXY weights (EUR 57.6%, JPY 13.6%, GBP 11.9%, CHF 3.6%; sum = 86.7%)
    let basket_20d_pct = if basket_series.len() >= 2 {
        let last = basket_series[basket_series.len() - 1];
        let prev = basket_series[basket_series.len().saturating_sub(21)];
        let d_eur = (last.0 / prev.0 - 1.0) * 100.0;
        let d_jpy = (last.1 / prev.1 - 1.0) * 100.0;
        let d_gbp = (last.2 / prev.2 - 1.0) * 100.0;
        let d_chf = (last.3 / prev.3 - 1.0) * 100.0;
        let weighted = (d_eur * 57.6 + d_jpy * 13.6 + d_gbp * 11.9 + d_chf * 3.6) / 86.7;
        Some(weighted)
    } else {
        None
    };

    let cny_metric = MacroMetricPoint {
        id: "usd_cny".to_string(),
        label: "USD/CNY 汇率".to_string(),
        value: latest_cny,
        prev_value: prev_cny,
        change,
        change_pct,
        unit: "".to_string(),
        as_of,
        source: "Frankfurter (ECB)".to_string(),
    };

    Some((cny_metric, basket_20d_pct))
}

fn current_year() -> i64 {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    civil_from_days(secs / 86400).0
}

fn normalize_us_date(raw: &str) -> String {
    let s = raw.trim().trim_matches('"');
    // Convert MM/DD/YYYY -> YYYY-MM-DD
    let parts: Vec<&str> = s.split('/').collect();
    if parts.len() == 3 && parts[2].len() == 4 {
        if let (Ok(m), Ok(d)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
            return format!("{}-{m:02}-{d:02}", parts[2]);
        }
    }
    s.to_string()
}

fn split_csv_row(line: &str) -> Vec<String> {
    line.split(',')
        .map(|s| s.trim().trim_matches('"').to_string())
        .collect()
}

/// Official U.S. Department of the Treasury Daily Real Yield Curve CSV (primary source for TIPS 10Y real yield).
async fn fetch_us_treasury_real_10y(client: &reqwest::Client) -> Option<MacroMetricPoint> {
    let year = current_year();
    let url = format!(
        "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all?type=daily_treasury_real_yield_curve&field_tdr_date_value={year}&page&_format=csv"
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let body = resp.text().await.ok()?;
    let mut lines = body.lines();
    let header = split_csv_row(lines.next()?);
    let col_idx = header
        .iter()
        .position(|h| h.eq_ignore_ascii_case("10 YR"))?;

    // Treasury CSV is sorted newest-first
    let mut rows: Vec<(String, f64)> = Vec::new();
    for line in lines {
        let cols = split_csv_row(line);
        let Some(date_raw) = cols.first() else {
            continue;
        };
        let Some(val_raw) = cols.get(col_idx) else {
            continue;
        };
        if let Ok(v) = val_raw.parse::<f64>() {
            if v.is_finite() && (-5.0..=10.0).contains(&v) {
                rows.push((normalize_us_date(date_raw), v));
            }
        }
    }
    if rows.is_empty() {
        return None;
    }
    let (as_of, latest_val) = rows[0].clone();
    let prev_val = rows[rows.len().saturating_sub(1).min(20)].1;
    let change = latest_val - prev_val;
    let change_pct = if prev_val.abs() > 1e-9 {
        change / prev_val * 100.0
    } else {
        0.0
    };
    Some(MacroMetricPoint {
        id: "us_10y_real".to_string(),
        label: "美国10Y实际利率 (TIPS)".to_string(),
        value: latest_val,
        prev_value: prev_val,
        change,
        change_pct,
        unit: "%".to_string(),
        as_of,
        source: "US Treasury (TIPS)".to_string(),
    })
}

/// Official U.S. Department of the Treasury Daily Nominal Yield Curve CSV (10Y & 2Y yields).
async fn fetch_us_treasury_nominal_10y_2y(
    client: &reqwest::Client,
) -> (Option<MacroMetricPoint>, Option<MacroMetricPoint>) {
    let year = current_year();
    let url = format!(
        "https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all?type=daily_treasury_yield_curve&field_tdr_date_value={year}&page&_format=csv"
    );
    let Ok(resp) = client.get(&url).send().await else {
        return (None, None);
    };
    if !resp.status().is_success() {
        return (None, None);
    }
    let Ok(body) = resp.text().await else {
        return (None, None);
    };
    let mut lines = body.lines();
    let Some(header_line) = lines.next() else {
        return (None, None);
    };
    let header = split_csv_row(header_line);
    let idx_10y = header.iter().position(|h| h.eq_ignore_ascii_case("10 Yr"));
    let idx_2y = header.iter().position(|h| h.eq_ignore_ascii_case("2 Yr"));

    let mut rows_10y: Vec<(String, f64)> = Vec::new();
    let mut rows_2y: Vec<(String, f64)> = Vec::new();

    for line in lines {
        let cols = split_csv_row(line);
        let Some(date_raw) = cols.first() else {
            continue;
        };
        let date = normalize_us_date(date_raw);
        if let Some(i10) = idx_10y {
            if let Some(Ok(v)) = cols.get(i10).map(|s| s.parse::<f64>()) {
                if v.is_finite() && (0.1..=15.0).contains(&v) {
                    rows_10y.push((date.clone(), v));
                }
            }
        }
        if let Some(i2) = idx_2y {
            if let Some(Ok(v)) = cols.get(i2).map(|s| s.parse::<f64>()) {
                if v.is_finite() && (0.0..=15.0).contains(&v) {
                    rows_2y.push((date, v));
                }
            }
        }
    }

    let build = |rows: &[(String, f64)], id: &str, label: &str| -> Option<MacroMetricPoint> {
        let (as_of, latest_val) = rows.first()?.clone();
        let prev_val = rows[rows.len().saturating_sub(1).min(20)].1;
        let change = latest_val - prev_val;
        let change_pct = if prev_val.abs() > 1e-9 {
            change / prev_val * 100.0
        } else {
            0.0
        };
        Some(MacroMetricPoint {
            id: id.to_string(),
            label: label.to_string(),
            value: latest_val,
            prev_value: prev_val,
            change,
            change_pct,
            unit: "%".to_string(),
            as_of,
            source: "US Treasury".to_string(),
        })
    };

    (
        build(&rows_10y, "us_10y", "美国10Y美债收益率"),
        build(&rows_2y, "us_2y", "美国2Y美债收益率"),
    )
}

/// Official Federal Reserve Bank of New York Markets API for Effective Federal Funds Rate (EFFR).
async fn fetch_nyfed_effr(client: &reqwest::Client) -> Option<MacroMetricPoint> {
    let url = "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/30.json";
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let items = json.get("refRates")?.as_array()?;
    let mut rows: Vec<(String, f64)> = Vec::new();
    for item in items {
        let date = item
            .get("effectiveDate")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        if let Some(rate) = parse_f64(item.get("percentRate")) {
            if (0.0..=15.0).contains(&rate) {
                rows.push((date, rate));
            }
        }
    }
    if rows.is_empty() {
        return None;
    }
    let (as_of, latest_val) = rows[0].clone();
    let prev_val = rows[rows.len().saturating_sub(1).min(20)].1;
    let change = latest_val - prev_val;
    let change_pct = if prev_val.abs() > 1e-9 {
        change / prev_val * 100.0
    } else {
        0.0
    };
    Some(MacroMetricPoint {
        id: "fed_funds".to_string(),
        label: "美联储联邦基金利率".to_string(),
        value: latest_val,
        prev_value: prev_val,
        change,
        change_pct,
        unit: "%".to_string(),
        as_of,
        source: "NY Fed (EFFR)".to_string(),
    })
}

struct DomesticMacroBatch {
    dxy: Option<MacroMetricPoint>,
    us10y: Option<MacroMetricPoint>,
    us2y: Option<MacroMetricPoint>,
    vix: Option<MacroMetricPoint>,
    silver: Option<MacroMetricPoint>,
    oil: Option<MacroMetricPoint>,
    usdcnh: Option<MacroMetricPoint>,
}

/// Fast domestic direct-connect macro daily series from WallstreetCN DDC (<100ms in mainland China, zero proxy).
async fn fetch_wscn_macro_batch(client: &reqwest::Client) -> Option<DomesticMacroBatch> {
    let url = "https://api-ddc-wscn.awtmt.com/market/kline?prod_code=DXY.OTC,US10YR.OTC,US2YR.OTC,VIX.OTC,XAGUSD.OTC,UKOIL.OTC,USDCNH.OTC&tick_count=24&period_type=86400&fields=tick_at,close_px";
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let data = json.get("data")?;
    let fields = data.get("fields")?.as_array()?;
    let i_close = fields.iter().position(|f| f.as_str() == Some("close_px"))?;
    let i_time = fields.iter().position(|f| f.as_str() == Some("tick_at"))?;
    let candle = data.get("candle")?.as_object()?;

    let build_metric = |code: &str,
                        id: &str,
                        label: &str,
                        unit: &str,
                        src: &str,
                        min_v: f64,
                        max_v: f64|
     -> Option<MacroMetricPoint> {
        let lines = candle.get(code)?.get("lines")?.as_array()?;
        let mut pts: Vec<(i64, f64)> = lines
            .iter()
            .filter_map(|r| {
                let arr = r.as_array()?;
                let ts = parse_i64(arr.get(i_time))?;
                let px = parse_f64(arr.get(i_close))?;
                if (min_v..=max_v).contains(&px) {
                    Some((ts, px))
                } else {
                    None
                }
            })
            .collect();
        pts.sort_by_key(|p| p.0);
        let &(last_ts, val) = pts.last()?;
        let base_idx = pts.len().saturating_sub(21);
        let prev = pts.get(base_idx).map(|p| p.1).unwrap_or(val);
        let change = val - prev;
        let change_pct = if prev.abs() > 1e-6 {
            (change / prev) * 100.0
        } else {
            0.0
        };
        Some(MacroMetricPoint {
            id: id.to_string(),
            label: label.to_string(),
            value: val,
            prev_value: prev,
            change,
            change_pct,
            unit: unit.to_string(),
            as_of: date_from_unix_secs(last_ts),
            source: src.to_string(),
        })
    };

    Some(DomesticMacroBatch {
        dxy: build_metric("DXY.OTC", "dxy", "美元指数 DXY", "", "实时全球宏观", 70.0, 140.0),
        us10y: build_metric(
            "US10YR.OTC",
            "us_10y",
            "美国10Y美债收益率",
            "%",
            "美债实时行情",
            0.1,
            15.0,
        ),
        us2y: build_metric(
            "US2YR.OTC",
            "us_2y",
            "美国2Y美债收益率",
            "%",
            "美债实时行情",
            0.1,
            15.0,
        ),
        vix: build_metric("VIX.OTC", "vix", "恐慌指数 VIX", "", "CBOE 实时指数", 5.0, 120.0),
        silver: build_metric(
            "XAGUSD.OTC",
            "silver",
            "现货白银",
            "USD/oz",
            "国际现货白银",
            10.0,
            250.0,
        ),
        oil: build_metric(
            "UKOIL.OTC",
            "oil",
            "布伦特原油",
            "USD/bbl",
            "国际原油",
            15.0,
            250.0,
        ),
        usdcnh: build_metric(
            "USDCNH.OTC",
            "usd_cny",
            "离岸人民币 USD/CNH",
            "",
            "实时离岸汇率",
            4.5,
            12.0,
        ),
    })
}

/// Domestic CDN fallback for SPDR Gold Trust (GLD) daily momentum & 5D/20D volume ratio via Tencent Finance.
async fn fetch_tencent_gld_metric(client: &reqwest::Client) -> Option<(MacroMetricPoint, Option<f64>)> {
    let url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=usGLD.AM,day,,,30,qfq";
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let days = json
        .get("data")?
        .get("usGLD.AM")?
        .get("day")?
        .as_array()?;
    if days.len() < 5 {
        return None;
    }
    let mut closes: Vec<(String, f64, f64)> = Vec::with_capacity(days.len());
    for row in days {
        let arr = row.as_array()?;
        let dt = arr.first()?.as_str()?.to_string();
        let c = parse_f64(arr.get(2))?;
        let vol = parse_f64(arr.get(5)).unwrap_or(0.0);
        if (40.0..=1500.0).contains(&c) {
            closes.push((dt, c, vol));
        }
    }
    let (as_of, val, _) = closes.last()?.clone();
    let base_idx = closes.len().saturating_sub(21);
    let prev = closes.get(base_idx).map(|x| x.1).unwrap_or(val);
    let change = val - prev;
    let change_pct = if prev > 0.0 { (change / prev) * 100.0 } else { 0.0 };

    let vr = if closes.len() >= 20 {
        let last20 = &closes[closes.len() - 20..];
        let last5 = &closes[closes.len() - 5..];
        let avg20 = last20.iter().map(|x| x.2).sum::<f64>() / 20.0;
        let avg5 = last5.iter().map(|x| x.2).sum::<f64>() / 5.0;
        if avg20 > 0.0 {
            Some(avg5 / avg20)
        } else {
            None
        }
    } else {
        None
    };

    Some((
        MacroMetricPoint {
            id: "gld".to_string(),
            label: "SPDR 黄金ETF (GLD)".to_string(),
            value: val,
            prev_value: prev,
            change,
            change_pct,
            unit: "USD".to_string(),
            as_of,
            source: "SPDR GLD".to_string(),
        },
        vr,
    ))
}

async fn fetch_macro_snapshot(client: &reqwest::Client) -> (MacroSnapshot, Vec<SourceHealth>) {
    let (
        wscn_batch,
        tc_gld,
        y_tnx,
        y_irx,
        y_dxy,
        y_vix,
        y_silver,
        y_oil,
        y_gld,
        t_real10,
        t_nom,
        nyfed_effr,
        ecb_fx,
    ) = tokio::join!(
        fetch_wscn_macro_batch(client),
        fetch_tencent_gld_metric(client),
        fetch_yahoo_metric(client, "^TNX", "us_10y", "美国10Y美债收益率", "%", 0.1, 15.0),
        fetch_yahoo_metric(client, "^IRX", "us_3m", "美国3M国债利率", "%", 0.0, 15.0),
        fetch_yahoo_metric(client, "DX-Y.NYB", "dxy", "美元指数 DXY", "", 70.0, 140.0),
        fetch_yahoo_metric(client, "^VIX", "vix", "恐慌指数 VIX", "", 5.0, 120.0),
        fetch_yahoo_metric(client, "SI=F", "silver", "COMEX 白银", "USD/oz", 10.0, 200.0),
        fetch_yahoo_metric(client, "CL=F", "oil", "WTI 原油", "USD/bbl", 15.0, 250.0),
        fetch_yahoo_metric(client, "GLD", "gld", "SPDR 黄金ETF (GLD)", "USD", 50.0, 1000.0),
        fetch_us_treasury_real_10y(client),
        fetch_us_treasury_nominal_10y_2y(client),
        fetch_nyfed_effr(client),
        fetch_frankfurter_fx_history(client),
    );

    let (t_nom10, t_nom2) = t_nom;
    let wscn_ok = wscn_batch.is_some();
    let (w_dxy, w_10y, w_2y, w_vix, w_silver, w_oil, w_cnh) = match wscn_batch {
        Some(b) => (b.dxy, b.us10y, b.us2y, b.vix, b.silver, b.oil, b.usdcnh),
        None => (None, None, None, None, None, None, None),
    };

    let yahoo_ok = y_tnx.is_some() || y_dxy.is_some() || y_vix.is_some() || y_gld.is_some();
    let treasury_ok = t_real10.is_some() || t_nom10.is_some() || t_nom2.is_some();
    let nyfed_ok = nyfed_effr.is_some();
    let ecb_ok = ecb_fx.is_some();
    let fx_ok = w_cnh.is_some() || ecb_ok;

    // Prefer live intraday bond yields & DXY from direct feed, falling back seamlessly to US Treasury / Yahoo
    let us_10y_yield = w_10y.or_else(|| y_tnx.map(|s| s.metric)).or(t_nom10);
    let us_2y_yield = w_2y.or(t_nom2);
    let fed_funds_rate = nyfed_effr.or_else(|| {
        y_irx.map(|mut s| {
            s.metric.id = "fed_funds_proxy".to_string();
            s.metric.label = "政策利率代理 (3M美债)".to_string();
            s.metric
        })
    });
    let us_10y_real_yield = t_real10;

    // 10Y Breakeven Inflation = 10Y Nominal Treasury Yield - 10Y TIPS Real Yield
    let us_10y_breakeven = match (&us_10y_yield, &us_10y_real_yield) {
        (Some(nom), Some(real)) => {
            let val = nom.value - real.value;
            let prev = nom.prev_value - real.prev_value;
            if (0.2..=8.0).contains(&val) {
                Some(MacroMetricPoint {
                    id: "us_10y_be".to_string(),
                    label: "10Y盈亏平衡通胀预期".to_string(),
                    value: val,
                    prev_value: prev,
                    change: val - prev,
                    change_pct: 0.0,
                    unit: "%".to_string(),
                    as_of: real.as_of.clone(),
                    source: "US Treasury (10Y名义-实际)".to_string(),
                })
            } else {
                None
            }
        }
        _ => None,
    };

    // Derive 10Y - 2Y yield curve spread
    let yield_spread_10y_2y = match (&us_10y_yield, &us_2y_yield) {
        (Some(y10), Some(y2)) => {
            let val = y10.value - y2.value;
            let prev = y10.prev_value - y2.prev_value;
            Some(MacroMetricPoint {
                id: "spread_10y_2y".to_string(),
                label: "美债期限利差 (10Y-2Y)".to_string(),
                value: val,
                prev_value: prev,
                change: val - prev,
                change_pct: 0.0,
                unit: "%".to_string(),
                as_of: y10.as_of.clone(),
                source: "10Y-2Y 美债利差".to_string(),
            })
        }
        _ => None,
    };

    let (gld_etf, gld_volume_ratio) = match tc_gld {
        Some((m, vr)) => (Some(m), vr),
        None => match y_gld {
            Some(s) => (Some(s.metric), s.volume_ratio_5_20),
            None => (None, None),
        },
    };

    let (ecb_cny, usd_fx_basket_20d_pct) = match ecb_fx {
        Some((cny, basket)) => (Some(cny), basket),
        None => (None, None),
    };
    let usd_cny = w_cnh.or(ecb_cny);

    let official_macro_ok = treasury_ok || nyfed_ok;
    let mut official_parts = Vec::new();
    if treasury_ok {
        official_parts.push("美国财政部 TIPS/收益率曲线");
    }
    if nyfed_ok {
        official_parts.push("纽约联储 EFFR");
    }

    let mut health = Vec::new();
    health.push(SourceHealth {
        name: "全球跨资产宏观行情".to_string(),
        ok: wscn_ok || yahoo_ok,
        detail: if wscn_ok {
            "DXY / 美债10Y·2Y / VIX / 白银 / 原油 / GLD 直连".to_string()
        } else if yahoo_ok {
            "Yahoo 跨资产日线行情".to_string()
        } else {
            "未连接".to_string()
        },
    });
    health.push(SourceHealth {
        name: "美债/联储官方数据".to_string(),
        ok: official_macro_ok || us_10y_yield.is_some(),
        detail: if official_macro_ok {
            official_parts.join(" + ")
        } else if us_10y_yield.is_some() {
            "实时美债收益率曲线在线".to_string()
        } else {
            "未连接（自动使用替代宏观源）".to_string()
        },
    });
    health.push(SourceHealth {
        name: "人民币实时汇率".to_string(),
        ok: fx_ok,
        detail: if usd_cny.as_ref().map(|m| m.source.as_str()) == Some("实时离岸汇率") {
            "实时离岸人民币 USD/CNH".to_string()
        } else if ecb_ok {
            "ECB 参考汇率".to_string()
        } else {
            "未连接".to_string()
        },
    });

    let snapshot = MacroSnapshot {
        us_10y_yield,
        us_2y_yield,
        us_10y_real_yield,
        us_10y_breakeven,
        fed_funds_rate,
        yield_spread_10y_2y,
        fed_balance_sheet: None,
        dxy_index: w_dxy.or_else(|| y_dxy.map(|s| s.metric)),
        vix_index: w_vix.or_else(|| y_vix.map(|s| s.metric)),
        silver_price: w_silver.or_else(|| y_silver.map(|s| s.metric)),
        oil_price: w_oil.or_else(|| y_oil.map(|s| s.metric)),
        gld_etf,
        gld_volume_ratio,
        usd_cny,
        usd_fx_basket_20d_pct,
    };

    (snapshot, health)
}

fn decode_entities(s: &str) -> String {
    // Decode &amp; first so double-encoded entities like &amp;nbsp; / &amp;lt; also unwrap cleanly
    s.replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&#39;", "'")
        .replace("&#x27;", "'")
        .replace("&#34;", "\"")
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&mdash;", "—")
        .replace("&ndash;", "–")
        .replace("&hellip;", "…")
}

fn strip_html_tags(s: &str) -> String {
    let mut plain = String::with_capacity(s.len());
    let mut in_tag = false;
    for ch in s.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                plain.push(' ');
            }
            _ if !in_tag => plain.push(ch),
            _ => {}
        }
    }
    plain
}

fn strip_html_and_entities(input: &str) -> String {
    let mut text = input.trim().to_string();
    if let Some(stripped) = text.strip_prefix("<![CDATA[") {
        text = stripped
            .strip_suffix("]]>")
            .unwrap_or(stripped)
            .to_string();
    }

    // 1. Decode XML/HTML entities BEFORE stripping tags (Google News RSS escapes HTML as &lt;a href=...&gt;)
    let decoded_once = decode_entities(&text);
    // 2. Strip HTML tags
    let stripped = strip_html_tags(&decoded_once);
    // 3. Second lightweight entity decode for entities that lived inside decoded text (e.g. &amp;nbsp;)
    let decoded_final = decode_entities(&stripped);

    decoded_final.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn is_redundant_rss_summary(title: &str, desc: &str, source: &str) -> bool {
    if desc.is_empty() {
        return true;
    }
    let norm = |s: &str| -> String {
        s.to_lowercase()
            .chars()
            .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation() && !"—–-：:，,。！？“”‘’（）()【】".contains(*c))
            .collect()
    };
    let n_title = norm(title);
    let n_src = norm(source);
    let mut n_desc = norm(desc);
    if !n_src.is_empty() {
        n_desc = n_desc.replace(&n_src, "");
    }
    let mut n_title_clean = n_title.clone();
    if !n_src.is_empty() {
        n_title_clean = n_title_clean.replace(&n_src, "");
    }
    if n_desc.is_empty() || n_desc == n_title || n_desc == n_title_clean {
        return true;
    }
    if !n_title_clean.is_empty() && n_desc.contains(&n_title_clean) {
        let extra = n_desc.chars().count().saturating_sub(n_title_clean.chars().count());
        return extra < 16;
    }
    false
}

fn extract_tag_value(block: &str, tag: &str) -> Option<String> {
    let open_prefix = format!("<{tag}");
    let close_tag = format!("</{tag}>");
    let start_idx = block.find(&open_prefix)?;
    let after_open = &block[start_idx + open_prefix.len()..];
    // Ensure we match exact tag boundary ('>' or whitespace)
    let first_byte = *after_open.as_bytes().first()?;
    if first_byte != b'>' && !first_byte.is_ascii_whitespace() {
        return None;
    }
    let gt_pos = after_open.find('>')?;
    let content_start = &after_open[gt_pos + 1..];
    let end_pos = content_start.find(&close_tag)?;
    Some(strip_html_and_entities(&content_start[..end_pos]))
}

fn parse_rss_items(
    xml: &str,
    default_source: &str,
    lang: &str,
    feed_type: &str,
    max_items: usize,
) -> Vec<NewsHeadline> {
    let mut out = Vec::new();
    let mut cursor = xml;
    let fallback_now = now_ms();

    while let Some(start) = cursor.find("<item") {
        let rest = &cursor[start..];
        let Some(end) = rest.find("</item>") else {
            break;
        };
        let block = &rest[..end + 7];
        cursor = &rest[end + 7..];

        let title = extract_tag_value(block, "title").unwrap_or_default();
        if title.chars().count() < 6 {
            continue;
        }
        let link = extract_tag_value(block, "link").unwrap_or_default();
        let desc = extract_tag_value(block, "description").unwrap_or_default();
        let pub_date = extract_tag_value(block, "pubDate")
            .or_else(|| extract_tag_value(block, "dc:date"))
            .unwrap_or_default();
        let source = extract_tag_value(block, "source")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_source.to_string());

        let published_at_ms = parse_pub_date_ms(&pub_date).unwrap_or(fallback_now);
        let summary = if is_redundant_rss_summary(&title, &desc, &source) {
            String::new()
        } else {
            desc.chars().take(1200).collect::<String>()
        };
        let id = format!(
            "{feed_type}_{}_{}",
            published_at_ms,
            title.chars().take(16).collect::<String>()
        );

        out.push(NewsHeadline {
            id,
            title,
            summary,
            source,
            url: link,
            published_at_ms,
            lang: lang.to_string(),
            feed_type: feed_type.to_string(),
        });
        if out.len() >= max_items {
            break;
        }
    }
    out
}

fn is_gold_or_macro_relevant(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const KEYWORDS: &[&str] = &[
        "黄金", "金价", "现货金", "白银", "贵金属", "避险", "美联储", "鲍威尔", "降息", "加息",
        "央行", "美债", "收益率", "美元", "通胀", "cpi", "pce", "非农", "关税", "制裁", "地缘",
        "中东", "冲突", "战争", "停火", "国债", "财政", "赤字", "滞胀", "衰退", "黄金etf",
        "gold", "bullion", "xau", "silver", "precious", "fed", "federal reserve", "powell",
        "fomc", "rate cut", "rate hike", "interest rate", "treasury", "yield", "dollar", "dxy",
        "inflation", "cpi", "pce", "payroll", "tariff", "sanction", "geopolit", "safe haven",
        "central bank", "etf", "pboc", "ecb", "boj",
    ];
    KEYWORDS.iter().any(|kw| lower.contains(kw))
}

fn is_policy_oriented(text: &str) -> bool {
    let lower = text.to_ascii_lowercase();
    const POLICY_KW: &[&str] = &[
        "美联储", "央行", "降息", "加息", "货币政策", "财政", "关税", "制裁", "利率决议",
        "缩表", "扩表", "购金", "储备", "鲍威尔", "fomc", "federal reserve", "central bank",
        "monetary policy", "rate cut", "rate hike", "tariff", "fiscal", "treasury", "ecb", "pboc",
    ];
    POLICY_KW.iter().any(|kw| lower.contains(kw))
}

async fn fetch_rss_feed(
    client: &reqwest::Client,
    url: &str,
    default_source: &str,
    lang: &str,
    feed_type: &str,
    max_items: usize,
) -> Option<Vec<NewsHeadline>> {
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let xml = resp.text().await.ok()?;
    let items = parse_rss_items(&xml, default_source, lang, feed_type, max_items);
    if items.is_empty() {
        None
    } else {
        Some(items)
    }
}

/// WallstreetCN public global live wire (fast & reliable in China and globally).
async fn fetch_wscn_live_news(client: &reqwest::Client) -> Option<Vec<NewsHeadline>> {
    let url = "https://api-one-wscn.awtmt.com/apiv1/content/lives?channel=global-channel&limit=50";
    let resp = client.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: Value = resp.json().await.ok()?;
    let items = json.get("data")?.get("items")?.as_array()?;
    let mut out = Vec::new();
    for item in items {
        let title_raw = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let content_raw = item
            .get("content_text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let combined = if title_raw.is_empty() {
            content_raw.to_string()
        } else {
            format!("{title_raw} {content_raw}")
        };
        if combined.chars().count() < 8 || !is_gold_or_macro_relevant(&combined) {
            continue;
        }
        let display_title = if !title_raw.is_empty() {
            strip_html_and_entities(title_raw)
        } else {
            strip_html_and_entities(content_raw)
                .chars()
                .take(72)
                .collect::<String>()
        };
        let summary = strip_html_and_entities(content_raw)
            .chars()
            .take(1500)
            .collect::<String>();
        let ts_secs = parse_i64(item.get("display_time")).unwrap_or(now_ms() / 1000);
        let live_id = parse_i64(item.get("id"));
        let uri = item
            .get("uri")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty() && (s.starts_with("http://") || s.starts_with("https://")))
            .or_else(|| {
                item.get("article")
                    .and_then(|a| a.get("uri"))
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && (s.starts_with("http://") || s.starts_with("https://")))
            })
            .map(|s| s.to_string())
            .unwrap_or_else(|| match live_id {
                Some(id) if id > 0 => format!("https://wallstreetcn.com/livenews/{id}"),
                _ => "https://wallstreetcn.com/live/global".to_string(),
            });
        let feed_type = if is_policy_oriented(&combined) {
            "policy"
        } else {
            "news"
        };
        out.push(NewsHeadline {
            id: format!("wscn_{ts_secs}_{}", out.len()),
            title: display_title,
            summary,
            source: "华尔街见闻".to_string(),
            url: uri,
            published_at_ms: ts_secs * 1000,
            lang: "zh".to_string(),
            feed_type: feed_type.to_string(),
        });
        if out.len() >= 18 {
            break;
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

async fn fetch_all_headlines(client: &reqwest::Client) -> (Vec<NewsHeadline>, Vec<SourceHealth>) {
    let (fed_rss, wscn, gnews_zh, gnews_en, cnbc_rss) = tokio::join!(
        fetch_rss_feed(
            client,
            "https://www.federalreserve.gov/feeds/press_monetary.xml",
            "Federal Reserve",
            "en",
            "policy",
            8,
        ),
        fetch_wscn_live_news(client),
        fetch_rss_feed(
            client,
            "https://news.google.com/rss/search?q=%E9%BB%84%E9%87%91+OR+%E9%87%91%E4%BB%B7+OR+%E7%BE%8E%E8%81%94%E5%82%A8+when:7d&hl=zh-CN&gl=CN&ceid=CN:zh-Hans",
            "Google News 中文",
            "zh",
            "news",
            14,
        ),
        fetch_rss_feed(
            client,
            "https://news.google.com/rss/search?q=gold+price+OR+Federal+Reserve+OR+gold+bullion+when:3d&hl=en-US&gl=US&ceid=US:en",
            "Google News EN",
            "en",
            "news",
            12,
        ),
        fetch_rss_feed(
            client,
            "https://www.cnbc.com/id/10000664/device/rss/rss.html",
            "CNBC Finance",
            "en",
            "news",
            12,
        ),
    );

    let fed_ok = fed_rss.is_some();
    let wscn_ok = wscn.is_some();
    let gnews_ok = gnews_zh.is_some() || gnews_en.is_some() || cnbc_rss.is_some();

    let mut all = Vec::new();
    if let Some(items) = fed_rss {
        all.extend(items);
    }
    if let Some(items) = wscn {
        all.extend(items);
    }
    if let Some(mut items) = gnews_zh {
        for item in &mut items {
            if is_policy_oriented(&item.title) {
                item.feed_type = "policy".to_string();
            }
        }
        all.extend(items);
    }
    if let Some(mut items) = gnews_en {
        for item in &mut items {
            if is_policy_oriented(&item.title) {
                item.feed_type = "policy".to_string();
            }
        }
        all.extend(items);
    }
    if let Some(items) = cnbc_rss {
        for mut item in items {
            if is_gold_or_macro_relevant(&item.title) {
                if is_policy_oriented(&item.title) {
                    item.feed_type = "policy".to_string();
                }
                all.push(item);
            }
        }
    }

    // Deduplicate by normalized title prefix & sort newest first
    all.sort_by(|a, b| b.published_at_ms.cmp(&a.published_at_ms));
    let mut seen: HashSet<String> = HashSet::new();
    let mut deduped = Vec::new();
    for item in all {
        let key: String = item
            .title
            .to_ascii_lowercase()
            .chars()
            .filter(|c| !c.is_whitespace() && !c.is_ascii_punctuation())
            .take(24)
            .collect();
        if key.is_empty() || seen.insert(key) {
            deduped.push(item);
        }
        if deduped.len() >= 36 {
            break;
        }
    }

    let health = vec![
        SourceHealth {
            name: "美联储政策源 (Fed RSS)".to_string(),
            ok: fed_ok,
            detail: if fed_ok {
                "官方货币政策声明".to_string()
            } else {
                "暂不可达".to_string()
            },
        },
        SourceHealth {
            name: "实时财经快讯".to_string(),
            ok: wscn_ok || gnews_ok,
            detail: match (wscn_ok, gnews_ok) {
                (true, true) => "华尔街见闻 + 国际财经 RSS".to_string(),
                (true, false) => "华尔街见闻实时快讯".to_string(),
                (false, true) => "国际财经 RSS (Google/CNBC)".to_string(),
                (false, false) => "暂不可达（支持下方手动添加事件推演）".to_string(),
            },
        },
    ];

    (deduped, health)
}

/// Fetches Domestic 4 Major Gold ETFs total AUM (518880, 159937, 159934, 518800) & SPDR GLD shares via Tencent CDN,
/// plus 518880 5D/20D volume ratio and real-time SGE Au99.99 / Au(T+D) / XAU/USD / USD/CNH benchmark.
async fn fetch_enriched_domestic_market(client: &reqwest::Client) -> Option<DomesticGoldQuote> {
    let (quote_res, etf_aum_res, etf_klines_res) = tokio::join!(
        fetch_domestic_gold_quote_with_client(client),
        async {
            let resp = client
                .get("https://qt.gtimg.cn/q=s_sh518880,s_sz159937,s_sz159934,s_sh518800,usGLD")
                .send()
                .await
                .ok()?;
            if !resp.status().is_success() {
                return None;
            }
            let bytes = resp.bytes().await.ok()?;
            Some(String::from_utf8_lossy(&bytes).into_owned())
        },
        fetch_wscn_klines(client, "518880.SS", "1d", 25),
    );

    let mut q = quote_res.ok()?;

    if let Some(raw_txt) = etf_aum_res {
        let mut total_aum_yi = 0.0;
        let mut aum_cnt = 0usize;
        let mut gld_px = 0.0;
        let mut gld_shares = 0.0;

        for line in raw_txt.lines() {
            if line.contains("s_sh518880=")
                || line.contains("s_sz159937=")
                || line.contains("s_sz159934=")
                || line.contains("s_sh518800=")
            {
                let parts: Vec<&str> = line.split('~').collect();
                if let Some(v) = parts.get(9).and_then(|s| s.trim().parse::<f64>().ok()) {
                    if v > 1.0 && v < 10_000.0 {
                        total_aum_yi += v;
                        aum_cnt += 1;
                    }
                }
            } else if line.contains("v_usGLD=") {
                let parts: Vec<&str> = line.split('~').collect();
                gld_px = parts
                    .get(3)
                    .and_then(|s| s.trim().parse::<f64>().ok())
                    .unwrap_or(0.0);
                // Find the outstanding shares field (typically ~200M..700M shares near the tail)
                for p in parts.iter().rev().take(8) {
                    if let Ok(sh) = p.trim().parse::<f64>() {
                        if (100_000_000.0..=1_500_000_000.0).contains(&sh) {
                            gld_shares = sh;
                            break;
                        }
                    }
                }
            }
        }

        if aum_cnt >= 2 && total_aum_yi > 50.0 {
            q.cn_etf_total_aum_yi = Some(total_aum_yi);
            let ref_cny_g = if q.au9999_price > 100.0 {
                q.au9999_price
            } else if q.xau_spot_usd > 100.0 && q.usd_cnh > 4.0 {
                (q.xau_spot_usd * q.usd_cnh) / 31.1034768
            } else {
                0.0
            };
            if ref_cny_g > 100.0 {
                // 1 亿元 = 1e8 CNY; 1 吨 = 1e6 克 -> tonnes = (total_aum_yi * 1e8) / ref_cny_g / 1e6 = total_aum_yi * 100 / ref_cny_g
                q.cn_etf_total_tonnes = Some((total_aum_yi * 100.0) / ref_cny_g);
            }
        }

        if gld_px > 40.0 && gld_shares > 50_000_000.0 && q.xau_spot_usd > 500.0 {
            let nav_usd = gld_px * gld_shares;
            let total_oz = nav_usd / q.xau_spot_usd;
            let tonnes = total_oz / 32_150.746_6;
            if (300.0..=2500.0).contains(&tonnes) {
                q.spdr_gld_tonnes = Some(tonnes);
            }
        }
    }

    if let Ok(etf_bars) = etf_klines_res {
        let completed = if etf_bars.len() > 21 {
            &etf_bars[..etf_bars.len() - 1]
        } else {
            &etf_bars[..]
        };
        if completed.len() >= 20 {
            let last20 = &completed[completed.len() - 20..];
            let last5 = &completed[completed.len() - 5..];
            let avg20 = last20.iter().map(|b| b.volume).sum::<f64>() / 20.0;
            let avg5 = last5.iter().map(|b| b.volume).sum::<f64>() / 5.0;
            if avg20 > 0.0 {
                q.cn_etf_volume_ratio = Some(avg5 / avg20);
            }
        }
    }

    Some(q)
}

fn is_gold_critical_calendar_item(country_id: &str, importance: u8, title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    const HIGH_GOLD_KW: &[&str] = &[
        "非农",
        "失业率",
        "cpi",
        "pce",
        "ppi",
        "美联储",
        "fomc",
        "利率决议",
        "鲍威尔",
        "央行",
        "黄金储备",
        "初请失业金",
        "零售销售",
        "实际gdp",
        "gdp年化",
        "制造业pmi",
        "服务业pmi",
        "密歇根大学",
        "adp就业",
        "点阵图",
        "会议纪要",
    ];
    let has_kw = HIGH_GOLD_KW.iter().any(|kw| lower.contains(kw));
    match country_id {
        "US" => (importance >= 3 && (has_kw || importance >= 4)) || (importance >= 2 && has_kw),
        "CH" => {
            lower.contains("黄金储备")
                || lower.contains("外汇储备")
                || (importance >= 3
                    && (lower.contains("cpi")
                        || lower.contains("lpr")
                        || lower.contains("gdp")
                        || lower.contains("制造业pmi")
                        || lower.contains("降准")
                        || lower.contains("降息")))
        }
        "EZ" | "JP" => importance >= 3 && (lower.contains("利率决议") || lower.contains("央行")),
        _ => importance >= 3 && (lower.contains("美联储") || lower.contains("fomc") || lower.contains("黄金")),
    }
}

/// Fetches real-time official economic calendar schedules (with previous/forecast/actual values) from WallstreetCN.
async fn fetch_live_macro_calendar(client: &reqwest::Client) -> Vec<LiveMacroCalendarItem> {
    let now_sec = now_ms() / 1000;
    let start_sec = now_sec - 24 * 3600;
    let end_sec = now_sec + 21 * 86400;
    let url = format!(
        "https://api-one-wscn.awtmt.com/apiv1/finance/macrodatas?start={start_sec}&end={end_sec}"
    );
    let Ok(resp) = client.get(&url).send().await else {
        return Vec::new();
    };
    if !resp.status().is_success() {
        return Vec::new();
    }
    let Ok(json) = resp.json::<Value>().await else {
        return Vec::new();
    };
    let Some(items) = json
        .get("data")
        .and_then(|d| d.get("items"))
        .and_then(|a| a.as_array())
    else {
        return Vec::new();
    };

    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for item in items {
        if parse_i64(item.get("deleted_at")).unwrap_or(0) != 0 {
            continue;
        }
        let Some(pub_sec) = parse_i64(item.get("public_date")) else {
            continue;
        };
        let country_id = item
            .get("country_id")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let country = item
            .get("country")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        let title_raw = item
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim();
        if title_raw.is_empty() {
            continue;
        }
        let importance = parse_i64(item.get("importance")).unwrap_or(1).clamp(1, 5) as u8;
        if !is_gold_critical_calendar_item(country_id, importance, title_raw) {
            continue;
        }

        let full_title = if !country.is_empty() && !title_raw.starts_with(country) {
            format!("{country}{title_raw}")
        } else {
            title_raw.to_string()
        };
        let dedup_key = format!("{pub_sec}_{full_title}");
        if !seen.insert(dedup_key) {
            continue;
        }

        let id = parse_i64(item.get("id"))
            .map(|v| format!("cal_{v}"))
            .unwrap_or_else(|| format!("cal_{pub_sec}_{}", out.len()));
        let actual = item
            .get("actual")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let forecast = item
            .get("forecast")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let previous = item
            .get("previous")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let unit = item
            .get("unit")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();

        out.push(LiveMacroCalendarItem {
            id,
            title: full_title,
            country: country.to_string(),
            importance,
            scheduled_at_ms: pub_sec * 1000,
            actual,
            forecast,
            previous,
            unit,
        });
    }

    out.sort_by_key(|e| e.scheduled_at_ms);
    // Keep at most 4 recently released (within 24h) + up to 16 upcoming events
    let now = now_ms();
    let recent: Vec<LiveMacroCalendarItem> = out
        .iter()
        .filter(|e| e.scheduled_at_ms <= now)
        .cloned()
        .rev()
        .take(4)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .collect();
    let upcoming: Vec<LiveMacroCalendarItem> = out
        .into_iter()
        .filter(|e| e.scheduled_at_ms > now)
        .take(16)
        .collect();

    let mut combined = recent;
    combined.extend(upcoming);
    combined
}

pub async fn fetch_analysis_bundle(source: &str) -> Result<AnalysisBundle, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .user_agent("GoldPulseTauri/0.1")
        .build()
        .map_err(|e| format!("HTTP client init failed: {e}"))?;

    let is_okx = source == "okx";
    let is_sge_spot = source == "sge_spot";

    let (
        k15m,
        k1h,
        k4h,
        k1d,
        taker_1h_opt,
        taker_1d_opt,
        orderbook,
        cross_market,
        derivatives,
        domestic_opt,
        calendar_events,
        (macro_data, macro_health),
        (headlines, news_health),
    ) = tokio::join!(
        fetch_rich_klines_for_source(&client, source, "15m", 120),
        fetch_rich_klines_for_source(&client, source, "1h", 200),
        fetch_rich_klines_for_source(&client, source, "4h", 200),
        fetch_rich_klines_for_source(&client, source, "1d", 260),
        async {
            if is_okx {
                fetch_binance_rich_klines(&client, "1h", 48).await.ok()
            } else {
                None
            }
        },
        async {
            if is_okx {
                fetch_binance_rich_klines(&client, "1d", 30).await.ok()
            } else {
                None
            }
        },
        fetch_orderbook(&client, source),
        async {
            if is_sge_spot {
                None
            } else {
                fetch_cross_market(&client).await
            }
        },
        async {
            if is_sge_spot {
                None
            } else {
                fetch_okx_derivatives(&client).await
            }
        },
        fetch_enriched_domestic_market(&client),
        fetch_live_macro_calendar(&client),
        fetch_macro_snapshot(&client),
        fetch_all_headlines(&client),
    );

    let klines_15m = k15m.unwrap_or_default();
    let klines_1h = k1h.unwrap_or_default();
    let klines_4h = k4h.unwrap_or_default();
    let klines_1d = k1d.unwrap_or_default();

    let mut domestic_market = domestic_opt;
    if let Some(ref mut dm) = domestic_market {
        if dm.xau_at_sge_close.is_none() {
            let sge_ts_sec = (dm.au9999_updated_at_ms.max(dm.autd_updated_at_ms)) / 1000;
            if sge_ts_sec > 0 {
                if let Some(bar) = klines_15m
                    .iter()
                    .rev()
                    .find(|k| k.time <= sge_ts_sec + 900)
                    .or_else(|| {
                        klines_1h
                            .iter()
                            .rev()
                            .find(|k| k.time <= sge_ts_sec + 3600)
                    })
                    .or_else(|| klines_15m.last())
                {
                    dm.xau_at_sge_close = Some(bar.close);
                }
            }
        }
    }

    let taker_flow_1h = if is_sge_spot {
        Vec::new()
    } else if is_okx {
        taker_1h_opt.unwrap_or_default()
    } else {
        klines_1h.iter().rev().take(48).rev().cloned().collect()
    };
    let taker_flow_1d = if is_sge_spot {
        Vec::new()
    } else if is_okx {
        taker_1d_opt.unwrap_or_default()
    } else {
        klines_1d.iter().rev().take(30).rev().cloned().collect()
    };

    let src_label = match source {
        "sge_spot" => "沪伦现货",
        "okx" => "XAUT",
        _ => "PAXG",
    };

    let mut source_health = vec![
        SourceHealth {
            name: "多周期技术 K 线".to_string(),
            ok: !klines_1d.is_empty() && !klines_1h.is_empty(),
            detail: format!(
                "{} 15m({}) / 1h({}) / 4h({}) / 1d({})",
                src_label,
                klines_15m.len(),
                klines_1h.len(),
                klines_4h.len(),
                klines_1d.len()
            ),
        },
        SourceHealth {
            name: "上海金与黄金ETF基准".to_string(),
            ok: domestic_market.is_some(),
            detail: if let Some(ref dm) = domestic_market {
                format!(
                    "Au99.99 ¥{:.2} · 518880 ¥{:.3}{}",
                    dm.au9999_price,
                    dm.etf_518880_price,
                    if dm.cn_etf_total_aum_yi.is_some() {
                        " · 四大ETF规模在线"
                    } else {
                        ""
                    }
                )
            } else {
                "暂未连接上海金快照".to_string()
            },
        },
        SourceHealth {
            name: "官方宏观财经日历".to_string(),
            ok: !calendar_events.is_empty(),
            detail: if !calendar_events.is_empty() {
                format!("已同步 {} 项重点日程与预期值", calendar_events.len())
            } else {
                "使用本地规则排期兜底".to_string()
            },
        },
    ];
    source_health.extend(macro_health);
    source_health.extend(news_health);

    Ok(AnalysisBundle {
        fetched_at_ms: now_ms(),
        source: source.to_string(),
        klines_15m,
        klines_1h,
        klines_4h,
        klines_1d,
        taker_flow_1h,
        taker_flow_1d,
        orderbook,
        cross_market,
        derivatives,
        macro_data,
        headlines,
        source_health,
        domestic_market,
        calendar_events,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn civil_date_roundtrip() {
        let days = days_from_civil(2026, 11, 24);
        assert_eq!(civil_from_days(days), (2026, 11, 24));
        let leap_days = days_from_civil(2024, 2, 29);
        assert_eq!(civil_from_days(leap_days), (2024, 2, 29));
    }

    #[test]
    fn parse_rss_and_dates() {
        let xml = r##"
        <rss><channel>
          <item>
            <title><![CDATA[美联储释放超预期降息信号 &amp; 现货黄金创历史新高]]></title>
            <link>https://example.com/gold-1</link>
            <description><![CDATA[<p>美债收益率回落推动金价突破历史高位，机构买盘持续净流入。</p>]]></description>
            <pubDate>Mon, 23 Nov 2026 14:30:00 GMT</pubDate>
            <source>Reuters</source>
          </item>
          <item>
            <title>一张表看懂！华尔街“彻底信了”：美联储本周加息 - 财联社</title>
            <link>https://news.google.com/rss/articles/CBMiTEST</link>
            <description>&lt;a href="https://news.google.com/rss/articles/CBMiTEST" target="_blank"&gt;一张表看懂！华尔街“彻底信了”：美联储本周加息&lt;/a&gt;&amp;nbsp;&amp;nbsp;&lt;font color="#6f6f6f"&gt;财联社&lt;/font&gt;</description>
            <pubDate>2026-11-22T18:00:00Z</pubDate>
            <source>财联社</source>
          </item>
        </channel></rss>"##;

        let items = parse_rss_items(xml, "Default", "zh", "news", 10);
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].title, "美联储释放超预期降息信号 & 现货黄金创历史新高");
        assert_eq!(items[0].summary, "美债收益率回落推动金价突破历史高位，机构买盘持续净流入。");
        assert_eq!(items[0].source, "Reuters");
        assert!(items[0].published_at_ms > items[1].published_at_ms);
        assert!(is_policy_oriented(&items[0].title));
        // Google News escaped <a href=...> duplicate description must be stripped cleanly to empty summary
        assert_eq!(items[1].summary, "");
        assert!(!items[1].summary.contains("<a"));
    }

    #[test]
    fn orderbook_imbalance_math() {
        let bids = vec![
            serde_json::json!(["2700.0", "3.0"]),
            serde_json::json!(["2699.0", "2.0"]),
        ];
        let asks = vec![
            serde_json::json!(["2701.0", "1.0"]),
            serde_json::json!(["2702.0", "1.0"]),
        ];
        let snap = compute_orderbook_snapshot("binance", &bids, &asks).expect("snapshot");
        assert_eq!(snap.levels, 2);
        assert!(snap.imbalance_ratio > 0.4);
        assert!((snap.best_bid - 2700.0).abs() < 1e-6);
        assert!((snap.best_ask - 2701.0).abs() < 1e-6);
    }

    #[test]
    fn us_date_normalization() {
        assert_eq!(normalize_us_date("11/23/2026"), "2026-11-23");
        assert_eq!(normalize_us_date("1/5/2026"), "2026-01-05");
    }
}
