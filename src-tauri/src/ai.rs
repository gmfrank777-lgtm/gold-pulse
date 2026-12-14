use crate::models::{AiChatRequest, AiModelConfig, AiStreamEvent, AiTestResult};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{async_runtime::JoinHandle, AppHandle, Emitter};

pub struct AiStreamManager {
    active_tasks: Arc<Mutex<HashMap<String, JoinHandle<()>>>>,
}

impl AiStreamManager {
    pub fn new() -> Self {
        Self {
            active_tasks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn start(&self, app: AppHandle, req: AiChatRequest) {
        let req_id = req.request_id.clone();
        let tasks_ref = Arc::clone(&self.active_tasks);
        let cleanup_id = req_id.clone();
        let mut guard = self
            .active_tasks
            .lock()
            .expect("ai stream manager lock poisoned");
        if let Some(prev_handle) = guard.remove(&req_id) {
            prev_handle.abort();
        }
        let task = tauri::async_runtime::spawn(async move {
            run_ai_stream(app, req).await;
            if let Ok(mut map) = tasks_ref.lock() {
                map.remove(&cleanup_id);
            }
        });
        guard.insert(req_id, task);
    }

    pub fn stop(&self, request_id: Option<String>) {
        let mut guard = self
            .active_tasks
            .lock()
            .expect("ai stream manager lock poisoned");
        match request_id {
            Some(target) if !target.is_empty() => {
                if let Some(handle) = guard.remove(&target) {
                    handle.abort();
                }
            }
            _ => {
                for (_, handle) in guard.drain() {
                    handle.abort();
                }
            }
        }
    }
}

fn validate_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("请先填写 API Base URL".to_string());
    }
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("API Base URL 必须以 http:// 或 https:// 开头".to_string());
    }
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("API Base URL 包含非法空白或控制字符".to_string());
    }
    Ok(trimmed.to_string())
}

fn resolve_openai_chat_url(base_url: &str) -> String {
    let b = base_url.trim_end_matches('/');
    if b.ends_with("/chat/completions") {
        b.to_string()
    } else {
        format!("{b}/chat/completions")
    }
}

fn resolve_openai_models_url(base_url: &str) -> String {
    let b = base_url.trim_end_matches('/');
    if let Some(prefix) = b.strip_suffix("/chat/completions") {
        format!("{prefix}/models")
    } else if b.ends_with("/models") {
        b.to_string()
    } else {
        format!("{b}/models")
    }
}

fn resolve_anthropic_messages_url(base_url: &str) -> String {
    let b = base_url.trim_end_matches('/');
    if b.ends_with("/v1/messages") || b.ends_with("/messages") {
        b.to_string()
    } else if b.ends_with("/v1") {
        format!("{b}/messages")
    } else {
        format!("{b}/v1/messages")
    }
}

fn resolve_gemini_url(base_url: &str, model: &str, streaming: bool) -> String {
    let b = base_url.trim_end_matches('/');
    let clean_model = model.trim().trim_start_matches("models/");
    if streaming {
        format!("{b}/models/{clean_model}:streamGenerateContent?alt=sse")
    } else {
        format!("{b}/models/{clean_model}:generateContent")
    }
}

fn build_http_client(timeout_secs: u64) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(timeout_secs))
        .user_agent("GoldPulseTauri/0.1")
        .build()
        .map_err(|e| format!("HTTP 客户端初始化失败: {e}"))
}

fn format_upstream_error(status: u16, body: &str) -> String {
    let parsed_msg = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| {
            v.get("error")
                .and_then(|e| e.get("message").or(Some(e)))
                .and_then(|m| m.as_str())
                .or_else(|| v.get("message").and_then(|m| m.as_str()))
                .or_else(|| v.get("detail").and_then(|m| m.as_str()))
                .map(|s| s.to_string())
        })
        .unwrap_or_else(|| body.trim().chars().take(180).collect());

    let hint = match status {
        401 => "认证失败（请检查 API Key 是否正确）",
        403 => "无权访问（请检查密钥权限、余额或地区限制）",
        404 => "接口或模型不存在（请核对 Base URL 与 Model ID）",
        429 => "请求触发限流或额度不足（429）",
        500..=599 => "上游模型服务暂时异常",
        _ => "请求失败",
    };

    if parsed_msg.is_empty() {
        format!("HTTP {status}：{hint}")
    } else {
        format!("HTTP {status} {hint} — {parsed_msg}")
    }
}

fn emit_event(app: &AppHandle, evt: AiStreamEvent) {
    let _ = app.emit("ai:stream", evt);
}

fn parse_openai_sse_payload(data: &str) -> (String, String, bool) {
    if data == "[DONE]" {
        return (String::new(), String::new(), true);
    }
    let Ok(json) = serde_json::from_str::<Value>(data) else {
        return (String::new(), String::new(), false);
    };
    let Some(choice) = json
        .get("choices")
        .and_then(|c| c.as_array())
        .and_then(|a| a.first())
    else {
        return (String::new(), String::new(), false);
    };

    let delta_obj = choice.get("delta").or_else(|| choice.get("message"));
    let mut content = String::new();
    let mut reasoning = String::new();
    if let Some(d) = delta_obj {
        if let Some(s) = d.get("content").and_then(|v| v.as_str()) {
            content.push_str(s);
        }
        if let Some(r) = d
            .get("reasoning_content")
            .or_else(|| d.get("reasoning"))
            .and_then(|v| v.as_str())
        {
            reasoning.push_str(r);
        }
    }
    let done = choice
        .get("finish_reason")
        .and_then(|v| v.as_str())
        .is_some_and(|r| !r.is_empty());
    (content, reasoning, done)
}

fn parse_gemini_sse_payload(data: &str) -> (String, String, bool) {
    let Ok(json) = serde_json::from_str::<Value>(data) else {
        return (String::new(), String::new(), false);
    };
    let mut content = String::new();
    let mut reasoning = String::new();
    if let Some(parts) = json
        .get("candidates")
        .and_then(|c| c.as_array())
        .and_then(|a| a.first())
        .and_then(|c| c.get("content"))
        .and_then(|c| c.get("parts"))
        .and_then(|p| p.as_array())
    {
        for part in parts {
            let is_thought = part
                .get("thought")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if let Some(t) = part.get("text").and_then(|v| v.as_str()) {
                if is_thought {
                    reasoning.push_str(t);
                } else {
                    content.push_str(t);
                }
            }
        }
    }
    (content, reasoning, false)
}

fn parse_anthropic_sse_payload(data: &str) -> (String, String, bool) {
    let Ok(json) = serde_json::from_str::<Value>(data) else {
        return (String::new(), String::new(), false);
    };
    let evt_type = json.get("type").and_then(|v| v.as_str()).unwrap_or("");
    if evt_type == "message_stop" {
        return (String::new(), String::new(), true);
    }
    if evt_type == "content_block_delta" {
        if let Some(delta) = json.get("delta") {
            let d_type = delta.get("type").and_then(|v| v.as_str()).unwrap_or("");
            if d_type == "text_delta" {
                let txt = delta.get("text").and_then(|v| v.as_str()).unwrap_or("");
                return (txt.to_string(), String::new(), false);
            }
            if d_type == "thinking_delta" {
                let thk = delta.get("thinking").and_then(|v| v.as_str()).unwrap_or("");
                return (String::new(), thk.to_string(), false);
            }
        }
    }
    (String::new(), String::new(), false)
}

fn build_provider_request(
    client: &reqwest::Client,
    config: &AiModelConfig,
    system_prompt: &str,
    messages: &[crate::models::AiChatMessage],
    streaming: bool,
) -> Result<reqwest::RequestBuilder, String> {
    let base = validate_base_url(&config.base_url)?;
    let model = config.model.trim();
    if model.is_empty() {
        return Err("请先填写模型名称 (Model ID)".to_string());
    }
    let temperature = config.temperature.unwrap_or(0.5).clamp(0.0, 2.0);
    let max_tokens = config.max_tokens.unwrap_or(2048).clamp(64, 16384);
    let api_key = config.api_key.trim();

    match config.provider.as_str() {
        "gemini" => {
            if api_key.is_empty() {
                return Err("Gemini 原生协议需要填写 API Key".to_string());
            }
            let url = resolve_gemini_url(&base, model, streaming);
            let contents: Vec<Value> = messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| {
                    json!({
                        "role": if m.role == "assistant" { "model" } else { "user" },
                        "parts": [{ "text": m.content }]
                    })
                })
                .collect();
            let mut body = json!({
                "contents": contents,
                "generationConfig": {
                    "temperature": temperature,
                    "maxOutputTokens": max_tokens,
                }
            });
            if !system_prompt.trim().is_empty() {
                body["systemInstruction"] = json!({
                    "parts": [{ "text": system_prompt }]
                });
            }
            Ok(client
                .post(url)
                .header("x-goog-api-key", api_key)
                .header("content-type", "application/json")
                .json(&body))
        }
        "anthropic" => {
            if api_key.is_empty() {
                return Err("Anthropic Claude 协议需要填写 API Key".to_string());
            }
            let url = resolve_anthropic_messages_url(&base);
            let msgs: Vec<Value> = messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| {
                    json!({
                        "role": if m.role == "assistant" { "assistant" } else { "user" },
                        "content": m.content
                    })
                })
                .collect();
            let mut body = json!({
                "model": model,
                "max_tokens": max_tokens,
                "temperature": temperature.min(1.0),
                "stream": streaming,
                "messages": msgs
            });
            if !system_prompt.trim().is_empty() {
                body["system"] = json!(system_prompt);
            }
            Ok(client
                .post(url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .header("content-type", "application/json")
                .json(&body))
        }
        _ => {
            // OpenAI-compatible (OpenAI, DeepSeek, SiliconFlow, DashScope, GLM, Kimi, Ollama, OpenRouter, etc.)
            let url = resolve_openai_chat_url(&base);
            let mut msgs: Vec<Value> = Vec::with_capacity(messages.len() + 1);
            if !system_prompt.trim().is_empty() {
                msgs.push(json!({ "role": "system", "content": system_prompt }));
            }
            for m in messages {
                msgs.push(json!({ "role": m.role, "content": m.content }));
            }
            let body = json!({
                "model": model,
                "messages": msgs,
                "temperature": temperature,
                "max_tokens": max_tokens,
                "stream": streaming
            });
            let mut rb = client
                .post(url)
                .header("content-type", "application/json")
                .header("accept", if streaming { "text/event-stream" } else { "application/json" });
            if !api_key.is_empty() {
                rb = rb.bearer_auth(api_key);
            }
            Ok(rb.json(&body))
        }
    }
}

fn parse_non_streaming_reply(provider: &str, body: &str) -> Result<(String, String), String> {
    let json: Value =
        serde_json::from_str(body).map_err(|e| format!("模型响应 JSON 解析失败: {e}"))?;
    match provider {
        "gemini" => {
            let (c, r, _) = parse_gemini_sse_payload(body);
            Ok((c, r))
        }
        "anthropic" => {
            let mut content = String::new();
            let mut reasoning = String::new();
            if let Some(arr) = json.get("content").and_then(|v| v.as_array()) {
                for block in arr {
                    let b_type = block.get("type").and_then(|v| v.as_str()).unwrap_or("");
                    if b_type == "text" {
                        if let Some(t) = block.get("text").and_then(|v| v.as_str()) {
                            content.push_str(t);
                        }
                    } else if b_type == "thinking" {
                        if let Some(t) = block.get("thinking").and_then(|v| v.as_str()) {
                            reasoning.push_str(t);
                        }
                    }
                }
            }
            Ok((content, reasoning))
        }
        _ => {
            let (c, r, _) = parse_openai_sse_payload(body);
            Ok((c, r))
        }
    }
}

async fn run_ai_stream(app: AppHandle, req: AiChatRequest) {
    let req_id = req.request_id.clone();
    let provider = req.config.provider.clone();

    let client = match build_http_client(180) {
        Ok(c) => c,
        Err(e) => {
            emit_event(
                &app,
                AiStreamEvent {
                    request_id: req_id,
                    delta: String::new(),
                    reasoning_delta: String::new(),
                    done: true,
                    error: Some(e),
                },
            );
            return;
        }
    };

    let rb = match build_provider_request(
        &client,
        &req.config,
        &req.system_prompt,
        &req.messages,
        true,
    ) {
        Ok(b) => b,
        Err(e) => {
            emit_event(
                &app,
                AiStreamEvent {
                    request_id: req_id,
                    delta: String::new(),
                    reasoning_delta: String::new(),
                    done: true,
                    error: Some(e),
                },
            );
            return;
        }
    };

    let mut resp = match rb.send().await {
        Ok(r) => r,
        Err(e) => {
            emit_event(
                &app,
                AiStreamEvent {
                    request_id: req_id,
                    delta: String::new(),
                    reasoning_delta: String::new(),
                    done: true,
                    error: Some(format!("无法连接模型服务：{e}")),
                },
            );
            return;
        }
    };

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let err_body = resp.text().await.unwrap_or_default();
        emit_event(
            &app,
            AiStreamEvent {
                request_id: req_id,
                delta: String::new(),
                reasoning_delta: String::new(),
                done: true,
                error: Some(format_upstream_error(status, &err_body)),
            },
        );
        return;
    }

    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    // Fallback: some custom gateways ignore `stream: true` and return plain application/json
    if content_type.contains("application/json") && !content_type.contains("event-stream") {
        let full_body = resp.text().await.unwrap_or_default();
        match parse_non_streaming_reply(&provider, &full_body) {
            Ok((delta, reasoning_delta)) => {
                emit_event(
                    &app,
                    AiStreamEvent {
                        request_id: req_id,
                        delta,
                        reasoning_delta,
                        done: true,
                        error: None,
                    },
                );
            }
            Err(e) => {
                emit_event(
                    &app,
                    AiStreamEvent {
                        request_id: req_id,
                        delta: String::new(),
                        reasoning_delta: String::new(),
                        done: true,
                        error: Some(e),
                    },
                );
            }
        }
        return;
    }

    // UTF-8 safe byte buffer split on '\n' so multi-byte Chinese characters never corrupt across TCP chunks
    let mut line_buf: Vec<u8> = Vec::with_capacity(4096);

    while let Ok(Some(chunk)) = resp.chunk().await {
        line_buf.extend_from_slice(&chunk);

        while let Some(nl_pos) = line_buf.iter().position(|&b| b == b'\n') {
            let raw_line: Vec<u8> = line_buf.drain(..=nl_pos).collect();
            let line = String::from_utf8_lossy(&raw_line);
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with(':') {
                continue;
            }
            let Some(payload) = trimmed.strip_prefix("data:") else {
                continue;
            };
            let data = payload.trim();
            if data.is_empty() {
                continue;
            }

            let (delta, reasoning_delta, is_done) = match provider.as_str() {
                "gemini" => parse_gemini_sse_payload(data),
                "anthropic" => parse_anthropic_sse_payload(data),
                _ => parse_openai_sse_payload(data),
            };

            if !delta.is_empty() || !reasoning_delta.is_empty() {
                emit_event(
                    &app,
                    AiStreamEvent {
                        request_id: req_id.clone(),
                        delta,
                        reasoning_delta,
                        done: false,
                        error: None,
                    },
                );
            }

            if is_done {
                emit_event(
                    &app,
                    AiStreamEvent {
                        request_id: req_id.clone(),
                        delta: String::new(),
                        reasoning_delta: String::new(),
                        done: true,
                        error: None,
                    },
                );
                return;
            }
        }
    }

    emit_event(
        &app,
        AiStreamEvent {
            request_id: req_id,
            delta: String::new(),
            reasoning_delta: String::new(),
            done: true,
            error: None,
        },
    );
}

pub async fn test_ai_connection(config: AiModelConfig) -> AiTestResult {
    let started = Instant::now();
    let client = match build_http_client(25) {
        Ok(c) => c,
        Err(e) => {
            return AiTestResult {
                ok: false,
                latency_ms: 0,
                message: e,
                reply_preview: String::new(),
            };
        }
    };

    let mut test_cfg = config;
    test_cfg.max_tokens = Some(24);
    test_cfg.temperature = Some(0.0);

    let probe_msgs = vec![crate::models::AiChatMessage {
        role: "user".to_string(),
        content: "请仅回复 OK".to_string(),
    }];

    let rb = match build_provider_request(&client, &test_cfg, "", &probe_msgs, false) {
        Ok(b) => b,
        Err(e) => {
            return AiTestResult {
                ok: false,
                latency_ms: started.elapsed().as_millis() as u64,
                message: e,
                reply_preview: String::new(),
            };
        }
    };

    match rb.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            let latency_ms = started.elapsed().as_millis() as u64;
            if (200..300).contains(&status) {
                match parse_non_streaming_reply(&test_cfg.provider, &body) {
                    Ok((reply, reasoning)) => {
                        let preview_src = if !reply.trim().is_empty() {
                            reply
                        } else {
                            reasoning
                        };
                        let preview: String = preview_src.trim().chars().take(60).collect();
                        AiTestResult {
                            ok: true,
                            latency_ms,
                            message: format!("连接成功 ({latency_ms} ms)"),
                            reply_preview: if preview.is_empty() {
                                "模型正常响应".to_string()
                            } else {
                                preview
                            },
                        }
                    }
                    Err(e) => AiTestResult {
                        ok: false,
                        latency_ms,
                        message: e,
                        reply_preview: String::new(),
                    },
                }
            } else {
                AiTestResult {
                    ok: false,
                    latency_ms,
                    message: format_upstream_error(status, &body),
                    reply_preview: String::new(),
                }
            }
        }
        Err(e) => AiTestResult {
            ok: false,
            latency_ms: started.elapsed().as_millis() as u64,
            message: format!("连接失败：{e}"),
            reply_preview: String::new(),
        },
    }
}

pub async fn list_ai_models(config: AiModelConfig) -> Result<Vec<String>, String> {
    let base = validate_base_url(&config.base_url)?;
    let client = build_http_client(15)?;
    let api_key = config.api_key.trim();

    match config.provider.as_str() {
        "gemini" => {
            if api_key.is_empty() {
                return Err("请先填写 Gemini API Key".to_string());
            }
            let url = format!("{base}/models");
            let resp = client
                .get(&url)
                .header("x-goog-api-key", api_key)
                .send()
                .await
                .map_err(|e| format!("拉取模型列表失败：{e}"))?;
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            if !(200..300).contains(&status) {
                return Err(format_upstream_error(status, &body));
            }
            let json: Value =
                serde_json::from_str(&body).map_err(|e| format!("模型列表解析失败：{e}"))?;
            let mut models: Vec<String> = json
                .get("models")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter(|m| {
                            m.get("supportedGenerationMethods")
                                .and_then(|s| s.as_array())
                                .map(|methods| {
                                    methods
                                        .iter()
                                        .any(|x| x.as_str() == Some("generateContent"))
                                })
                                .unwrap_or(true)
                        })
                        .filter_map(|m| m.get("name").and_then(|n| n.as_str()))
                        .map(|n| n.trim_start_matches("models/").to_string())
                        .collect()
                })
                .unwrap_or_default();
            models.sort();
            models.dedup();
            Ok(models)
        }
        "anthropic" => {
            if api_key.is_empty() {
                return Err("请先填写 Anthropic API Key".to_string());
            }
            let b = base.trim_end_matches('/');
            let url = if b.ends_with("/v1") {
                format!("{b}/models")
            } else {
                format!("{b}/v1/models")
            };
            let resp = client
                .get(&url)
                .header("x-api-key", api_key)
                .header("anthropic-version", "2023-06-01")
                .send()
                .await
                .map_err(|e| format!("拉取模型列表失败：{e}"))?;
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            if !(200..300).contains(&status) {
                return Err(format_upstream_error(status, &body));
            }
            let json: Value =
                serde_json::from_str(&body).map_err(|e| format!("模型列表解析失败：{e}"))?;
            let mut models: Vec<String> = json
                .get("data")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("id").and_then(|n| n.as_str()).map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            models.sort();
            models.dedup();
            Ok(models)
        }
        _ => {
            let url = resolve_openai_models_url(&base);
            let mut rb = client.get(&url);
            if !api_key.is_empty() {
                rb = rb.bearer_auth(api_key);
            }
            let resp = rb
                .send()
                .await
                .map_err(|e| format!("拉取模型列表失败：{e}"))?;
            let status = resp.status().as_u16();
            let body = resp.text().await.unwrap_or_default();
            if !(200..300).contains(&status) {
                return Err(format_upstream_error(status, &body));
            }
            let json: Value =
                serde_json::from_str(&body).map_err(|e| format!("模型列表解析失败：{e}"))?;
            let mut models: Vec<String> = json
                .get("data")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|m| m.get("id").and_then(|n| n.as_str()).map(String::from))
                        .collect()
                })
                .unwrap_or_default();
            models.sort();
            models.dedup();
            Ok(models)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn url_resolvers_work() {
        assert_eq!(
            resolve_openai_chat_url("https://api.deepseek.com/v1/"),
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_chat_url("https://example.com/v1/chat/completions"),
            "https://example.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_openai_models_url("https://example.com/v1/chat/completions"),
            "https://example.com/v1/models"
        );
        assert_eq!(
            resolve_gemini_url("https://generativelanguage.googleapis.com/v1beta", "models/gemini-2.5-flash", true),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            resolve_anthropic_messages_url("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
    }

    #[test]
    fn sse_parsers_extract_content_and_reasoning() {
        let (c, r, done) = parse_openai_sse_payload(
            r#"{"choices":[{"delta":{"reasoning_content":"先分析实际利率","content":"结论偏多"},"finish_reason":null}]}"#,
        );
        assert_eq!(c, "结论偏多");
        assert_eq!(r, "先分析实际利率");
        assert!(!done);

        let (_, _, done2) = parse_openai_sse_payload("[DONE]");
        assert!(done2);

        let (gc, gr, _) = parse_gemini_sse_payload(
            r#"{"candidates":[{"content":{"parts":[{"text":"思考中","thought":true},{"text":"黄金短线看震荡"}]}}]}"#,
        );
        assert_eq!(gr, "思考中");
        assert_eq!(gc, "黄金短线看震荡");

        let (ac, _, adone) = parse_anthropic_sse_payload(
            r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"建议分批配置"}}"#,
        );
        assert_eq!(ac, "建议分批配置");
        assert!(!adone);
    }
}
