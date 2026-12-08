# P1-S2 侧栏树 Tower 化 — 设计定稿

> v1.0 · 2026-12-08 · 上游：`docs/DESIGN-P1.md` §2（已批准）· 状态：用户已批准（2026-12-08 会话确认）

## 意图

把左栏从「六个平铺分区」升级为 Tower 式分组体系：可多开折叠、折叠状态记忆、
新增工作副本 / Remotes / 子模块分组，右键操作映射到现有能力。

## 已定决策（用户确认）

1. **Working Copy = 变更文件树**（Tower 行为），不是全量层级树。
   - 数据源复用 `gitService.status`（暂存/未暂存/未跟踪三分组），**零 Rust 改动**。
   - DESIGN-P1 §2 原文「仓库文件层级树 + 新增 listFiles 命令」据此修订；全量浏览留给 diff 区，不做。
   - 不与 `gn-file-status` 耦合（测绘报告 §7 判定：后者与暂存操作强耦合）；新组件独立、只读为主，
     操作事件上抛给宿主（复用现有 shell 处理器）。
   - 组件命名 **`gn-file-tree`**（设计稿原名 `gn-worktree-tree` 与现有 git worktree 列表 `gn-worktree-list` 撞名）。
2. **Remotes 分组**：列远程（`get_remotes` 已有），右键 fetch / prune
   （`prune_remote_tracking_branches` 已有）——**零 Rust 改动**，不新增 git 能力（§2 已定）。
3. **子模块分组**：仅当仓库有 `.gitmodules` 时出现；现有 `gn-submodule-dialog` 能力范围内映射，
   检测不到或无数据则隐藏，不阻塞交付。
4. **多开折叠**：撤掉 `toggleSection` 的互斥逻辑（gn-left-panel L427-440），
   改为各分区独立展开/收起（Tower 行为）。
5. **折叠状态记忆**：按仓库路径持久化展开分区集合（`panel-persistence.ts` 原语，键含仓库路径），
   切仓库不串状态。

## 分组顺序（对齐 Tower）

Working Copy → Branches（本地/远程）→ Tags → Stashes → Remotes → Submodules（条件出现）
→ 保留现有 Worktrees / Pull Requests / Git Flow（Tower 没有但已有能力，排后不删）。

## 护栏（延续 DESIGN-P1 §3 相关条目）

- 左栏 `.hidden` 只隐藏不卸载（interactive-rebase / branch-cleanup / create-branch 宿主在内）。
- 刷新事件沿用 `source: 'sidebar-panel'` 约定，防回环。
- 新增 UI 文案走 i18n 三方集合（msg 源 + fr.xlf + bundle）。
- 破坏性操作（删远程等）走现有确认对话框，不新造。

## 非目标

- 树内拖拽（P2）；远程的新建/编辑/删除 UI（现有对话框已有入口则只加菜单项，不新做对话框）；
- Working Copy 与右栏 `gn-file-status` 的合并（两处并存，S2 只加左栏视图）。

## 留给实现者

任务拆分、TDD 用例、右键菜单组件选型（复用现有 context-menu 模式）、折叠记忆的键格式细节。