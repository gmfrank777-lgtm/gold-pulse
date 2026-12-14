mod ai;
mod analysis;
mod market;
mod models;
mod storage;

use ai::{list_ai_models, test_ai_connection, AiStreamManager};
use analysis::fetch_analysis_bundle;
use market::{
    fetch_domestic_gold_quote, fetch_history_klines, fetch_spot_price_usd, fetch_usd_cny_rate,
    StreamManager,
};
use models::{
    AdvisorReportRecord, AiChatRequest, AiMessageRecord, AiModelConfig, AiModelProfileRecord,
    AiPersistedState, AiSessionRecord, AiTestResult, AnalysisBundle, AppBackupSnapshot,
    BackgroundAlertCheckResult, CachedAnalysisBundle, DomesticGoldQuote, FxRateResponse,
    KlinePoint, PriceAlertRecord, UserPortfolioRecord,
};
use std::time::{SystemTime, UNIX_EPOCH};
use storage::AiStorage;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_opener::OpenerExt;

#[cfg(desktop)]
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Theme, WindowEvent,
};

#[cfg(desktop)]
struct TrayState {
    close_to_tray: AtomicBool,
    quote_item: Mutex<Option<MenuItem<tauri::Wry>>>,
}

#[cfg(desktop)]
impl TrayState {
    fn new() -> Self {
        Self {
            close_to_tray: AtomicBool::new(true),
            quote_item: Mutex::new(None),
        }
    }
}

#[cfg(desktop)]
fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

fn dispatch_local_notification(app: &AppHandle, title: &str, body: &str) {
    let clean_title: String = title.chars().take(120).collect();
    let clean_body: String = body.chars().take(280).collect();

    // Cross-platform Tauri Notification plugin (works natively on iOS UNUserNotificationCenter, macOS, Windows, Linux)
    if app
        .notification()
        .builder()
        .title(&clean_title)
        .body(&clean_body)
        .show()
        .is_ok()
    {
        return;
    }

    // Lightweight Windows PowerShell fallback if WinRT toast registration is absent during dev
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        let t_copy = clean_title;
        let b_copy = clean_body;
        tauri::async_runtime::spawn_blocking(move || {
            let script = r#"
$ErrorActionPreference = 'SilentlyContinue'
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$t = [System.Security.SecurityElement]::Escape($env:GP_TOAST_TITLE)
$b = [System.Security.SecurityElement]::Escape($env:GP_TOAST_BODY)
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast><visual><binding template='ToastText02'><text id='1'>$t</text><text id='2'>$b</text></binding></visual></toast>")
$toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Gold Pulse').Show($toast)
"#;
            let _ = std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-Command",
                    script,
                ])
                .env("GP_TOAST_TITLE", &t_copy)
                .env("GP_TOAST_BODY", &b_copy)
                .creation_flags(CREATE_NO_WINDOW)
                .status();
        });
    }
}

#[tauri::command]
fn get_runtime_platform() -> &'static str {
    #[cfg(target_os = "ios")]
    {
        "ios"
    }
    #[cfg(target_os = "android")]
    {
        "android"
    }
    #[cfg(target_os = "windows")]
    {
        "windows"
    }
    #[cfg(target_os = "macos")]
    {
        "macos"
    }
    #[cfg(all(
        unix,
        not(target_os = "macos"),
        not(target_os = "ios"),
        not(target_os = "android")
    ))]
    {
        "linux"
    }
}

#[tauri::command]
async fn get_history_klines(
    source: String,
    interval: String,
    limit: Option<usize>,
) -> Result<Vec<KlinePoint>, String> {
    fetch_history_klines(&source, &interval, limit.unwrap_or(240)).await
}

#[tauri::command]
async fn get_usd_cny_rate() -> FxRateResponse {
    fetch_usd_cny_rate().await
}

#[tauri::command]
async fn get_domestic_quote() -> Result<DomesticGoldQuote, String> {
    fetch_domestic_gold_quote().await
}

#[tauri::command]
async fn get_analysis_bundle(source: String) -> Result<AnalysisBundle, String> {
    fetch_analysis_bundle(&source).await
}

#[tauri::command]
fn open_external_url(app: AppHandle, url: String) -> Result<(), String> {
    let trimmed = url.trim();
    if !(trimmed.starts_with("https://") || trimmed.starts_with("http://")) {
        return Err("仅支持打开 http/https 链接".to_string());
    }
    if trimmed.len() > 2048 || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("链接格式无效".to_string());
    }
    app.opener()
        .open_url(trimmed, None::<&str>)
        .map_err(|e| format!("打开外部链接失败: {e}"))
}

#[tauri::command]
fn start_ai_chat(
    app: AppHandle,
    manager: State<'_, AiStreamManager>,
    request: AiChatRequest,
) {
    manager.start(app, request);
}

#[tauri::command]
fn stop_ai_chat(manager: State<'_, AiStreamManager>, request_id: Option<String>) {
    manager.stop(request_id);
}

#[tauri::command]
async fn ai_test_connection(config: AiModelConfig) -> AiTestResult {
    test_ai_connection(config).await
}

#[tauri::command]
async fn ai_list_models(config: AiModelConfig) -> Result<Vec<String>, String> {
    list_ai_models(config).await
}

#[tauri::command]
fn db_get_ai_state(storage: State<'_, AiStorage>) -> Result<AiPersistedState, String> {
    storage.load_state()
}

#[tauri::command]
fn db_save_ai_profiles(
    storage: State<'_, AiStorage>,
    profiles: Vec<AiModelProfileRecord>,
    active_profile_id: String,
) -> Result<(), String> {
    storage.save_profiles(&profiles, &active_profile_id)
}

#[tauri::command]
fn db_set_ai_setting(
    storage: State<'_, AiStorage>,
    key: String,
    value: String,
) -> Result<(), String> {
    storage.set_setting(&key, &value)
}

#[tauri::command]
fn db_list_sessions(storage: State<'_, AiStorage>) -> Result<Vec<AiSessionRecord>, String> {
    storage.list_sessions()
}

#[tauri::command]
fn db_get_session_messages(
    storage: State<'_, AiStorage>,
    session_id: String,
) -> Result<Vec<AiMessageRecord>, String> {
    storage.get_session_messages(&session_id)
}

#[tauri::command]
fn db_upsert_session(
    storage: State<'_, AiStorage>,
    session: AiSessionRecord,
) -> Result<(), String> {
    storage.upsert_session(&session)
}

#[tauri::command]
fn db_rename_session(
    storage: State<'_, AiStorage>,
    session_id: String,
    title: String,
) -> Result<(), String> {
    storage.rename_session(&session_id, &title)
}

#[tauri::command]
fn db_delete_session(
    storage: State<'_, AiStorage>,
    session_id: String,
) -> Result<(), String> {
    storage.delete_session(&session_id)
}

#[tauri::command]
fn db_clear_all_sessions(storage: State<'_, AiStorage>) -> Result<(), String> {
    storage.clear_all_sessions()
}

#[tauri::command]
fn db_save_message(
    storage: State<'_, AiStorage>,
    message: AiMessageRecord,
) -> Result<(), String> {
    storage.save_message(&message)
}

#[tauri::command]
fn db_delete_message(
    storage: State<'_, AiStorage>,
    message_id: String,
) -> Result<(), String> {
    storage.delete_message(&message_id)
}

#[tauri::command]
fn db_get_portfolio(storage: State<'_, AiStorage>) -> Result<UserPortfolioRecord, String> {
    storage.load_portfolio()
}

#[tauri::command]
fn db_save_portfolio(
    storage: State<'_, AiStorage>,
    portfolio: UserPortfolioRecord,
) -> Result<(), String> {
    storage.save_portfolio(&portfolio)
}

#[tauri::command]
fn db_list_alerts(storage: State<'_, AiStorage>) -> Result<Vec<PriceAlertRecord>, String> {
    storage.list_alerts()
}

#[tauri::command]
fn db_upsert_alert(
    storage: State<'_, AiStorage>,
    alert: PriceAlertRecord,
) -> Result<(), String> {
    storage.upsert_alert(&alert)
}

#[tauri::command]
fn db_delete_alert(storage: State<'_, AiStorage>, id: String) -> Result<(), String> {
    storage.delete_alert(&id)
}

/// Pure-local single-shot spot check against all enabled SQLite price alerts.
/// Designed for iOS BGAppRefreshTask wakeups & foreground resume without any server.
#[tauri::command]
async fn check_alerts_once(
    app: AppHandle,
    storage: State<'_, AiStorage>,
    source: String,
) -> Result<BackgroundAlertCheckResult, String> {
    let spot_usd = fetch_spot_price_usd(&source).await?;
    let alerts = storage.list_alerts()?;
    let now = now_ms();
    let mut checked_count = 0usize;
    let mut triggered_ids = Vec::new();

    for mut rule in alerts {
        if !rule.enabled || rule.triggered || rule.kind != "price" || rule.target_usd <= 0.0 {
            continue;
        }
        checked_count += 1;
        let hit = (rule.direction == "above" && spot_usd >= rule.target_usd)
            || (rule.direction == "below" && spot_usd <= rule.target_usd);
        if hit {
            rule.triggered = true;
            rule.triggered_at_ms = Some(now);
            let _ = storage.upsert_alert(&rule);
            let dir_cn = if rule.direction == "above" {
                "突破"
            } else {
                "跌破"
            };
            let note_part = if rule.note.trim().is_empty() {
                String::new()
            } else {
                format!(" · {}", rule.note.trim())
            };
            let body = format!(
                "现货金价已{dir_cn} ${:.2}/oz（当前 ${:.2}/oz）{note_part}",
                rule.target_usd, spot_usd
            );
            dispatch_local_notification(&app, "Gold Pulse 黄金预警触发", &body);
            triggered_ids.push(rule.id);
        }
    }

    Ok(BackgroundAlertCheckResult {
        source,
        spot_price_usd: spot_usd,
        checked_count,
        triggered_ids,
        checked_at_ms: now,
    })
}

#[tauri::command]
fn db_get_analysis_cache(
    storage: State<'_, AiStorage>,
    source: String,
) -> Result<Option<CachedAnalysisBundle>, String> {
    storage.load_analysis_cache(&source)
}

#[tauri::command]
fn db_save_analysis_cache(
    storage: State<'_, AiStorage>,
    source: String,
    bundle: AnalysisBundle,
) -> Result<(), String> {
    storage.save_analysis_cache(&source, &bundle)
}

#[tauri::command]
fn db_list_advisor_reports(
    storage: State<'_, AiStorage>,
) -> Result<Vec<AdvisorReportRecord>, String> {
    storage.list_advisor_reports()
}

#[tauri::command]
fn db_save_advisor_report(
    storage: State<'_, AiStorage>,
    report: AdvisorReportRecord,
) -> Result<(), String> {
    storage.save_advisor_report(&report)
}

#[tauri::command]
fn db_delete_advisor_report(storage: State<'_, AiStorage>, id: String) -> Result<(), String> {
    storage.delete_advisor_report(&id)
}

#[tauri::command]
fn db_export_backup(storage: State<'_, AiStorage>) -> Result<AppBackupSnapshot, String> {
    storage.export_backup()
}

#[tauri::command]
fn db_import_backup(
    storage: State<'_, AiStorage>,
    snapshot: AppBackupSnapshot,
) -> Result<(), String> {
    storage.import_backup(&snapshot)
}

#[cfg(desktop)]
#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let target = match theme.as_str() {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };
    window
        .set_theme(target)
        .map_err(|e| format!("设置窗口标题栏主题失败: {e}"))
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_window_theme(_theme: String) -> Result<(), String> {
    Ok(())
}

#[cfg(desktop)]
#[tauri::command]
fn update_tray_quote(app: AppHandle, tray_state: State<'_, TrayState>, text: String) {
    let clean: String = text.chars().take(120).collect();
    if let Ok(guard) = tray_state.quote_item.lock() {
        if let Some(item) = guard.as_ref() {
            let _ = item.set_text(&clean);
        }
    }
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(&clean));
    }
}

#[cfg(not(desktop))]
#[tauri::command]
fn update_tray_quote(_text: String) {}

#[cfg(desktop)]
#[tauri::command]
fn set_close_to_tray(tray_state: State<'_, TrayState>, enabled: bool) {
    tray_state.close_to_tray.store(enabled, Ordering::Relaxed);
}

#[cfg(not(desktop))]
#[tauri::command]
fn set_close_to_tray(_enabled: bool) {}

#[tauri::command]
fn send_desktop_notification(app: AppHandle, title: String, body: String) {
    dispatch_local_notification(&app, &title, &body);
}

#[tauri::command]
fn start_stream(
    app: AppHandle,
    manager: State<'_, StreamManager>,
    source: String,
    interval: String,
) {
    manager.start(app, source, interval);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = rustls::crypto::ring::default_provider().install_default();

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .manage(StreamManager::new())
        .manage(AiStreamManager::new());

    #[cfg(desktop)]
    let builder = builder.manage(TrayState::new());

    let builder = builder.setup(|app| {
        let db_dir = app
            .path()
            .app_data_dir()
            .unwrap_or_else(|_| std::env::current_dir().unwrap_or_default());
        let db_path = db_dir.join("gold_pulse.db");
        let storage = AiStorage::open(db_path)
            .unwrap_or_else(|e| panic!("Failed to initialize SQLite storage: {e}"));
        let _ = storage.db_path();
        app.manage(storage);

        // Desktop-only System Tray setup
        #[cfg(desktop)]
        if let (Ok(quote_item), Ok(sep), Ok(show_item), Ok(quit_item)) = (
            MenuItem::with_id(
                app,
                "tray_quote",
                "Gold Pulse · 实时金价加载中...",
                false,
                None::<&str>,
            ),
            PredefinedMenuItem::separator(app),
            MenuItem::with_id(app, "tray_show", "显示主窗口", true, None::<&str>),
            MenuItem::with_id(app, "tray_quit", "退出 Gold Pulse", true, None::<&str>),
        ) {
            if let Ok(menu) = Menu::with_items(app, &[&quote_item, &sep, &show_item, &quit_item]) {
                if let Ok(mut guard) = app.state::<TrayState>().quote_item.lock() {
                    *guard = Some(quote_item);
                }
                let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                    .menu(&menu)
                    .tooltip("Gold Pulse · 实时黄金行情终端")
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "tray_show" => show_main_window(app),
                        "tray_quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            show_main_window(tray.app_handle());
                        }
                    });
                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }
                let _ = tray_builder.build(app);
            }
        }

        Ok(())
    });

    #[cfg(desktop)]
    let builder = builder.on_window_event(|window, event| {
        if let WindowEvent::CloseRequested { api, .. } = event {
            let state = window.app_handle().state::<TrayState>();
            if state.close_to_tray.load(Ordering::Relaxed) {
                api.prevent_close();
                let _ = window.hide();
            }
        }
    });

    builder
        .invoke_handler(tauri::generate_handler![
            get_runtime_platform,
            get_history_klines,
            get_usd_cny_rate,
            get_domestic_quote,
            get_analysis_bundle,
            open_external_url,
            start_ai_chat,
            stop_ai_chat,
            ai_test_connection,
            ai_list_models,
            db_get_ai_state,
            db_save_ai_profiles,
            db_set_ai_setting,
            db_list_sessions,
            db_get_session_messages,
            db_upsert_session,
            db_rename_session,
            db_delete_session,
            db_clear_all_sessions,
            db_save_message,
            db_delete_message,
            db_get_portfolio,
            db_save_portfolio,
            db_list_alerts,
            db_upsert_alert,
            db_delete_alert,
            check_alerts_once,
            db_get_analysis_cache,
            db_save_analysis_cache,
            db_list_advisor_reports,
            db_save_advisor_report,
            db_delete_advisor_report,
            db_export_backup,
            db_import_backup,
            set_window_theme,
            update_tray_quote,
            set_close_to_tray,
            send_desktop_notification,
            start_stream
        ])
        .run(tauri::generate_context!())
        .expect("error while running Gold Pulse Tauri application");
}
