# 设计文档：P1-S4 视觉基线统一（S4a）+ Working Copy Tower 化（S4b）

> 日期：2026-12-11 · 前置：S5c 收官（`d65a571` 推送）；用户真机截图对比（Tower vs gitcraft，同 vscode 仓库）
> 范围裁决（用户已确认）：**S4a + S4b 先行**；S4c（侧栏 IA/模式导航全量）、S4d（chrome/tab/标题栏）挂起另议；S4b **引入模式切换**（中心区 图谱 ↔ Working Copy）。
> 验收：TDD（先红后绿）+ 全量回归（基线 7249/7249）+ 打包真机目验（用户对照 Tower 基线截图）。
> 基线截图：`docs/superpowers/specs/assets/2026-12-11-s4-baseline/`（tower-history / tower-working-copy / gitcraft-before-graph / gitcraft-before-wc）。

## 0. 背景与差距清单

用户反馈「差距还挺大」。真机截图逐块对比（详见聊天归档，要点如下）：

| # | 块 | Tower | gitcraft 现状 | 归属 |
|---|---|---|---|---|
| 1 | 色彩纪律 | 单 accent 蓝；subject 白、meta 灰；色彩只给泳道与徽章 | subject 彩虹、头像彩、徽章彩、泳道多色 | S4a |
| 2 | WC 结构 | 提交区（subject 输入 + Stage All + Commit）+ Status\|Filename 表格 + 右 diff | commit 无输入 UI（composer-dialog 是重组工具）；文件树/diff 在底部 dock | S4b |
| 3 | 提交行解剖 | 灰底头像 + 作者 + 日期右 + subject 白 + 短 hash 灰 | 彩头像 + 彩 subject，日期/hash 弱 | S4a |
| 4 | 图谱 | 细泳道、小圆点 | 粗泳道多色、大实心/圆环 | S4a |
| 5 | 侧栏 IA | 模式导航 + Branches/Tags/Remotes | WC 树 + Branches，无模式导航 | 挂起（S4c） |
| 6 | commit 详情 | 元数据表 + markdown | 形态待整理（S4b 顺带，右面板不动结构） | S4b 顺带 |
| 7 | chrome | 标题嵌菜单行居中 | GitCraft 标题条 + tab 栏 | 挂起（S4d） |
| 8 | diff | 双行号 + @@ hunk 头 + chunk meta 行 + 整行底色 | 双行号/词级底色在，meta 行与底色强度不对 | S4b |
| 9 | 工具栏 | 克制小图标 | 文字 pills + 多图标 | S4a |

## 1. S4a 视觉基线统一

### 1.1 令牌（单一事实源，挂现有 CSS 变量体系）

在 app 级样式新增/收敛变量（实现时从基线截图取样微调，doc 值为起点）：

| 变量 | 起点值 | 用途 |
|---|---|---|
| `--color-accent` | `#2e86eb` | 选中态、HEAD pill、主操作、链接 |
| `--color-text-primary` | `#e8eaed` | subject、正文 |
| `--color-text-secondary` | `#9aa0a6` | 日期、hash、作者 meta |
| `--color-text-muted` | `#6b7075` | 占位、空态 |
| `--color-bg-primary` | `#161719` | 主背景 |
| `--color-bg-secondary` | `#1f2124` | 面板背景 |
| `--color-bg-tertiary` | `#2a2d31` | 行 hover、头像底、输入底 |
| `--color-border-subtle` | `#33363b` | 分隔线 |
| `--lane-colors` | 现 branch-colors 色相降饱和/降明度 ~30% | 泳道识别（保留色相身份） |

### 1.2 色彩纪律白名单

彩色只允许出现在：(a) 图谱泳道/节点；(b) 状态字母徽章（M/D/A/U/R）；(c) HEAD/当前分支 pill。其余一律灰阶 + accent。subject 一律 `text-primary`；可选作者列、日期列、hash 一律 `text-secondary`。

### 1.3 组件清单

- `gn-graph-canvas`：行渲染 DOM 层 subject 去彩虹 → `text-primary`；meta 灰；头像改 `bg-tertiary` 底 + `text-primary` 首字母（Gravatar 开关保留）；分支徽章中性 pill；节点 6–8px 实心、merge 空心环；泳道宽度 1px。
- 工具栏文字 pills（HEAD/Map/Columns/Branches）→ 中性图标按钮 + tooltip（Map 等激活态用 accent tint）。
- 侧栏/dock/右面板：分组头降调（small-caps 灰、计数 muted）；选中行 accent tint。
- 排版：UI 字号 12.5–13px 收敛；行高密度对齐 Tower（graph 行两行制保持，压缩 meta 行距）。

### 1.4 非目标

不动布局结构；不复制 Tower 图标/美术（图标用现有集/通用 SVG）；不新增功能。

## 2. S4b Working Copy Tower 化

### 2.1 模式切换

- 新 shell 状态 `centerMode: 'graph' | 'working-copy'`，持久化 `gitcraft-center-mode`，默认 `'graph'`（保持现行为，用户主动切）。
- 切换 UI：左面板顶部双段按钮（History / Working Copy 图标+文字）。S4c 若立项可被侧栏模式导航吸收。
- 布局：`graph` 模式 = 现布局原样（仅换肤）；`working-copy` 模式 = 隐藏右面板 + 底部 dock + 图谱容器（`display:none` **不卸载**，保状态），显示新组件 `gn-working-copy-view` 独占中心+右。

### 2.2 gn-working-copy-view 结构

```
┌ composer bar ─────────────────────────────────────┐
│ ⑃ main > origin/main              [menu]          │
│ [ Commit Subject 输入框                        ]   │
│ [Stage All]                          [Commit]     │
├ 文件表格 ──────────────┬ 右 diff 列 ─────────────┤
│ STAGED (n)             │ ⑃ bootstrap-server.ts   │
│ ☑ M src/...            │ N chunks, +X −Y          │
│ CHANGES (n)            │ @@ -1,7 +1,12 @@        │
│ ☐ M src/...            │ 双行号 diff（gn-diff-view）│
│ UNTRACKED (n)          │                          │
└────────────────────────┴──────────────────────────┘
```

- 表格：分组 thin 分隔行（STAGED/CHANGES/UNTRACKED + 计数）；行 = checkbox + 状态字母徽章 + 路径（语言 chip 可选）；选中非空时表头区出批量 Stage/Unstage 按钮。
- 行点击 → 右列 diff（staged 组看 index vs HEAD，其余看 workdir vs index），复用 `gn-diff-view`。
- composer 分支行只读展示当前分支 + upstream（复用现有 branch 数据）。

### 2.3 行为接线（全复用现有后端，零新增命令）

- Stage All = `stage_files(repoPath, 全部 unstaged 路径)` → 成功后 status 刷新。
- Commit = `create_commit(repoPath, message)`（subject 空 → 按钮 disabled）；成功 → 清 subject、`status-refresh` 窄刷新 + 一次图谱全量刷新（新 commit 入图）。
- checkbox 批量 = `stage_files` / `unstage_files`(选中)。
- 单文件 stage/unstage/discard 沿用 S5c 上下文菜单（乐观 UI 语义不变）。
- amend / 重组 / 签名等留在既有入口，composer 不碰。

### 2.4 状态与刷新

- 图谱 `display:none` 保活；WC 视图刷新走 `get_status` + `status-refresh` 既有管道（S5a 窄刷新）。
- 模式切换不触发仓库重开、不丢 dock 拖拽高度/可见性等持久化。

### 2.5 非目标

无 Tags/Stashes/PR 视图；无 chrome 改动；无新后端命令；composer 不含 amend/空提交选项。

## 3. 切片与提交计划

S4a（视觉，4 提交）：
1. `feat(theme): S4a design tokens + color discipline whitelist`（变量 + 白名单落地）
2. `feat(graph): neutralize graph row colors per S4a`（canvas 行/头像/徽章/泳道/节点）
3. `feat(shell): neutral toolbar pills and panel chrome per S4a`
4. `test: S4a regression + docs status`

S4b（结构，5 提交）：
1. `feat(shell): working-copy mode toggle with persistence`
2. `feat(wc): composer bar (subject + Stage All + Commit)`
3. `feat(wc): file table with checkboxes and bulk stage/unstage`
4. `feat(wc): right diff column with chunk meta line`
5. `test: S4b integration + docs status`

TDD 要点：模式切换持久化/布局切换测试；Stage All/Commit/批量 的 invoke 断言（mock `invokeCommand`）；diff meta 行计数纯函数测试；表格渲染测试。每提交后全量回归（基线 7249，新增数随实现）。

## 4. 验收要点（用户真机，对照基线截图）

1. 同仓库双开目验：色彩纪律（subject 白、头像灰、徽章中性、泳道克制）。
2. WC 模式：composer 可用（输入 subject → Commit 成功入图）；Stage All 一次暂存全部；checkbox 批量 stage/unstage。
3. 右列 diff：chunk meta 行、@@ 头、整行底色与 Tower 观感对齐。
4. 模式往返不丢图谱滚动/已加载深层 commits（保活语义）。

## 5. 风险

- canvas 换肤波及搜索淡化/密度列等既有视觉态 → 全量测试 + 真机三档密度目验。
- 布局切换破坏 dock 拖拽链/右面板可见性持久化 → 切换往返测试。
- `create_commit` 的签名/allow-empty 分支为既有行为，composer 只走默认路径，不回归。

---

## 实施状态尾注（2026-12-12）

- **S4a + S4b 均实现完成，待打包目验**；S4c/S4d 挂起。
- S4a：`fd07c6c`（tokens + 泳道降饱和）→ `5ae9dba`（canvas 行换肤）→ `9001029`（工具栏图标化 + chrome 降调）→ `1e7d607`（回归 + 文档）。BASE `d0b5a0a`。
- S4b：`6706eb1`（模式切换 + 持久化）→ `bd5666a`（composer bar）→ `4d516c2`（文件表格 + checkbox 批量）→ `554b772`（右 diff 列 + chunk meta）→ `d358b30`（shell 接线 + 刷新）。
- 与计划差异（ledger 裁决）：Task 3 实改三 chrome 组件而非 app-shell；Task 9 窄刷新消费端增补 WC 视图 `status-refresh` 监听；选中行 accent tint（Task 3 挂账）随 WC 文件表落地。
- 验证：wc-view 15/15、center-mode 6/6、全量 7281/7281（0 败）、typecheck 0 错、eslint 0 错 0 警；详见 `docs/DESIGN-P1.md` §S4b 实施状态节。