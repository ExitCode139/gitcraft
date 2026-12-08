# P1-S2 侧栏树 Tower 化 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 左栏升级为 Tower 式分组体系：新增 Working Copy（变更文件树）/ Remotes / Submodules 分组，多开折叠 + 按仓库记忆，右键操作映射现有能力。

**Architecture:** 三个新独立组件（`gn-file-tree`、`gn-remote-list`、`gn-submodule-list`）挂进 `gn-left-panel` 的分区骨架；`gn-left-panel` 撤互斥展开、加按仓库持久化；app-shell 只在左栏 `<aside>` 上补两个对话框打开绑定。零 Rust 改动。

**Tech Stack:** Lit 3 + TypeScript + web-test-runner（Chromium）；Tauri 2 IPC 走既有 `invokeCommand` 封装。

**Spec:** `docs/superpowers/specs/2026-12-08-p1-s2-sidebar-tree-design.md`（已批准；Working Copy = 变更文件树而非全量树）

## Global Constraints

- Windows PowerShell：一律 `npm.cmd` / `npx.cmd`（执行策略禁 .ps1）。
- TDD：每任务先红后绿；每任务独立提交；提交身份已配置（GitCraft Dev）。
- 界面文案英文**纯字面量**（左栏现有惯例；i18n 契约只钉 msg() 文件——本计划**不得新增 msg() 调用**，否则触发三方集合同步）。
- 不新增 git 能力、不改 Rust；破坏性操作走 `showConfirm`（`services/dialog.service.ts`）。
- 刷新事件必须带 `source: 'sidebar-panel'`（护栏 5，防回环）。
- 左栏 `.hidden` 只隐藏不卸载（护栏 1）：新组件不得依赖挂载时序做关键初始化。
- 单模板位置原则：分区容器只写一处模板，空态用 `display:none` 隐藏 body（gn-left-panel L244-251/L286-292 注释教训：两个模板位置会让 lit 重建子组件、销毁内嵌对话框）。

## Review Focus

- localStorage 存了损坏/半截 JSON → 必须回落默认展开集，不能白屏或抛错。（Task 1 测试钉住）
- 切换仓库 → 展开状态按仓库隔离，不串台。（Task 1）
- 干净仓库（无变更文件）→ Working Copy 分组仍在、显示空态占位。（Task 2）
- `get_submodules` 失败或空 → Submodules 分组整体隐藏，不渲染残缺头。（Task 4/5）
- 树内 stage/unstage/discard 后 → 发 `repository-refresh` 且带 `source: 'sidebar-panel'`，不回环。（Task 2）

---

### Task 1: 多开折叠 + 按仓库展开记忆

**Files:**
- Modify: `src/utils/panel-persistence.ts`（新增 `loadJson`/`saveJson`）
- Modify: `src/utils/__tests__/panel-persistence.test.ts`（如存在则追加；不存在则新建）
- Modify: `src/components/sidebar/gn-left-panel.ts`（L161、L419-440）
- Test: `src/components/sidebar/__tests__/gn-left-panel.test.ts`

**Interfaces:**
- Consumes: 现有 `loadNumber/saveNumber/loadBoolean/saveBoolean`。
- Produces:
  - `panel-persistence.ts`: `loadJson<T>(key: string, fallback: T): T`、`saveJson(key: string, value: unknown): void`（try/catch 包裹，解析失败/非对象回落 fallback——与现有四个函数同防御风格）。
  - `gn-left-panel.ts` 内部约定（后续任务沿用）：分区 id 全集 `['working-copy','branches','tags','stashes','remotes','submodules','worktrees','pull-requests','gitflow']`；存储键 `gn-sidebar-expanded`，值为 `Record<string, string[]>`（仓库路径 → 展开分区 id 数组）；无记录时默认 `['branches']`（本任务先维持现状默认，Task 5 接入新分区后再改为 `['working-copy','branches']`）。

- [x] **Step 1: 写失败测试**

`panel-persistence.test.ts` 追加：
- `loadJson` 返回解析值；键不存在返回 fallback；坏 JSON（`'{'`）返回 fallback；解析出 `null`/标量返回 fallback。
- `saveJson` 写入可被 `loadJson` 读回；storage 抛错时不抛异常。

`gn-left-panel.test.ts`：
- 改钉多开行为：现有用例 `'expanding a secondary section auto-collapses other secondary sections while keeping branches open'`（L181）**替换**为 `'expanding two secondary sections keeps both open'`（点开 tags 再点开 stashes，两个 header 都无 `collapsed` class，branches 仍开）。
- 新增：展开 tags → `localStorage['gn-sidebar-expanded']` 含该仓库路径与 `'tags'`；重载组件（remove + re-fixture）后 tags 仍展开。
- 新增：仓库 A 展开 tags、仓库 B 无记录 → B 用默认集（repositoryStore mock 切路径）。
- 新增：存储写坏 JSON → 组件正常渲染默认展开集。

- [x] **Step 2: 跑测试确认失败** — Run: `npx.cmd web-test-runner "src/utils/__tests__/panel-persistence.test.ts" "src/components/sidebar/__tests__/gn-left-panel.test.ts"` → FAIL（loadJson 未定义 / 互斥仍在）

- [x] **Step 3: 实现** — `panel-persistence.ts` 加两函数；`gn-left-panel.ts`：删 `SECONDARY_SECTIONS` 常量与 `toggleSection` 的互斥分支（L427-440 改纯增删）；`connectedCallback` 里按当前仓库路径 `loadJson('gn-sidebar-expanded', {})` 取该仓库数组初始化 `expandedSections`（无记录默认 `['branches']`）；`toggleSection` 每次变更后 `saveJson` 整个 map；`repositoryStore.subscribe` 切仓库时按新路径重取（无记录回落默认）。

- [x] **Step 4: 跑测试确认通过** — 同上命令 → PASS；再跑 `npx.cmd web-test-runner "src/components/sidebar/__tests__/*.test.ts"` 回归侧栏全部测试

- [x] **Step 5: 提交** — `git commit -m "feat(sidebar): independent section expansion with per-repo memory"`

---

### Task 2: gn-file-tree 组件（Working Copy 变更文件树）

**Files:**
- Create: `src/components/sidebar/gn-file-tree.ts`
- Test: `src/components/sidebar/__tests__/gn-file-tree.test.ts`

**Interfaces:**
- Consumes: `gitService.getStatus(path): Promise<CommandResult<StatusEntry[]>>`（`services/git/repository.ts` L347，经 `services/git.service.ts` 命名空间导出）；`StatusEntry { path, status, isStaged, isConflicted }`（`types/git.types.ts` L265）；`showConfirm`（`services/dialog.service.ts`）；`showToast`（`services/notification.service.ts`）。
- Produces（Task 5 依赖）:
  - `<gn-file-tree .repositoryPath=${string}>`
  - 事件 `file-selected`：`CustomEvent<{ file: StatusEntry }>`，bubbles+composed（app-shell `handleFileSelected` L4768 直接消费）
  - 事件 `@submodule`无；操作成功后自行派发 window `repository-refresh`（detail `{ source: 'sidebar-panel', repoPath }`）并重读 status。

分组语义（钉死，测试引用）：
- **Staged Changes**：`isStaged && !isConflicted`
- **Untracked Files**：`!isStaged && status === 'untracked'`
- **Changes**：其余（含 conflicted，条目带 `C` 徽章）

- [x] **Step 1: 写失败测试**（mock `__TAURI_INTERNALS__.invoke`，`get_status` 返回造数据；模式参照 `gn-tag-list.test.ts`）
  - 三组渲染：staged/unstaged/untracked 各归其位，conflicted 进 Changes 带徽章。
  - 层级：`src/a/b/deep.ts` 渲染目录节点 `src/`、`a/`、`b/` 可折叠（默认展开）；点目录节点收起后文件行消失。
  - 空态：`get_status` 返回 `[]` → 三个分组头仍在 + 文案 `No changes`。
  - `file-selected`：点文件行派发，`detail.file.path` 正确。
  - stage：右键菜单项 Stage → invoke `stage_files`；成功后重发 `get_status` 且派发 `repository-refresh`（断言 detail.source === 'sidebar-panel'）。
  - discard：弹 `showConfirm`（mock dialog.service 不可行则断言 invoke 前有确认调用记录——按 gn-file-status 既有测试模式），确认后 invoke `discard_changes`。
  - `get_status` 失败 → 渲染错误占位，不白屏。

- [x] **Step 2: 跑测试确认失败** — Run: `npx.cmd web-test-runner "src/components/sidebar/__tests__/gn-file-tree.test.ts"`

- [x] **Step 3: 实现** — 独立组件，样式走 `sharedStyles` + 左栏分区同款字号/缩进；目录节点从 `path.split('/')` 构建；右键菜单复用 `.context-menu`/`.context-menu-item` 类名惯例（参照 `gn-tag-list.ts` 内建菜单）；stage/unstage 直接 `gitService.stageFiles/unstageFiles`，discard 先 `showConfirm`；每个变更操作后 `this.load()` + window `repository-refresh`。组件不订阅 watcher（gn-file-status 已负责刷新链路，避免双订阅）。

- [x] **Step 4: 跑测试确认通过** → PASS

- [x] **Step 5: 提交** — `git commit -m "feat(sidebar): working-copy file tree component"`

---

### Task 3: gn-remote-list 组件（Remotes 分组）

**Files:**
- Create: `src/components/sidebar/gn-remote-list.ts`
- Test: `src/components/sidebar/__tests__/gn-remote-list.test.ts`

**Interfaces:**
- Consumes: `gitService.getRemotes(path): Promise<CommandResult<Remote[]>>`（`Remote { name, url, pushUrl }`）；`gitService.fetch({ path, remote })`（`services/git/remotes.ts` L137，注意其内部会做网络门控与 token 解析，**不要**绕过）；`gitService.pruneRemoteTrackingBranches(repoPath, remote?)`（同文件 L1339）。
- Produces（Task 5 依赖）: `<gn-remote-list .repositoryPath=${string}>`；事件 `manage-remotes`（bubbles+composed，app-shell 绑定后 `dialogs.open('remotes')`）。

- [x] **Step 1: 写失败测试**
  - 列表渲染 `origin`/`upstream` 名字 + url。
  - 右键 origin → 菜单含 Fetch / Prune / Manage Remotes…三项。
  - Fetch → invoke `fetch`（经 gitService.fetch，mock 断言 command 名与 `remote: 'origin'`）。
  - Prune → invoke `prune_remote_tracking_branches`，args `{ path, remotes: ['origin'] }`（经封装则断言封装效果：invoke command 名正确即可）。
  - Manage Remotes… → 派发 `manage-remotes`。
  - `get_remotes` 失败/空 → 空态文案 `No remotes`，不白屏。

- [x] **Step 2: 跑测试确认失败** → Step 3 实现（模式同 Task 2：connectedCallback 加载、`.context-menu` 惯例、成功后 window `repository-refresh` 带 source）→ Step 4 PASS

- [x] **Step 5: 提交** — `git commit -m "feat(sidebar): remotes group component with fetch/prune"`

---

### Task 4: gn-submodule-list 组件（条件分组）

**Files:**
- Create: `src/components/sidebar/gn-submodule-list.ts`
- Test: `src/components/sidebar/__tests__/gn-submodule-list.test.ts`

**Interfaces:**
- Consumes: `gitService.getSubmodules(path): Promise<CommandResult<Submodule[]>>`（`services/git/remotes.ts` L474；`Submodule { name, path, url, headId, status }`）。
- Produces（Task 5 依赖）: `<gn-submodule-list .repositoryPath=${string}>`；事件 `submodule-count-changed`（`CustomEvent<{ count: number }>`，bubbles+composed——左栏据此隐藏空分组，沿用 tags/stashes 单模板位置模式）；事件 `manage-submodules`（bubbles+composed → `dialogs.open('submodules')`）。

- [x] **Step 1: 写失败测试**
  - 有子模块 → 渲染行（name + status 徽章），派发 `submodule-count-changed` count=2。
  - `get_submodules` 返回 `[]` 或失败 → 派发 count=0，本体渲染空占位。
  - 行点击/菜单 Manage → 派发 `manage-submodules`。

- [x] **Step 2: 跑 → 红** → Step 3 实现 → Step 4 绿

- [x] **Step 5: 提交** — `git commit -m "feat(sidebar): submodule group component"`

---

### Task 5: gn-left-panel 集成 + app-shell 接线

**Files:**
- Modify: `src/components/sidebar/gn-left-panel.ts`
- Modify: `src/app-shell.ts`（左栏 `<aside>` 绑定区 L6290-6303）
- Test: `src/components/sidebar/__tests__/gn-left-panel.test.ts`（扩展）

**Interfaces:**
- Consumes: Task 1-4 的全部 Produces。
- Produces: 分区顺序钉死为 Working Copy → Branches → Tags → Stashes → Remotes → Submodules（条件）→ Worktrees → Pull Requests → Git Flow；默认展开集改为 `['working-copy','branches']`（仅当存储无记录）。

- [x] **Step 1: 写失败测试**（扩展 gn-left-panel.test.ts）
  - Working Copy 分区头存在（标题 `Working Copy`）且位于 Branches 之前；渲染 `gn-file-tree` 带 `.repositoryPath`。
  - Remotes 分区头存在；渲染 `gn-remote-list`。
  - `submodule-count-changed` count=0 → Submodules 分区无 `collapsed` 以外还带隐藏（`display:none` 或等效，测试断言不可见）；count>0 → 可见。
  - Worktrees/PR/GitFlow 移到 Tags/Stashes 之后（断言 DOM 顺序：`gn-stash-list` 在 `gn-remote-list` 之前、`gn-worktree-list` 在 pull-request 区之前）。
  - 无仓库 → 仍显示 `No repository open` 占位（现有用例不破）。
  - app-shell 侧（可放 `src/__tests__/app-shell-sidebar.test.ts` 新建或就近扩展）：派发 composed `manage-remotes` / `manage-submodules` → `dialogs.isOpen('remotes')/('submodules')` 为 true；派发 `file-selected`（detail.file 为 StatusEntry）→ shell 打开 diff（断言 `gn-diff-view` 出现或 dialogs 'diff' 开，按 `handleFileSelected` 实际行为断言）。

- [x] **Step 2: 跑 → 红** → Step 3 实现：左栏模板按钉死顺序插入三个新分区（Submodules 用单模板位置 + count 隐藏 body，仿 Tags L286-303）；每个新分区 header 走既有 `toggleSection`；`gn-file-tree` 的 `file-selected` 与 `gn-remote-list`/`gn-submodule-list` 的 manage 事件在**外层 `<aside>`**（app-shell L6290 起，事件冒泡到这里）补绑定；默认展开集改 `['working-copy','branches']`。Branches 分区**不动**：`gn-branch-list` 已同时拉本地与远程分支（L1151-1159 `getBranches`+`getRemotes`），本地/远程分组已满足 §2，实现时目验确认即可。
- [x] **Step 4: 跑 → 绿** + 回归 `npx.cmd web-test-runner "src/components/sidebar/__tests__/*.test.ts"` 与 `npm.cmd test` 全量
- [x] **Step 5: 提交** — `git commit -m "feat(sidebar): integrate working copy, remotes and submodule groups"`

---

### Task 6: 全量验证 + 打包交付

**Files:** 无新增（验证任务）

- [x] **Step 1:** `npm.cmd run typecheck` → 0 错
- [x] **Step 2:** `npm.cmd test` → 全绿（基线 7051 + 本计划新增；带病不进下一步）
- [x] **Step 3:** `npm.cmd run test:e2e` → 全绿；失败项单跑复核（CPU 争用 flaky 已知）
- [x] **Step 4:** `Get-Process gitcraft -ErrorAction SilentlyContinue` 确认无占用（**有进程先告知用户**）；`$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:LOCALAPPDATA\bin\NASM;" + $env:PATH; npm.cmd run tauri:build`
- [x] **Step 5: 冒烟清单交用户**：左栏顺序 Working Copy → Branches → …；Working Copy 三分组与文件层级；点文件 diff 进详情区；右键 stage/discard；Remotes fetch/prune；多分区同时展开；重启后展开记忆保持；子模块仓库出现 Submodules 分组（无子模块仓库不出现）
- [x] **Step 6:** 更新 `docs/DESIGN-P1.md` §7 S2 状态 + SDD 账本入账（`.superpowers/sdd/` 新目录 `2026-12-08-gitcraft-p1-s2-sidebar-tree`，pwf 或手写均可，中文内容用 write/edit 工具写）
