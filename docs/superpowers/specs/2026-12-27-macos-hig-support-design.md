# GitCraft macOS 支持与 HIG UI 适配设计

> 日期：2026-12-27
> 分支：feat/macos-support
> 状态：待评审
> 本设计推翻 `docs/DESIGN.md` §1 的非目标「不追求 macOS/Linux 首发可用」中关于 macOS 的部分（范围仅限 macOS 本机运行，Linux 仍不做）。

## 1. 意图与背景

GitCraft 是 Windows-first 的 Tauri 2 + Rust + Lit Git GUI 客户端。用户要求：

1. **在 Mac 上能使用**——本机 `npm run tauri:dev` 能跑、`npm run tauri:build` 能产出 .app。
2. **UI 符合 macOS 标准**——深度 HIG 适配（用户已确认深度级别，非仅基础快捷键适配）。

范围由用户明确锁定为「本机跑起来就行」：不做代码签名、不做公证、不加 macOS CI、不做可分发 .dmg 的发布工程。

### 现状盘点（调研结论）

**已经具备的 macOS 基础**（无需重做）：

- Rust 端已有平台抽象：macOS 钥匙串走 `security` CLI（`credentials_service.rs` 三处 `cfg(target_os = "macos")`）、`build.rs` 的 Windows 专属分支、`cli.rs`/`worktree.rs`/`mcp_client.rs` 的 unix cfg 门。
- 打包配置齐全：`Entitlements.plist`、`icon.icns`、`minimumSystemVersion 11.0` 均已在 `tauri.conf.json` 配置。
- 快捷键服务已平台友好：`keyboard.service.ts` 的 `getShortcutKey` 把 ctrl/meta 归一为 `mod` token——`ctrl: true` 的绑定在 macOS 按 Cmd 同样触发；`app-menu.service.ts` 的 `formatAcceleratorForDisplay` 已按 `navigator.platform` 渲染 ⌘/⇧/⌥。
- 字体栈已含 `-apple-system` 回退（`tokens.css`）。

**缺失/风险**：

- CI 的 Rust 任务只在 `windows-latest` 跑，**macOS 上从未编译验证过**，实际破损面未知（这是审计驱动的原因）。
- 应用内 HTML 菜单栏（`ui-menubar.ts`，Tower 重写时替代了原生 `menu.rs`）在 macOS 上不符合 HIG——macOS 用户 expects 屏幕顶部原生菜单栏。
- 无原生菜单、无 vibrancy、控件/滚动条/对话框均为 Windows 观感。
- 本机 Rust 1.94.1 < 项目要求 1.95（sysinfo 0.39 上限），需先 `rustup update stable`。

## 2. 目标与非目标

**目标**

1. macOS（Apple Silicon，macOS 15）上 `tauri:dev` 与 `tauri:build` 全流程可用，核心 Git 功能（提交图、暂存、diff、分支、stash、worktree、凭据、终端、AI provider）行为与 Windows 一致。
2. macOS UI 达到 HIG 水准：原生菜单栏（**全量同步**：仓库状态置灰、四语言标签、自定义加速键实时同步）、Cmd 快捷键体系、系统字体、HIG 控件样式/间距/圆角、原生化观感的右键菜单、覆盖式滚动条、侧边栏 vibrancy、Dock 点击恢复窗口。
3. **Windows/Linux 零回归**：现有 6,883 单测 + 1,534 e2e 全绿，Windows 行为逐像素不变。

**非目标**

- 代码签名、公证、macOS CI、自动更新产物、.dmg 分发工程。
- Linux 适配（watcher_service 等有 Linux 分支的代码不主动打磨）。
- 平台中立 UI shell 重构（见 §3 方案 B）。
- Overlay 标题栏 / 统一工具栏（用户已选标准标题栏）。

**反目标**（做到即失败）

- 在共享代码路径引入会让 Windows 行为漂移的平台分支。
- 为了 macOS 观感重写组件结构（只允许样式层与行为门控）。
- 破坏现有快捷键自定义（`gitcraft-keyboard-settings`）的兼容性。

## 3. 方案（Approaches）

### 方案 A：平台条件适配层（✅ 用户选定）

运行时检测平台（前端 `navigator.platform`——代码库既有模式；Rust 端 `cfg`），macOS 专属行为以「替换/覆盖」方式注入：原生菜单替换 HTML 菜单栏、平台 CSS 层覆盖控件样式、键盘服务复用既有 mod 归一。Windows 路径一行不改。

- 优点：回归风险最低；复用既有平台基础设施（mod 归一、⌘ 显示、security CLI 钥匙串）；与「本机跑起来」的范围匹配。
- 缺点：部分组件出现双路径（菜单、样式），macOS 侧需要独立验证。

### 方案 B：平台中立 UI shell 重构（❌ 放弃）

把平台差异抽象成主题层，所有平台共用一套 shell。更干净，但要动 6,000 行的 `ui-shell.ts` 与全部相关单测，工作量数倍于方案 A，且超出用户范围。

### 方案 C：原生外壳重托管（❌ 放弃）

SwiftUI/AppKit 外壳包裹 webview。对 Tauri 应用是荒谬选项，仅列出以完备。

## 4. 设计决定（已定）

### 4.1 平台检测

- 前端：`src/utils/platform.ts` **已存在**（`getPlatform`/`isMacOS`/`formatShortcut` 等，现有消费者 `ui-gpg-dialog.ts`），但基于 `navigator.userAgent`。决定：**改写 `getPlatform()` 读 `navigator.platform`**（API 表面不变，消费者无感；与 `app-menu.service.ts`、`keyboard.service.ts` 等既有 `navigator.platform` 信号一致，且测试对 `navigator.platform` 的直接 stub 依然有效）。新 macOS 代码只经此模块；现存约 8 处散落的 `navigator.platform` 内联检查在流 3/4 中顺手迁移，消灭双判定源。
- Rust：编译期 `cfg(target_os = "macos")`。

### 4.2 原生菜单栏（仅 macOS）——全量同步架构（用户选定）

- Rust 端在 macOS 上构建原生菜单（`tauri::menu`），菜单树镜像 `ui-menubar.ts` 的动作集（该文件注释明确：结构移植自被删的 `menu.rs`，id 即动作 id）。
- 必备菜单：App（关于/**设置…**/隐藏/退出）、Edit（撤销/redo/剪切/复制/粘贴/全选——macOS 文本编辑反射）、View、Repository/分支等应用菜单（镜像 HTML 菜单的分组）。
- **「设置…」为 macOS 原生专属**：HTML 菜单栏本无设置项（仅命令面板可达）。桥接新增仅原生侧触发的 `open-settings` 动作 id，`ui-shell` 直接路由到既有设置对话框。**不触碰共享菜单定义，Windows HTML 菜单栏零改动**。
- **桥接（点击）**：原生菜单点击 → Rust emit `native-menu-action`（携带菜单 id）→ `ui-shell` 监听后在自身派发既有 `app-menu-action` CustomEvent → 复用 `resolveMenuAction` 路由。**前端功能代码零改动**。
- **同步协议（用户选定全量同步 C）**：菜单不是静态的，以下三类状态由前端推送到 Rust（沿用 `lib.rs` 既有 `update-tray-settings`/`update-security-settings` 监听器模式）：
  1. `update-menu-state`——仓库打开/关闭：~20 个仓库相关菜单项（`ui-menubar.ts` 的 `repositoryScoped` 集）随之置灰/恢复；
  2. `update-menu-labels`——语言切换（中/英/法/西）：前端经 `msg()` 推送 id→译文映射，Rust 更新菜单项标题；
  3. `update-menu-bindings`——自定义快捷键变更：`keyboard.service` 在绑定写入持久化的同一路径上 emit id→加速键映射（`toAccelerator` 的可移植 CmdOrCtrl 记法），Rust 同步菜单显示的加速键，消除"菜单消费旧加速键"的幻影问题。
  - 实现优先**就地更新**（`MenuItem::set_text`/`set_enabled`/加速键更新），仅结构变化才整体重建。
- macOS 上隐藏 `<ui-menubar>`（条件渲染或 CSS，实施时取渲染层隐藏以保留 Windows 测试路径）。
- 加速键去重：macOS 原生菜单在 webview 看到按键前消费加速键；既有 `startAcceleratorWatch` 守卫保留，审计时验证无双触发。
- 托盘菜单（既有 `TrayIconBuilder`）保持不变。

### 4.2a Dock 重开行为（用户选定：做受限原生修复）

- 现状：minimize-to-tray 默认关闭，关窗即销毁窗口；macOS 上 Tauri 无 app-reopen 事件，点 Dock 图标无法恢复窗口——macOS 用户首次关窗即会碰到"应用在跑却没窗口"。
- 决定：macOS 专属（`cfg` + 少量 Obj-C）挂 `NSApplicationDelegate` 的 `applicationShouldHandleReopen`，重新显示并聚焦主窗口。置于流 1（可移植性）——这是"跑起来"体验的一部分，不是美化。

### 4.3 快捷键

- 默认绑定不改注册方式（`ctrl: true` 经 mod 归一已在 macOS 以 Cmd 触发）；审计找出 Ctrl-only 特例（如 `keyboard.service.ts` 中 `e.ctrlKey && !e.metaKey` 类判断）逐个修正为 mod 语义或平台分支。
- 组件局部键处理（commit list、working copy、merge editor 等）多数已是 `ctrlKey || metaKey`，审计补漏。
- 显示层（⌘）已就绪，验证快捷键对话框、工具栏 tooltip、命令面板三处渲染。
- 自定义绑定存储格式不变（兼容性反目标）；但绑定**变更**时需向 Rust 菜单同步加速键（见 §4.2 同步协议第 3 条）——emit 挂在 `keyboard.service` 写持久化的同一路径上，存储本身不动。

### 4.4 字体

- macOS 上 UI 基础字体切换为系统字体栈：`-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif`（HIG 要求系统字体）。Geist 仅保留在 Windows/Linux。
- 代码/等宽保持 JetBrains Mono 不变。
- 实现：平台 CSS 层覆盖 `--font-family-base` 变量（tokens.css 已是变量化设计）。

### 4.5 HIG 视觉层（仅 macOS 生效的 CSS 覆盖层）

新增 macOS 专属样式层（如 `src/styles/macos.css`，仅在 `isMacOS()` 时加载），覆盖：

- 控件：按钮圆角/内边距/悬停-按下态、输入框、复选框/开关按 macOS 样式。
- 间距/圆角按 HIG 调整（13px 基准已接近，微调）。
- 滚动条：macOS 覆盖式滚动条（移除自定义滚动条样式的平台覆盖，WebKit 原生即覆盖式）。
- 焦点环、选区色按 macOS 规范。
- 右键菜单：保留应用内实现（HIG 允许，前提是观感原生），样式原生化（圆角、系统字体、正确阴影、菜单项悬停色）。
- 对话框：macOS 观感（按钮右对齐或按 HIG 布局、标题样式）。确认类弹窗可评估改用 Tauri dialog 插件原生弹窗，实施时按观感决定。

### 4.6 侧边栏 Vibrancy

- 方案：`window-vibrancy` crate（Rust，macOS-only 依赖）给整个窗口挂 NSVisualEffectView，webview 设 `transparent: true`（仅 macOS）；前端在中央/右侧面板绘制不透明背景，仅侧边栏保持半透明让 vibrancy 透出。**整窗 vibrancy + 局部不透明绘制**避免按区域同步原生视图帧的复杂度。
- 回退规则（实施决定，记录于此）：若透明 webview 导致终端（xterm）/diff 视图渲染异常或性能问题，关闭 webview 透明，侧边栏退化为 CSS rgba 半透明（无模糊），并在交付说明中记录偏差。
- 材质与色调跟随明暗主题（NSVisualEffectView material 按主题切换，实施时定 material 类型）。

### 4.7 标题栏

标准装饰（`decorations: true` 不变），红绿灯原生。工具栏保持标题栏下方。

### 4.8 终端与 AI

- `portable-pty` 在 macOS 开箱可用；审计 xterm 的 Cmd 键行为（Cmd+C 复制 vs 终端 SIGINT 的边界）。
- AI CLI provider（claude/codex/gemini/pi/opencode）的 unix 路径已有 cfg 分支，审计可执行文件探测逻辑。

## 5. 约束

- 本机环境：Apple Silicon、macOS 15.8.3、Node 24、Xcode 已装。**Rust 需 `rustup update stable` 至 ≥ 1.95**（当前 1.94.1）。
- Windows 工具链不在本次范围：Windows 侧验证依赖 CI 与用户自测。
- 测试套件（web-test-runner + Playwright chromium + node --test 契约测试）应在 macOS 本地全绿。
- **测试平台策略**（评审拍板项）：现有单测/e2e 统一 pin 到非 macOS 平台 stub（`navigator.platform`），保持原断言有效；macOS 门控行为（菜单栏隐藏、`macos.css` 加载、同步协议）另加 macOS-gated 测试。不搞双平台期望。契约测试中的 Windows 假设（盘符路径等，近期已有 drive-colon 修复先例）需审计修正为平台中立或加门控。

## 6. 工作分解（给计划阶段的输入）

1. **流 0 — 可移植性审计**：`rustup update` 后 `cargo check` / `cargo test` / `tauri:dev`，枚举全部破损点与 Windows 专有行为，产出清单。**审计结果可能显著改变后续工作量估计**，故置于最前。
2. **流 1 — 移植修复**：按清单逐个 cfg/运行时修复，至核心功能可用；含 **Dock 重开原生钩子**（§4.2a）。
3. **流 2 — 原生菜单全量同步**：Rust 菜单构建、点击桥接、三条同步通道（仓库状态/语言/绑定）、HTML 菜单隐藏、Ctrl-only 特例修正。用户已确认全量同步（较静态方案约翻倍）。
4. **流 3 — HIG 视觉层**：macOS CSS 覆盖层、字体切换、控件/滚动条/右键菜单/对话框样式、`platform.ts` 改写与散落检查迁移。
5. **流 4 — Vibrancy**：window-vibrancy 接入与回退规则执行。
6. **流 5 — 验证**：全测试套件 macOS 本地全绿（含 pin 策略与 macOS-gated 新测试）+ 核心功能手动走查清单。

## 7. 留给实施者的

- 流 0 审计产出的具体破损清单（本设计无法预知，CI 从未在 macOS 验证）。
- 原生菜单树的精确条目（镜像 `ui-menubar.ts` 与 `app-menu.service` 的动作集，实施时对照）。
- HIG 样式的像素级细节与 vibrancy material 选型。
- 契约测试中 Windows 假设的逐个处置方式。