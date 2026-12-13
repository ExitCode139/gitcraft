# Tower Focus 布局片实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 默认落点改 working-copy、详情 dock 移到右侧全高列、左列 Remotes 独立分区——达成 Tower 式「专注」布局。

**Architecture:** 纯前端外壳手术：app-shell 模板/CSS/resize 逻辑改动 + gn-left-panel 信息架构移动。零新增后端命令；dock 组件本身不动（只动它在模板中的位置与尺寸语义）。

**Tech Stack:** TypeScript（Lit 3）、web-test-runner（Chromium）、Tauri 2。

**Spec:** `docs/superpowers/specs/2026-12-12-tower-focus-layout-design.md`

> **审查修订（2026-12-12，whole-branch review）**：Task 2 的 dock 右列样式 `flex-shrink: 0` 经审改为 `flex-shrink: 1; min-width: 240px`——graph 模式水平预算在 OS 最小窗口（800px）下全 min 需求 848px，原值会让 dock 右缘被裁；改为可让位（止于 240px 地板，镜像左面板行为），残余由左面板吸收（记入 ledger 裁决）。连带：`.dock-files` 允许收缩 + `.dock-content` min-width 80px（dock 组件两处 CSS，审建议方向）；dock 列 `border-top: 0` 消双缝；三处过期注释改写。

## Global Constraints

- 零新增后端 Rust 命令。
- dock 硬规则：永不卸载（display:none 切换）、永不派发 window 事件。
- 单模板位置规则：布局切换不拆模板。
- UI 文案英文；非 ASCII 文件（DESIGN-P1.md 等）只用 edit/write 工具。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`；英文约定式提交；长消息 `git commit -F` 临时 txt。
- PowerShell `>` 重定向是 UTF-16LE——用 `2>&1 | Select-String` 管道；push stderr EXIT 1 与 LF→CRLF warning 为误报。
- 重启/关闭用户 gitcraft.exe 前必须先告知。
- 每任务末 typecheck + 变更文件 eslint 0/0；收官全量回归 0 败 + `Finished 2 bundles` + `/S` 装机。

## Review Focus

1. **存量用户不受默认变更惊扰**：已存过 `gitcraft-center-mode` 的用户跟随存储值，只有无存储值者首落 working-copy。测试：默认测试（无存储）+ 既有 round-trip 测试不回归。→ Task 1
2. **dock 永不卸载**：切到 wc/stashes/PR 模式，`gn-detail-dock` 仍挂载（display:none），监听器存活。测试：新 dock 方位测试。→ Task 2
3. **resize 方向与钳制**：右侧 dock 向左拖 = 加宽（`- deltaX`）；钳制 [240, 640]；持久化新键。测试：panel-persistence 改写。→ Task 2
4. **dock 事件绑定随迁不断**：dock 移出 center-panel 后，其 @close/@file-selected 等绑定与 keyboard dispatch 照常（绑定在元素自身，与父级无关；但需 grep 无 `.center-panel gn-detail-dock` 式选择器残留）。→ Task 2 grep 步
5. **Remotes 折叠状态存活**：'remotes' 展开键不变，移位置不重置状态。测试：左树测试。→ Task 3

---

### Task 1: 默认落点 = working-copy

**Files:**
- Modify: `src/app-shell.ts`（:994 回退值；:245-249 与 :990-992 注释）
- Test: `src/__tests__/app-shell-center-mode.test.ts`

**Interfaces:**
- Consumes: 无
- Produces: 默认 centerMode = 'working-copy'（无存储值时）；后续任务与用户验收依赖此首印象。

- [x] **Step 1: 改测试到期望（红）**

`src/__tests__/app-shell-center-mode.test.ts` 四处更新（意图不变，期望值随新默认）：
1. `:75` 「renders the graph pane by default」→ 改名「renders the working-copy pane by default (no storage)」：断言 `.center-panel` 含 `center-wc` 类、`.graph-area` 存在但 `display: none`。
2. `:83` 「clamps a corrupt stored mode back to graph」→ 钳制目标改 working-copy：banana 存储 → `centerMode === 'working-copy'`（直接断言属性，比 class 更准）。
3. `:152` 「clamps a bogus persisted mode to graph」→ 期望 `'working-copy'`。
4. `:158` 「ignores an invalid mode-change detail」→ 无效 detail 后模式保持 `'working-copy'`（不再断言 'graph'）。
文件头注释（:6-7）「corrupt values clamp to 'graph'」→ 改 'working-copy'。

- [x] **Step 2: 跑测试验证红**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-center-mode.test.ts 2>&1 | Select-String -Pattern 'passed|failed'`
Expected: FAIL（旧代码回退 'graph'）。

- [x] **Step 3: 实现**

`src/app-shell.ts:994`：`loadString('gitcraft-center-mode', 'graph')` → `'working-copy'`。
同文件 `:245-249`（CENTER_MODES 注释「clamps to 'graph'」）与 `:990-992`（「clamps to 'graph' rather than stranding」）注释同步改 'working-copy'。白名单钳制逻辑本身不动。

- [x] **Step 4: 跑测试验证绿**

Run: 同 Step 2。Expected: PASS（全文件）。

- [x] **Step 5: 验证 + Commit**

Run: `npx.cmd tsc --noEmit`（0 错）；`npx.cmd eslint src/app-shell.ts src/__tests__/app-shell-center-mode.test.ts`（0/0）。

```bash
git add src/app-shell.ts src/__tests__/app-shell-center-mode.test.ts
git commit -m "feat(layout): default landing pane is working-copy"
```

---

### Task 2: dock 右移全高列

**Files:**
- Modify: `src/app-shell.ts`（状态 :981；模板 :6690-6732；CSS :421-423、:437 注释、:673-686；resize :4665-4766）
- Test: `src/__tests__/app-shell-panel-persistence.test.ts`（:138-157 改写）
- Test: `src/__tests__/app-shell-center-mode.test.ts`（新增 dock 方位断言块）
- Modify（若断言受影响）: `src/__tests__/app-shell-right-panel-retirement.test.ts`（:124 resize-handle-h 计数）

**Interfaces:**
- Consumes: Task 1 的默认值（graph 模式需经 mode-change 到达）。
- Produces: `detailDockWidth` 状态 + `gn-detail-dock-width` 持久化键（min 240 / max 640 / 默认 360）；dock 为 `.main-content` 直接子节点。

- [x] **Step 1: 写/改测试（红）**

a) `app-shell-panel-persistence.test.ts:138-157`「dock height drag persists…」→「dock width drag persists to gn-detail-dock-width and clamps to [240,640]」：
- 断言 `(el as any).detailDockWidth`（新名）；拖动模拟按现有测试的驱动方式（直接设 resizeStartValue + applyPendingResize 或既有模式）；钳制：负值 → 240、超大值 → 640、缺省存储 → 360。
- 旧断言 `localStorage.getItem('gn-detail-dock-height')` 全部换 `'gn-detail-dock-width'`。

b) `app-shell-center-mode.test.ts` 新增 describe「detail dock placement」：
- 「dock is a direct child of .main-content, not of .center-panel」：`el.shadowRoot.querySelector('.main-content > gn-detail-dock')` 存在（graph 模式：先 handleModeChange 到 graph——默认已是 wc）。
- 「dock hidden but mounted in working-copy mode」：默认 wc 下 `getComputedStyle(dock).display === 'none'` 且元素存在。
- 「dock visible in graph mode」：切 graph 后 display 非 none。
（挂载方式复用本文件 mountShell 模式。）

- [x] **Step 2: 跑测试验证红**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-panel-persistence.test.ts src/__tests__/app-shell-center-mode.test.ts 2>&1 | Select-String -Pattern 'passed|failed'`
Expected: FAIL（旧键/旧方位/旧状态名）。

- [x] **Step 3: 实现——状态与 resize 语义**

`src/app-shell.ts`：
- `:981`：`@state() private detailDockHeight = loadNumber('gn-detail-dock-height', 240, 120, 600)` → `@state() private detailDockWidth = loadNumber('gn-detail-dock-width', 360, 240, 640)`。
- `:4671`：`resizeStartValue = this.detailDockWidth`。
- `:4674`：dock 的类从 `resizing-v` 改 `resizing-h`（水平拖动）。
- `:4726-4730`：dock 分支改 `this.detailDockWidth = Math.max(240, Math.min(640, this.resizeStartValue - deltaX))`——注释改「Dragging LEFT grows the dock (it sits right of the divider)」。
- `:4760`：`saveNumber('gn-detail-dock-width', this.detailDockWidth)`。
- 全文 grep `detailDockHeight` 与 `gn-detail-dock-height` 归零（含注释）。

- [x] **Step 4: 实现——模板与 CSS**

- 模板：把 `:6690-6732` 的 resize handle + `gn-detail-dock` 整块从 `.center-panel` 内部（mode panes 之后）移到 `.main-content` 内、`</main>` 之后（center-panel 的兄弟节点）。terminal-panel 与 analytics 覆盖层留在 center-panel 不动。
- handle：类 `.resize-handle-v` → `.resize-handle-h`（col-resize），`title="Resize detail pane"` 不变，mousedown 绑定不变。
- dock 内联样式：`style="height: ${this.detailDockHeight}px;..."` → `style="width: ${this.detailDockWidth}px;${this.centerMode === 'graph' && this.detailDockVisible ? '' : 'display: none;'}"`——display 逻辑吸收原 `.center-hidden-graph` 对 dock 的隐藏（dock 永不卸载不变）。
- CSS `:421-423`：`.center-panel.center-hidden-graph gn-detail-dock` 选择器删除（只留 `.graph-area`）。
- CSS 新增右列样式：`.main-content > gn-detail-dock { flex-shrink: 0; border-left: 1px solid var(--color-border); overflow: hidden; }`（高度由 flex stretch 自动全高）。
- `:437` 过期注释（「draggable via the .resize-handle-v above it」）与 `:673` 注释（「Vertical divider above the detail dock」）同步改写。

- [x] **Step 5: grep 残留检查**

Run: `Select-String -Path src\**\*.ts -Pattern 'detailDockHeight|gn-detail-dock-height|center-panel gn-detail-dock' -Recurse` 等价 grep（用 grep 工具）。
Expected: 0 命中（测试文件里的旧断言若漏改会在此暴露）。

- [x] **Step 6: 跑测试验证绿（含受影响文件）**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-panel-persistence.test.ts src/__tests__/app-shell-center-mode.test.ts src/__tests__/app-shell-right-panel-retirement.test.ts src/__tests__/app-shell-working-tree-refresh.test.ts 2>&1 | Select-String -Pattern 'passed|failed'`
Expected: PASS。若 `right-panel-retirement.test.ts:124` 的 `.resize-handle-h` 计数断言因新 handle 变化：按实际清单更新期望值（graph 模式默认可见时 = left handle + dock handle）。

- [x] **Step 7: 验证 + Commit**

Run: `npx.cmd tsc --noEmit`；`npx.cmd eslint src/app-shell.ts src/__tests__/app-shell-panel-persistence.test.ts src/__tests__/app-shell-center-mode.test.ts`（0/0）。

```bash
git add src/app-shell.ts src/__tests__/app-shell-panel-persistence.test.ts src/__tests__/app-shell-center-mode.test.ts src/__tests__/app-shell-right-panel-retirement.test.ts
git commit -m "feat(layout): detail dock becomes full-height right column"
```

---

### Task 3: 左列 Remotes 独立分区

**Files:**
- Modify: `src/components/sidebar/gn-left-panel.ts`（:408-422 块移动；渲染结构 :316-523）
- Test: `src/components/sidebar/__tests__/` 下 gn-left-panel 相关测试（先 grep `remotes` 定位）

**Interfaces:**
- Consumes: 无（独立于 Task 2）。
- Produces: 导航树结构「Workspace 组（上）→ … → Remote 组标签 + Remotes 分区（下）」；'remotes' 展开键与 gn-remote-list 事件不变。

- [x] **Step 1: 定位既有测试（红基线）**

Run: grep 工具在 `src/components/sidebar/__tests__/` 与 `src/__tests__/` 搜 `remotes`（gn-left-panel 相关）。
- 若有断言「remotes 在 history children 内」的测试 → 改期望为独立分区（红）。
- 若无 → 新增测试：挂载 gn-left-panel（repositoryPath 已设），断言：`[data-node="remotes"]` 存在、其祖先链不含 History 的 `.tree-children`、存在 `.tree-group-label` 文本为 "Remote"。

- [x] **Step 2: 跑测试验证红**

Run: 对应测试文件。Expected: FAIL。

- [x] **Step 3: 实现——移动块**

`gn-left-panel.ts`：把 `:408-422` 的 Remotes `tree-child` 块（header + tree-body + gn-remote-list）从 History 的 `.tree-children` 内删除，插入 `.tree-more` 结束（:514）之后、`.tree-spacer`（:516）之前，前置 `<div class="tree-group-label">Remote</div>`（与顶部 "Workspace" 标签同款式）。块内容逐字保留（data-node="remotes"、toggleSection('remotes')、chevron、gn-remote-list 绑定）。单模板位置规则：gn-remote-list 仍唯一挂载点。

- [x] **Step 4: 跑测试验证绿**

Run: 同 Step 2。Expected: PASS。

- [x] **Step 5: 验证 + Commit**

Run: `npx.cmd tsc --noEmit`；`npx.cmd eslint src/components/sidebar/gn-left-panel.ts <测试文件>`（0/0）。

```bash
git add src/components/sidebar/gn-left-panel.ts <测试文件>
git commit -m "feat(layout): remotes as independent section at sidebar bottom"
```

---

### Task 4: 收官——全量门禁 + 决策定稿 + 重建装机

**Files:**
- Modify: `docs/superpowers/specs/2026-12-12-tower-focus-layout-design.md`（状态节）
- Modify: `docs/DESIGN.md` 或 `docs/DESIGN-P1.md`（收官行；非 ASCII，用 edit 工具）

**Interfaces:**
- Consumes: Task 1–3 全部落地。
- Produces: 装机版 = HEAD；用户对照 Tower 截图验收。

- [x] **Step 1: 死键残留终检**

Run: grep `gn-detail-dock-height` 全 src（应为 0——Task 2 已换键；此处为收官双保险）。
Expected: 0 命中。

- [x] **Step 2: 全量门禁**

Run: `npx.cmd web-test-runner`（全量，0 败）；`npx.cmd tsc --noEmit`（0）；`npx.cmd eslint src/app-shell.ts src/components/sidebar/gn-left-panel.ts`（0/0）。

- [x] **Step 3: 文档定稿**

spec 状态节改「已实现（待用户验收）」；DESIGN-P1.md（或 DESIGN.md 合适位置）补一行收官记录：默认落点 working-copy / dock 右列 / Remotes 独立分区，提交清单。

- [ ] **Step 4: 重建 + 装机 + Commit + Push**

Run: `Get-Process gitcraft`（有进程先告知用户再动）；`npm.cmd run tauri:build`（判据 `Finished 2 bundles`）；NSIS `/S` 安装到 `$env:LOCALAPPDATA\GitCraft\gitcraft.exe`；时间戳核验 = HEAD。

```bash
git add docs
git commit -m "docs(layout): finalize Tower Focus slice status"
git push
```

ledger 收官行：三处改动、提交清单、装机时间戳、用户验收要点（首屏 = WC；graph 模式 dock 右列；左列上 local 下 remote）。