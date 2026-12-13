# GitCraft P1 设计文档：布局 Tower 化

> 版本 v1.0 · 2026-12-08 · 上游：`docs/DESIGN.md` v1.1 §7.1/§8 · 状态：已批准；S1 实施完成待目验（见 §7）
> 前置侦察：组件依赖测绘（已完成）、IPC 调用面审计（报告回来后并入 S5 细节）

## 0. 用户痛点 → 切片映射（已确认）

| 痛点 | 切片 | 拍板决策 |
|---|---|---|
| 侧栏树不够 Tower | S2 | 补工作副本树 + Remotes，可折叠分组 |
| 详情区不对 | S1 | **底部停靠**（Tower 式）：diff 从全屏覆盖层改为中栏下部分栏 |
| 图谱不好用（信息不够/泳道乱/性能/合并不清） | S3 | 四项全做 |
| 缺输出面板 | S1 | **常驻窄栏 + 可展开**，高度可拖拽记忆 |
| 整体观感 | S4 | 最后做，基于前三片稳定后的视觉打磨 |

推进路线（用户已选）：**外壳先行 + 切片交付**——每个切片独立打包、用户验收后再进下一片。

## 1. S1 布局外壳（第一交付片）

### 1.1 目标形态

```
┌─────────────────────────────────────────────────┐
│ gn-toolbar（不动）                                │
├──────────┬──────────────────────┬───────────────┤
│ 左栏     │ 中栏 = 上下两行        │ 右栏          │
│ (现有)   │ ┌──────────────────┐ │ (现有三标签)   │
│          │ │ 提交图+提交列表    │ │               │
│          │ ├──────────────────┤ │               │
│          │ │ 详情区（下部停靠） │ │               │
│          │ │  文件变更列表      │ │               │
│          │ │  + diff 查看器    │ │               │
│          │ └──────────────────┘ │               │
├──────────┴──────────────────────┴───────────────┤
│ 输出面板常驻窄栏（单行摘要）→ 展开为完整面板       │
├─────────────────────────────────────────────────┤
│ 状态栏（不动）                                    │
└─────────────────────────────────────────────────┘
```

### 1.2 改动清单

| # | 改动 | 落点 | 风险等级 |
|---|---|---|---|
| 1 | `.diff-area` 从 absolute 全屏覆盖层（app-shell L515）改为 `.center-panel` 内**下部停靠分栏**：中栏用纵向 grid（上：graph-area，下：详情区），中间加横向拖拽把手调比例，比例记忆 | app-shell 模板 L6325-6396 + CSS L353-598 | 高（触及三模式 diff/blame/fileHistory） |
| 2 | 详情区分栏内容：文件变更列表（暂存/未暂存/未跟踪分组，复用 gn-file-status 数据）+ 选中文件 diff（复用 gn-diff-view，换容器不改内部） | 新组件 `gn-detail-dock`，复用现有子组件 | 中 |
| 3 | 中栏上下比例拖拽把手 + 记忆（localStorage `gn-detail-dock-height`） | app-shell | 低 |
| 4 | 输出面板：`outputPanel` 从 dialogStore 门控的全屏容器（L6407-6417）改为**常驻窄栏**（单行最新命令摘要 + 展开按钮），展开后为可拖拽高度面板；快捷键切换；高度记忆 | app-shell + gn-output-panel 头部改造 | 中 |
| 5 | 面板可见性持久化：`leftPanelVisible/rightPanelVisible`（L924-925 硬编码 true）接入 localStorage；激活 uiStore 闲置的 `width/isCollapsed` 字段或统一走 localStorage | app-shell + ui.store.ts | 低 |
| 6 | 单栏模式切换：支持隐藏左栏/右栏/详情区的快捷键与菜单项（现有 hidden class 机制保留——**只隐藏不卸载**，见 §3 风险 1） | app-shell | 低 |
| 7 | 可见性机制统一：uiStore 与 dialogStore 两套并存（outputPanel/terminalPanel 走 dialog，左右栏走 ui）——S1 只做「输出面板迁出 dialogStore 成为常驻容器」这一步，不做大一统 | dialog.store.ts / app-shell | 低 |

### 1.3 明确不做（S1 范围外）

- 左栏内容重构（S2）
- 图谱视觉/性能改动（S3）——但中栏分栏后 `.graph-area` 高度变化，graph-column 的有界滚动需回归验证
- 拖拽系统（P2）
- 视觉密度打磨（S4）

## 2. S2 侧栏树 Tower 化

- 新增**工作副本文件树**分组：仓库文件层级树（复用 `gitService.status` 数据源 + 新增 `listFiles` 类命令；UI 新建组件 `gn-worktree-tree`，不与 gn-file-status 耦合——后者与暂存操作强耦合，测绘报告 §7 已判定）。
- 新增 **Remotes 分组**（列远程 + fetch/prune 右键）。
- 分组体系对齐 Tower：工作副本 / 分支（本地/远程）/ 标签 / Stash / Remotes / 子模块，可折叠，折叠状态记忆。
- 树内右键操作菜单（打开文件位置、检出分支、删除等——按现有对话框能力映射，不新增 git 能力）。
- 互斥展开逻辑（gn-left-panel L419-440 现有一个分区展开）改为可多分组同时展开（Tower 行为）。
- 子模块分组：仅当检测到 `.gitmodules` 时出现（现有代码无子模块支持的话降级为隐藏，不阻塞）。

## 3. 护栏（来自测绘报告 §8，实施时逐条对照）

1. **`.left-panel.hidden` 只隐藏不卸载**（app-shell L367-377）：interactive-rebase / branch-cleanup / create-branch 对话框宿主在左栏内，任何卸载式重构都会破坏它们。
2. **挂载时序 = 事件死信箱**：gn-file-status 卸载时 stage-all 快捷键静默失效，shell 有 `dispatchToFileStatus`（L4903-4912）先显面板再派发。详情区改造后此路径必须复查——diff 停靠进中栏后，「先挂载后派发」的时序变了。
3. **`HEADER_HEIGHT=28` 双写**：canvas-renderer.ts L400 与 gn-graph-canvas 各持一份，分栏改动易漏改其一。
4. **选中态三处存储**：shell `selectedCommit`（L736）+ commitsStore + 画布内部高亮；`commit-selected` 契约与 `selectCommit()` 反向通道必须保持。
5. **刷新风暴防护**：`handleRefresh` single-flight + `source:'app-shell'/'sidebar-panel'` 标签防回环（L4994-5003）。新面板监听必须遵守同样 source 约定。
6. **ref-lock 串行化**：破坏性操作靠 ref-lock 互斥，claim 顺序不能变（gn-file-status L2152-2159 注释约束）。
7. **右栏自动切页 + trigger-amend 竞态**：`showChanges()` 公开方法与 window `trigger-amend` 事件之间已有竞态修补（L4899），布局重排可能再触发。
8. **i18n 三方集合契约**：新增 UI 文案必须同步 msg() 源、fr.xlf、localize bundle（P0 裁决延续）。

## 4. S3 图谱优化（四项，细节在规划时按严重度排序）

| 项 | 方向 | 落点预判 |
|---|---|---|
| 泳道/颜色乱 | 分支色板系统化（色相分离 + 暗色适配），当前分支/HEAD 高亮强化，悬停分支时该泳道聚焦其他淡化 | canvas-renderer.ts 颜色分配 |
| 合并关系不清 | merge 汇合点显式标记（汇合节点 + 父线强调），merge commit 行加特殊徽章 | lane-assignment.ts + canvas-renderer.ts |
| 列表信息不够 | 行内信息密度可选档（紧凑/标准/富信息：SHA 短码、作者、相对时间、引用徽章）；行高随档位 | canvas-renderer RenderConfig |
| 性能/流畅度 | 先 profile（大仓库 5 万提交级样例）再定优化点；候选：渲染分块、脏区重绘、LRU 缓存命中率、minimap 降频 | gn-graph-canvas + graph-layout.service 指标已有（计算耗时/交叉数） |

## 5. S4 整体观感

- 基于前三片稳定后的截图对照 Tower：间距密度、工具栏分组、面板标题样式、状态栏信息、暗色主题一致性。
- 全部走 `src/styles/tokens.css` 设计令牌，不引入硬编码颜色。
- 此片验收标准 = 用户盲测「像 Tower」主观评价，故放最后且允许迭代。

## 6. S5 IPC 审计 + 乐观 UI 打底

- 状态：审计报告已回（2026-12-08），附录见下。范围已定：**P1-1～P1-5 全做，P1-6 清理项择机**——审计证明基建成熟、改动面可控，无需降级。**P1-1～P1-5 已全部落地**（S5a `c064090` / S5b `d5f0979` / S5c `b4b43d3`，各见下方实施状态节）；**P1-6 清理项已落地**（2026-12-12，见「P1-6 清理片实施状态」节）。
- 审计核心结论：IPC 收敛度极好（548 命令/573 调用点全走 2 个包装、前后端零裂缝）；后端无 worker 阻塞；**最大放大点 = diff 面板 stage 一行触发完整 handleRefresh（≥6 IPC + graph 全量重走）**；LRU 基建完备但利用率低（2 个死缓存 + 1 个死批处理器）。

### 附录 A：IPC 审计摘要（S5 实施依据）

**不做**（审计判定健康）：提交选中（零 IPC）、diff 打开（1 IPC）、watcher 管线、后端线程模型（blocking_git 隔离完备）、命令注册面。

**S5 工作项（ROI 排序）**：
1. **P1-1 轻量刷新**：`app-shell.ts:6364-6365` 的 `@file-edited`/`@status-changed` 从完整 handleRefresh 改接 `handleStatusOnlyRefresh(path)`（仅 get_status + badge hydration + graph reloadQueued 标记）；范式参照现有 config-changed 的「最窄回应」（app-shell.ts:1547-1575）。
2. **P1-2 handleRefresh 并行化**：步 1/2/4/6（open_repository/get_remotes/refresh_search_index/auto-fetch 检查）无数据依赖，改 Promise.all；保持 path 钉扎竞态注释（:4958-4961）。
3. **P1-3 命令面板缓存**：branches 读 repositoryStore（badge hydration 已维护）；listTrackedFiles 加 TTL 缓存（复活 cache.service.ts 基建）。
4. **P1-4 stage 去重拉取**：显式 loadStatus 与 watcher 防抖双拉（gn-file-status.ts:1008 vs :1403-1426）——显式加载重置防抖计时器，或 tauri-api.ts 加通用 in-flight 同参数去重。
5. **P1-5 乐观 UI 打底**：stage/unstage 先翻转本地数组，IPC 失败回滚 + toast。
6. **P1-6 清理（择机）**：fileContentCache/diffCache 死代码落地或删除；invokeCommands 死批处理器；pty_list 死命令。

### 附录 B：与 S1 的交集提示

S1 Task 4 把 diff 迁入 dock 时，`@file-edited`/`@status-changed` 的绑定要原样保留（S5 才改刷新语义）——避免 S1 顺手改出回归。

## 7. 切片交付节奏

| 片 | 交付物 | 验收方式 |
|---|---|---|
| S1 | 外壳：底部停靠详情区 + 输出常驻窄栏 + 记忆体系 | 打包安装，用户对照 Tower 主界面目验 |
| S2 | 侧栏树 | 同上 + 树操作回归 |
| S3 | 图谱四项 | 大仓库样例 + 用户目验 |
| S4 | 观感打磨 | 用户主观评价 |
| S5 | IPC/乐观 UI（视审计定范围） | 性能指标前后对比 |

每片独立提交、独立打包、独立验收；任何一片发现回归立即回滚该片提交，不影响其他片。

### S1 实施状态（2026-12-08）

- **实现完成，待打包目验**。Task 1–7 全绿：typecheck 0 错、全量测试 7051/7051（338 文件）、e2e 1688 passed / 3 skipped。
- 提交：`2aaef3a`（持久化原语）→ `37c22de`（左右栏宽/可见性）→ `88c9cd1`（gn-detail-dock）→ `0687728`（diff/blame/history 迁 dock）→ `6ab866a`（dock 拖拽/可见性）→ `a35b214`（输出窄栏）→ `cc594ca`（e2e 选择器随迁）。
- 记录在案的偏差：输出面板 `outputPanel` dialogStore flag 保留为「展开态」开关（承载 repoScoped 清扫与 palette 联动），常驻的是窄栏 `gn-output-bar`——见 S1 计划 Task 6。
- e2e 修复：diff 头部选择器随迁详情区（`.diff-path` → `.dock-path`）。

### S2 实施状态（2026-12-08）

- **实现完成，待打包目验**。Task 1–5 全绿：typecheck 0 错、全量测试 7090/7090（342 文件）、e2e 1688 passed / 3 skipped（与基线一致）。
- 提交：`a1f016e`（分区独立展开 + 按仓库持久化）→ `3eb7948`（gn-file-tree 工作副本树）→ `470e635`（gn-remote-list）→ `d6724aa`（gn-submodule-list）→ `e250260`（左栏集成 + app-shell 接线）→ `d9ca0b4`（上下文菜单视口钳制）。
- 记录在案的偏差：树组件定名 `gn-file-tree`（§2 草拟的 `gn-worktree-tree` 易与 git worktree 混淆）；Submodules 分区 header 常驻、count=0 时整 section 隐藏（条件分组）。
- 修复在案：Working Copy 分区把 Branches 行下推后，`position:fixed` 右键菜单在视口底/右缘溢出（Delete 项点不到，branches.spec.ts 5 例超时）——TDD 红绿修复为渲染后视口钳制（`d9ca0b4`）。

### S3a 实施状态（2026-12-08）

- **实现完成，待打包目验**。S3 拆两片：S3a 视觉三项（本状态节）+ S3b 性能（待 profile 后单独出计划）。设计定稿见 `docs/superpowers/specs/2026-12-08-p1-s3-graph-optimization-design.md` v1.1，实施计划见 `docs/superpowers/plans/2026-12-08-gitcraft-p1-s3a-graph-visual.md`。
- Task 1–7 全绿：typecheck 0 错、全量测试 7136/7136（347 文件）、test:contract 73/0、e2e 1688 passed / 3 skipped（与基线一致）。
- 提交：`1bd9da4`（共享色解析器 branch-colors）→ `f79676d`（HEAD 边加粗 + 细环）→ `70ea711`（悬停泳道聚焦淡化，0.25 与搜索淡化可叠加）→ `d5cff27`（merge 边收窄 + 外环徽章 + 行内徽章）→ `954a06b`（密度模型 + 渲染器列推导：compact 18/standard 22/rich 32，独立持久化 `gitcraft-graph-density`）→ `403424a`（工具栏 Density 菜单 + rich 强制 Author 列 + i18n 法语）。
- 记录在案的裁决：HEAD 环用 baseAlpha 模式；merge 环比 head 环优先；边线宽合成 `max(1, lineWidth - (isMerge?1:0)) + (isHeadEdge?1:0)`；切档不改写 showAuthorColumn 存储值（rich 仅渲染覆盖）；切档走 setZoom 同款锚定路径。
- 目验要点：工具栏 Export 右侧新增 Density 按钮（Compact/Standard/Rich 三档）；切档后视口保持同一批行；rich 档下 Columns 菜单 Author 勾选且禁用（提示 "Forced by Rich density"）；大仓库滚动 + 悬停泳道聚焦 + merge 行徽章。

### S5a 实施状态（2026-12-10）

- **实现完成，待打包目验**。S5 拆三片：S5a = P1-1 + P1-2（本状态节），S5b = P1-3 + P1-4，S5c = P1-5 乐观 UI。设计定稿见 `docs/superpowers/specs/2026-12-10-p1-s5a-refresh-pipeline-design.md`，实施计划见 `docs/superpowers/plans/2026-12-10-gitcraft-p1-s5a-refresh-pipeline.md`。
- Task 1–3 全绿：typecheck 0 错、全量测试 7193/7193（355 文件，基线 7184 + 新增 9）。
- 提交：`cf57619`（设计 + 计划）→ `1a60c00`（P1-1 窄刷新）→ `c064090`（P1-2 并行化）。
- **P1-1 窄刷新**：dock 的 `@file-edited`/`@status-changed` 从完整 handleRefresh 改接 `refreshWorkingTreeState()`——真 trailing 去抖 300ms（对齐 gn-file-status `STATUS_REFRESH_DEBOUNCE_MS`），安静后派发既有 `status-refresh` 窗口事件（gn-file-status 已监听此通道、带序列守卫），仅 1 次 `get_status`。open_repository / get_remotes / 图全量重走 / 搜索索引 / autofetch 全部跳过。**stage 一个 hunk 的刷新开销：5+ 无关 IPC + 全量图重走 → 1 次 get_status**。
- **P1-2 handleRefresh 并行化**：图重走 / 搜索索引 / get_remotes / autofetch 探测均不消费 openRepository 的结果，全部提前并行启动；`repository-refresh` 派发仍等 open + remotes 落定（Promise.all）。搜索索引目标从「await 后重读 activeRepository」改为捕获路径（path-pin 修正——tab 切换中途不得打到新仓库）。store 写守卫 / 错误 toast / refreshInFlight / refreshQueued 合并逐字保留。
- 剩余小尾巴：S5b（P1-3 命令面板缓存 + P1-4 stage 去重，注：P1-1 落地后 P1-4 语义需重新评估——watcher 与显式 status-refresh 可能已合一）与 S5c（P1-5 乐观 UI）另开切片；`@git-identity-changed` / `@jira-config-changed` 过度挂钩清理择机。
- 目验要点：大仓库（vscode，22k 文件）stage 一个 hunk/文件，对比文件列表更新速度；右面板隐藏时 stage，确认标签页脏点仍更新（watcher badge hydration 路径覆盖）。

### S5b 实施状态（2026-12-11）

- **实现完成，用户验收通过**。S5b = P1-3（命令面板缓存）+ P1-4（stage 去重），纯性能片、无 UI 变更。设计 `47f858b`、计划 `e4a7a38`（`docs/superpowers/specs/2026-12-11-s5b-palette-cache-stage-dedup-design.md` / `docs/superpowers/plans/2026-12-10-s5b-palette-cache-stage-dedup.md`）。
- Task 1–4：`e5d6e77`（trackedFilesCache：maxSize 16 / TTL 2min，收口在 `listTrackedFiles`；执行期裁决——空结果不缓存）→ `588689f`（handleRefresh 失效钩子）→ `a756dc8`（面板 branches 读 store + 空回退 IPC，保留既有守卫与失败 toast）→ `d5f0979`（防抖回调内 `statusCleanSeq === statusDirtySeq` 跳过加载）。
- **插曲（用户验收期间报 bug，独立切片修复）**：pull 期间左面板 Working Copy 树 discard「不会生效」/右面板「无法选择」——根因为左侧菜单漏接共享锁观测（dead control）；同 commit 统一三处分歧：锁期间置灰（RefLockController）、冲突文件路由合并编辑器、确认框抽共享 `utils/discard-confirm.ts`（尊重 confirmBeforeDiscard + untracked 永久删除文案）。修复 `2db4c3c`，新测试 8 例（6 红→8 绿）。
- 验证：全量 **7240/7240**（基线 7232 + 8）、typecheck 0 错、NSIS 静默安装（gitcraft.exe 1:21），用户验收通过。
- 剩余：S5c（P1-5 乐观 UI）另开切片；S5a 目验要点与 `@git-identity-changed` / `@jira-config-changed` 过度挂钩清理仍择机。
- 审查后续项（`0d254ed..f6ced7b` 审查，Ready to merge，无 Critical/Important）：gn-file-tree 自身的 watcher 防抖 `load()` 无条件走完整 `getStatus`——左侧 stage 一个文件仍付两次 status walk（d5f0979 只在右侧修了同款）；若后续做 S5c 可顺手把 dirty/clean 序列去重同款接到左侧。**→ 已于 S5c 完成（`b4b43d3`）**：左侧接入同款 `treeDirtySeq`/`treeCleanSeq` 去重，左树 stage 一个文件降为 1 次 status walk。

### S5c 实施状态（2026-12-11）

- **实现 + 装机目验完成，切片收官**。S5c = P1-5（乐观 UI 打底）：stage/unstage 全部入口先翻转本地数组、IPC 同发；成功静默对账，失败 toast + 守卫式重载回滚。设计定稿见 `docs/superpowers/specs/2026-12-11-p1-s5c-optimistic-stage-unstage-design.md`，实施计划见 `docs/superpowers/plans/2026-12-11-p1-s5c-optimistic-stage-unstage.md`。用户已按 spec §5 清单装机验收通过（2026-12-11）。
- Task 1–4：`fc8877f`（右面板单文件 + `optimisticallyMove` helper，T1a–T1h）→ `7406360`（右面板其余 8 入口：目录/多选/右键/Stage All，T2a–T2i）→ `7323817`（左树 `optimisticallyFlip` + `runMutation` flip 参数，T3a–T3e）→ `b4b43d3`（左树 watcher dirty/clean 同款去重，T4a–T4c，消除上节在案双拉）。
- **审查后续（fresh reviewer，范围 `e8a33fc..b64649f`，结论 With fixes → 已修）**：Important #1 = 左树 unstage 方向部分暂存合并失效出重复行——后端同路径 staged 条目先于 unstaged 输出（`staging.rs:45-50`），`retained` 只查部分构建的 `next` 会漏目标侧；改查完整 `this.entries`（`9a16a28`，T3f 红测试复现 + T3g 守卫）。Minors（`ba989d4`）：合并目标为 renamed 时不再被覆写改标（renamed 永不改标，D1；T1i/T3h）；树失败回滚 load 加 repoPath 守卫（对齐右面板）；树测试文件补 lint-disable。
- **残留（接受）**：部分暂存合并的「保留 entry 覆写翻转后 status」在目标侧非 renamed 时仍可能瞬时改标（如 staged `new` + unstaged `modified` 合并后短暂显示 M，服务器真值 A，对账自愈）——renamed 变体已被守卫关闭；两个 helper（右面板双数组 / 树扁平表）各自编码同一套 D1/D2 规则、合并策略微妙不同，正是 #1 藏身处——后续切片若触及任一侧，考虑把逐条目翻转规则抽成共享纯函数。
- **关键裁决（方案 A）**：点击即翻转 + IPC 同发；成功路径复用既有 `loadStatus` 静默对账（零新增 IPC）；失败路径 toast + 守卫式重载（`if (this.repositoryPath === repoPath)`）回滚。翻转规则 D1/D2：stage `untracked→new`、unstage `new→untracked`；**renamed 双向一律不翻转**（走慢路径对账）；conflicted 跳过（stage 入口路由合并编辑器，既有语义不变）；翻转副本按 path 序插入目标数组；部分暂存合并覆写、不产生重复行。
- **左树（spec D6）**：无 store 镜像、无 dirty bump、无 status-changed 消费者——`optimisticallyFlip` 只动扁平 `entries`；`runMutation` 第三参数 `flip` 在 IPC 之前调用，失败分支仅在传入 flip 时重载回滚。
- **验证**：全量 **7249/7249**（切片基线 7220 + 新增 25 + 审查修复新增 4）、typecheck 0 错、变更文件 eslint 0 错 0 警。
- 目验要点（spec §5 清单）：右面板单文件/目录/多选/右键/Stage All 翻转即时性；untracked `?`→`A`；部分暂存不重复行；失败回滚 + toast；renamed 走慢路径；conflicted 路由不变；左树右键翻转；大仓库点验无卡顿。

### S4a 实施状态（2026-12-12）

- **实现完成，待打包目验**。S4 拆两片先行：S4a（视觉基调统一）+ S4b（Working Copy Tower 化，Task 5–10 进行中）；S4c/S4d 挂起。设计定稿见 `docs/superpowers/specs/2026-12-11-p1-s4-visual-and-working-copy-design.md`，实施计划见 `docs/superpowers/plans/2026-12-12-p1-s4-visual-and-working-copy.md`。
- Task 1–3：`d0b5a0a`（设计 + 计划，BASE）→ `fd07c6c`（Task 1：中性主题调色板 `desaturateLanePalette`/`LANE_COLORS_BASE` + theme 新字段 messageColor/avatarBg + tokens.css 换值 `--color-accent` #2e86eb，暗色同步）→ `5ae9dba`（Task 2：canvas 行换肤——message 回白、头像中性、refs 中性 pill（HEAD 唯一 accent）、lineWidth 2→1 同步组件与测试）→ `9001029`（Task 3：工具栏图标化——16 处测试查询锚点改 aria-label、六按钮去文字 + aria-label、激活态 accent tint；chrome 分组头降调 uppercase/.04em/secondary、计数 muted、右面板 tab active 改 accent）。
- **裁决记录**（ledger）：Task 3 计划 Files 列 app-shell.ts 但其无分组头样式块，实改 gn-left-panel/gn-detail-dock/gn-right-panel 三组件；「列表选中行 accent tint」在三 chrome 组件无既有选中行锚点，随 S4b WC 视图落地。
- 验证：全量 **7254/7254**（切片基线 7249）、typecheck 0 错、变更文件 eslint 0 错 0 警。
- 目验要点：图谱泳道低饱和、HEAD pill 为唯一 accent；工具栏纯图标 + 悬停 title；分组头小灰字大写；右面板 tab active 蓝色。

### S4b 实施状态（2026-12-12）

- **实现完成，待打包目验**。Working Copy Tower 化（计划 Task 5–10）：`6706eb1`（Task 5：左面板 History/Working Copy 双段切换 + localStorage `gitcraft-center-mode` 持久化（非法值钳制 'graph'）+ shell `centerMode` state，`.center-panel.center-wc` 以 display:none 隐藏 graph-area/右面板/dock（不卸载）+ 条件渲染 `<gn-working-copy-view>`）→ `bd5666a`（Task 6：composer bar——只读分支行 + subject 输入（空/whitespace 禁用 Commit）+ Stage All（仅 unstaged 非 conflicted）+ Commit（create_commit，成功清 subject + 派发 `wc-committed`/`status-refresh` 双事件））→ `4d516c2`（Task 7：文件表格——STAGED/CHANGES/UNTRACKED 三分组 + 计数、字母徽章 A/M/D/R/C/T/U/!、checkbox 选择 + 批量 Stage/Unstage（剔除 conflicted，Review Focus #4）、行点击派发 `wc-file-selected`）→ `554b772`（Task 8：右 diff 列——文件头 + chunk meta 行 `N chunks, X insertions, Y deletions`（单复数正确、0 取复数）+ 嵌入 `gn-diff-view`，消费 `getFileHunks`，path-pin 防串台）→ `d358b30`（Task 9：shell 接线——window `wc-committed` → 窄刷新（300ms debounce `status-refresh`）+ 既有全量刷新（handleRefresh：图谱重载/分支/远端）；WC 视图监听 `status-refresh` 响应外部 staging 变化）。
- **裁决记录**（ledger）：Task 5 app-shell 布局由 activeRepository 守卫，测试 harness 直设该属性；Task 9 计划 Files 列未含 WC 视图，但窄刷新消费端落 WC 视图 `status-refresh` 监听（harness 中右面板无 store 路径不取数；且 WC 视图本就应响应外部 staging）；window 监听器用箭头类字段（this===window）。
- 验证：wc-view **15/15**、center-mode **6/6**；全量回归 **7281/7281**（364 文件，0 败）；typecheck 0 错、变更文件 eslint 0 错 0 警。
- 目验要点（spec §4 四要点）：Working Copy 模式 = composer（分支 + subject + Stage All/Commit）+ 三分组文件表 + 右 diff 列；模式切换持久化且往返不重开仓库；提交后图谱/文件列表刷新；批量操作剔除 conflicted。

### Tower 化 S5a 实施状态（2026-12-12）

- **实现完成，待打包目验**。S5 全量 Tower 化（默认态收敛）拆三片：S5a = 左栏导航树（吸收 S4c）+ 四值中心区；S5b = 右面板退场 + Stashes/PR 中心视图收尾；S5c = chrome 收敛（吸收 S4d）。设计定稿见 `docs/superpowers/specs/2026-12-12-p1-s5-towerify-design.md`，实施计划见 `docs/superpowers/plans/2026-12-12-p1-s5-towerify.md`。注意：本节「Tower 化 S5a」与 §6 的「S5a（IPC 审计）」为不同切片。
- Task 1–2：`f9bbf7a`（Task 1：gn-left-panel 重做为 Tower 式导航树——Workspace 四模式入口（Working Copy/History/Stashes/Pull Requests，`.tree-mode` + `mode-change` 四值 detail）、History 可展开子节点（Branches/Tags/Remotes + 当前分支只读行读 store）、「更多」组默认收起（Worktrees/Submodules/Git Flow）、底部 Settings 节点派发 `open-settings`；展开记忆新 per-repo 键 `gn-sidebar-tree-expanded`（默认 `['history']`），旧键 `gn-sidebar-expanded` 读取忽略；S4b 双段按钮移除；单模板位置规则保留——折叠/空态 body 只 CSS 隐藏不拆）→ `bfaa846`（Task 2：shell `centerMode` 四值白名单（非法存储值/非法事件钳制 'graph'），非 graph 模式加 `.center-hidden-graph`（graph-area/dock display:none 不卸载，working-copy 保留旧 `.center-wc` 类名），Stashes/PR 条件挂载中心宿主——stash applied/created/dropped 走 window `repository-refresh` 单通道钉扎 repo，PR 宿主 `.expanded=true` 懒加载触发；aside 接 `open-settings` → `dialogs.open('settings')`，左面板绑定传四值 centerMode）。
- **偏差记录**：spec §1.3 原「Stashes/PR 中心视图 S5b 建」提前至 Task 2 交付（复用 gn-stash-list/gn-pull-request-list 成本低，避免 S5a 验收期功能空窗）；S5b 验收只复核其在位。模式入口无计数徽章（既定决策），stash/PR 的 count-changed 事件无 shell 侧消费者、不接线。
- **裁决记录**（ledger）：`expect(<live HTMLElement>).to.be.null` 失败时 chai/mocha 序列化 DOM 循环引用挂死浏览器——测试缺席断言一律布尔化；gn-branch-list 加载后把 HEAD 分支镜像回 store，「无分支」测试须 mock 空分支列表；旧 CSS `.center-wc .right-panel` 为死选择器（right-panel 是 center-panel 兄弟非后代，结构上永不匹配）删除无行为变化。
- 验证：全量回归 **7263/7263**（364 文件，0 败；基线 7281 − 旧左面板 50 例 + 新树 26 例 + center-mode 净增 6 例，净 −18 对账吻合）；typecheck 0 错；变更文件 eslint 0 错 0 警。
- 目验要点（spec §5 S5a）：左栏是导航树不是分区墙；模式入口切换中心区；Branches/Tags/Remotes 展开可用且记住状态；Worktrees/Submodules/Gitflow 默认收起；模式往返不丢图谱状态；双段按钮已消失。

### Tower 化 S5b 实施状态（2026-12-12）

- **实现完成，待打包目验**。S5b = Task 4–9：analytics/commit 面板迁 dialog（Task 4–5）、dock 提交详情头部 + notes（Task 6）、WC 视图行级 ⋮ 菜单（Task 7）、右面板删除与重接线（Task 8）、收官（Task 9）。提交：`640e977` / `c566f2d` / `714909c` / `15b591b` / `01e7c53`。
- Task 4–5：analytics 与 commit 面板离开右面板常驻位，改 `dialogs` 承载（命令面板 + 原生菜单唤出）；amend 手势在派发 `trigger-amend` 前先挂载面板（监听器注册先于派发的时序契约保留）。
- Task 6：gn-commit-details 入驻 detail dock 头部——`mode='commit'` 且 commit 非空时渲染作者/父提交/notes；dock 永不派发 window 事件、repositoryPath 变化同步清列表的硬规则保留。
- Task 7：WC 视图行级 ⋮ 菜单（staged→Unstage；unstaged 非 conflicted→Stage+Discard；conflicted→仅 Open/Reveal）；discard 全配方（repoPath 先捕获 + ref-lock + confirmDiscard）；Escape 经 `isTopOverlay` 门控（eslint 自定义规则强制）。
- Task 8（右面板退场）：`gn-right-panel.ts` 删除；aside/`.right-panel` CSS/右 resize 分支/`gn-right-panel-visible` 持久化（读取忽略、不迁移）全退；Ctrl+J、toggle-right-panel 菜单项（原生 + web）、palette 条目同删（不留死菜单）。重接线：①s/u 快捷键与 palette Stage/Unstage All 改走 `dispatchToWorkingCopy`——必要时切 working-copy 模式后直调 WC 视图新公开方法 `stageAll()/unstageAll()`（先 loadStatus 取新鲜列表、剔除 conflicted 带 warning toast，照旧 gn-file-status 配方；window 广播通道死亡）；②dock 接管提交浏览——mode/commitOid 由 selectedCommit 驱动（Task 6 头部旗标落地），select-commit/show-file-history/copy-sha 移挂 dock 宿主（composed 穿透）；③徽章水合无条件化（shell 成唯一 store 镜像源）。**存量 bug 修复**：gn-working-copy-view 自 S4b 起从未被 side-effect import——生产 bundle 中 WC 面板标签永不升级（红测试捕获，app-shell 补静态 import 钉住升级断言）。gn-file-status 保留为孤儿组件（计划 Files 清单仅删面板宿主）。
- 验证：新退休测试 7 例；受影响 12 套件 312/312；全量回归 **7287/7287**（365 文件，0 败）；typecheck 0 错；变更文件 eslint 0/0；cargo menu 13/13。
- 目验要点（spec §5 S5b）：右面板消失、中心区加宽；Working Copy 视图无损（composer/文件表/diff 列/行级 ⋮ 全可用）；s/u 快捷键与 palette Stage/Unstage All 正常且自动切到 WC 视图；Stashes/PR 中心视图在位；图谱选提交 → dock 头部显示该提交元数据 + 文件列表；notes 可编辑；analytics/commit 面板经命令面板或菜单唤出；View 菜单无「Toggle Right Panel」残留。

### Tower 化 S5c 实施状态（2026-12-12）

- **实现完成，待打包目验；S5 全片收官**。S5c = Task 10–12：状态栏瘦身（Task 10）、工具栏 ≤4 图标（Task 11）、收官（Task 12）。提交：`1d9b6f5` / `8082a70`（D3 补漏）/ `581a5e4`。
- Task 10（状态栏瘦身）：footer 只留仓库事实——repo path + remote ahead/behind 徽章；`gn-context-dashboard` 挂载与 8 个事件接线删除，孤儿 handler `handleRefreshAccount` 随之删除（`openIntegrationStandalone`/`handleManageAccounts` 有 welcome/integration dialog 消费者保留）。账号界面归位 Settings → Profiles & Accounts → profile manager（shell 路由由新测试钉住）。gn-context-dashboard 组件 + 两测试套件保留为孤儿（S5b gn-file-status 先例）。补漏 `8082a70`：ref-context-menu 集成测试直调已删 handler 的 D3 块删除（刷新配方由 unified-profile.service.refresh-user.test.ts 服务级钉住）。
- Task 11（工具栏 ≤4）：常驻图标收敛为 Open Repository / Search / Command Palette / Settings；Clone / Init / Workspaces / Keyboard Shortcuts 退场——Clone/Init 本就有 File 菜单路由到 toolbar 自身 handler（只删图标不删代码路径），Keyboard Shortcuts 归 Help 菜单 + `?` 键，Workspaces 新增 View → Manage Workspaces 菜单项**走 palette 的 `workspaces` 命令 action 单一动作源**（计划提的 MenuShellActionId 扩展为此跳过，避免第二实现漂移）。孤儿 dispatcher（handleOpenShortcuts/handleOpenWorkspaceManager）与 shell 绑定同删。
- Task 12（收官）：全量回归 **7290/7290**（366 文件，0 败）；typecheck 0 错；eslint 0/0；契约 77/77（menu-contract rs↔web 一致）；cargo menu 13/13。
- 目验要点（spec §5 S5c）：状态栏只剩仓库信息（repo path + ahead/behind，无仪表盘）；工具栏常驻图标 ≤4；低频动作经原生菜单可达（File → Clone/New、View → Manage Workspaces、Help → Keyboard Shortcuts）；Settings 聚合可用（Profiles & Accounts 开 profile manager）。
- **S5 全片收官**：S5a（导航树 + 四值中心区）/ S5b（右面板退场 + dialog 化 + dock 提交浏览）/ S5c（chrome 收敛）三片全部实现并提交；whole-branch final review（70b9760..78250a4）裁定 With fixes——Critical 0、Important 1（dock 的 githubOwner/githubRepo 写死空串致 Linked Issues 静默回归，已修：dock 恢复 detectGitHubRepo 配方，commit `e19152a`，全量回归 7293/7293）、Minor 3（过期注释/末行换行已修并入；WC 行菜单底边翻转记为后续 polish 项——P1-6 片已了结，见下节）。

### P1-6 清理片实施状态（2026-12-12）

- **实现完成**。IPC 审计（§6 附录 A）最后一项遗留「P1-6 清理」落地，并入 S5 review Minor #3。设计 `docs/superpowers/specs/2026-12-12-p1-6-cleanup-design.md`，计划 `docs/superpowers/plans/2026-12-12-p1-6-cleanup.md`。提交：`7de85a4` / `9d0e212` / `51c868d` / `c38db4d`。
- 删除：`fileContentCache`/`diffCache` 死缓存（cache.service.ts 定义 + 失效/清空接线；其余 4 缓存有消费者保留）；`invokeCommands` 死批处理器（tauri-api.ts + ipc-contract INVOKE_IDENTIFIERS/fixture 同步，allowlist 条目保留——invokeCommand 内部转发仍命中）；`pty_list` 死后端命令（commands/pty.rs + lib.rs 注册；`PtySessionInfo` 与 `PtyRegistry::list()` 保留——pty_spawn 返回类型 + 4 处 Rust 单测使用）。契约计数 548 前端/548 backend（pty_list 即原唯一死差）。
- 修复：WC 行菜单视口钳制（review Minor #3）——`updated()` 钩子 + `clampRowMenuToViewport`（直接写 DOM 防更新循环，margin 8px，双轴钳制，复用 gn-branch-list 配方）；红测试把 ⋮ 按钮钉在视口右下角四边断言。
- 验证：全量回归 **7294/7294**（366 文件，0 败）；typecheck 0 错；eslint 0/0；ipc-contract 15/15；cargo menu 13/13；cargo test pty 112/112。
- **整片审查**（4c2ab8b..387fae6，抽验全过 + headless Chromium 几何复现）：Critical 0、Important 1、Minor 0。Important = WC 行菜单水平钳制公式差一个菜单宽度（translateX(-100%) 下渲染右缘 == style.left，写 `r.left + dx` 实际平移 `dx − width`；源头为计划草稿缺陷，四边 containment 断言测不出）——已修 `e3d1030`：改 `r.right + dx` + 测试补精确钳制目标断言（红 180px 偏差→绿），全量 7294/7294。修复后重建装机与 HEAD 一致。

### Tower Focus 布局片实施状态（2026-12-12）

- **实现完成**（待用户验收）。动机：对照 Tower 截图，「关注文件修改时 diff 要占最大篇幅，而非被图谱统治」。设计 `docs/superpowers/specs/2026-12-12-tower-focus-layout-design.md`，计划 `docs/superpowers/plans/2026-12-12-tower-focus-layout.md`。
- 三处改动：① 默认落点 `graph` → `working-copy`（仅无存储值时；存量存储值仍优先）；② 详情 dock 从图谱下方移为 `.main-content` 右侧全高列（`detailDockWidth` + 新键 `gn-detail-dock-width`，默认 360/钳制 240–640；resize 翻转为水平拖，向左拖 = 加宽；仅 graph 模式可见，display:none 不卸载；旧键 `gn-detail-dock-height` 随改名退场）；③ 左列 Remotes 从 History 子节点移为底部独立分区（"Remote" 组标签，与顶部 "Workspace" 同款）。
- 测试环境发现：`expect(DOM元素).to.be.null` 失败时 chai 序列化元素会挂死测试浏览器（确定性复现）——断言一律用布尔风格 `expect(x === null, msg).to.be.true`（gn-left-panel 测试已记注释）。
- 提交：`202da23`（默认落点）/ `0d0b201`（dock 右列）/ `bc58434`（Remotes 分区）。
- 验证：全量回归 **7302/7302**（366 文件，0 败，含审查修复新增 4 测试）；typecheck 0 错；eslint 0/0；死键 `gn-detail-dock-height` grep 归零。整片审查（a2940fb..f848983）With fixes → 修复闭环：dock 列 `flex-shrink: 1; min-width: 240px` 让位机制（OS 最小窗口残余由左面板吸收，记裁决）+ `.dock-files` 收缩/`.dock-content` 80px 地板 + 双缝/注释/文档清理。

## 8. 法律红线（延续）

- gitnado MIT LICENSE + Copyright (c) 2025 Ben Hegarty + NOTICE 保留。
- 不复制 Tower 图标/美术/文案原文；视觉还原只用自绘/开源素材。
- 界面文案英文（i18n 契约：msg 源 + fr.xlf + bundle 三同步）。