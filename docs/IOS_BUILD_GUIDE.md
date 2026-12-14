# Gold Pulse iOS 打包与纯本地低频后台预警集成指南

本文档记录如何在 **macOS + Xcode**（或 GitHub Actions `macos-15` Runner）上基于当前仓库构建 **Gold Pulse iOS App**，并启用 **纯本地低频后台唤醒（`BGAppRefreshTask` + 系统本地通知 · 零服务器）**。

---

## 一、仓库已完成的 iOS 跨平台就绪项

当前仓库已在代码层面完成 Tauri v2 iOS 适配，桌面端与移动端共享同一套 Rust 核心引擎与前端业务代码：

1. **Rust 后端跨平台解耦（`src-tauri/`）**
   - `Cargo.toml`：系统托盘特性（`tray-icon`）按目标平台条件编译，仅桌面端启用；全平台引入官方 `tauri-plugin-opener`（iOS 下调用 Safari）与 `tauri-plugin-notification`（iOS 下调用 `UNUserNotificationCenter`）。
   - `tauri.conf.json`：已配置 `bundle.iOS.minimumSystemVersion = "15.0"`。
   - `lib.rs`：
     - 托盘图标、关闭最小化到托盘、Windows 标题栏主题等均以 `#[cfg(desktop)]` 隔离，移动端提供无副作用桩命令。
     - 新增 `get_runtime_platform` 命令与 **`check_alerts_once`** 单次轻量预警巡检命令：直接拉取 Binance `PAXGUSDT` / OKX `XAUT-USDT` 现货价，对照本机 SQLite `price_alerts` 校验，命中后更新状态并发送 iOS 本地通知。
2. **移动端响应式交互（`index.html` / `src/`）**
   - 视口启用 `viewport-fit=cover`，全界面适配刘海屏 / 灵动岛与底部 Home Indicator `env(safe-area-inset-*)`，并使用 `100dvh` + `window.visualViewport` 自动避让 iOS 软键盘。
   - 窄屏（`≤ 820px`）自动切换为 **底部 4-Tab 玻璃导航栏（行情 / 五维 / 策略 / AI决策）**；主图下方展开 **「盘口 / 多条预警 / 逐笔成交」三合一分段面板**；AI 历史会话改为左侧滑出抽屉；设置、模型选择、指标 `?` 大白话百科与宏观日历升级为 iOS Bottom Sheet；Markdown 与 JSON 备份优先调用原生 **iOS Share Sheet (`navigator.share`)**。
   - 前台恢复即时补检：监听 `visibilitychange`，App 从后台回到前台时自动调用 `check_alerts_once`（20 秒防抖），第一时间补齐离屏期间触发的本地预警并同步主图预警线。

---

## 二、macOS 本地初始化与真机构建

### 1. 环境准备

- macOS 14+ 与 **Xcode 15/16**（首次安装后执行 `xcode-select --install` 并打开 Xcode 同意许可协议）
- Node.js 18+、Rust 工具链、CocoaPods（`brew install cocoapods`）
- 安装 iOS Rust 编译目标：

```bash
rustup target add aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios
```

### 2. 初始化 Xcode 工程并运行

```bash
# 安装前端依赖
npm install

# 生成 src-tauri/gen/apple Xcode 工程（首次执行）
npm run tauri ios init

# 在 iOS 模拟器运行热重载调试
npm run tauri ios dev

# 连接真机运行（在 Xcode 中选择您的 Apple Developer Team 签名）
npm run tauri ios dev -- --open

# 打包签名发布版 IPA（可上传 TestFlight / App Store）
npm run tauri ios build -- --export-method app-store-connect
```

---

## 三、接入纯本地低频后台唤醒（`BGAppRefreshTask` · 零服务器）

> **说明**：iOS 禁止普通 App 在后台长驻 WebSocket。本方案**无需任何后端服务器与 APNs 证书**，在系统允许的低频时间窗（通常 15~60 分钟，取决于用户使用频次与电量）内，由 iOS 唤醒 App 执行 2~3 秒的轻量 HTTP 查价并与本机 SQLite 预警比对，若命中则弹出本地锁屏通知；用户点开 App 时前端 `visibilitychange` 还会立即执行一次返前台补检。

执行 `npm run tauri ios init` 后，在生成的 `src-tauri/gen/apple/` 目录下按以下两步配置即可：

### 步骤 1：配置 `Info.plist`

在 `src-tauri/gen/apple/gold-pulse-tauri_iOS/Info.plist` 中添加后台刷新权限与任务标识符：

```xml
<key>UIBackgroundModes</key>
<array>
  <string>fetch</string>
</array>
<key>BGTaskSchedulerPermittedIdentifiers</key>
<array>
  <string>com.goldpulse.desktop.alert-refresh</string>
</array>
```

### 步骤 2：在 Swift 侧注册 `BGAppRefreshTask`（直接读取本机 SQLite 预警表）

在生成的 Xcode 工程中添加 `BackgroundAlertRefresh.swift`（无需额外第三方库，直接调用系统 `SQLite3` + `URLSession` + `UserNotifications`），并在 AppDelegate 启动时调用 `BackgroundAlertRefresh.shared.register()`、进入后台时调用 `BackgroundAlertRefresh.shared.scheduleNext()`：

```swift
import BackgroundTasks
import Foundation
import SQLite3
import UserNotifications

final class BackgroundAlertRefresh {
  static let shared = BackgroundAlertRefresh()
  static let taskIdentifier = "com.goldpulse.desktop.alert-refresh"

  func register() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.taskIdentifier, using: nil) { task in
      guard let refreshTask = task as? BGAppRefreshTask else {
        task.setTaskCompleted(success: false)
        return
      }
      self.handleRefresh(task: refreshTask)
    }
  }

  func scheduleNext() {
    let request = BGAppRefreshTaskRequest(identifier: Self.taskIdentifier)
    // 请求系统最早 15 分钟后调度（具体时机由 iOS 电池与使用习惯模型动态决定）
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? BGTaskScheduler.shared.submit(request)
  }

  private func handleRefresh(task: BGAppRefreshTask) {
    scheduleNext()

    let workTask = Task {
      let ok = await self.checkSqliteAlertsOnce()
      task.setTaskCompleted(success: ok)
    }

    task.expirationHandler = {
      workTask.cancel()
    }
  }

  private func checkSqliteAlertsOnce() async -> Bool {
    guard let spotUsd = await fetchSpotUsd() else { return false }
    let dbURL = FileManager.default
      .urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
      .appendingPathComponent("com.goldpulse.desktop/gold_pulse.db")

    guard FileManager.default.fileExists(atPath: dbURL.path) else { return true }

    var db: OpaquePointer?
    guard sqlite3_open(dbURL.path, &db) == SQLITE_OK, let db else { return false }
    defer { sqlite3_close(db) }

    let sql = "SELECT id, direction, target_usd, note FROM price_alerts WHERE enabled = 1 AND triggered = 0;"
    var stmt: OpaquePointer?
    guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK, let stmt else { return false }
    defer { sqlite3_finalize(stmt) }

    var triggeredIds: [(String, String, Double, String)] = []
    while sqlite3_step(stmt) == SQLITE_ROW {
      let id = String(cString: sqlite3_column_text(stmt, 0))
      let dir = String(cString: sqlite3_column_text(stmt, 1))
      let target = sqlite3_column_double(stmt, 2)
      let note = sqlite3_column_text(stmt, 3).map { String(cString: $0) } ?? ""
      let hit = (dir == "above" && spotUsd >= target) || (dir == "below" && spotUsd <= target)
      if hit {
        triggeredIds.append((id, dir, target, note))
      }
    }

    let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
    for item in triggeredIds {
      let updateSql = "UPDATE price_alerts SET triggered = 1, triggered_at_ms = ? WHERE id = ?;"
      var upStmt: OpaquePointer?
      if sqlite3_prepare_v2(db, updateSql, -1, &upStmt, nil) == SQLITE_OK, let upStmt {
        sqlite3_bind_int64(upStmt, 1, nowMs)
        sqlite3_bind_text(upStmt, 2, (item.0 as NSString).utf8String, -1, nil)
        sqlite3_step(upStmt)
        sqlite3_finalize(upStmt)
      }

      let verb = item.1 == "above" ? "突破" : "跌破"
      let content = UNMutableNotificationContent()
      content.title = "Gold Pulse 黄金预警触发"
      content.body = String(
        format: "现货已%@ $%.2f/oz（当前 $%.2f/oz）%@",
        verb,
        item.2,
        spotUsd,
        item.3.isEmpty ? "" : " · \(item.3)"
      )
      content.sound = .default
      let req = UNNotificationRequest(identifier: "goldpulse_\(item.0)", content: content, trigger: nil)
      try? await UNUserNotificationCenter.current().add(req)
    }

    return true
  }

  private func fetchSpotUsd() async -> Double? {
    let urls = [
      "https://api.binance.com/api/v3/ticker/price?symbol=PAXGUSDT",
      "https://www.okx.com/api/v5/market/ticker?instId=XAUT-USDT"
    ]
    for raw in urls {
      guard let url = URL(string: raw) else { continue }
      var req = URLRequest(url: url)
      req.timeoutInterval = 8
      guard let (data, resp) = try? await URLSession.shared.data(for: req),
            (resp as? HTTPURLResponse)?.statusCode == 200,
            let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
      if let pxStr = json["price"] as? String, let px = Double(pxStr), px > 0 {
        return px
      }
      if let arr = json["data"] as? [[String: Any]],
         let pxStr = arr.first?["last"] as? String,
         let px = Double(pxStr), px > 0 {
        return px
      }
    }
    return nil
  }
}
```

### 真机调试 `BGAppRefreshTask`

在 Xcode 连接真机并暂停调试时，可在 LLDB 控制台执行 Apple 官方模拟命令立即触发一次后台巡检验证锁屏通知：

```lldb
e -l objc -- (void)[[BGTaskScheduler sharedScheduler] _simulateLaunchForTaskWithIdentifier:@"com.goldpulse.desktop.alert-refresh"]
```

---

## 四、无 Mac 时的 GitHub Actions 云端构建方案

如果当前仅使用 Windows 开发，可在仓库 `.github/workflows/ios-build.yml` 中使用 `runs-on: macos-15` Runner 自动执行：

1. `rustup target add aarch64-apple-ios`
2. `npm ci && npm run build`
3. `npm run tauri ios init && npm run tauri ios build`（配置 Apple Distribution 证书与 Provisioning Profile Secret 即可自动上传 TestFlight）。

---

## 五、App Store 审核注意事项

- **免责声明**：已在五维分析与策略页显式声明本应用仅作行情观察与研究辅助，不构成投资建议。
- **BYOK 自定义模型合规**：AI 模块由用户自行填写个人 API Key 或配置第三方接口，应用本身不代售算力或订阅，无需接入苹果内购（IAP）；审核备注（Review Notes）中请说明所有行情、五维分析与持仓记账无需 Key 即可完整体验，AI 对话为可选 BYOK 工具。
- **无加密/隐私追踪**：本应用所有持仓、预警与对话均仅保存在用户本机 SQLite 沙盒，不采集设备广告 ID（IDFA）或上传用户隐私数据。
