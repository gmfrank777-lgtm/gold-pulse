use crate::models::{
    AdvisorReportRecord, AiMessageRecord, AiModelProfileRecord, AiPersistedState, AiSessionRecord,
    AnalysisBundle, AppBackupSnapshot, CachedAnalysisBundle, PortfolioTradeLot, PriceAlertRecord,
    UserPortfolioRecord,
};
use rusqlite::{params, Connection};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub struct AiStorage {
    db_path: PathBuf,
    conn: Mutex<Connection>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

impl AiStorage {
    pub fn open(db_path: PathBuf) -> Result<Self, String> {
        if let Some(parent) = db_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("创建数据库目录失败 ({}): {e}", parent.display()))?;
        }
        let conn = Connection::open(&db_path)
            .map_err(|e| format!("打开 SQLite 数据库失败 ({}): {e}", db_path.display()))?;
        Self::init_schema(&conn)?;
        Ok(Self {
            db_path,
            conn: Mutex::new(conn),
        })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|e| format!("创建内存 SQLite 失败: {e}"))?;
        Self::init_schema(&conn)?;
        Ok(Self {
            db_path: PathBuf::from(":memory:"),
            conn: Mutex::new(conn),
        })
    }

    fn init_schema(conn: &Connection) -> Result<(), String> {
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

            CREATE TABLE IF NOT EXISTS ai_profiles (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                preset_id TEXT NOT NULL DEFAULT 'custom',
                provider TEXT NOT NULL DEFAULT 'openai_compat',
                base_url TEXT NOT NULL,
                api_key TEXT NOT NULL DEFAULT '',
                model TEXT NOT NULL,
                temperature REAL NOT NULL DEFAULT 0.35,
                max_tokens INTEGER NOT NULL DEFAULT 3072,
                custom_instruction TEXT NOT NULL DEFAULT '',
                is_active INTEGER NOT NULL DEFAULT 0,
                sort_order INTEGER NOT NULL DEFAULT 0,
                updated_at_ms INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ai_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ai_sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                preview TEXT NOT NULL DEFAULT '',
                model_label TEXT NOT NULL DEFAULT '',
                created_at_ms INTEGER NOT NULL,
                updated_at_ms INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS ai_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                reasoning TEXT NOT NULL DEFAULT '',
                created_at_ms INTEGER NOT NULL,
                model_label TEXT NOT NULL DEFAULT '',
                with_context INTEGER NOT NULL DEFAULT 0,
                error TEXT,
                FOREIGN KEY (session_id) REFERENCES ai_sessions(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS idx_ai_messages_session_time
                ON ai_messages(session_id, created_at_ms);

            CREATE INDEX IF NOT EXISTS idx_ai_sessions_updated
                ON ai_sessions(updated_at_ms DESC);

            CREATE TABLE IF NOT EXISTS user_portfolio (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                grams REAL NOT NULL DEFAULT 0,
                avg_cost_cny_g REAL NOT NULL DEFAULT 0,
                available_cash_cny REAL NOT NULL DEFAULT 50000,
                channel TEXT NOT NULL DEFAULT 'bank_acc',
                holding_horizon TEXT NOT NULL DEFAULT 'medium',
                note TEXT NOT NULL DEFAULT '',
                domestic_premium_cny_g REAL NOT NULL DEFAULT 0,
                auto_premium INTEGER NOT NULL DEFAULT 1,
                custom_fee_cny_g REAL,
                lots_json TEXT NOT NULL DEFAULT '[]',
                updated_at_ms INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS price_alerts (
                id TEXT PRIMARY KEY,
                kind TEXT NOT NULL DEFAULT 'price',
                direction TEXT NOT NULL DEFAULT 'above',
                target_usd REAL NOT NULL DEFAULT 0,
                pct_threshold REAL NOT NULL DEFAULT 0,
                window_mins INTEGER NOT NULL DEFAULT 15,
                note TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                triggered INTEGER NOT NULL DEFAULT 0,
                triggered_at_ms INTEGER,
                created_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_price_alerts_created
                ON price_alerts(created_at_ms DESC);

            CREATE TABLE IF NOT EXISTS analysis_cache (
                source TEXT PRIMARY KEY,
                payload_json TEXT NOT NULL,
                updated_at_ms INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS advisor_reports (
                id TEXT PRIMARY KEY,
                model_label TEXT NOT NULL DEFAULT '',
                price_cny_g REAL NOT NULL DEFAULT 0,
                grams REAL NOT NULL DEFAULT 0,
                avg_cost_cny_g REAL NOT NULL DEFAULT 0,
                content TEXT NOT NULL,
                reasoning TEXT NOT NULL DEFAULT '',
                created_at_ms INTEGER NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_advisor_reports_created
                ON advisor_reports(created_at_ms DESC);
            ",
        )
        .map_err(|e| format!("初始化 SQLite 表结构失败: {e}"))?;

        // Safe additive migrations for existing user_portfolio tables
        let mut has_premium_col = false;
        let mut has_auto_premium_col = false;
        let mut has_custom_fee_col = false;
        if let Ok(mut stmt) = conn.prepare("PRAGMA table_info(user_portfolio)") {
            if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(1)) {
                for name in rows.flatten() {
                    if name == "domestic_premium_cny_g" {
                        has_premium_col = true;
                    } else if name == "auto_premium" {
                        has_auto_premium_col = true;
                    } else if name == "custom_fee_cny_g" {
                        has_custom_fee_col = true;
                    }
                }
            }
        }
        if !has_premium_col {
            conn.execute(
                "ALTER TABLE user_portfolio ADD COLUMN domestic_premium_cny_g REAL NOT NULL DEFAULT 0",
                [],
            )
            .map_err(|e| format!("迁移 user_portfolio 字段失败: {e}"))?;
        }
        if !has_auto_premium_col {
            conn.execute(
                "ALTER TABLE user_portfolio ADD COLUMN auto_premium INTEGER NOT NULL DEFAULT 1",
                [],
            )
            .map_err(|e| format!("迁移 auto_premium 字段失败: {e}"))?;
        }
        if !has_custom_fee_col {
            conn.execute(
                "ALTER TABLE user_portfolio ADD COLUMN custom_fee_cny_g REAL",
                [],
            )
            .map_err(|e| format!("迁移 custom_fee_cny_g 字段失败: {e}"))?;
        }
        Ok(())
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn load_state(&self) -> Result<AiPersistedState, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;

        // 1. Load model profiles
        let mut stmt = conn
            .prepare(
                "SELECT id, name, preset_id, provider, base_url, api_key, model,
                        temperature, max_tokens, custom_instruction, is_active
                 FROM ai_profiles
                 ORDER BY sort_order ASC, updated_at_ms ASC",
            )
            .map_err(|e| format!("查询模型配置失败: {e}"))?;

        let mut active_profile_id = String::new();
        let rows = stmt
            .query_map([], |row| {
                let id: String = row.get(0)?;
                let is_active: i64 = row.get(10)?;
                Ok((
                    AiModelProfileRecord {
                        id,
                        name: row.get(1)?,
                        preset_id: row.get(2)?,
                        provider: row.get(3)?,
                        base_url: row.get(4)?,
                        api_key: row.get(5)?,
                        model: row.get(6)?,
                        temperature: row.get(7)?,
                        max_tokens: row.get::<_, i64>(8)?.max(64) as u32,
                        custom_instruction: row.get(9)?,
                    },
                    is_active != 0,
                ))
            })
            .map_err(|e| format!("读取模型配置失败: {e}"))?;

        let mut profiles = Vec::new();
        for item in rows {
            if let Ok((prof, is_act)) = item {
                if is_act {
                    active_profile_id = prof.id.clone();
                }
                profiles.push(prof);
            }
        }
        if active_profile_id.is_empty() {
            if let Some(first) = profiles.first() {
                active_profile_id = first.id.clone();
            }
        }

        // 2. Load include_market_context setting
        let include_market_context: bool = conn
            .query_row(
                "SELECT value FROM ai_settings WHERE key = 'include_market_context'",
                [],
                |row| row.get::<_, String>(0),
            )
            .map(|v| v != "false")
            .unwrap_or(true);

        // 3. Load session summaries
        let sessions = Self::query_sessions(&conn)?;

        Ok(AiPersistedState {
            db_path: self.db_path.display().to_string(),
            profiles,
            active_profile_id,
            include_market_context,
            sessions,
        })
    }

    fn query_sessions(conn: &Connection) -> Result<Vec<AiSessionRecord>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT s.id, s.title, s.preview, s.model_label, s.created_at_ms, s.updated_at_ms,
                        (SELECT COUNT(*) FROM ai_messages m WHERE m.session_id = s.id) AS msg_cnt
                 FROM ai_sessions s
                 ORDER BY s.updated_at_ms DESC
                 LIMIT 200",
            )
            .map_err(|e| format!("查询会话列表失败: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(AiSessionRecord {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    preview: row.get(2)?,
                    model_label: row.get(3)?,
                    created_at_ms: row.get(4)?,
                    updated_at_ms: row.get(5)?,
                    message_count: row.get::<_, i64>(6)?.max(0) as usize,
                })
            })
            .map_err(|e| format!("读取会话列表失败: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            if let Ok(rec) = item {
                out.push(rec);
            }
        }
        Ok(out)
    }

    pub fn save_profiles(
        &self,
        profiles: &[AiModelProfileRecord],
        active_profile_id: &str,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启事务失败: {e}"))?;

        tx.execute("DELETE FROM ai_profiles", [])
            .map_err(|e| format!("清理旧配置失败: {e}"))?;

        let ts = now_ms();
        {
            let mut stmt = tx
                .prepare(
                    "INSERT INTO ai_profiles (
                        id, name, preset_id, provider, base_url, api_key, model,
                        temperature, max_tokens, custom_instruction, is_active, sort_order, updated_at_ms
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                )
                .map_err(|e| format!("准备写入模型配置失败: {e}"))?;

            for (idx, p) in profiles.iter().enumerate() {
                let is_active = if p.id == active_profile_id { 1i64 } else { 0i64 };
                stmt.execute(params![
                    p.id,
                    p.name,
                    p.preset_id,
                    p.provider,
                    p.base_url,
                    p.api_key,
                    p.model,
                    p.temperature,
                    p.max_tokens as i64,
                    p.custom_instruction,
                    is_active,
                    idx as i64,
                    ts,
                ])
                .map_err(|e| format!("写入模型配置失败: {e}"))?;
            }
        }

        tx.commit().map_err(|e| format!("提交配置事务失败: {e}"))
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "INSERT INTO ai_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| format!("写入设置失败: {e}"))?;
        Ok(())
    }

    pub fn list_sessions(&self) -> Result<Vec<AiSessionRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        Self::query_sessions(&conn)
    }

    pub fn get_session_messages(&self, session_id: &str) -> Result<Vec<AiMessageRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, session_id, role, content, reasoning, created_at_ms, model_label, with_context, error
                 FROM ai_messages
                 WHERE session_id = ?1
                 ORDER BY created_at_ms ASC, rowid ASC",
            )
            .map_err(|e| format!("查询历史消息失败: {e}"))?;

        let rows = stmt
            .query_map(params![session_id], |row| {
                Ok(AiMessageRecord {
                    id: row.get(0)?,
                    session_id: row.get(1)?,
                    role: row.get(2)?,
                    content: row.get(3)?,
                    reasoning: row.get(4)?,
                    created_at_ms: row.get(5)?,
                    model_label: row.get(6)?,
                    with_context: row.get::<_, i64>(7)? != 0,
                    error: row.get(8)?,
                })
            })
            .map_err(|e| format!("读取历史消息失败: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            if let Ok(rec) = item {
                out.push(rec);
            }
        }
        Ok(out)
    }

    pub fn upsert_session(&self, session: &AiSessionRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "INSERT INTO ai_sessions (id, title, preview, model_label, created_at_ms, updated_at_ms)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
               title = excluded.title,
               preview = excluded.preview,
               model_label = CASE WHEN excluded.model_label != '' THEN excluded.model_label ELSE ai_sessions.model_label END,
               updated_at_ms = excluded.updated_at_ms",
            params![
                session.id,
                session.title,
                session.preview,
                session.model_label,
                session.created_at_ms,
                session.updated_at_ms,
            ],
        )
        .map_err(|e| format!("保存会话失败: {e}"))?;
        Ok(())
    }

    pub fn rename_session(&self, session_id: &str, title: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute(
            "UPDATE ai_sessions SET title = ?1 WHERE id = ?2",
            params![title.trim(), session_id],
        )
        .map_err(|e| format!("重命名会话失败: {e}"))?;
        Ok(())
    }

    pub fn delete_session(&self, session_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute("DELETE FROM ai_sessions WHERE id = ?1", params![session_id])
            .map_err(|e| format!("删除会话失败: {e}"))?;
        Ok(())
    }

    pub fn clear_all_sessions(&self) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute("DELETE FROM ai_sessions", [])
            .map_err(|e| format!("清空历史会话失败: {e}"))?;
        Ok(())
    }

    pub fn save_message(&self, msg: &AiMessageRecord) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("开启消息保存事务失败: {e}"))?;

        tx.execute(
            "INSERT INTO ai_messages (
                id, session_id, role, content, reasoning, created_at_ms, model_label, with_context, error
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
             ON CONFLICT(id) DO UPDATE SET
               content = excluded.content,
               reasoning = excluded.reasoning,
               model_label = excluded.model_label,
               with_context = excluded.with_context,
               error = excluded.error",
            params![
                msg.id,
                msg.session_id,
                msg.role,
                msg.content,
                msg.reasoning,
                msg.created_at_ms,
                msg.model_label,
                if msg.with_context { 1i64 } else { 0i64 },
                msg.error,
            ],
        )
        .map_err(|e| format!("保存消息失败: {e}"))?;

        let preview: String = msg
            .content
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(64)
            .collect();
        let updated = now_ms().max(msg.created_at_ms);

        tx.execute(
            "UPDATE ai_sessions
             SET preview = CASE WHEN ?1 != '' THEN ?1 ELSE preview END,
                 model_label = CASE WHEN ?2 != '' THEN ?2 ELSE model_label END,
                 updated_at_ms = MAX(updated_at_ms, ?3)
             WHERE id = ?4",
            params![preview, msg.model_label, updated, msg.session_id],
        )
        .map_err(|e| format!("更新会话摘要失败: {e}"))?;

        tx.commit().map_err(|e| format!("提交消息事务失败: {e}"))
    }

    pub fn delete_message(&self, message_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute("DELETE FROM ai_messages WHERE id = ?1", params![message_id])
            .map_err(|e| format!("删除消息失败: {e}"))?;
        Ok(())
    }

    pub fn load_portfolio(&self) -> Result<UserPortfolioRecord, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let res = conn.query_row(
            "SELECT grams, avg_cost_cny_g, available_cash_cny, channel, holding_horizon, note,
                    domestic_premium_cny_g, auto_premium, custom_fee_cny_g, lots_json, updated_at_ms
             FROM user_portfolio WHERE id = 1",
            [],
            |row| {
                let lots_raw: String = row.get(9)?;
                let lots: Vec<PortfolioTradeLot> =
                    serde_json::from_str(&lots_raw).unwrap_or_default();
                Ok(UserPortfolioRecord {
                    grams: row.get::<_, f64>(0)?.max(0.0),
                    avg_cost_cny_g: row.get::<_, f64>(1)?.max(0.0),
                    available_cash_cny: row.get::<_, f64>(2)?.max(0.0),
                    channel: row.get(3)?,
                    holding_horizon: row.get(4)?,
                    note: row.get(5)?,
                    domestic_premium_cny_g: row.get::<_, f64>(6).unwrap_or(0.0),
                    auto_premium: row.get::<_, i64>(7).unwrap_or(1) != 0,
                    custom_fee_cny_g: row.get::<_, Option<f64>>(8).unwrap_or(None),
                    lots,
                    updated_at_ms: row.get(10)?,
                })
            },
        );
        match res {
            Ok(rec) => Ok(rec),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(UserPortfolioRecord {
                grams: 0.0,
                avg_cost_cny_g: 0.0,
                available_cash_cny: 50_000.0,
                channel: "bank_acc".to_string(),
                holding_horizon: "medium".to_string(),
                note: String::new(),
                domestic_premium_cny_g: 0.0,
                auto_premium: true,
                custom_fee_cny_g: None,
                lots: Vec::new(),
                updated_at_ms: 0,
            }),
            Err(e) => Err(format!("读取持仓数据失败: {e}")),
        }
    }

    pub fn save_portfolio(&self, portfolio: &UserPortfolioRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let lots_json =
            serde_json::to_string(&portfolio.lots).map_err(|e| format!("序列化交易记录失败: {e}"))?;
        let updated = if portfolio.updated_at_ms > 0 {
            portfolio.updated_at_ms
        } else {
            now_ms()
        };
        conn.execute(
            "INSERT INTO user_portfolio (
                id, grams, avg_cost_cny_g, available_cash_cny, channel, holding_horizon, note,
                domestic_premium_cny_g, auto_premium, custom_fee_cny_g, lots_json, updated_at_ms
             ) VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               grams = excluded.grams,
               avg_cost_cny_g = excluded.avg_cost_cny_g,
               available_cash_cny = excluded.available_cash_cny,
               channel = excluded.channel,
               holding_horizon = excluded.holding_horizon,
               note = excluded.note,
               domestic_premium_cny_g = excluded.domestic_premium_cny_g,
               auto_premium = excluded.auto_premium,
               custom_fee_cny_g = excluded.custom_fee_cny_g,
               lots_json = excluded.lots_json,
               updated_at_ms = excluded.updated_at_ms",
            params![
                portfolio.grams.max(0.0),
                portfolio.avg_cost_cny_g.max(0.0),
                portfolio.available_cash_cny.max(0.0),
                portfolio.channel,
                portfolio.holding_horizon,
                portfolio.note,
                portfolio.domestic_premium_cny_g,
                if portfolio.auto_premium { 1_i64 } else { 0_i64 },
                portfolio.custom_fee_cny_g,
                lots_json,
                updated,
            ],
        )
        .map_err(|e| format!("保存持仓数据失败: {e}"))?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Multi Price & Volatility Alerts
    // -------------------------------------------------------------------------
    pub fn list_alerts(&self) -> Result<Vec<PriceAlertRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, kind, direction, target_usd, pct_threshold, window_mins, note,
                        enabled, triggered, triggered_at_ms, created_at_ms
                 FROM price_alerts
                 ORDER BY enabled DESC, triggered ASC, created_at_ms DESC",
            )
            .map_err(|e| format!("查询预警列表失败: {e}"))?;

        let rows = stmt
            .query_map([], |row| {
                Ok(PriceAlertRecord {
                    id: row.get(0)?,
                    kind: row.get(1)?,
                    direction: row.get(2)?,
                    target_usd: row.get(3)?,
                    pct_threshold: row.get(4)?,
                    window_mins: row.get::<_, i64>(5)?.max(1) as u32,
                    note: row.get(6)?,
                    enabled: row.get::<_, i64>(7)? != 0,
                    triggered: row.get::<_, i64>(8)? != 0,
                    triggered_at_ms: row.get(9)?,
                    created_at_ms: row.get(10)?,
                })
            })
            .map_err(|e| format!("读取预警列表失败: {e}"))?;

        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("解析预警记录失败: {e}"))?);
        }
        Ok(out)
    }

    pub fn upsert_alert(&self, alert: &PriceAlertRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let created = if alert.created_at_ms > 0 {
            alert.created_at_ms
        } else {
            now_ms()
        };
        conn.execute(
            "INSERT INTO price_alerts (
                id, kind, direction, target_usd, pct_threshold, window_mins, note,
                enabled, triggered, triggered_at_ms, created_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
             ON CONFLICT(id) DO UPDATE SET
               kind = excluded.kind,
               direction = excluded.direction,
               target_usd = excluded.target_usd,
               pct_threshold = excluded.pct_threshold,
               window_mins = excluded.window_mins,
               note = excluded.note,
               enabled = excluded.enabled,
               triggered = excluded.triggered,
               triggered_at_ms = excluded.triggered_at_ms",
            params![
                alert.id,
                alert.kind,
                alert.direction,
                alert.target_usd,
                alert.pct_threshold,
                alert.window_mins as i64,
                alert.note,
                if alert.enabled { 1_i64 } else { 0_i64 },
                if alert.triggered { 1_i64 } else { 0_i64 },
                alert.triggered_at_ms,
                created,
            ],
        )
        .map_err(|e| format!("保存预警失败: {e}"))?;
        Ok(())
    }

    pub fn delete_alert(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute("DELETE FROM price_alerts WHERE id = ?1", params![id])
            .map_err(|e| format!("删除预警失败: {e}"))?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // 5-Dimension Analysis Bundle Local Cache
    // -------------------------------------------------------------------------
    pub fn load_analysis_cache(&self, source: &str) -> Result<Option<CachedAnalysisBundle>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let res = conn.query_row(
            "SELECT payload_json, updated_at_ms FROM analysis_cache WHERE source = ?1",
            params![source],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?)),
        );
        match res {
            Ok((json_str, updated_at_ms)) => {
                let bundle: AnalysisBundle = match serde_json::from_str(&json_str) {
                    Ok(b) => b,
                    Err(_) => return Ok(None),
                };
                Ok(Some(CachedAnalysisBundle {
                    source: source.to_string(),
                    updated_at_ms,
                    bundle,
                }))
            }
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(format!("读取五维缓存失败: {e}")),
        }
    }

    pub fn save_analysis_cache(&self, source: &str, bundle: &AnalysisBundle) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let payload =
            serde_json::to_string(bundle).map_err(|e| format!("序列化五维缓存失败: {e}"))?;
        let updated = if bundle.fetched_at_ms > 0 {
            bundle.fetched_at_ms
        } else {
            now_ms()
        };
        conn.execute(
            "INSERT INTO analysis_cache (source, payload_json, updated_at_ms)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(source) DO UPDATE SET
               payload_json = excluded.payload_json,
               updated_at_ms = excluded.updated_at_ms",
            params![source, payload, updated],
        )
        .map_err(|e| format!("保存五维缓存失败: {e}"))?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Trade Advisor LLM Report Archive
    // -------------------------------------------------------------------------
    pub fn list_advisor_reports(&self) -> Result<Vec<AdvisorReportRecord>, String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, model_label, price_cny_g, grams, avg_cost_cny_g, content, reasoning, created_at_ms
                 FROM advisor_reports
                 ORDER BY created_at_ms DESC
                 LIMIT 24",
            )
            .map_err(|e| format!("查询历史研判报告失败: {e}"))?;
        let rows = stmt
            .query_map([], |row| {
                Ok(AdvisorReportRecord {
                    id: row.get(0)?,
                    model_label: row.get(1)?,
                    price_cny_g: row.get(2)?,
                    grams: row.get(3)?,
                    avg_cost_cny_g: row.get(4)?,
                    content: row.get(5)?,
                    reasoning: row.get(6)?,
                    created_at_ms: row.get(7)?,
                })
            })
            .map_err(|e| format!("读取历史研判报告失败: {e}"))?;
        let mut out = Vec::new();
        for item in rows {
            out.push(item.map_err(|e| format!("解析研判报告失败: {e}"))?);
        }
        Ok(out)
    }

    pub fn save_advisor_report(&self, report: &AdvisorReportRecord) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        let created = if report.created_at_ms > 0 {
            report.created_at_ms
        } else {
            now_ms()
        };
        conn.execute(
            "INSERT INTO advisor_reports (
                id, model_label, price_cny_g, grams, avg_cost_cny_g, content, reasoning, created_at_ms
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(id) DO UPDATE SET
               content = excluded.content,
               reasoning = excluded.reasoning",
            params![
                report.id,
                report.model_label,
                report.price_cny_g,
                report.grams,
                report.avg_cost_cny_g,
                report.content,
                report.reasoning,
                created,
            ],
        )
        .map_err(|e| format!("保存研判报告失败: {e}"))?;
        Ok(())
    }

    pub fn delete_advisor_report(&self, id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "数据库锁异常".to_string())?;
        conn.execute("DELETE FROM advisor_reports WHERE id = ?1", params![id])
            .map_err(|e| format!("删除研判报告失败: {e}"))?;
        Ok(())
    }

    // -------------------------------------------------------------------------
    // JSON Backup Export & Restore
    // -------------------------------------------------------------------------
    pub fn export_backup(&self) -> Result<AppBackupSnapshot, String> {
        let state = self.load_state()?;
        let portfolio = self.load_portfolio()?;
        let alerts = self.list_alerts()?;
        let advisor_reports = self.list_advisor_reports()?;
        Ok(AppBackupSnapshot {
            version: 1,
            exported_at_ms: now_ms(),
            profiles: state.profiles,
            active_profile_id: state.active_profile_id,
            portfolio,
            alerts,
            advisor_reports,
        })
    }

    pub fn import_backup(&self, snap: &AppBackupSnapshot) -> Result<(), String> {
        if !snap.profiles.is_empty() {
            self.save_profiles(&snap.profiles, &snap.active_profile_id)?;
        }
        self.save_portfolio(&snap.portfolio)?;
        for alert in &snap.alerts {
            self.upsert_alert(alert)?;
        }
        for report in &snap.advisor_reports {
            self.save_advisor_report(report)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sqlite_profiles_and_sessions_roundtrip() {
        let db = AiStorage::open_in_memory().expect("open in-memory db");

        let profiles = vec![
            AiModelProfileRecord {
                id: "p1".to_string(),
                name: "DeepSeek".to_string(),
                preset_id: "deepseek".to_string(),
                provider: "openai_compat".to_string(),
                base_url: "https://api.deepseek.com/v1".to_string(),
                api_key: "sk-test-1".to_string(),
                model: "deepseek-chat".to_string(),
                temperature: 0.35,
                max_tokens: 3072,
                custom_instruction: "大白话".to_string(),
            },
            AiModelProfileRecord {
                id: "p2".to_string(),
                name: "自定义网关".to_string(),
                preset_id: "custom".to_string(),
                provider: "openai_compat".to_string(),
                base_url: "https://example.com/v1".to_string(),
                api_key: "sk-test-2".to_string(),
                model: "grok-4.7".to_string(),
                temperature: 0.45,
                max_tokens: 2048,
                custom_instruction: String::new(),
            },
        ];

        db.save_profiles(&profiles, "p2").expect("save profiles");
        db.set_setting("include_market_context", "false").expect("set setting");

        let session = AiSessionRecord {
            id: "s1".to_string(),
            title: "现在适合买黄金吗？".to_string(),
            preview: String::new(),
            model_label: "自定义网关 · grok-4.7".to_string(),
            created_at_ms: 1_700_000_000_000,
            updated_at_ms: 1_700_000_000_000,
            message_count: 0,
        };
        db.upsert_session(&session).expect("upsert session");

        db.save_message(&AiMessageRecord {
            id: "m1".to_string(),
            session_id: "s1".to_string(),
            role: "user".to_string(),
            content: "现在适合买黄金吗？".to_string(),
            reasoning: String::new(),
            created_at_ms: 1_700_000_000_100,
            model_label: String::new(),
            with_context: true,
            error: None,
        })
        .expect("save user msg");

        db.save_message(&AiMessageRecord {
            id: "m2".to_string(),
            session_id: "s1".to_string(),
            role: "assistant".to_string(),
            content: "结论：先小额分批买，别一次性追高。".to_string(),
            reasoning: "分析实际利率与位置".to_string(),
            created_at_ms: 1_700_000_000_200,
            model_label: "自定义网关 · grok-4.7".to_string(),
            with_context: false,
            error: None,
        })
        .expect("save assistant msg");

        let state = db.load_state().expect("load state");
        assert_eq!(state.profiles.len(), 2);
        assert_eq!(state.active_profile_id, "p2");
        assert!(!state.include_market_context);
        assert_eq!(state.sessions.len(), 1);
        assert_eq!(state.sessions[0].message_count, 2);
        assert!(state.sessions[0].preview.contains("分批买"));

        let msgs = db.get_session_messages("s1").expect("get msgs");
        assert_eq!(msgs.len(), 2);
        assert_eq!(msgs[1].reasoning, "分析实际利率与位置");

        // Cascade delete check
        db.delete_session("s1").expect("delete session");
        assert!(db.list_sessions().expect("list").is_empty());
        assert!(db.get_session_messages("s1").expect("msgs after cascade").is_empty());
    }

    #[test]
    fn sqlite_portfolio_roundtrip() {
        let db = AiStorage::open_in_memory().expect("open in-memory db");
        let empty = db.load_portfolio().expect("default portfolio");
        assert_eq!(empty.grams, 0.0);
        assert_eq!(empty.channel, "bank_acc");

        let rec = UserPortfolioRecord {
            grams: 25.5,
            avg_cost_cny_g: 768.4,
            available_cash_cny: 30_000.0,
            channel: "gold_etf".to_string(),
            holding_horizon: "medium".to_string(),
            note: "分批波段".to_string(),
            domestic_premium_cny_g: 8.5,
            auto_premium: false,
            custom_fee_cny_g: Some(1.5),
            lots: vec![PortfolioTradeLot {
                id: "lot1".to_string(),
                side: "buy".to_string(),
                grams: 25.5,
                price_cny_g: 768.4,
                note: "首笔建仓".to_string(),
                created_at_ms: 1_700_000_000_000,
            }],
            updated_at_ms: 1_700_000_000_000,
        };
        db.save_portfolio(&rec).expect("save portfolio");
        let loaded = db.load_portfolio().expect("load portfolio");
        assert!((loaded.grams - 25.5).abs() < 1e-6);
        assert!((loaded.avg_cost_cny_g - 768.4).abs() < 1e-6);
        assert!((loaded.domestic_premium_cny_g - 8.5).abs() < 1e-6);
        assert!(!loaded.auto_premium);
        assert_eq!(loaded.custom_fee_cny_g, Some(1.5));
        assert_eq!(loaded.channel, "gold_etf");
        assert_eq!(loaded.lots.len(), 1);
    }

    #[test]
    fn sqlite_alerts_reports_and_backup_roundtrip() {
        let db = AiStorage::open_in_memory().expect("open in-memory db");
        let alert = PriceAlertRecord {
            id: "a1".to_string(),
            kind: "price".to_string(),
            direction: "below".to_string(),
            target_usd: 3500.0,
            pct_threshold: 0.0,
            window_mins: 15,
            note: "回踩支撑提醒".to_string(),
            enabled: true,
            triggered: false,
            triggered_at_ms: None,
            created_at_ms: 1_700_000_000_000,
        };
        db.upsert_alert(&alert).expect("upsert alert");
        let alerts = db.list_alerts().expect("list alerts");
        assert_eq!(alerts.len(), 1);
        assert_eq!(alerts[0].note, "回踩支撑提醒");

        let rep = AdvisorReportRecord {
            id: "r1".to_string(),
            model_label: "DeepSeek · deepseek-chat".to_string(),
            price_cny_g: 775.5,
            grams: 20.0,
            avg_cost_cny_g: 760.0,
            content: "建议逢高止盈 30%".to_string(),
            reasoning: "RSI 偏高".to_string(),
            created_at_ms: 1_700_000_100_000,
        };
        db.save_advisor_report(&rep).expect("save report");
        assert_eq!(db.list_advisor_reports().expect("list reports").len(), 1);

        let backup = db.export_backup().expect("export backup");
        assert_eq!(backup.alerts.len(), 1);
        assert_eq!(backup.advisor_reports.len(), 1);

        let db2 = AiStorage::open_in_memory().expect("open second db");
        db2.import_backup(&backup).expect("import backup");
        assert_eq!(db2.list_alerts().expect("alerts in db2").len(), 1);
        assert_eq!(db2.list_advisor_reports().expect("reports in db2").len(), 1);

        db.delete_alert("a1").expect("delete alert");
        assert!(db.list_alerts().expect("empty alerts").is_empty());
    }
}
