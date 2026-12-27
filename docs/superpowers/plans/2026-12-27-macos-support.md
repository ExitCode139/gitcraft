# GitCraft macOS 支持与 HIG 适配 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 GitCraft 在 macOS 上完整可用，并按 Apple HIG 深度适配 UI（原生菜单栏全量同步、Cmd 快捷键、系统字体、HIG 控件样式、可选 vibrancy），Windows/Linux 行为零变化。

**Architecture:** 方案 A「平台条件适配层」：macOS 专属行为全部经 `cfg(target_os = "macos")`（Rust）或 `isMacOS()` 条件注入（TS），共享代码路径不为 macOS 增加分支语义。原生菜单采用 **JS 驱动全量结构同步**：前端 `native-menu-sync.service` 把「App 段 + Edit 段 + getAppMenu() 全部段」序列化为单一 payload，经 `sync_native_menu` 命令推给 Rust 整体重建菜单；点击经 `native-menu-action` 事件回到 `ui-shell` 既有 `handleAppMenuAction` 路由。这取代设计文档 §4.2 的三条差量通道（`update-menu-state/labels/bindings`）：单一协议、单一数据源（`getAppMenu()`）、无标签/状态漂移，用户可见效果不变（仓库状态、语言、自定义加速键三类变化全部同步）。同步仅在序列化 payload 变化时推送（低频：仓库开关/切语言/改绑定），整体重建安全。

**Tech Stack:** Tauri 2.12.7（`tauri::menu`、`RunEvent::Reopen`）、Rust（objc2 传递依赖已在 lockfile）、Lit 3 + TypeScript、`@lit/localize`（xliff → generated bundles）、web-test-runner、Playwright、window-vibrancy（任务 9，可选）。

**Spec:** `docs/superpowers/specs/2026-12-27-macos-hig-support-design.md`

## Global Constraints

- 范围仅「本机跑起来」：不做代码签名、公证、macOS CI、可分发 .dmg 工程。
- Windows/Linux 零回归：所有 macOS 行为必须被 `cfg(target_os = "macos")` 或 `isMacOS()` 门控；共享代码路径的修改不得改变非 macOS 行为。
- 标准标题栏：`decorations: true` 不变，红绿灯原生；工具栏保持标题栏下方（设计 §4.7）。
- 托盘菜单（既有 `TrayIconBuilder`）保持不变。
- `toAccelerator` 的可移植 CmdOrCtrl 记法不可改（`src/services/app-menu.service.ts` 注释明确 pin 了它；原生菜单与去重守卫都依赖）。
- 共享菜单定义（`getAppMenu`、`APP_MENU_ACTIONS`）不为 macOS 新增条目；原生专属内容（App/Edit 段、`open-settings` 动作）只存在于 `native-menu-sync.service.ts`。Windows HTML 菜单栏零改动。
- vim 模式 Ctrl+D/U 是刻意的 Ctrl 语义（`keyboard.service.ts` handleVimKey），不改成 mod 语义，仅加验证测试 pin 住。
- 本机环境：Apple Silicon、macOS 15.8.3、Node 24、rustc 1.101.0（≥1.95 已满足）。
- 测试平台策略（设计 §5 拍板）：现有单测/e2e 统一 pin 到非 macOS 平台 stub；macOS 门控行为另加**确定性**测试（用 `Object.defineProperty(navigator, 'platform', …)` stub，在任何宿主上结果一致）；不搞双平台期望。
- i18n：每个新 `msg()` 字符串必须在 fr/es/zh 三个 xliff 中有译文，经 `npm run localize:extract` → 填译文 → `npm run localize:build` → 契约测试双向集合相等校验。
- 工作分支：`feat/macos-support`（已建）。每任务一个 commit，commit message 用英文。

## Review Focus

设计文档未穷举、但真实用户最可能踩到的失败模式。每条都已在 owning task 中加了 pin 它的测试：

1. **Windows/Linux 回归**——`platform.ts`、`ui-shell` 渲染、`index.ts` 是共享路径，改错一处 Windows 全坏。pin：任务 3/6/7 的 Win32 stub 测试 + 任务 10 全量套件（pin 后在任何宿主都模拟 Windows 路径）+ Rust 改动必须全在 cfg 门控内（任务 10 diff 审查）。
2. **加速键双触发**——macOS 上 AppKit 可能先于 webview 消费加速键（菜单事件一次），也可能两边都收到（键盘服务 + 菜单事件各一次）。既有 `startAcceleratorWatch`/`shouldSuppressMenuAction` 守卫必须原样保留；任务 6 不得绕过 `handleAppMenuAction`；任务 10 走查逐项验证「按加速键恰好触发一次」。
3. **菜单状态漂移**——关仓库后菜单项仍可用、切语言后标签停在旧语言、改绑定后菜单显示旧加速键。pin：任务 5 测试 3/4/5（仓库开关、语言切换、重绑定各自触发重推且 payload 正确）。
4. **i18n 漂移**——新 `msg()` 串漏配 fr/es/zh 译文：契约测试失败，或（若绕过契约）静默渲染英文。pin：任务 5 的 extract→fill→build→contract 步骤。
5. **透明 webview 连带损伤**——vibrancy 要求 `transparent: true`，可能让 xterm/diff 渲染异常或掉帧。pin：任务 9 的回退规则（设计 §4.6）+ 走查清单含终端与 diff 滚动。

---

## 文件结构（创建/修改一览）

| 文件 | 操作 | 职责 |
|---|---|---|
| `src-tauri/src/services/ai/providers/cli.rs` | 修改 | 两个 Windows 专属测试加 `#[cfg(windows)]`（任务 1） |
| `src-tauri/src/lib.rs` | 修改 | `RunEvent::Reopen` 恢复窗口（任务 2）；`on_menu_event` 注册 + `sync_native_menu` 命令包装（任务 4）；vibrancy 挂载与主题事件（任务 9） |
| `src-tauri/src/macos_menu.rs` | 创建 | macOS 菜单构建：payload 类型、predefined 映射、`build_menu`、同步实现（任务 4） |
| `src/utils/platform.ts` | 修改 | `getPlatform()` 改读 `navigator.platform`，userAgent 兜底（任务 3） |
| `src/utils/__tests__/platform.test.ts` | 修改 | 确定性平台检测测试（任务 3） |
| `src/services/__tests__/keyboard.service.test.ts` | 修改 | vim Ctrl+D/U 语义 pin（任务 3） |
| `src-tauri/src/services/ai/providers/cli.rs` 之外的散落 `navigator.platform` 内联检查 | 修改 | 迁移到 `isMacOS()`（任务 3；实施时以 `grep -rn "navigator.platform" src --include="*.ts"` 排除测试后逐一处理） |
| `src/services/native-menu-sync.service.ts` | 创建 | 菜单 payload 构建 + 三通道订阅 + 推送（任务 5） |
| `src/services/__tests__/native-menu-sync.service.test.ts` | 创建 | 同步服务单测（任务 5） |
| `src/i18n/xliff/{fr,es,zh}.xlf` + `src/i18n/generated/locales/*.ts` | 修改 | 新菜单字符串译文与重生成（任务 5） |
| `src/ui/chrome/ui-shell.ts` | 修改 | 安装同步服务、监听 `native-menu-action`、`open-settings` 路由、条件隐藏 `<ui-menubar>`、主题变化 emit（任务 6、9） |
| `src/__tests__/app-shell-native-menu.test.ts` | 创建 | shell 级 macOS 门控测试（任务 6） |
| `src/__tests__/app-shell-app-menu.test.ts` | 修改 | pin Win32（任务 6） |
| `e2e/fixtures/tauri-mock.ts` | 修改 | `setupTauriMocks` 内 pin `navigator.platform = 'Win32'`（任务 7） |
| `src/styles/macos.css` | 创建 | HIG 视觉覆盖层（任务 8） |
| `src/index.ts` | 修改 | `isMacOS()` 时动态 import `macos.css`（任务 8） |
| `src-tauri/Cargo.toml` | 修改 | `window-vibrancy` 依赖（任务 9） |
| `src-tauri/tauri.macos.conf.json` | 创建 | macOS 专属 `transparent: true`（任务 9；RFC 7396 数组整体替换，须复制完整 windows 数组） |

---

### Task 1: Windows 专属 Rust 测试门控

**Files:**
- Modify: `src-tauri/src/services/ai/providers/cli.rs`（写作时约 L689 `finds_windows_style_shims_with_patext`、约 L754 `path_lookup_respects_extension_order`；以 grep 函数名为准）

**Interfaces:**
- Consumes: 无（独立任务）
- Produces: `cargo test --lib` 在 macOS 上全绿（2 个测试被门控跳过），为后续任务提供干净基线。

**背景：** 这两个测试断言 Windows PATHEXT/盘符语义，在大小写敏感的 Unix 文件系统上必然失败（预审计 3153/3155 的全部失败项）。文件内已有 `#[cfg(windows)]` 门控先例，照搬即可。

- [ ] **Step 1: 给两个测试函数加 `#[cfg(windows)]`**

在 `finds_windows_style_shims_with_patext` 与 `path_lookup_respects_extension_order` 两个 `#[test]` 函数上方各加一行 `#[cfg(windows)]`（放在 `#[test]` 属性之前或之后均可，与文件内既有先例保持一致）。不改函数体。

- [ ] **Step 2: 验证**

Run: `cargo test --lib services::ai::providers::cli`
Expected: 全部通过，macOS 上显示 `2 ignored`（或等价表述），0 failed。

再跑全量确认基线：`cargo test --lib`
Expected: 0 failed（此前 3153 passed / 2 failed → 现在 0 failed）。

- [ ] **Step 3: Commit**

```bash
git add src-tauri/src/services/ai/providers/cli.rs
git commit -m "test: gate Windows PATHEXT semantics tests behind cfg(windows)"
```

---

### Task 2: Dock 点击恢复窗口（RunEvent::Reopen）

**Files:**
- Modify: `src-tauri/src/lib.rs`（写作时 L1011：`app.run(|_app_handle, _event| {});`）

**Interfaces:**
- Consumes: 无
- Produces: macOS 上关闭所有窗口后点 Dock 图标 → 主窗口恢复并聚焦。无新导出符号。

**背景（偏离设计文档 §4.2a 的说明）：** 设计文档设想用少量 Obj-C 钩 `applicationShouldHandleReopen`。调研发现 **tauri 2.12.7 已原生支持**：tao 的 `app_delegate.rs` 实现了 `applicationShouldHandleReopen` 并发出 `AppState::reopen`，tauri 映射为 `RunEvent::Reopen { has_visible_windows }`（`tauri-2.12.7/src/app.rs:275`，`#[cfg(target_os = "macos")]`、`#[non_exhaustive]`）。当前 `lib.rs` 的 run 闭包是空的，所以事件被丢弃。填上闭包即可，**不需要任何 Obj-C**。tao 默认实现原样返回 `has_visible_windows`（窗口都关着时返回 NO = 未处理），应用层必须自己恢复窗口——正是本任务做的。

- [ ] **Step 1: 填充 run 闭包**

把 `app.run(|_app_handle, _event| {});` 替换为：

```rust
app.run(|app_handle, event| {
    #[cfg(target_os = "macos")]
    if let tauri::RunEvent::Reopen { .. } = event {
        if let Some(window) = app_handle.get_webview_window("main") {
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
});
```

注意：`RunEvent::Reopen` 是 `non_exhaustive`，必须用 `if let ... { .. }` 模式；窗口 label 是 `"main"`（既有代码已按此 label 操作窗口，实施时以 lib.rs 现有 `get_webview_window("main")` 用法为准）。

- [ ] **Step 2: 编译验证**

Run: `cargo check`
Expected: 通过，无 warning（macOS 上 `#[cfg]` 块生效；此改动在 Windows 上编译为空闭包，零影响）。

- [ ] **Step 3: 手动验证（无法自动化——run 循环不在测试内）**

Run: `npm run tauri:dev`，等窗口出现后：
1. 关闭主窗口（应用进程不退出的行为以应用现状为准：关窗即销毁窗口）；
2. 点击 Dock 中的 GitCraft 图标。
Expected: 窗口重新出现、未最小化、获得焦点。再验证一次：最小化到 Dock 后点图标也能恢复（`unminimize` + `show` 覆盖两种情况）。

- [ ] **Step 4: Commit**

```bash
git add src-tauri/src/lib.rs
git commit -m "feat(macos): restore and focus main window on Dock reopen"
```

---

### Task 3: 平台检测源切换 + 散落检查迁移 + vim 语义 pin

**Files:**
- Modify: `src/utils/platform.ts`（`getPlatform`，写作时 L10-18）
- Test: `src/utils/__tests__/platform.test.ts`
- Test: `src/services/__tests__/keyboard.service.test.ts`（vim 模式 describe 块内追加）
- Modify: 散落的 `navigator.platform` 内联检查（写作时 3 处非测试代码：`src/ui/chrome/ui-toolbar.ts` 约 L559 `isMacPlatform` getter、`src/ui/chrome/ui-shell.ts` 约 L5197 `getPaletteCommands` 内 `const mod = …`、`src/services/app-menu.service.ts` 约 L241 的显示格式化处；另有一处快捷键对话框文件——实施时以 `grep -rn "navigator.platform" src --include="*.ts" | grep -v __tests__ | grep -v "\.test\."` 的完整结果为准，逐一迁移到 `isMacOS()`/`getPlatform()`）

**Interfaces:**
- Consumes: 无
- Produces: `getPlatform(): Platform`（API 不变；检测源改为 `navigator.platform`，空/无法识别时回退 `userAgent`）。`isMacOS()/isWindows()/isLinux()` 签名与语义不变。任务 5/6/8 依赖 `isMacOS()` 做门控。

**背景：** 设计 §4.1 拍板改写 `getPlatform()` 读 `navigator.platform`。现状读 `userAgent`。改写后：与 `app-menu.service.ts`、`keyboard.service.ts` 等既有 `navigator.platform` 信号一致；测试对 `navigator.platform` 的直接 stub 依然有效；WKWebView 上 `navigator.platform` 返回 `"MacIntel"`。注意 `platform.ts` 无模块级缓存（每次调用现读），所以测试可以在渲染前任意时刻 stub。

- [ ] **Step 1: 写失败测试（检测源与回退）**

在 `src/utils/__tests__/platform.test.ts` 追加一个 describe 块。stub 辅助：保存 `Object.getOwnPropertyDescriptor(Navigator.prototype, 'platform')`，用 `Object.defineProperty(navigator, 'platform', { value, configurable: true })` 覆盖，`afterEach` 恢复。

```ts
describe('getPlatform detection source (navigator.platform)', () => {
  // stub/restore helper as above

  it('reads navigator.platform, not userAgent', () => {
    // 在本机（UA 含 mac）stub 成 Linux，若实现仍读 UA 会返回 'macos' → 失败
    stubPlatform('Linux x86_64');
    expect(getPlatform()).to.equal('linux');
    stubPlatform('Win32');
    expect(getPlatform()).to.equal('windows');
    stubPlatform('MacIntel');
    expect(getPlatform()).to.equal('macos');
  });

  it('falls back to userAgent when navigator.platform is empty', () => {
    stubPlatform('');
    stubUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36');
    expect(getPlatform()).to.equal('windows');
    stubUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)');
    expect(getPlatform()).to.equal('macos');
  });
});
```

（`userAgent` 同样用 `Object.defineProperty(navigator, 'userAgent', { value, configurable: true })` stub，`afterEach` 恢复原描述符。）

- [ ] **Step 2: 运行验证失败**

Run: `npx web-test-runner --files "src/utils/__tests__/platform.test.ts"`
Expected: 新测试 FAIL（现实现读 UA：stub `Linux x86_64` 时仍返回 `macos`）。

- [ ] **Step 3: 改写 `getPlatform()`**

```ts
export function getPlatform(): Platform {
  const platform = navigator.platform.toLowerCase();
  if (platform.includes('mac')) return 'macos';
  if (platform.includes('win')) return 'windows';
  if (platform.includes('linux') || platform.includes('x11')) return 'linux';

  // Fallback: some webviews report an empty/unhelpful navigator.platform.
  const userAgent = navigator.userAgent.toLowerCase();
  if (userAgent.includes('mac')) return 'macos';
  if (userAgent.includes('win')) return 'windows';
  if (userAgent.includes('linux')) return 'linux';

  return 'unknown';
}
```

（`x11` 分支覆盖 SunOS 类报告；其余保持既有映射语义。`unknown` 兜底不变。）

- [ ] **Step 4: 运行验证通过 + 迁移散落检查**

Run: `npx web-test-runner --files "src/utils/__tests__/platform.test.ts"`
Expected: PASS（含既有测试——它们对真实环境断言，行为不变）。

然后按 Files 列表把每处内联 `navigator.platform` 检查替换为 `isMacOS()`（`ui-toolbar.ts` 的 `isMacPlatform` getter 改为 `return isMacOS();`；`ui-shell.ts` 的 `const mod = navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'` 改为 `isMacOS() ? '⌘' : 'Ctrl'`；其余处同理，保持各自大小写/比较语义等价——迁移前对照原表达式确认，例如原判断是 `includes('mac')` 大小写不敏感，而 `isMacOS()` 经 `.toLowerCase()` 亦不敏感，等价）。

Run: `npm run typecheck`
Expected: 通过。

- [ ] **Step 5: Ctrl-only 特例审计（设计 §4.3）**

Run: `grep -rn "ctrlKey" src --include="*.ts" | grep -v __tests__ | grep -v "\.test\."`
逐处判定，规则：
- `!e.ctrlKey && !e.metaKey`（或含 alt/shift 的存在性判断）是**平台中立**的「有修饰键」检测——macOS 上 metaKey 即主修饰键，语义正确，**不改**。预审计已核实 6 处属此类（`ui-diff-view.ts` 约 L1076/L1081 的裸 `[`/`]` 检测、`keyboard.service.ts` 约 L505/L531/L552/L563 的守卫）。
- `e.ctrlKey && !e.metaKey` 且**只按 Ctrl 生效**的是特例——唯一一处是 `keyboard.service.ts` 约 L409 的 vim Ctrl+D/U，属刻意 Ctrl 语义（本任务 Step 6 pin 住），**不改**。
- 其余新发现：按「改 mod 语义或加平台分支」处理，并在 commit message 列出。
Expected: 审计结论为「6 处平台中立 + 1 处刻意 vim，无需修改」；若 grep 结果超出上述清单，逐项处置。

- [ ] **Step 6: vim Ctrl+D/U 语义 pin 测试**

在 `src/services/__tests__/keyboard.service.test.ts` 的 vim 模式相关 describe 内（实施时先 grep `handleVimKey\|vim` 定位既有块）追加：

```ts
it('vim mode: Ctrl+D / Ctrl+U scroll half pages (intentional Ctrl semantics on all platforms)', async () => {
  // 构造 KeyboardEvent { key: 'd', ctrlKey: true, metaKey: false }，
  // 断言触发了半页滚动 action（照搬该文件既有 vim 测试的断言方式）；
  // metaKey: true 时不触发（handleVimKey 的 !e.metaKey 守卫）。
});
```

断言细节以文件内既有 vim 测试的 mock 方式为准（它们已建立 keyboardService 的 action 捕获模式）。此测试 pin 住设计决定：Ctrl+D/U 是刻意 Ctrl 语义，任何「统一为 mod」的改动都会让它红。

- [ ] **Step 7: 全量单测 + commit**

Run: `npm test`（web-test-runner 部分）
Expected: 全绿。

```bash
git add src/utils/platform.ts src/utils/__tests__/platform.test.ts src/services/__tests__/keyboard.service.test.ts src/ui/chrome/ui-toolbar.ts src/ui/chrome/ui-shell.ts src/services/app-menu.service.ts
git commit -m "refactor(platform): detect via navigator.platform with userAgent fallback

Migrate inline navigator.platform checks to isMacOS()/getPlatform() so
platform detection has a single source. Pin vim-mode Ctrl+D/U semantics."
```

（`git add` 列表按实际迁移的文件调整；快捷键对话框文件若在别处，一并加入。）

---

### Task 4: Rust 原生菜单模块与同步命令

**Files:**
- Create: `src-tauri/src/macos_menu.rs`
- Modify: `src-tauri/src/lib.rs`（`mod` 声明、setup 内 `on_menu_event`、`invoke_handler` 增加 `sync_native_menu` 包装）

**Interfaces:**
- Consumes: 无（任务 2 已改 run 闭包，本任务不依赖）
- Produces:
  - 命令 `sync_native_menu(app: tauri::AppHandle, payload: serde_json::Value) -> Result<(), String>`（包装恒存在；仅 macOS 有实体，其他平台返回 Err——TS 侧经 `isMacOS()` 门控，永不在其他平台调用）
  - Tauri 事件 `native-menu-action`，payload `{ "id": string }`（仅携带自定义菜单项 id；predefined/段 id 不过滤——由 JS 侧路由时甄别，见任务 6）
  - `macos_menu` 模块类型（任务 5 的 TS 类型与此镜像）：

```rust
// src-tauri/src/macos_menu.rs — 全部在 #[cfg(target_os = "macos")] 的 mod 内
#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum NativeMenuNode {
    Item { id: String, label: String, enabled: bool, accelerator: Option<String> },
    Predefined { id: String, label: String },
    Separator,
}

#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub struct NativeMenuSection {
    pub id: String,
    pub label: String,
    pub items: Vec<NativeMenuNode>,
}

#[derive(serde::Deserialize, Clone, Debug, PartialEq)]
pub struct NativeMenuPayload {
    pub sections: Vec<NativeMenuSection>,
}
```

**关键 API 事实（tauri 2.12.7，已核实）：**
- `MenuItem::with_id(manager, id, text, enabled, accelerator: Option<A: AsRef<str>>)`（`menu/normal.rs:48`）
- `Submenu::with_id(manager, id: Into<MenuId>, text, enabled: bool)`（`menu/submenu.rs:150`）
- `Menu::new(manager)` + `menu.append(&dyn IsMenuItem)`（`menu/menu.rs:93/264`）
- PredefinedMenuItem 构造器全部 `(manager, text: Option<&str>)` → `Result<Self>`，**例外：`about(manager, text: Option<&str>, metadata: Option<AboutMetadata>)` 三参**（`menu/predefined.rs:277`；metadata 传 `None`）。可用：`about/services/hide/hide_others/show_all/quit/undo/redo/cut/copy/paste/select_all/separator`。
- `AppHandle::set_menu(menu) -> Result<Option<Menu>>` 与 `on_menu_event(|&AppHandle, MenuEvent|)` 经 `shared_app_impl!` 宏对 `App<R>` 与 `AppHandle<R>` 均存在（`app.rs:826/981`；macOS 上 set_menu 不做 per-window 循环，菜单栏是应用级）。
- AppKit 规则：root menu 的**第一个子菜单即应用菜单**（粗体应用名菜单）——payload 的 `app` 段必须排第一。
- `MenuEvent.id: MenuId`——提取字符串的方式（Deref/公开字段/Display）实施时以 `menu/mod.rs` 为准。

- [ ] **Step 1: 写失败测试（payload 反序列化 + predefined 映射）**

`src-tauri/src/macos_menu.rs` 底部 `#[cfg(test)] mod tests`：

```rust
#[test]
fn deserializes_full_payload_shape() {
    // JSON 字符串覆盖三种节点：Item（accelerator Some 与 null）、Predefined、Separator，
    // 两个 section。断言 serde_json::from_value 成功且字段逐一相等
    //（含 Item.accelerator: Some("CmdOrCtrl+,".into()) 与 None 两种）。
}

#[test]
fn rejects_unknown_predefined_id() {
    // build 阶段遇到 Predefined { id: "bogus", .. } 必须返回 Err
    //（把 predefined 映射抽成纯函数 predefined_item(id, label) -> Result<...> 之外
    //  无法无 AppHandle 测试的部分，用 id 白名单校验函数覆盖：
    //  抽 pub fn is_known_predefined(id: &str) -> bool 并测白名单边界）
}
```

`is_known_predefined` 白名单**精确 12 个字符串**（与任务 5 TS payload 用的 id 逐字一致，大小写敏感）：
`about`、`services`、`hide`、`hideOthers`、`showAll`、`quit`、`undo`、`redo`、`cut`、`copy`、`paste`、`selectall`。
测试断言这 12 个为 true，`bogus`/`Hide`/`select_all`（蛇形）/空串为 false。

（`build_menu` 本体需要 AppHandle，不做无头测试，由任务 6 的手动走查覆盖。）

- [ ] **Step 2: 运行验证失败**

Run: `cargo test --lib macos_menu`
Expected: 编译失败（模块不存在）→ 创建文件后 FAIL（函数未实现）。

- [ ] **Step 3: 实现 `macos_menu.rs`**

结构（函数体按上述 API 事实写，每个 predefined 分支一行 match）：

```rust
pub fn is_known_predefined(id: &str) -> bool { /* 12 个 id 白名单 */ }
fn predefined_item(manager: &impl Manager<Wry>, id: &str, label: &str) -> crate::Result<PredefinedMenuItem> { /* match → 对应构造器；about 传 (manager, Some(label), None)；未知 id → bail! */ }
fn build_item(manager: &impl Manager<Wry>, node: &NativeMenuNode) -> crate::Result<Box<dyn IsMenuItem<Wry>>> { /* Item → MenuItem::with_id(manager, &id, &label, enabled, accelerator.as_deref())；Predefined → predefined_item 装箱；Separator → PredefinedMenuItem::separator */ }
pub fn build_menu(manager: &impl Manager<Wry>, payload: &NativeMenuPayload) -> crate::Result<Menu<Wry>> { /* Menu::new → 每 section 一个 Submenu::with_id → append items → root.append(submenu) */ }
pub fn sync_native_menu(app: tauri::AppHandle, payload: NativeMenuPayload) -> Result<(), String> {
    let menu = build_menu(&app, &payload).map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}
```

（泛型参数 `R` 固定为 `Wry` 即可，与 lib.rs 现有代码一致；`Manager` trait 需 `use tauri::Manager`。）

- [ ] **Step 4: 运行验证通过**

Run: `cargo test --lib macos_menu`
Expected: PASS。

- [ ] **Step 5: lib.rs 接线**

1. `#[cfg(target_os = "macos")] mod macos_menu;`（与其他 mod 声明并列）。
2. setup 闭包内（`tauri::Builder::default()` 的 `.setup(|app| { … })`，参照既有 `app.listen("update-tray-settings", …)` 约 L306 的位置）：

```rust
#[cfg(target_os = "macos")]
{
    app.on_menu_event(|app_handle, event| {
        let id = /* MenuEvent.id → String，见关键 API 事实 */;
        let _ = app_handle.emit("native-menu-action", serde_json::json!({ "id": id }));
    });
}
```

（`Emitter` 已在 lib.rs 顶部导入，既有 `app.emit("deep-link", url)` 先例。）

3. `invoke_handler![…]` 列表追加 `sync_native_menu`，并在 lib.rs 内写包装（**不能** cfg 掉列表项，故包装恒编译、体内 cfg）：

```rust
#[tauri::command]
fn sync_native_menu(app: tauri::AppHandle, payload: serde_json::Value) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let typed: crate::macos_menu::NativeMenuPayload =
            serde_json::from_value(payload).map_err(|e| e.to_string())?;
        crate::macos_menu::sync_native_menu(app, typed)
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, payload);
        Err("native menu is only available on macOS".to_string())
    }
}
```

- [ ] **Step 6: 编译 + 测试验证**

Run: `cargo check && cargo test --lib`
Expected: 通过；`cargo test --lib` 0 failed（任务 1 基线保持）。

- [ ] **Step 7: Commit**

```bash
git add src-tauri/src/macos_menu.rs src-tauri/src/lib.rs
git commit -m "feat(macos): native menu module with JS-driven sync command

sync_native_menu rebuilds the whole menu bar from a serialized payload;
menu clicks emit native-menu-action for the frontend router. The menu
stays empty until the frontend pushes the first payload (next task)."
```

---

### Task 5: 前端菜单同步服务 + i18n

**Files:**
- Create: `src/services/native-menu-sync.service.ts`
- Create: `src/services/__tests__/native-menu-sync.service.test.ts`
- Modify: `src/i18n/xliff/fr.xlf`、`src/i18n/xliff/es.xlf`、`src/i18n/xliff/zh.xlf`（经 extract 生成新 trans-unit 后填译文）
- Regenerate: `src/i18n/generated/locales/{fr,es,zh}.ts`（`npm run localize:build`）

**Interfaces:**
- Consumes: 任务 4 的 payload 形状（`NativeMenuNode/Section/Payload`，TS 镜像）与命令名 `sync_native_menu`；任务 3 的 `isMacOS()`；既有 `getAppMenu(): readonly UiMenuSection[]`（`src/ui/chrome/ui-menubar.ts:70`，已导出，每次调用重求值 `msg()` 标签）、`acceleratorForMenuItem(id): string | null` 与 `toAccelerator`（`src/services/app-menu.service.ts:178/206`）、`keyboardService.getBinding(id)/addSettingsChangeListener(fn)/rebind(id, binding)`、`repositoryStore.subscribe`（zustand vanilla）、`settingsStore.subscribe`。
- Produces:
  - `installNativeMenuSync(): () => void`——安装三通道订阅并立即推送首份 payload；返回 dispose（幂等）。非 macOS 调用返回 no-op dispose，不产生任何 invoke。
  - `buildNativeMenuPayload(): NativeMenuPayload`（导出，供测试直接断言）
  - TS 类型（与 Rust serde 形状逐字段一致）：

```ts
export type NativeMenuNode =
  | { kind: 'item'; id: string; label: string; enabled: boolean; accelerator: string | null }
  | { kind: 'predefined'; id: string; label: string }
  | { kind: 'separator' };
export interface NativeMenuSection { id: string; label: string; items: NativeMenuNode[] }
export interface NativeMenuPayload { sections: NativeMenuSection[] }
```

**payload 结构（固定）：** `sections = [appSection, editSection, ...getAppMenu() 映射]`。

appSection（macOS 应用菜单，HIG 顺序）：
| 顺序 | 节点 | 说明 |
|---|---|---|
| 1 | `predefined about`，label `msg('About GitCraft')` | |
| 2 | `separator` | |
| 3 | `item` id `'open-settings'`，label `msg('Settings…')`，enabled `true`，accelerator `toAccelerator(keyboardService.getBinding('settings'))` | 键盘服务既有绑定 id 是 `'settings'`（`keyboard.service.ts` 约 L877，`ctrl: true, key: ','`）；accelerator 为 null 时（绑定缺失）回退 `'CmdOrCtrl+,'` |
| 4 | `separator` | |
| 5-7 | `predefined services / hide / hideOthers / showAll`，label 分别 `msg('Services')`、`msg('Hide GitCraft')`、`msg('Hide Others')`、`msg('Show All')` | |
| 8 | `separator` | |
| 9 | `predefined quit`，label `msg('Quit GitCraft')` | predefined 自带原生 ⌘Q |

appSection 的 `id: 'app'`、`label: 'GitCraft'`（应用名常量，文件顶部 `const APP_NAME = 'GitCraft'`，与 tauri.conf.json 窗口 title 一致；注释说明 AppKit 用第一个子菜单当应用菜单）。

editSection（macOS 文本编辑反射必备，HTML 菜单没有它——Windows 不需要）：`id: 'edit'`、`label: msg('Edit')`，items：`predefined undo/redo`（`msg('Undo')`/`msg('Redo')`）、separator、`predefined cut/copy/paste`、separator、`predefined selectall`（`msg('Select All')`）。

getAppMenu() 映射：每个 section → `{ id, label, items }`；`{ separator: true }` → `{ kind: 'separator' }`；普通项 → `{ kind: 'item', id, label, enabled: !item.repositoryScoped || repositoryStore.getState().openRepositories.length > 0, accelerator: acceleratorForMenuItem(item.id) }`。（`repositoryScoped` 字段在 `UiMenuItem` 上已存在；enabled 谓词与 `ui-menubar.ts` 约 L321 的渲染逻辑一致。）

- [ ] **Step 1: 写失败测试**

`src/services/__tests__/native-menu-sync.service.test.ts`。骨架（Tauri mock 必须在 imports 之前，照搬 `src/ui/right/__tests__/ui-blame-view.test.ts:8-14` 模式；平台 stub helper 同任务 3）：

```ts
const captured: Array<{ command: string; args?: unknown }> = [];
let mockInvoke: (command: string, args?: unknown) => Promise<unknown> =
  (command, args) => { captured.push({ command, args }); return Promise.resolve(null); };
(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string, args?: unknown) => mockInvoke(command, args),
  transformCallback: () => 0,
};
```

测试用例（每个 `it` 前重置 `captured` 与平台 stub）：

1. `'does nothing on non-macOS platforms'`：stub `Win32` → `installNativeMenuSync()` → `captured` 为空；dispose 可安全调用。
2. `'pushes the full menu payload on install'`：stub `MacIntel` → install → 恰好一次 `invoke('sync_native_menu')`；断言 `payload.sections.map(s => s.id)` 以 `['app', 'edit', 'file', …]` 开头（后续 id 与 `getAppMenu()` 一致）；app 段含 id `'open-settings'` 的 item；edit 段含 `kind: 'predefined'` 的 undo。
3. `'disables repository-scoped items when no repository is open, re-enables on open'`：无仓库时 `close-repository-tab` 节点 `enabled === false`、`open-repository` `enabled === true`；然后 `repositoryStore.setState({ openRepositories: [/* 最小仓库 stub，照搬 repository store 既有测试的构造 */] })` → 捕获到新的 payload，`close-repository-tab` `enabled === true`。
4. `'re-pushes translated labels after a language switch'`：`await settingsStore.getState().setLanguage('fr')` → 新 payload 的 `sections` 中 file 段 label `=== msg('File')`（测试内 import 同一个 `msg`，切语言后两边一致——测的是重推机制而非译文内容）。测试后恢复 `setLanguage('en')`。
5. `'updates the settings accelerator when the binding is rebound'`：`keyboardService.rebind('settings', { key: 'k', meta: true })`（字段名以 `ShortcutBinding` 类型为准）→ 新 payload 中 `open-settings` 节点 `accelerator === toAccelerator(keyboardService.getBinding('settings'))`，且不再等于旧值。测试后 `resetBinding('settings')`（或等价恢复）。
6. `'dispose removes all channel subscriptions'`：install → dispose → 触发仓库状态变化与语言变化 → `captured` 不再增长。

**不推送不变 payload：** 测试 3/4/5 隐含「变化才推」——在测试 6 里补一条：install 后不触发任何状态变化，`captured` 保持恰好 1（实现用 `JSON.stringify` 与上次比较，相同则跳过 invoke）。

- [ ] **Step 2: 运行验证失败**

Run: `npx web-test-runner --files "src/services/__tests__/native-menu-sync.service.test.ts"`
Expected: FAIL（模块不存在）。

- [ ] **Step 3: 实现 `native-menu-sync.service.ts`**

- 顶部类型（见 Interfaces）+ `APP_NAME` 常量。
- `buildNativeMenuPayload()`：按固定结构组装（app/edit 段 + getAppMenu 映射；映射逻辑见 Interfaces 块）。
- `installNativeMenuSync(): () => void`：
  - `if (!isMacOS()) return () => {};`
  - `let lastJson = '';` 推送函数 `push()`：`const payload = buildNativeMenuPayload(); const json = JSON.stringify(payload); if (json === lastJson) return; lastJson = json;` 然后 `invoke('sync_native_menu', { payload })`（invoke 来源与错误处理照搬 `src/services/security-sync.service.ts` 的模式：用项目既有的 invoke 封装，`try/catch` 吞错 + `console.warn`，绝不 throw——浏览器/测试环境下 Tauri 缺失不得崩溃）。invoke 参数名以项目既有封装为准（tauri v2 命令参数按 camelCase 映射：`payload` 保持单词即可）。
  - 订阅：`repositoryStore.subscribe(() => push())`、`keyboardService.addSettingsChangeListener(() => push())`、`settingsStore.subscribe((state, prev) => { if (state.language !== prev.language) push(); })`（zustand vanilla subscribe 的 listener 签名 `(state, prevState)`）。
  - 立即 `push()` 首份。
  - 返回 dispose：依次调用三个 unsubscribe（`addSettingsChangeListener` 与 zustand subscribe 都返回取消函数；以各 API 实际返回为准），并 `lastJson = ''`。

- [ ] **Step 4: 运行验证通过**

Run: `npx web-test-runner --files "src/services/__tests__/native-menu-sync.service.test.ts"`
Expected: 全部 PASS。

- [ ] **Step 5: i18n——新字符串三语译文**

新 `msg()` 源串清单（app/edit 段标签）：
`About GitCraft`、`Settings…`、`Services`、`Hide GitCraft`、`Hide Others`、`Show All`、`Quit GitCraft`、`Edit`、`Undo`、`Redo`、`Cut`、`Copy`、`Paste`、`Select All`。

其中 `Edit`、`Undo`、`Copy`、`Select All` 在 xliff 中已有 trans-unit（源串精确匹配即复用，无需新增）；其余 10 个需新增。步骤：

1. Run: `npm run localize:extract` —— 扫描 `src/**` 的 msg() 调用点，向三个 xliff 补全 trans-unit（新条目 target 为空；id 由工具按 `generateMsgId(源串)` 计算，勿手算）。
2. 在 `fr.xlf`/`es.xlf`/`zh.xlf` 为新增 trans-unit 填 target（Apple 标准菜单术语）：

| 源串 | zh | fr | es |
|---|---|---|---|
| Redo | 重做 | Rétablir | Rehacer |
| Cut | 剪切 | Couper | Cortar |
| Paste | 粘贴 | Coller | Pegar |
| About GitCraft | 关于 GitCraft | À propos de GitCraft | Acerca de GitCraft |
| Settings… | 设置… | Réglages… | Ajustes… |
| Services | 服务 | Services | Servicios |
| Hide GitCraft | 隐藏 GitCraft | Masquer GitCraft | Ocultar GitCraft |
| Hide Others | 隐藏其他 | Masquer les autres | Ocultar otros |
| Show All | 显示全部 | Tout afficher | Mostrar todo |
| Quit GitCraft | 退出 GitCraft | Quitter GitCraft | Salir de GitCraft |

3. Run: `npm run localize:build` —— 重生成 `src/i18n/generated/locales/*.ts`。
4. Run: `npm run test:contract` —— i18n 覆盖测试双向集合相等必须绿（extract 可能引入的其他漂移也在此暴露）。

- [ ] **Step 6: 全量验证 + commit**

Run: `npm test`（单测全量）+ `npm run typecheck`
Expected: 全绿。

```bash
git add src/services/native-menu-sync.service.ts src/services/__tests__/native-menu-sync.service.test.ts src/i18n/
git commit -m "feat(macos): JS-driven native menu sync service

Serializes the app/edit sections plus getAppMenu() into a single payload
pushed via sync_native_menu; re-pushes only when the serialized menu
changes (repository state, locale, shortcut rebinding)."
```

---

### Task 6: ui-shell 接线、open-settings 路由、HTML 菜单栏隐藏

**Files:**
- Modify: `src/ui/chrome/ui-shell.ts`（`setupAppMenu` 约 L5078、`<ui-menubar></ui-menubar>` 约 L5962、disconnectedCallback 的既有 teardown 处）
- Create: `src/__tests__/app-shell-native-menu.test.ts`
- Modify: `src/__tests__/app-shell-app-menu.test.ts`（pin Win32）

**Interfaces:**
- Consumes: 任务 5 的 `installNativeMenuSync(): () => void`；任务 3 的 `isMacOS()`；既有 `handleAppMenuAction(id: string)`（私有，内含去重守卫 + `resolveMenuAction` + 未知 id 警告 toast——**不得绕过**）、`resolveMenuAction`（`app-menu.service.ts:264`）、`MENU_ACTION_EVENT`（`'app-menu-action'`，`app-menu.service.ts:20`）、`listenToEvent`（`src/services/tauri-api.ts:153`，teardown 安全的 Tauri 事件监听包装）、`getPaletteCommands()`、`appMenuShellHandlers()`、`dialogs.open`。
- Produces: macOS 上 shell 不渲染 `<ui-menubar>`；`native-menu-action` 事件路由到既有动作体系；`open-settings` → 设置对话框。任务 10 走查依赖此行为。

**桥接设计（对设计 §4.2 的细化）：** 设计文档说「监听后在自身派发既有 app-menu-action CustomEvent」。本计划改为直接调用 `this.handleAppMenuAction(id)`——可观察行为完全一致（CustomEvent 路径的终点也是它），少一层事件绕行；去重守卫在 `handleAppMenuAction` 内部，天然保留。`open-settings` 在桥接处特判（它不在 `APP_MENU_ACTIONS` 里——刻意不加，避免触碰共享菜单定义与 `app-menu.service.test.ts` 的「每个 action 恰好对应一个菜单项」断言）。predefined 项（quit/about 等）若产生事件，因 `resolveMenuAction` 无法解析而被**静默忽略**（不走警告 toast）。

- [ ] **Step 1: 写失败测试**

创建 `src/__tests__/app-shell-native-menu.test.ts`。fixture 模式照搬 `src/__tests__/app-shell-app-menu.test.ts`（shell fixture 构造），Tauri 事件 mock 与触发模式照搬 `src/__tests__/app-shell-security-sync.test.ts`（它测试既有 Tauri 事件监听：mock 捕获 `transformCallback` 注册的回调，测试中手动调用以「触发」Rust 事件）。平台 stub 同任务 3。

用例：
1. `'hides the HTML menubar on macOS'`：stub `MacIntel` → 渲染 shell → `shell.shadowRoot.querySelector('ui-menubar')` 为 `null`。
2. `'keeps the HTML menubar on Windows'`：stub `Win32` → `<ui-menubar>` 存在（与既有断言一致，双分支都 pin 死）。
3. `'routes open-settings native actions to the settings dialog'`：stub `MacIntel` → 渲染 → 触发 `native-menu-action` `{ id: 'open-settings' }` → 设置对话框打开（断言方式照搬该测试家族里既有的 dialog 打开断言，如 spy `dialogs.open` 或断言对话框元素出现）。
4. `'routes regular native actions through handleAppMenuAction'`：触发 `{ id: 'open-repository' }` → 对应 shell 处理器被调用（断言方式照搬既有 app-menu 测试对 `open-repository` 的断言）。
5. `'silently ignores non-routable native menu ids'`：触发 `{ id: 'quit' }`（predefined id，不在路由表）→ 无异常、无错误 toast、无对话框打开。

- [ ] **Step 2: pin 既有 app-shell-app-menu.test.ts 到 Win32**

该测试断言 shell 渲染 menubar（写作时 L252-261），macOS 宿主上会因新门控翻红。在文件顶部（imports 之前或 `before` 钩子——以该文件既有结构为准）stub `navigator.platform = 'Win32'`，`after` 恢复。若 web-test-runner 的文件间隔离不足以防止 stub 泄漏（同页共享 navigator），改为在该文件所有渲染前 stub、渲染后恢复，并跑全量套件验证无泄漏。

- [ ] **Step 3: 运行验证失败**

Run: `npx web-test-runner --files "src/__tests__/app-shell-native-menu.test.ts"`
Expected: 用例 1/3/4/5 FAIL（门控与桥接未实现）；用例 2 PASS。

- [ ] **Step 4: 实现 ui-shell 改动**

1. imports：`installNativeMenuSync`（`../../services/native-menu-sync.service.ts`，路径按文件实际相对位置）、`isMacOS`（`../../utils/platform.ts`；若 `ui-shell.ts` 因任务 3 迁移已 import 则复用）、`listenToEvent`（若未 import；`tauri-api.ts`）。
2. `setupAppMenu()` 末尾（或 `connectedCallback` 中调用 setupAppMenu 的同一生命周期处）追加：

```ts
this.disposeNativeMenuSync = installNativeMenuSync();
this.disposeNativeMenuListener = listenToEvent<{ id: string }>('native-menu-action', (e) => {
  const id = e.detail.id;
  if (id === 'open-settings') {
    dialogs.open('settings');
    return;
  }
  // Predefined/section items either produce no event or are not routable;
  // ignore silently instead of warning about an "unavailable" action.
  if (!resolveMenuAction(id, this.getPaletteCommands(), this.appMenuShellHandlers())) return;
  this.handleAppMenuAction(id);
});
```

（类字段声明 `private disposeNativeMenuSync: (() => void) | null = null;` 等，照搬文件内既有 dispose 字段模式；`listenToEvent` 的 handler 参数形状以 `tauri-api.ts:153` 实际签名为准。）

3. `disconnectedCallback`（既有 teardown 处）追加两个 dispose 的调用与置空。
4. 渲染：`<ui-menubar></ui-menubar>`（约 L5962）替换为：

```ts
${isMacOS() ? nothing : html`<ui-menubar></ui-menubar>`}
```

（`nothing` 已在 L1 import。）

- [ ] **Step 5: 运行验证通过 + 全量**

Run: `npx web-test-runner --files "src/__tests__/app-shell-native-menu.test.ts" "src/__tests__/app-shell-app-menu.test.ts"` → PASS；`npm test` 全量 → 全绿；`npm run typecheck` → 通过。

- [ ] **Step 6: 手动走查（首次端到端看到原生菜单）**

Run: `npm run tauri:dev`（macOS）
Expected：
1. 原生菜单栏出现：GitCraft 应用菜单（关于/设置…/服务/隐藏…/退出）+ Edit + File/Repository/Branch/View/Help 五段；
2. HTML 菜单栏消失；
3. 点「打开仓库…」→ 对话框打开；点「设置…」→ 设置对话框打开；
4. 未开仓库时 Repository/Branch 段全部置灰；打开仓库后恢复；
5. 设置里切语言 → 菜单标签即时变化；改「设置」快捷键绑定 → 菜单加速键即时变化。

- [ ] **Step 7: Commit**

```bash
git add src/ui/chrome/ui-shell.ts src/__tests__/app-shell-native-menu.test.ts src/__tests__/app-shell-app-menu.test.ts
git commit -m "feat(macos): wire native menu into shell, hide HTML menubar on macOS

native-menu-action events route through the existing handleAppMenuAction
(dedup guard intact); open-settings is a native-only action routed to the
settings dialog; <ui-menubar> is conditionally rendered off on macOS."
```

---

### Task 7: e2e 平台 pin

**Files:**
- Modify: `e2e/fixtures/tauri-mock.ts`（`setupTauriMocks` 的 `page.addInitScript`）

**Interfaces:**
- Consumes: 无
- Produces: 全部 51 个 e2e spec 在任何宿主上都以 `navigator.platform === 'Win32'` 运行（HTML 菜单路径 + Ctrl 标签）。e2e 刻意保持 HTML 菜单路径——原生菜单由任务 5/6 单测 + 任务 10 手动走查覆盖（e2e 无真实原生菜单栏可驱动）。

- [ ] **Step 1: 在 addInitScript 最前面 pin 平台**

`setupTauriMocks` 已有的 `page.addInitScript` 回调体最前面加：

```ts
Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
```

（放在既有 init 逻辑之前；`configurable: true` 以便个别 spec 需要时再覆盖。若 `setupTauriMocks` 有多个 addInitScript 块，放在最先执行的那个。）

- [ ] **Step 2: 验证**

Run: `npx playwright test --config=e2e/playwright.config.ts e2e/ 2>&1 | head -5` 先确认 webServer 启动正常，然后跑代表性 spec：`npx playwright test --config=e2e/playwright.config.ts app-menu`（文件名以 `ls e2e/` 为准）
Expected: app-menu spec 全绿（它经 DOM 事件驱动菜单，pin 后行为与 Windows CI 一致）。全量 e2e 留到任务 10。

- [ ] **Step 3: Commit**

```bash
git add e2e/fixtures/tauri-mock.ts
git commit -m "test(e2e): pin navigator.platform to Win32 in Tauri mocks

Keeps the HTML-menu code path under test on macOS hosts; the native menu
is covered by unit tests and the manual walkthrough instead."
```

---

### Task 8: HIG 视觉层（macos.css）

**Files:**
- Create: `src/styles/macos.css`
- Modify: `src/index.ts`（入口；`tokens.css` 经 `index.html` `<link>` 加载，本文件不动）

**Interfaces:**
- Consumes: 任务 3 的 `isMacOS()`；`tokens.css` 的既有变量（`--font-family-base` L136、`--font-family-mono` L137、滚动条规则 L440-458、accent/背景等 token）
- Produces: macOS 上加载的 CSS 覆盖层。Windows/Linux 不加载（动态 import 门控），零影响。

**范围（设计 §4.4/§4.5；像素级细节按 §7 留给实施者，以下为必须覆盖的目标清单）：**

1. **字体（§4.4 精确栈）**：`:root { --font-family-base: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif; }`。等宽栈不动（JetBrains Mono 保留）。
2. **滚动条**：覆盖 `tokens.css` L440-458 的自定义 `::-webkit-scrollbar*` 规则，恢复 WebKit 原生覆盖式滚动条。先试 `::-webkit-scrollbar, ::-webkit-scrollbar-track, ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-corner { all: revert; }`；若 WKWebView 上不恢复覆盖式行为，允许退而求其次（细宽度半透明 thumb），并在 commit message 记录偏差。
3. **焦点环与选区**：`:focus-visible` 环用 macOS 蓝（约 `#0063e1`/accent 色，与既有 `--accent` token 协调）；`::selection` 用系统选区色。
4. **控件**：按钮圆角/内边距/悬停-按下态、输入框、复选框/开关按 HIG 微调（目标选择器以实际组件为准：实施时 grep `ui-button`、dialog、form 控件的样式落点——可能在 `shared-styles.ts` 或组件内 `static styles`；macos.css 只能覆盖已渲染 DOM 的 class/属性选择器，组件内 shadow DOM 样式若无法从外部覆盖，则在组件的 css 块里用 `:host-context` 不可行时，改为在组件样式内引入平台类——**实施时先确认 ui-shell 是否给 root 挂了平台 class**；若没有，在 index.ts 的 `isMacOS()` 分支给 `document.documentElement` 加 `class="macos"`，macos.css 全部规则以 `.macos` 前缀或 `:root` 书写，避免污染其他平台）。
5. **右键菜单**：`ui-context-menu` 与内联菜单（`.menu-item`）——系统字体（继承 base 变量即得）、圆角 8px 保持、悬停色与阴影按 macOS 观感微调。
6. **对话框**：按钮右对齐（HIG 布局）、标题样式。确认类弹窗是否改用 Tauri 原生 dialog 插件**本次不做**（设计 §4.5 说「按观感决定」，走查后如需再立后续任务——在交付说明记录）。

- [ ] **Step 1: 实现 macos.css + 条件加载**

创建 `src/styles/macos.css`（按上述 6 组写规则；文件头注释说明「仅 macOS 加载，经 src/index.ts 的 isMacOS() 门控；像素值参照 HIG，改动需走查截图」）。`src/index.ts` 追加：

```ts
import { isMacOS } from './utils/platform.ts';
if (isMacOS()) {
  document.documentElement.classList.add('macos');
  void import('./styles/macos.css');
}
```

（import 路径以 index.ts 实际位置为准；`void import()` 让 Vite 把 CSS 拆成运行时注入的 chunk——dev 与 build 均支持。）

- [ ] **Step 2: 无回归验证**

Run: `npm run typecheck && npm test`
Expected: 全绿（CSS 与新 import 不影响既有断言；Windows 路径下 `isMacOS()` false，无行为变化）。

- [ ] **Step 3: macOS 视觉走查**

Run: `npm run tauri:dev`
走查并截图留档（交付说明用）：主界面字体（SF）、侧栏/提交列表/ diff 区滚动条（覆盖式）、按钮悬停/按下、焦点环、右键菜单、设置对话框、快捷键对话框、命令面板。明暗主题各一轮。
Expected: 观感原生、无布局破损、无文字溢出。Windows 观感不变（本机无法验证 Windows——由零加载门控 + 全量测试保证，交付说明注明）。

- [ ] **Step 4: Commit**

```bash
git add src/styles/macos.css src/index.ts
git commit -m "feat(macos): HIG visual layer (macos.css overlay)

System font stack, overlay scrollbars, focus ring, selection color,
control/dialog/context-menu polish. Loaded only when isMacOS()."
```

---

### Task 9: 侧边栏 Vibrancy（可选，带回退规则）

**设计 §4.6。** 本任务风险最高、收益是视觉增强；**若走查发现渲染/性能问题，执行回退并在交付说明记录偏差**（回退 = 删除 `tauri.macos.conf.json` 与 window-vibrancy 依赖，侧边栏退化为纯 CSS rgba 半透明，无模糊）。

**Files:**
- Modify: `src-tauri/Cargo.toml`（`window-vibrancy = "0.9"`——实施时核对 docs.rs 最新版与 tauri 2.12 兼容性；objc2/objc2-app-kit 已在 lockfile）
- Create: `src-tauri/tauri.macos.conf.json`
- Modify: `src-tauri/src/lib.rs`（setup 内 apply vibrancy；`update-vibrancy-theme` 监听）
- Modify: `src/ui/chrome/ui-shell.ts`（主题变化 emit）
- Modify: `src/styles/macos.css`（侧栏半透明、中央/右侧不透明）

**Interfaces:**
- Consumes: 既有 JS→Rust 事件监听模式（`app.listen("update-tray-settings", …)`，lib.rs 约 L306）与其前端 emit 方（grep `update-tray-settings` 的 TS 发送处照搬）；任务 8 的 macos.css。
- Produces: 事件 `update-vibrancy-theme`（payload `{ theme: 'dark' | 'light' }`）；窗口 vibrancy 材质随主题切换。

- [ ] **Step 1: 依赖与平台配置**

1. `Cargo.toml` 加 `window-vibrancy`。Run: `cargo check` 确认解析与编译（macOS-only crate；确认其 Windows 编译不受影响——本任务只在 macOS 验证，Windows 侧由 CI/用户自测兜底，交付说明注明）。
2. 创建 `src-tauri/tauri.macos.conf.json`。**注意 RFC 7396 JSON Merge Patch 对数组是整体替换**（`tauri-utils/src/config/parse.rs` 用 `json_patch::merge`）：必须把 `tauri.conf.json` 的完整 `app.windows` 数组复制过来，仅把主窗口的 `"transparent": false` 改为 `true`（其余字段原样）。文件头加注释说明「数组整体替换语义，改 base windows 须同步此文件」。

- [ ] **Step 2: Rust 挂载与主题通道**

1. lib.rs setup 内（窗口创建后，`#[cfg(target_os = "macos")]`）：

```rust
// material 选型实施时定（候选：Sidebar / HudWindow / FullWindowUI），
// 初值按暗色主题；tint/fallback 色取 --bg 对应 RGBA。
let _ = window_vibrancy::apply_vibrancy(
    &window, window_vibrancy::NSVisualEffectMaterial::Sidebar, None,
    Some(window_vibrancy::NSVisualEffectColor::new(0.1, 0.1, 0.11, 1.0)),
);
```

（API 形状以 window-vibrancy 0.9 docs.rs 为准；`window` 为 `get_webview_window("main")`。）

2. 仿照 `update-tray-settings` 加监听：

```rust
#[cfg(target_os = "macos")]
app.listen("update-vibrancy-theme", move |event| {
    // 解析 payload theme → Dark/Light material → remove + re-apply vibrancy
    //（或经 objc2-app-kit 切换窗口 appearance——实施时定，原则：材质与
    //  NSApp appearance 跟随应用主题而非系统外观）
});
```

- [ ] **Step 3: 前端 emit + CSS**

1. `ui-shell.ts`：既有 settingsStore 订阅处（或新增）监听 `theme` 变化，`isMacOS()` 时 emit `update-vibrancy-theme`（emit 方式照搬 `update-tray-settings` 的 TS 发送处）。初始挂载时也 emit 一次（首材质与主题一致）。
2. `macos.css`：侧边栏面板背景改 rgba 半透明（让 vibrancy 透出），中央/右侧面板保持不透明（可读性优先——设计 §4.6 原文）。

- [ ] **Step 4: 走查与回退判定**

Run: `cargo check && npm run tauri:dev`
走查：
1. 明暗主题各一轮：侧栏 vibrancy 透出、文字可读；
2. 运行中切主题 → 材质/appearance 即时跟随；
3. **xterm 终端**：文字渲染正常、无残影、背景符合主题；
4. **diff 视图**：长 diff 滚动流畅（预审计无性能基线，主观走查：明显掉帧即触发回退）；
5. 透明 webview 无白边/闪烁。
Expected（不回退）：以上全部正常。
**回退触发**（任一）：xterm/diff 渲染异常或明显掉帧、透明导致闪烁无法用 CSS 修复。回退动作：删 `tauri.macos.conf.json`、删 window-vibrancy 依赖与 lib.rs 相关代码、macos.css 侧栏改纯 rgba、`update-vibrancy-theme` 通道删除；commit message 以 `revert` 开头并记录偏差原因（交付说明同步）。

- [ ] **Step 5: 验证 + Commit**

Run: `cargo test --lib && npm test`
Expected: 全绿。

```bash
git add src-tauri/Cargo.toml src-tauri/Cargo.lock src-tauri/tauri.macos.conf.json src-tauri/src/lib.rs src/ui/chrome/ui-shell.ts src/styles/macos.css
git commit -m "feat(macos): sidebar vibrancy with theme-following material

Whole-window NSVisualEffectView + transparent webview (macOS-only config);
center/right panels stay opaque for readability. Fallback rule per design
4.6 applies if terminal/diff rendering regresses."
```

---

### Task 10: 全量验证与手动走查

**Files:**
- 无新文件（走查发现缺陷 → 回到 owning task 修复并单独 commit）

**Interfaces:**
- Consumes: 任务 1-9 全部产出
- Produces: 交付确认（测试全绿 + 走查清单通过 + Windows 回归代理证据）

- [ ] **Step 1: 自动化全量**

按序执行，全部必须绿：
1. `cargo test --lib` —— 0 failed（任务 1 的 2 个 ignored 除外）
2. `npm run test:contract` —— 9 个契约套件全绿（含 i18n 覆盖）。注：预审计已确认契约测试在 macOS 90/90 绿（Windows 假设未造成破损）；若此处出现新失败，按设计 §5 原则处置——平台中立即改，平台专属即加门控，不得放宽断言。
3. `npm test` —— web-test-runner 单测全绿
4. `npm run typecheck && npm run lint`
5. `npm run build` —— 前端构建成功
6. `npx playwright test --config=e2e/playwright.config.ts` —— 51 个 spec 全绿（Win32 pin 后）

- [ ] **Step 2: Windows 回归代理审查**

`git diff main...feat/macos-support -- src-tauri/` 审查：所有 Rust 生产代码改动必须位于 `#[cfg(target_os = "macos")]` 内，或为恒编译但非 macOS 分支返回 Err 的包装（任务 4 的 `sync_native_menu`），或测试门控（任务 1 的 `#[cfg(windows)]`）。任何无门控的生产代码改动 = 回归风险，回查。
前端：`grep -rn "isMacOS()" src --include="*.ts" | grep -v __tests__` 列出全部门控点，逐处确认 Windows 分支行为与 main 一致（`nothing` 渲染、no-op install、不加载 css、不 emit）。

- [ ] **Step 3: 手动走查清单（macOS `npm run tauri:dev`）**

**菜单与同步：**
- [ ] 原生菜单五段 + 应用菜单 + Edit 菜单全部渲染，标签为当前语言
- [ ] 设置切到 zh/fr/es → 菜单标签即时切换（四语言各验一轮）
- [ ] 无仓库时 Repository/Branch 段置灰；打开仓库后恢复；关闭标签后置灰
- [ ] 点各段若干菜单项 → 动作触发且**恰好一次**
- [ ] 按菜单加速键（如 ⌘F 类）→ 动作恰好一次（双触发审计：既有守卫未被绕过）
- [ ] 「设置…」⌘, 打开设置对话框；在设置里重绑定该快捷键 → 菜单加速键即时更新
- [ ] Edit 菜单：在提交信息输入框 ⌘C/⌘V/⌘A/⌘Z 正常（文本编辑反射）
- [ ] ⌘Q 退出；Dock 重开恢复窗口（任务 2 行为复验）

**快捷键与键盘：**
- [ ] 快捷键对话框、工具栏 tooltip、命令面板三处显示 ⌘ 记法
- [ ] vim 模式 Ctrl+D/U 半页滚动正常（刻意 Ctrl 语义）
- [ ] 终端：⌘C 复制、Ctrl+C 发 SIGINT 边界正确（xterm 审计，设计 §4.8）

**AI 与平台（设计 §4.8）：**
- [ ] 设置 → AI provider：claude/codex/gemini/pi/opencode 的 unix 路径探测正常（有 CLI 的验证其可用）
- [ ] 托盘菜单行为不变（既有功能抽查）

**视觉（任务 8/9）：**
- [ ] SF 字体、覆盖式滚动条、焦点环、选区色
- [ ] 右键菜单、对话框观感原生
- [ ] vibrancy（若未回退）：明暗主题、运行中切换、xterm/diff 正常

- [ ] **Step 4: 收尾**

走查发现的每个缺陷：修复 → 测试 → 单独 commit（message 注明走查项）。全部通过后，向用户汇报：测试结果汇总、走查结果、vibrancy 是否回退及偏差记录、遗留建议（签名/公证/CI 属范围外；确认类弹窗原生化、e2e 原生菜单覆盖为可选后续）。

---

## 执行说明

- 任务按编号顺序执行（依赖链：3→5/6/8，4→5→6，其余独立）。任务 1/2/7 可任意提前。
- 每任务的「运行验证」命令失败时：先修到绿再 commit；不得跳过验证步骤。
- 行号锚点是写作时（2026-12-27）的快照，以 grep 函数名/标记注释定位为准。