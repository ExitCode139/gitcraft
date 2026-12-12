# 设计文档：P1-S5 全量 Tower 化——默认态收敛（导航树 / 右面板退场 / chrome 收敛）

> 日期：2026-12-12 · 前置：P1-S4 交付（`70b9760` 已推送，全量 7281/7281，已打包安装）
> 用户反馈：「界面展示的东西太多了，恨不得一下子把所有的东西都展现出来，时时刻刻都展现出来」+ Tower 截图（`C:\Users\Edmond\Desktop\无标题.png`，Working Copy 模式全貌）。
> 范围裁决（用户已确认）：**A 路线全量 Tower 化**，拆三片 S5a/S5b/S5c 逐片验收；analytics 不常驻，迁命令面板 + 工具栏按需入口；原挂起的 S4c（侧栏 IA）/S4d（chrome）由本切片吸收落地。
> 验收：TDD（先红后绿）+ 全量回归（基线 7281/7281）+ 每片打包真机目验（对照 Tower 截图）。

## 0. 背景与差距清单

Tower 的清爽 = 「默认隐藏、按需唤出」。gitcraft 现状常驻在场清单：

| # | 块 | Tower | gitcraft 现状 | 归属 |
|---|---|---|---|---|
| 1 | 左栏 | 一棵导航树：Workspace 下模式入口（Working Copy / History / Stashes / Pull Requests）+ 子节点（Branches/Tags/Remotes），底部 Settings | 分区墙：9 个常驻分区（working-copy/branches/tags/stashes/remotes/submodules/worktrees/pull-requests/gitflow），每区带计数徽章 | S5a |
| 2 | 模式切换 | 树节点即模式入口 | 左面板顶部 History/Working Copy 双段按钮（S4b 引入） | S5a 吸收 |
| 3 | 右面板 | 不存在——diff 长在 WC 视图里 | 三 tab 常驻（changes/details/analytics） | S5b |
| 4 | Stashes / PR | 树入口 + 中心区内容 | 仅侧栏列表组件，无中心视图 | S5b |
| 5 | 状态栏 | 极简（仅 diff 自身信息） | 仓库路径 + 远端徽章 + 账号/集成仪表盘（gn-context-dashboard 常驻） | S5c |
| 6 | 工具栏 | 一行克制小图标 | 6+ 图标常驻 | S5c |
| 7 | Settings | 树底部固定入口 | 无统一入口（profile/integrations 分散在状态栏仪表盘） | S5c |

**利好**：S4b 的 WC 视图（composer + 三分组文件表 + 右 diff 列）已与 Tower 中/右两栏结构一致；9 个侧栏分区全部由现成列表组件承载（gn-branch-list / gn-tag-list / gn-stash-list / gn-remote-list / gn-submodule-list / gn-worktree-list / gn-pull-request-list / gn-gitflow-panel），导航树可整体复用。

## 1. S5a 左栏导航树（吸收 S4c）

### 1.1 树结构（对照 Tower 截图）

```
┌ gitcraft ─────────────┐
│ ⌂ Workspace           │
│   ✎ Working Copy      │ ← 模式入口：中心区 = WC 视图
│   ⎇ History           │ ← 模式入口：中心区 = 图谱
│     ⌂ main (16)       │ ← 当前分支徽标（只读展示）
│     ⑂ Branches ▸      │ ← 可展开：gn-branch-list（local/remote 子分组）
│     🏷 Tags ▸          │ ← 可展开：gn-tag-list
│     ☁ Remotes ▸        │ ← 可展开：gn-remote-list
│   ▤ Stashes           │ ← 模式入口：中心区 = Stashes 视图（S5b 建）
│   ⑃ Pull Requests     │ ← 模式入口：中心区 = PR 视图（S5b 建）
│ ⋮ Worktrees ▸          │ ← 折叠「更多」组（默认收起）
│ ⋮ Submodules ▸         │
│ ⎇ Gitflow ▸            │
│ ─────────────────────  │
│ ⚙ Settings            │ ← 底部固定（S5c 接入口）
└────────────────────────┘
```

- **模式入口**（Working Copy / History / Stashes / Pull Requests）：点击切中心区，选中态用 accent tint（复用 S4b 的 `color-mix(in srgb, var(--color-accent) 12%, transparent)` 纪律）。
- **子节点**（Branches/Tags/Remotes）：点击展开/收起内嵌列表（复用现成组件，不重写）；列表项动作（checkout/tag 详情等）保持现有行为。
- **「更多」组**（Worktrees/Submodules/Gitflow）：默认全部折叠，无计数徽章常驻；Tower 无对应块，保留入口但退出视觉主场。
- **S4b 双段切换按钮退场**：History/Working Copy 切换被树节点吸收；`gitcraft-center-mode` 持久化键沿用，值域扩为 `'graph' | 'working-copy' | 'stashes' | 'pull-requests'`（非法值钳制 `'graph'`，沿用 S4b Task 5 裁决）。键盘快捷键保留。

### 1.2 持久化

- 展开/收起状态按仓库记忆（复用 `panel-persistence` 的 `Record<repoPath, sectionId[]>` 先例，键名换新）。
- 模式选择沿用 `gitcraft-center-mode`；`.center-panel.center-wc` 的 display:none 保活语义不变（图谱滚动/已加载 commits 不丢，S4b 既有行为）。

### 1.3 边界

- Stashes / PR 模式入口在 S5a 先落树节点 + 空态占位（「S5b 提供」），中心视图 S5b 建——保证 S5a 可独立验收。
- 零新增后端命令。

## 2. S5b 右面板退场 + Stashes/PR 中心视图

### 2.1 右面板功能去向

| 现 tab | 去向 |
|---|---|
| changes（文件状态） | 已被 WC 视图覆盖（S4b）；右面板直接删除 |
| details（提交详情） | 中心区 detail dock 已有文件列表/diff/blame/历史；核对选中提交的元数据展示，缺口补进 dock 头部 |
| analytics（贡献分析） | 命令面板条目 + 工具栏一个图标入口，按需弹出（复用 gn-analytics-panel，改为 dialog/overlay 承载） |

### 2.2 新中心视图

- **Stashes 视图**：复用 `gn-stash-list`（含既有 apply/pop/drop/冲突处理动作），中心区整宽布局；模式入口来自 S5a。
- **Pull Requests 视图**：复用 `gn-pull-request-list`，中心区整宽；远端未配置时显示空态引导。
- 两视图均消费现有 store/命令，零新增后端。

### 2.3 清理

- app-shell 移除 `<gn-right-panel>` 挂载与相关事件接线；右面板可见性持久化键废弃（读取时忽略，不迁移）。
- dock 拖拽链/右面板相关测试按新结构改写（不删除覆盖面）。

## 3. S5c chrome 收敛（吸收 S4d）

### 3.1 状态栏瘦身

- `gn-context-dashboard`（账号/集成仪表盘）从状态栏退场；其功能（账号管理、GitHub/GitLab/Bitbucket/Azure/OIDC 入口、账号刷新）并入 Settings 入口（见 3.3）+ 命令面板条目。
- 状态栏只保留：仓库路径 + 远端徽章（fetch/push 状态提示保留既有 toast/指示，不常驻图标堆）。

### 3.2 工具栏减图标

- 低频操作（现有 6+ 图标中审查频次最低的）移入工具栏菜单（复用既有菜单转发机制 `handleMenuAction` 链路）；常驻图标 ≤ 4。
- analytics 入口落此（S5b 裁决的承载点之一）。

### 3.3 Settings 入口

- 树底部 ⚙ Settings 节点 → 打开 Settings 视图/dialog：聚合账号管理、集成（GitHub/GitLab/Bitbucket/Azure DevOps/OIDC）、profile 管理（复用现有 dialogs：profileManager / integration 系列），不新造设置项。
- 状态栏仪表盘的 `@open-*` 事件链路改挂到 Settings。

## 4. 横切约束（延续）

- **零新增后端 Rust 命令**；全部复用现有 invoke。
- UI 文案英文；禁止复制 Tower 图标/美术/文案；gitnado MIT 保留 LICENSE/NOTICE。
- window 事件监听器一律箭头类字段（`this === window` 先例）。
- 每任务末 typecheck + 变更文件 eslint 0 错 0 警；每片末全量回归 0 败 + 打包目验。
- 提交身份 GitCraft Dev <dev@gitcraft.local>，英文约定式提交；按片提交链推送。
- 非 ASCII 文件禁用 shell 重写，一律 edit 工具。

## 5. 验收要点（每片用户真机目验）

- **S5a**：左栏是导航树不是分区墙；模式入口切换中心区；Branches/Tags/Remotes 展开可用且记住状态；Worktrees/Submodules/Gitflow 默认收起；模式往返不丢图谱状态；双段按钮已消失。
- **S5b**：右面板消失；WC 模式功能无损（composer/表格/diff）；选中提交的详情在中心区可达；analytics 可从命令面板/工具栏唤出；Stashes/PR 模式有中心视图且动作可用。
- **S5c**：状态栏只剩仓库信息；账号/集成收进 Settings；工具栏常驻图标 ≤ 4；Settings 聚合入口全部可用。

## 6. 风险

- 导航树重构波及 gn-left-panel 50 例既有测试 + panel-persistence 22 例 → 改写不删覆盖面，全量回归兜底。
- 右面板退场牵动 app-shell 大量事件接线（dock/键盘快捷键/tab 切换）→ 逐条清点接线清单后再删，center-mode 测试模式扩展。
- Stashes/PR 中心视图复用侧栏组件可能带侧栏尺寸假设 → 目验三档宽度。
- Settings 聚合是「搬家」不是「新造」，范围守住：只接既有 dialogs，不新设置项。

---

## 状态尾注

- **S5a（2026-12-12）**：已实施，详见 `docs/DESIGN-P1.md`「Tower 化 S5a 实施状态」节。偏差：§1.3 原「Stashes/PR 中心视图 S5b 建」提前至 S5a Task 2 交付（复用既有组件成本低，避免 S5a 验收期功能空窗）；S5b 验收只复核其在位。
- **S5b（2026-12-12）**：已实施，详见 `docs/DESIGN-P1.md`「Tower 化 S5b 实施状态」节。补充：dock 的 mode/commitOid 绑定扩为 selectedCommit 驱动（Task 6 头部旗标随 Task 8 落地——图谱选提交即进入提交浏览上下文）；s/u 快捷键改直调 WC 视图公开方法，window stage-all/unstage-all 广播通道随右面板死亡；gn-file-status 保留为孤儿组件（计划 Files 清单未含删除）；附带修复存量 bug——gn-working-copy-view 自 S4b 起缺 side-effect import，生产 bundle 中面板标签永不升级。
- **S5c（2026-12-12）**：已实施，详见 `docs/DESIGN-P1.md`「Tower 化 S5c 实施状态」节。偏差：①Task 11 的 Workspaces 菜单项未扩 MenuShellActionId，改走 palette `workspaces` 命令的 action（app-menu.service 架构即「菜单跑 palette action」，单一动作源无漂移）；②gn-context-dashboard 保留为孤儿组件 + 其 D3 集成测试块随 handler 删除（刷新配方由服务级测试钉住）。**S5 全片收官**：S5a/S5b/S5c 三片实现完毕；whole-branch final review 裁定 With fixes，唯一 Important（dock Linked Issues 因 githubOwner 空串静默回归）已修复（`e19152a`，dock 恢复 detectGitHubRepo 配方）。
