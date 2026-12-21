# GitCraft 设计文档

> 版本：v1.1（UI 选型已定，待执行）
> 日期：2026-12-07
> 上游基础：gitnado v1.1.5（MIT，Copyright (c) 2025 Ben Hegarty）
> 对标产品：Tower 16.0.593（交互体验目标）

---

## 1. 目标与非目标

**目标**
- 构建一个 Windows 优先的 Git 图形客户端 **GitCraft**，交互体验尽可能还原甚至超越 Tower。
- 以 gitnado（Tauri 2 + Rust + Lit）为底座，继承其全部 Git 能力（git2 引擎、9 类托管服务 PR 集成、交互式 rebase、blame、凭据管理、自动更新）。
- 把开发投入集中在**交互层 Tower 化**：布局、拖拽、暂存手感、键盘流、AI 提交信息。

**非目标**
- 不还原 Tower 的视觉美术（图标、配色、界面 artwork 受版权保护，只借鉴交互模式与功能思路）。
- 不实现 Tower 的许可/收费体系（gitcraft 定位为免费开源产品）。
- 不追求 macOS/Linux 首发可用（Tauri 天然跨平台，但不做平台特定打磨）。

## 2. 法律与品牌（红线）

| 项 | 规则 |
|---|---|
| gitnado 代码 | MIT 许可，**必须保留** LICENSE 原文 + 版权声明（`NOTICE` 或 README 致谢段）。可改名、可修改、可闭源分发 |
| Tower 代码/资源 | **禁止复制**任何 Tower.dll 代码、图标、图片、字体、文案原文。只允许借鉴：功能清单、交互模式（不受版权保护）、架构思路 |
| gitnado 品牌 | 改名后不得继续使用 "Gitnado" 名称/域名 gitnado.dev 做宣传；代码内残留引用统一清理 |
| 上游同步 | fork 后不自动 merge 上游；如需吸收 gitnado 后续更新，手动 cherry-pick 并保持 MIT 声明 |

## 3. 底座快照

- 来源：`C:\Users\Edmond\Documents\默认项目\gitnado`（v1.1.5）
- 方式：**复制文件、不带 git 历史**，在 gitcraft 内 `git init` 做首个提交（commit message 注明 derived from gitnado v1.1.5, MIT）。
- 规模：前端 554 TS / 25 万行；后端 170 RS / 13.3 万行。
- 技术栈保留：Tauri 2、Lit、git2（libgit2）、rusqlite、notify、reqwest、keyring、tauri-plugin-updater。

## 4. UI 技术选型（已定）

**结论：沿用 Tauri 2 + Lit + WebView2，不换 WinUI/WPF，不做原生重写。**

**为什么不选 WinUI：**
1. 救不了核心诉求——Tower 本身是 WPF，"顺滑"来自工程细节而非框架标签；换 WinUI 不会自动获得。
2. 等于扔掉 gitnado 全部前端资产（25 万行 Lit 组件、store、canvas 图谱渲染器），回到从头构建，违背方案 A 的初衷。
3. WinUI 3 生态薄：无成熟 diff 视图/提交图谱/数据表格控件，全得自己造；还要捆绑 Windows App SDK 运行时，且 Windows-only。
4. WinUI 3 自身仍有已知坑（XAML 岛、控件成熟度、文本渲染），"原生=顺滑"在其上并不成立。

**顺滑由什么决定（工程清单，P1/P2 逐项落实）：**

| 决定因素 | 现状 / 行动 |
|---|---|
| 提交图谱用 canvas 渲染（非 DOM 堆节点） | ✅ 已有 `graph/canvas-renderer.ts` + 空间索引 + 虚拟滚动 |
| 大列表虚拟化（数千提交不卡） | ✅ 已有 `virtual-scroll.ts`、`diff-virtual-scroll.ts` |
| 重活（git 解析/diff 计算）放 Rust 后端异步 | ✅ git2 + tokio |
| WebView2 = GPU 加速 Chromium | ✅ Tauri 2 Windows 默认 |
| **IPC 批处理**（Tauri 真正弱点：每命令一次往返） | ⚠️ P1 审计 IPC 调用，高频操作合并/改事件流 |
| **乐观 UI**（操作立即反馈，后台同步） | ⚠️ P1/P2 系统落实 |
| **拖拽**（webview 内成熟；跨窗口/原生文件拖入需验证） | ⚠️ P2 第一周做 spike |

Lit 本身近零开销；交互顺滑度取决于上表工程手段。若将来真要原生感，那是 WPF/WinUI 全量重写（方案 B），已被工期否决。

## 5. AI 路线决策（已定）

**砍掉：打包内置本地模型（local_inference）**
- 理由：llama-cpp-2 + candle + tokenizers + hf-hub + sqlite-vec 使编译时间和安装包体积大增（估计 +100MB 级、编译 +10 分钟级），且本地小模型生成提交信息的质量明显低于云端 API 与 CLI 代理。用户已授权：开销大就走远程 API。
- 涉及移除/停用：`services/ai/gguf_engine.rs`、`model_manager.rs`、`model_registry.rs`、`system_detect.rs`、`local_inference.rs`、embedding 语义搜索链路（`embedding/`、前端 `embedding-index.service.ts`）。语义搜索一并砍（依赖 candle embedding）。

**保留：远程/自有 API provider**
- `open_ai`、`anthropic`、`google_gemini`、`github_copilot`（用户自填 key）。
- `ollama`、`lm_studio`（用户自托管本地服务，零打包开销，保留）。

**新增：Tower 式 CLI 代理 provider（gitcraft 特色）**
- 调用用户本机已安装的 `claude -p` / `codex exec` / `gemini -p`，复用其登录态，**零 API key、零额外成本**——这正是 Tower 16 的招牌做法。
- 安全姿态比 Tower 更严：只读白名单 + 禁 MCP + 非提权；Gemini 不用 `--yolo`（Tower 用了，这是"超越"点之一）。
- 可复用 gitnado 现有 CLI 代理检测代码（`agent_sessions.rs` 已能识别 Claude Code/Codex CLI/Gemini CLI/Aider 的安装与运行）。

## 6. 改名清单（P0 执行）

| 位置 | 改动 |
|---|---|
| `package.json` | name → `gitcraft`；description/homepage/repository 清理 |
| `src-tauri/Cargo.toml` | package name → `gitcraft`；lib name → `gitcraft_lib` |
| `src-tauri/tauri.conf.json` | productName、identifier（`dev.gitcraft.app` 之类）、窗口标题、updater 端点（先禁用或指向自建） |
| `index.html` / 标题栏 | 文案 |
| `src/i18n/` | 所有语言文件中 "Gitnado" → "GitCraft" |
| 图标 | `src-tauri/icons/` 全套重做（先占位，后期正式设计）；不得复用 gitnado 图标做最终品牌 |
| 字符串扫描 | 全库 grep `gitnado|Gitnado|GITNADO` 逐个处理（含测试、脚本、文档） |
| LICENSE | 保留原文 + 追加 gitcraft 衍生声明 |

## 7. Tower 交互还原规格（核心章节）

按 Tower 分析 + 使用经验提炼的交互模式清单，作为验收基准：

### 7.1 主布局（三栏 + 可调节）
- 左：**侧栏树**——工作副本、分支（本地/远程）、标签、Stash、远程、子模块，可折叠分组，树内直接右键操作。
- 中：**提交列表 + 提交图谱**（左侧泳道图谱，与列表行对齐）。
- 右/下：**选中提交详情**——文件变更列表（分组：暂存/未暂存/未跟踪）+ diff 查看器。
- 所有栏宽可拖拽调节并记忆；支持单栏模式切换。
- 底部：输出面板（git 命令日志，Tower 式"发生了什么"透明感）。

### 7.2 拖拽系统（Tower 的灵魂，优先级最高）
- 拖提交 A 到提交 B 上 → 排序/reorder（配合交互式 rebase）。
- 拖提交到分支 → cherry-pick。
- 拖文件/文件夹 → 加入暂存区（从工作副本树拖到"已暂存"组）。
- 拖 stash 到分支 → 应用 stash。
- 拖拽必须有清晰的落点高亮、禁止态光标、拖拽预览。

### 7.3 暂存手感
- 文件级 checkbox + **逐块（hunk）checkbox** + 行级拆分（add selected lines）。
- 暂存/取消暂存一键往返，选中状态跨视图保持。
- diff 查看器内直接点行暂存（Tower 式 in-diff staging）。

### 7.4 键盘优先
- 完整快捷键体系（对照 Tower：跳转面板、暂存/取消暂存、提交、推送、拉取、查找）。
- 命令面板（Ctrl+K 类），模糊搜索所有命令/文件/分支/提交。
- 列表内键盘导航（上下选择、空格勾选、回车打开）。

### 7.5 提交框 AI
- 提交信息输入框旁 AI 按钮 → 从暂存变更生成信息（Tower 16 同款位置）。
- 支持多 provider 切换（API / CLI 代理），生成结果可编辑、可重新生成。
- 流式输出显示。

### 7.6 专项 UI
- **交互式 rebase**：拖拽排序 + squash/fixup/reword/edit 标记的专用界面。
- **Blame 视图**：行级 blame 注释 + 点击跳转提交详情。
- **PR 面板**：PR 列表 + 详情 + 评论线程。
- **冲突向导**：三方合并编辑器（对齐 Tower 体验）。

### 7.7 超越点（在还原之上做加法）
- CLI 代理 AI（见 §5）：比 Tower 多一条零成本路线。
- 跨平台（Tower Windows 版做不到）。
- 开源免费、无账号、无遥测。
- Gemini 路线不用 `--yolo`（比 Tower 更安全）。

## 8. 分阶段计划（概要，细节进实施计划）

| 阶段 | 内容 | 验收 |
|---|---|---|
| **P0 底座落地** | 复制→改名→砍本地 AI→`npm i` + `cargo build` 跑通→git init 首提交 | gitcraft 能启动、能开仓库、能提交 |
| **P1 布局 Tower 化** | 三栏布局重排、侧栏树重构、栏宽记忆、输出面板、IPC 审计 + 乐观 UI 打底 | 主界面骨架与 Tower 同构 |
| **P2 拖拽 + 暂存** | 拖拽 spike→拖拽系统（排序/cherry-pick/文件入暂存）、hunk/行级暂存、in-diff staging | 核心手感达成 |
| **P3 键盘流 + 专项 UI** | 快捷键体系、命令面板完善、交互式 rebase UI、blame/PR/冲突向导对齐 | Tower 专项体验齐 |
| **P4 AI 提交 + 打磨** | CLI 代理 provider、提交框 AI 按钮、流式输出、图标/视觉收尾 | Tower 16 招牌功能达成 |

## 9. 风险与对策

| 风险 | 对策 |
|---|---|
| gitnado 前端 25 万行 Lit 代码，布局重构牵一发动全身 | P1 前先做组件依赖测绘；布局改动走"外壳重构、组件复用"路线，不推倒组件 |
| 砍本地 AI 涉及 Rust 服务层删改，可能牵连 embedding/搜索 | 先编译验证再删；语义搜索整体下线而非半砍 |
| Tauri IPC 每命令一次往返，高频操作可能卡顿 | P1 审计 IPC 调用面，热点路径合并请求/改事件推送 |
| Tauri 拖拽 API 能力未知（webview 拖拽 vs 原生拖拽） | P2 第一周做拖拽技术验证 spike |
| 工具链要求 Rust 1.95+ / Node 20+，本机未必有 | P0 第一步检查并安装工具链 |
| 图标/视觉无设计资源 | 先用占位图标，不阻塞功能开发 |

## 10. 工具链前置条件（P0 检查项）

- Rust（≥1.95）+ Cargo
- Node.js ≥20 + npm
- Windows：WebView2 Runtime（Win10/11 自带）、VS Build Tools（git2 vendored openssl 需要 C 工具链，或启用 vcpkg）
- 可选：Git（底座开发本身需要）

## 11. 现状核对（2026-12-17，P2b 开工前）

- **P0 + P1 收官**：tag `v0.1.0`（@ `ab40eb9`）。P1 各切片（S1–S5、P1-6、Tower Focus）实施状态见 `DESIGN-P1.md`。
- **Tower 重写改变了 §7.2 的技术前提**：`gn-graph-canvas` 已整体删除，提交行改为 DOM 列表（`ui-commit-list`，`role="listbox"/"option"`）；中栏为四模式（graph / working-copy / stashes / pull-requests），详情 dock 为全模式常驻右列。P2a spike 的 Q1（canvas 拖源）结论作废，P2b 改走 DOM 行原生 `draggable` 路线——更简单、风险更低。详见 `docs/superpowers/specs/2026-12-17-p2b-drag-system-design.md`。
- **布局批次（2026-12-17）**：增长列互换（非 graph 模式 dock 为增长列）、窗口等比缩放、`gn-center-panel-width` 持久化、深色主题单一来源（settings.store）、左栏 200px 地板。P2b 横切约束：拖拽样式走主题 token、分隔线拖拽与行拖拽不冲突、拖源按模式可见性限定。
- **§9 风险表「Tauri 拖拽 API 能力未知」已兑现**：P2a spike（2026-12-12/13）完成，Q1/Q3/Q4/Q5 结论在案，Q2（原生文件拖入）待手测。
- **P3 范围相应收缩**：Tower 重写已提前落地部分专项 UI——交互式 rebase 对话框（含 DOM 拖拽排序）、PR 列表、blame 视图（dock view）、冲突入口（操作横幅 → Resolve Conflicts）。P3 从「新建专项 UI」收缩为「键盘流体系 + 既有专项差距对齐」，开工前先做差距盘点。

## 12. Tower 侧栏延后项（2026-12-18 记录，排期入既有迭代）

对照 Tower 完整左侧截图（用户提供）做的差距盘点。本轮（2026-12-18）只执行**布局对齐**：
Workspace 模式块集中置顶、Remotes 顶层化（Branches / Tags / Remotes 三节并列）、
Workspace 头加 Hide 收起入口。以下**新功能**延后，排期入既有阶段（不新开阶段）：

| 延后项 | 内容 | 排期 | 备注 |
|---|---|---|---|
| Branches Review 模式行 | 侧栏模式块补 Tower 的 Branches Review 入口（分支变更审查视图） | ✅ 已完成（9cb2d6d，2026-12-19） | 中栏 `branches-review` 模式：base/compare 选择 + 自动对比 + 领先/落后提交/变更文件；复用 `compare_branches`，对话框保持不动 |
| Submodules 节 | 侧栏 Submodules 顶层节（Tower 同款分区） | ✅ 已完成（bee0247，2026-12-19） | 薄委托：行点击 → `manage-submodules` → 既有对话框；无子模块时整节隐藏 |
| Worktrees 节 | 侧栏 Worktrees 顶层节 | ✅ 已完成（004b9bf，2026-12-19） | 复用 `worktree-removal.ts` 共享流程；移除走守卫对话框 |
| 底栏 +/齿轮 | ~~侧栏底栏改 Tower 的 `+ ⌄` + 齿轮形态~~ | **已裁决不做（2026-12-19）** | 用户裁决：保留 Filter refs 输入框（实用优先），不引入 Tower 底栏形态 |

记录原则：延后项只进本表与对应阶段实施计划，不在本轮夹带功能代码。

## 13. GitHub Desktop 借鉴项（2026-12-19 调研，用户裁决：只记入路线图）

调研对象：GitHub Desktop 源码（`desktop/`，4.0.2-beta1，commit 562197e57f）。
结论：**Desktop 没有 fork 同步功能**（无 `merge-upstream` 调用、无 fork 列表、无批量
操作）；批量 fork 同步由本仓库自行设计（见
`docs/superpowers/specs/2026-12-19-forks-sync-design.md`）。以下 Desktop 设计值得
借鉴，按用户裁决**不夹带进 fork-sync 波**，排期入后续迭代：

| 借鉴项 | 内容 | Desktop 出处 | 价值评估 |
|---|---|---|---|
| 克隆 fork 自动加 upstream remote | 经 GitHub 克隆 fork 时自动添加指向父仓的 `upstream` 远程 | `stores/git-store.ts:1467-1505` | 高——GitCraft 目前缺失（已核实），与 fork 工作流最配套 |
| ForkContributionTarget（parent/self） | 每仓库工作流偏好："贡献给父仓" vs "自用"；驱动 PR 默认目标、更新来源、通知匹配 | `models/workflow-preferences.ts`、`ui/choose-fork-settings/` | 中 |
| 无写权限时建议 fork + 本地转 fork | 克隆无写权限仓库时提议 API 建 fork，再把本地仓库 origin 切到 fork | `ui/forks/create-fork-dialog.tsx`、`dispatcher.ts:2874` | 中 |
| getRemoteHEAD 回退链 | origin HEAD → upstream HEAD → 默认分支 | `stores/git-store.ts:572` | 低——小改进 |

架构层面（dispatcher+stores、repository state cache）不搬：GitCraft 已有自己的成熟架构。

## 14. UI 视觉系统（2026-12-21 立项，三波完成）

立项文档：`docs/superpowers/specs/2026-12-21-ui-modernization-design.md`。
方向：Linear 的克制 + Primer 的语义，以开放许可实体落地（Geist / JetBrains Mono，
OFL；Lucide，ISC）；明确否决 Material / HIG / Fluent 作为主参照。

- **W1 排版**（`e6c660d`）：自托管 Geist Variable + JetBrains Mono Variable；补上
  从未定义的 `--font-mono` 别名；body 13px；全局 tabular-nums；22 处全大写 section
  标签改 sentence case（紧凑徽章/状态字母保留大写）。
- **W2 图标**（`426068b`）：`src/ui/icons.ts` vendored Lucide 子集 53 字形
  （`scripts/generate-icons.mjs` 可再生；ISC 许可证见 `ICONS-LICENSE.txt`）；侧栏
  与工具栏迁移；全应用统一 1.75 stroke。其余约 330 处散落内联 SVG 记为 ledger
  债务，后续波次逐表面迁移。
- **W3 色彩与质感**（`54e7c44`）：双主题统一同源 palette（light accent #0969da；
  dark graphite 底 #101214 + accent #4493f8）；per-theme `::selection`；滚动条 /
  hover / motion 质感精修；hex 散点审计（品牌色与数据 palette 有意保留）。

红线自查：未复制 Tower 视觉素材/字体/文案；gitnado MIT 文本保留；品牌复刻仅限
OAuth 提供方登录按钮等必要处。