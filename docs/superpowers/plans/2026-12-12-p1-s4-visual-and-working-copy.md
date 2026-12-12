# P1-S4 视觉基线统一 + Working Copy Tower 化 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 gitcraft 的视觉基调收敛到 Tower 式单 accent 灰阶（S4a），并新增 Working Copy 模式视图（提交区 + 文件表格 + 右 diff）（S4b）。

**Architecture:** S4a 以 `src/styles/tokens.css` 为令牌单一事实源，canvas 主题经 `getCSSVar` 派生，另加纯函数 `desaturateLanePalette` 收敛泳道色；S4b 新增 `gn-working-copy-view` 组件独占中心区，shell 以持久化的 `centerMode` 切换布局，图谱/dock 用 `display:none` 保活。全部后端能力复用现有命令（`create_commit`/`stage_files`/`unstage_files`/`get_status`/`get_file_hunks`），零新增 Rust 命令。

**Tech Stack:** Tauri 2 + Lit 3 + WebView2；测试 @open-wc/testing + web-test-runner；持久化 `src/utils/panel-persistence.ts`。

**Spec:** `docs/superpowers/specs/2026-12-11-p1-s4-visual-and-working-copy-design.md`（基线截图在 `docs/superpowers/specs/assets/2026-12-11-s4-baseline/`）

## Global Constraints

- UI 文案一律英文；禁止复制 Tower 图标/美术/文案（图标用现有集或通用 SVG）。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`；英文约定式提交。
- TDD：先红后绿；每任务末全量或子集回归 + `npm.cmd run typecheck` + 变更文件 `npx.cmd eslint` 0 错 0 警。
- 全量测试基线 7249/7249（362 文件）；新增数随实现增长。
- 零新增后端命令；非 ASCII 文件禁用 shell 重写，一律 edit 工具逐处改。
- LF→CRLF warning 与 push 的 stderr EXIT 1 为误报，以日志判据为准；打包判据 `Finished 2 bundles`。
- 视觉换肤类改动以既有测试套件保持绿 + 用户真机目验（spec §4）为验收，不写像素测试。

## Review Focus

1. `gitcraft-center-mode` 存了非法值（如 `'banana'`）→ 回落 `'graph'`，不白屏。（Task 5 测试）
2. subject 纯空白 → Commit 按钮 disabled，不发起 invoke。（Task 6 测试）
3. 无 unstaged 文件时 Stage All → disabled，不发起 `stage_files`。（Task 6 测试）
4. 勾选含 conflicted 文件的批量 stage → invoke 参数剔除 conflicted 路径。（Task 7 测试）
5. 模式切换不卸载图谱/dock（保活语义，不重发 `open_repository`）。（Task 9 测试）

---

### Task 1: 泳道降饱和纯函数 + 中性主题默认值（S4a）

**Files:**
- Modify: `src/graph/branch-colors.ts`（新增 `desaturateLanePalette`；导出 `LANE_COLORS_BASE` = 现有 16 色数组）
- Modify: `src/graph/__tests__/branch-colors.test.ts`
- Modify: `src/graph/canvas-renderer.ts`（默认主题：`laneColors` 改用 `desaturateLanePalette(LANE_COLORS_BASE, 0.35)`；新增 `avatarBg`/`messageColor` 字段）
- Modify: `src/graph/__tests__/canvas-renderer.test.ts`
- Modify: `src/styles/tokens.css`（暗色块 :199/:291 两处同步；亮色块 :13-18 镜像结构）

**Interfaces:**
- Produces: `desaturateLanePalette(colors: string[], factor: number): string[]` —— 每通道 `Math.round(c + (0x80 - c) * factor)`，factor 钳制 0..1；`LANE_COLORS_BASE: string[]`；主题对象新字段 `avatarBg: string`、`messageColor: string`。

- [ ] **Step 1: 写失败测试**（branch-colors.test.ts）

```ts
it('desaturateLanePalette mixes toward gray by factor', () => {
  expect(desaturateLanePalette(['#ff0000'], 0)).to.deep.equal(['#ff0000']);
  expect(desaturateLanePalette(['#ff0000'], 1)).to.deep.equal(['#808080']);
  expect(desaturateLanePalette(['#ff0000'], 0.5)).to.deep.equal(['#c08080']);
  expect(desaturateLanePalette([], 0.5)).to.deep.equal([]);
});
```

- [ ] **Step 2: 跑红**：`npx.cmd web-test-runner src/graph/__tests__/branch-colors.test.ts` → FAIL（函数未导出）。
- [ ] **Step 3: 实现** `desaturateLanePalette` + 导出 `LANE_COLORS_BASE`。
- [ ] **Step 4: 跑绿** 同上。
- [ ] **Step 5: 写失败测试**（canvas-renderer.test.ts）：默认主题 `avatarBg === '#2a2d31'`、`messageColor === '#e8eaed'`、`laneColors` 长度 16 且 `deep.equal(desaturateLanePalette(LANE_COLORS_BASE, 0.35))`。
- [ ] **Step 6: 跑红** → FAIL。
- [ ] **Step 7: 实现**：canvas-renderer 默认主题对象（:203/:258 两处）加字段，`laneColors` 走降饱和；`messageColor` 默认等于 `textColor`。
- [ ] **Step 8: 跑绿**：`npx.cmd web-test-runner src/graph/__tests__/canvas-renderer.test.ts src/graph/__tests__/branch-colors.test.ts`。
- [ ] **Step 9: tokens.css 换值**（暗色两块同步）：`--color-accent: #2e86eb`；`--color-text-primary: #e8eaed`；新增 `--color-text-secondary: #9aa0a6`、`--color-text-muted: #6b7075`、`--color-bg-primary: #161719`、`--color-bg-tertiary: #2a2d31`、`--color-border-subtle: #33363b`；`--color-bg-secondary` 暗色改 `#1f2124`。亮色块镜像新增变量（accent 同值，灰阶用亮色中性）。若 `--color-accent` 定义不在 tokens.css，grep 定位后同改。
- [ ] **Step 10: typecheck** `npm.cmd run typecheck` → 0 错。
- [ ] **Step 11: 提交** `feat(graph): S4a neutral theme palette + lane desaturation`。

### Task 2: canvas 行换肤落地（S4a）

**Files:**
- Modify: `src/graph/canvas-renderer.ts`

**Interfaces:**
- Consumes: Task 1 的 `theme.avatarBg`/`theme.messageColor`/降饱和 `laneColors`。

视觉换肤任务，验证 = 既有套件保持绿 + 真机目验（spec §4）；唯一可单测的派生（messageColor===textColor）已在 Task 1 钉住。

- [ ] **Step 1: 跑基线** `npx.cmd web-test-runner src/graph/__tests__/*.ts` 全绿。
- [ ] **Step 2: 换肤**（grep 锚点）：
  - :1778 `ctx.fillStyle = laneColor`（message）→ `theme.messageColor`；merge 徽章描边（:1791）保留 `laneColor`（泳道识别白名单内）。
  - 头像绘制（~:1500-1585）：底色 → `theme.avatarBg`，首字母 fill → `theme.textColor`；Gravatar 开关逻辑不动。
  - refs 徽章 `getRefColors`：非 HEAD/非当前分支 → 中性底 `theme.avatarBg` + 文字 `theme.textColor`（alpha 0.7）；HEAD pill 保持 accent。
  - 节点半径常量 → 7px 实心；merge 行节点改空心环（stroke `laneColor`，fill `theme.background`）。
  - 可选 AUTHOR/DATE 列（:2011/:2022）→ `theme.textColor` + `globalAlpha 0.7`（去泳道色）。
  - `config.lineWidth` 默认 → 1。
- [ ] **Step 3: 跑绿** 同 Step 1；若有断言旧色值的既有测试，更新为新主题字段值（同提交）。
- [ ] **Step 4: typecheck + eslint 变更文件**。
- [ ] **Step 5: 提交** `feat(graph): apply neutral row skin in canvas renderer`。

### Task 3: DOM chrome 中性化 + 工具栏图标按钮（S4a）

**Files:**
- Modify: `src/components/graph/__tests__/gn-graph-canvas.test.ts`（:233 六按钮计数不变；:970-975 改按 `aria-label` 查询）
- Modify: `src/components/graph/gn-graph-canvas.ts`（工具栏 markup：HEAD/Map/Columns/Branches/Export/Density 文字 pills → 图标按钮 + `aria-label` + `title`；激活态 accent tint class）
- Modify: `src/app-shell.ts`（分组头降调、选中行 accent tint 的样式块）
- Modify: `src/components/sidebar/gn-left-panel.ts`、`src/components/panels/gn-detail-dock.ts`、`src/components/sidebar/gn-right-panel.ts`（分组头 small-caps 灰/计数 muted 样式）

**Interfaces:**
- Produces: 工具栏按钮 `aria-label` 取值 `HEAD`/`Map`/`Columns`/`Branches`/`Export`/`Density`（既有测试与后续目验的查询锚点）。

- [ ] **Step 1: 改测试期望（红）**：gn-graph-canvas.test.ts 的 Columns 菜单打开改为 `[...buttons].find(b => b.getAttribute('aria-label') === 'Columns')`；新增断言六按钮均有 `aria-label`。
- [ ] **Step 2: 跑红** `npx.cmd web-test-runner src/components/graph/__tests__/gn-graph-canvas.test.ts`。
- [ ] **Step 3: 实现** 工具栏图标化（通用 SVG，stroke currentColor；文案进 title/aria-label）。
- [ ] **Step 4: 跑绿** 同上。
- [ ] **Step 5: chrome CSS**：app-shell 左树/dock/右面板分组头 `font-size: 11px; letter-spacing: .04em; color: var(--color-text-secondary)`；计数 `var(--color-text-muted)`；列表选中行 `background: color-mix(in srgb, var(--color-accent) 12%, transparent)`（或既有 accent-bg 变量）。
- [ ] **Step 6: 回归**：`npx.cmd web-test-runner src/components/graph/__tests__/*.ts src/components/sidebar/__tests__/*.ts` + typecheck + eslint。
- [ ] **Step 7: 提交** `feat(shell): neutral chrome and toolbar icon buttons per S4a`。

### Task 4: S4a 全量回归 + 文档状态

- [ ] **Step 1:** `npm.cmd test` 全量（预期 7249 + 新增，0 败）。
- [ ] **Step 2:** `npm.cmd run typecheck`；变更文件 eslint。
- [ ] **Step 3:** `docs/DESIGN-P1.md` 加 §S4a 实施状态节（提交链 + 目验要点）。
- [ ] **Step 4: 提交** `docs: P1-S4a status`。

### Task 5: 模式切换 + 持久化（S4b-1）

**Files:**
- Modify: `src/utils/panel-persistence.ts`（新增 `loadString(key, fallback)`/`saveString(key, value)`）
- Modify: `src/utils/__tests__/panel-persistence.test.ts`（无则新建）
- Modify: `src/components/sidebar/gn-left-panel.ts`（顶部双段按钮 History / Working Copy；`@property({type:String}) centerMode`；点击派发 `mode-change` CustomEvent；激活 class 跟随 centerMode）
- Modify: `src/components/sidebar/__tests__/gn-left-panel.test.ts`
- Modify: `src/app-shell.ts`（state `centerMode = loadString('gitcraft-center-mode', 'graph')`，非法值钳制 `'graph'`；`@mode-change` 处理器 `saveString` + 重渲染；`center-panel` 加 class `center-wc`；`center-wc` 时 `.graph-area`、`gn-detail-dock`、右 aside 加 `display:none`（不卸载）；模板条件渲染 `<gn-working-copy-view .repositoryPath=...>`——Task 6 才建组件，未知元素 Lit 容忍）
- Create: `src/__tests__/app-shell-center-mode.test.ts`（挂载 harness 仿 `src/__tests__/app-shell-multi-repo.test.ts`）

**Interfaces:**
- Produces: `loadString/saveString`；左面板事件 `mode-change`（detail: `'graph' | 'working-copy'`）；shell class `center-wc`；localStorage 键 `gitcraft-center-mode`。

- [ ] **Step 1: 红测试** panel-persistence：`saveString`/`loadString` 往返；`loadString('missing','graph')` → `'graph'`。
- [ ] **Step 2: 跑红** → 绿（实现两函数）。
- [ ] **Step 3: 红测试** gn-left-panel.test.ts：点击 Working Copy 按钮 → `mode-change` detail `'working-copy'`；`centerMode='working-copy'` 时该按钮带激活 class。
- [ ] **Step 4: 跑红 → 实现 → 跑绿**（`npx.cmd web-test-runner src/components/sidebar/__tests__/gn-left-panel.test.ts`）。
- [ ] **Step 5: 红测试** app-shell-center-mode.test.ts 三例：(a) 默认渲染无 `center-wc`；(b) 预置 `localStorage['gitcraft-center-mode']='banana'` → 回落 graph、无 class；(c) 预置 `'working-copy'` → `center-wc` 存在且 `.graph-area` 计算样式 `display: none`。
- [ ] **Step 6: 跑红** `npx.cmd web-test-runner src/__tests__/app-shell-center-mode.test.ts`。
- [ ] **Step 7: 实现** shell 接线（含左面板监听、持久化、class 切换、隐藏三块）。
- [ ] **Step 8: 跑绿** 同上 + 左面板测试复跑。
- [ ] **Step 9: typecheck + eslint；提交** `feat(shell): working-copy mode toggle with persistence`。

### Task 6: gn-working-copy-view 提交区（S4b-2）

**Files:**
- Create: `src/components/panels/gn-working-copy-view.ts`
- Create: `src/components/panels/__tests__/gn-working-copy-view.test.ts`（`__TAURI_INTERNALS__` mock 模式仿 `src/services/__tests__/commit.service.test.ts`）

**Interfaces:**
- Consumes: `createCommit`、`getStatus`（自 `../git.service.ts` 再导出；实现在 `src/services/git/repository.ts:271/:368`）。
- Produces: `<gn-working-copy-view .repositoryPath>`；composer bar（分支只读行 + subject 输入 + Stage All + Commit）；成功提交派发 window `CustomEvent('wc-committed')` 与 `'status-refresh'`。

- [ ] **Step 1: 红测试**：
```ts
it('Commit disabled when subject empty/whitespace', ...);   // 空与 '   ' 两例
it('Commit invokes create_commit with message', ...);       // 填 'x' 点击 → invoke 命令 'create_commit' 且 args.message === 'x'
it('clears subject and dispatches wc-committed on success', ...);
it('Stage All disabled with no unstaged entries', ...);     // getStatus mock 全 staged → disabled
it('Stage All invokes stage_files with unstaged paths', ...); // 混合 mock → args.paths 仅 unstaged 非 conflicted
```
- [ ] **Step 2: 跑红** `npx.cmd web-test-runner src/components/panels/__tests__/gn-working-copy-view.test.ts`。
- [ ] **Step 3: 实现** 组件骨架 + composer（按钮 disabled 绑 `subject.trim()` 与 entries 计算；invoke 走 service 函数；成功后 `this.subject=''` + 双事件派发）。
- [ ] **Step 4: 跑绿** 同上。
- [ ] **Step 5: typecheck + eslint；提交** `feat(wc): composer bar with subject, Stage All, Commit`。

### Task 7: 文件表格 + checkbox 批量（S4b-3）

**Files:**
- Modify: `src/components/panels/gn-working-copy-view.ts`
- Modify: `src/components/panels/__tests__/gn-working-copy-view.test.ts`

**Interfaces:**
- Consumes: `getStatus`、`stageFiles`/`unstageFiles`（repository.ts:395/:402）；`StatusEntry { path, status: FileStatus, isStaged, isConflicted }`（kebab→camel）。
- Produces: 表格区（分组行 STAGED/CHANGES/UNTRACKED + 计数；行 = checkbox + 字母徽章 + 路径）；字母映射 new→A modified→M deleted→D renamed→R copied→C typechange→T untracked→U conflicted→!；选中非空时表头区出批量 Stage/Unstage 按钮；行点击派发 `wc-file-selected`（detail: entry，Task 8 消费）。语言 chip v1 不渲染（YAGNI，后续切片再议）。

- [ ] **Step 1: 红测试**：(a) 三分组计数渲染；(b) 字母徽章映射（每状态一例或表驱动）；(c) checkbox 勾选两行 → 批量 Stage 出现；点击 → `stage_files` args.paths = 选中路径；(d) **Review Focus #4**：选中含 conflicted → invoke 参数剔除 conflicted；(e) 行点击派发 `wc-file-selected` detail.path 正确。
- [ ] **Step 2: 跑红** → FAIL。
- [ ] **Step 3: 实现** 表格 + 选择集合 + 批量按钮（过滤 conflicted）+ 行事件。
- [ ] **Step 4: 跑绿**；回归同文件既有测试。
- [ ] **Step 5: typecheck + eslint；提交** `feat(wc): file table with checkboxes and bulk stage/unstage`。

### Task 8: 右 diff 列 + chunk meta 行（S4b-4）

**Files:**
- Modify: `src/components/panels/gn-working-copy-view.ts`
- Modify: `src/components/panels/__tests__/gn-working-copy-view.test.ts`

**Interfaces:**
- Consumes: `getFileHunks`（repository.ts:446；`FileHunks { hunks, totalAdditions, totalDeletions }`）；`gn-diff-view`（props `repositoryPath`/`file`/`hasPartialStaging`，gn-diff-view.ts:1041-1044）。
- Produces: WC 视图右列 = 文件头（路径）+ meta 行 `N chunks, X insertions, Y deletions`（单数 'chunk'/'insertion'/'deletion'）+ `gn-diff-view`；消费 Task 7 的 `wc-file-selected`。

- [ ] **Step 1: 红测试**：(a) 选中 unstaged M 文件 → 右列出现 gn-diff-view 且 `file.path` 匹配；(b) mock `get_file_hunks` 返回 `{hunks:[h1,h2], totalAdditions:5, totalDeletions:0}` → meta 行文案 `2 chunks, 5 insertions, 0 deletions`；(c) 单 hunk + 1 del → `1 chunk, 0 insertions, 1 deletion`。
- [ ] **Step 2: 跑红** → FAIL。
- [ ] **Step 3: 实现** 右列布局 + `getFileHunks(repoPath, path, staged)` 取数 + meta 文案 + 嵌入 gn-diff-view（`hasPartialStaging=false` 起步）。
- [ ] **Step 4: 跑绿**。
- [ ] **Step 5: typecheck + eslint；提交** `feat(wc): diff column with chunk meta line`。

### Task 9: shell 集成 + 刷新接线（S4b-5）

**Files:**
- Modify: `src/app-shell.ts`（监听 window `wc-committed` → `refreshWorkingTreeState()` + 一次既有全量刷新（handleRefresh 路径）；确认 `center-wc` 下 dock 键盘派发不受影响——dock 隐藏但挂载）
- Modify: `src/__tests__/app-shell-center-mode.test.ts`

**Interfaces:**
- Consumes: Task 5 的 class/隐藏逻辑、Task 6 的 `wc-committed`。

- [ ] **Step 1: 红测试**（Review Focus #5 + 刷新）：(a) `center-wc` 下 `gn-graph-canvas` 仍在 DOM 且父级 `display:none`；(b) 派发 window `wc-committed` → 随后出现 `get_status` invoke（窄刷新落地）；(c) 切换模式往返不新增 `open_repository` invoke。
- [ ] **Step 2: 跑红** `npx.cmd web-test-runner src/__tests__/app-shell-center-mode.test.ts`。
- [ ] **Step 3: 实现** 监听 + 接线。
- [ ] **Step 4: 跑绿** 同上 + center-mode 全三例复跑。
- [ ] **Step 5: typecheck + eslint；提交** `feat(shell): working-copy view integration + refresh wiring`。

### Task 10: 全量回归 + 文档 + 交付

- [ ] **Step 1:** `npm.cmd test` 全量 0 败；`npm.cmd run typecheck` 0 错；变更文件 eslint 0/0。
- [ ] **Step 2:** `docs/DESIGN-P1.md` 加 §S4b 实施状态节；spec 文件追加实施状态尾注。
- [ ] **Step 3: 提交** `docs: P1-S4b status`；推送 origin master。
- [ ] **Step 4:** 打包 `npm.cmd run tauri:build`（判据 `Finished 2 bundles`；查 `Get-Process gitcraft` 运行中先告知）→ `/S` 静默安装 → 用户对照基线截图目验（spec §4 四要点）。