# GitCraft P1-S1 布局外壳实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 GitCraft 主界面改成 Tower 式布局外壳：中栏上下两行（提交图 + 底部停靠详情区）、diff 从全屏覆盖层变为详情区分栏、输出面板改常驻窄栏 + 可展开、所有栏高/栏宽/可见性持久化。

**Architecture:** 外壳重构、组件复用——`gn-diff-view`/`gn-blame-view`/`gn-file-history`/`gn-output-panel` 内部不动，只换容器；新增 `gn-detail-dock`（文件列表 + diff 宿主）与 `gn-output-bar`（窄栏）两个组件；app-shell 模板与 CSS 相应重排。持久化收敛到新工具模块 `panel-persistence.ts`。

**Tech Stack:** Tauri 2 + Lit 3 + TypeScript，web-test-runner（@open-wc/testing），Playwright e2e。

**Spec:** `docs/DESIGN-P1.md` §1（S1 改动清单 1-7）+ §3 护栏。

## Global Constraints

- 界面文案英文硬编码（panels/ 下组件一律不用 msg()，与现状一致；不触碰 i18n 三方集合契约）。
- 法律红线：不复制 Tower 图标/美术/文案原文；全部自绘 SVG。
- git 提交身份已是仓库级 GitCraft Dev <dev@gitcraft.local>，无需再配。
- 测试命令（Windows PowerShell）：单文件 `npx.cmd web-test-runner '<路径>'`；全量 `npm.cmd test`；typecheck `npm.cmd run typecheck`；e2e `npm.cmd run test:e2e`。执行策略禁 .ps1，一律用 `npm.cmd`/`npx.cmd`。
- S1 纯前端改动，不动 Rust 后端，不需要 cargo。
- 每任务独立提交；提交信息 `feat(layout):` / `test(layout):` / `refactor(layout):` 前缀。

## Review Focus

规格暗示但任务测试未必覆盖、最可能咬人的失败模式（每行对应 owning task 的测试）：

1. **diff 关闭时的未保存编辑告警丢失**（overlay→dock 迁移后 `warnIfDiscardingEdits` 路径断掉）→ Task 4 测试钉住。
2. **详情区只读组件意外派发刷新事件形成回环**（护栏 #5：source 约定）→ Task 3 测试钉住「dock 不派发 window 事件」。
3. **仓库 tab 切换后 dock 残留上一仓库的 commit 文件列表/diff 态**（dialogStore repoScoped 清扫之外的自有状态）→ Task 3/4 测试钉住。
4. **输出窄栏在欢迎屏（无仓库）渲染或 arming flag**（现有 repoScoped 语义被破坏）→ Task 6 沿用并扩展现有测试。
5. **拖拽持久化值越界/NaN 写入 localStorage 后下次启动布局崩坏** → Task 1/5 测试钉住 clamp。

---

### Task 1: panel-persistence 工具模块

**Files:**
- Create: `src/utils/panel-persistence.ts`
- Test: `src/utils/__tests__/panel-persistence.test.ts`

**Interfaces:**
- Produces（Task 2/5/6 依赖，签名冻结）：
  ```ts
  export function loadNumber(key: string, fallback: number, min: number, max: number): number;
  export function saveNumber(key: string, value: number): void;
  export function loadBoolean(key: string, fallback: boolean): boolean;
  export function saveBoolean(key: string, value: boolean): void;
  ```
  语义：load 读 localStorage，`Number.isFinite` 且在 [min,max] 内才采纳，否则返回 fallback；save 静默 try/catch（存储异常不抛出）。

- [ ] **Step 1: 写失败测试**（`src/utils/__tests__/panel-persistence.test.ts`）

  用 `localStorage.setItem` 预置值 + 直接断言：
  ```ts
  it('loadNumber returns the stored value when finite and in range', () => {
    localStorage.setItem('k', '300');
    expect(loadNumber('k', 280, 200, 520)).to.equal(300);
  });
  it('loadNumber falls back on out-of-range, NaN, or missing', () => {
    localStorage.setItem('k', '9999');
    expect(loadNumber('k', 280, 200, 520)).to.equal(280);
    localStorage.setItem('k', 'NaN');
    expect(loadNumber('k', 280, 200, 520)).to.equal(280);
    expect(loadNumber('missing', 7, 1, 10)).to.equal(7);
  });
  it('saveNumber stores the string form; loadBoolean/saveBoolean round-trip', () => { /* ... */ });
  it('storage access errors never throw', () => {
    // 临时替换 localStorage 使 getter 抛错（或 spy），load*/save* 必须静默返回 fallback/无操作
  });
  ```
  每个 `it` 前 `localStorage.clear()`（beforeEach）。

- [ ] **Step 2: 跑测试确认失败**

  Run: `npx.cmd web-test-runner "src/utils/__tests__/panel-persistence.test.ts"`
  Expected: FAIL（模块不存在）

- [ ] **Step 3: 实现 `src/utils/panel-persistence.ts`**

  四个函数按上面签名实现；全部包 `try { localStorage... } catch { /* ignore */ }`。文件头注释说明用途（P1-S1 面板几何持久化收敛点）。

- [ ] **Step 4: 跑测试确认通过**

  Run: `npx.cmd web-test-runner "src/utils/__tests__/panel-persistence.test.ts"`
  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add src/utils/panel-persistence.ts src/utils/__tests__/panel-persistence.test.ts
  git commit -m "feat(layout): add panel-persistence utility module"
  ```

---

### Task 2: app-shell 接入持久化（左右栏宽 + 可见性）

**Files:**
- Modify: `src/app-shell.ts`（L904-921 宽度初始化器、L924-925 可见性、L2120-2124 uiStore 订阅、L4615-4624 保存）
- Test: `src/__tests__/app-shell-panel-persistence.test.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 `loadNumber/saveNumber/loadBoolean/saveBoolean`。
- Produces: localStorage 键（Task 5/6 沿用命名风格）：`gn-left-panel-width`、`gn-right-panel-width`（已有）、新增 `gn-left-panel-visible`、`gn-right-panel-visible`（值 `'1'`/`'0'`）。

- [ ] **Step 1: 写失败测试**

  仿照 `src/__tests__/app-shell-output-panel.test.ts` 的 Tauri mock + `createAppShell` 模式：
  ```ts
  it('hydrates panel visibility from localStorage on connect', async () => {
    localStorage.setItem('gn-left-panel-visible', '0');
    const el = createAppShell(true);
    document.body.appendChild(el);
    await el.updateComplete;
    expect(uiStore.getState().panels.left.isVisible).to.be.false;
    expect((el.shadowRoot!.querySelector('.left-panel') as HTMLElement).classList.contains('hidden')).to.be.true;
    el.remove();
  });
  it('persists visibility toggles back to localStorage', async () => {
    // uiStore.getState().togglePanel('left') 之后
    // expect(localStorage.getItem('gn-left-panel-visible')).to.equal('0');
  });
  it('out-of-range stored width falls back to default', () => {
    localStorage.setItem('gn-left-panel-width', '9999');
    // createAppShell 后 (el as any).leftPanelWidth === 280
  });
  ```
  beforeEach: `localStorage.clear()` + `dialogs.reset()` + 恢复 uiStore panels 默认值。
  注意：水合必须发生在 uiStore 订阅生效之前（connectedCallback 内先 setState 再依赖订阅同步），测试以最终 DOM/ store 状态为准。

- [ ] **Step 2: 跑测试确认失败**

  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-panel-persistence.test.ts"`
  Expected: FAIL

- [ ] **Step 3: 实现**

  1. L904-921 两个 IIFE 初始化器改为 `loadNumber('gn-left-panel-width', 280, 200, 520)` / `loadNumber('gn-right-panel-width', 350, 280, 600)`。
  2. connectedCallback 内、现有 `uiStore.subscribe`（L2120）之前：读 `loadBoolean('gn-left-panel-visible', true)` / `loadBoolean('gn-right-panel-visible', true)`，与当前 store 值不同则 `uiStore.setState` 更新 `panels.left/right.isVisible`。
  3. L2120-2124 的订阅回调里追加：`saveBoolean('gn-left-panel-visible', state.panels.left.isVisible)`、`saveBoolean('gn-right-panel-visible', state.panels.right.isVisible)`（回调本来就每次 ui 变更触发，写入廉价，可接受）。
  4. L4615-4624 的保存改走 `saveNumber`（行为等价）。

- [ ] **Step 4: 跑测试确认通过 + 回归**

  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-panel-persistence.test.ts"` → PASS
  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-output-panel.test.ts"` → PASS（不得回归）

- [ ] **Step 5: 提交**

  ```bash
  git add src/app-shell.ts src/__tests__/app-shell-panel-persistence.test.ts
  git commit -m "feat(layout): persist panel widths and visibility"
  ```

---

### Task 3: gn-detail-dock 组件（文件列表两模式，只读）

**Files:**
- Create: `src/components/panels/gn-detail-dock.ts`
- Test: `src/components/panels/__tests__/gn-detail-dock.test.ts`

**Interfaces:**
- Consumes: `gitService.status(repositoryPath)`（工作区文件，命令名与 gn-file-status 所用一致，实现时从 `src/services/git/` 对应模块确认）、`gitService.getCommitFiles(repositoryPath, commitOid)`（`src/services/git/diff-blame.ts` L70 起，经 git.service 重导出）。
- Produces（Task 4/5 依赖，冻结）：
  ```ts
  @customElement('gn-detail-dock')
  class GnDetailDock extends LitElement {
    @property() repositoryPath = '';
    @property() mode: 'working' | 'commit' = 'working';
    @property() commitOid: string | null = null;
    @property({ type: Number }) fileColumnWidth = 280; // Task 5 接管拖拽后仍由此属性驱动样式
    // 事件（bubbles+composed，与右栏同名事件同载荷，app-shell 用同一批 handler 接）：
    //   'file-selected'           detail: { file: StatusEntry; isPartiallyStaged?: boolean }
    //   'commit-file-selected'   detail: { commitOid: string; filePath: string }
  }
  ```
  行为契约：
  - `mode='working'`：拉 status，按 **Staged / Unstaged / Untracked** 三组渲染（组头 + 计数；条目 = 状态字母 + 路径；`isPartiallyStaged` 文件带标记）。点击条目派发 `file-selected`。
  - `mode='commit'`：拉 `getCommitFiles`，渲染该提交的文件列表（状态字母 + 路径）。点击派发 `commit-file-selected`。
  - `repositoryPath` 或 `commitOid` 变化 → 清空当前列表并重新拉取（护栏：tab 切换不残留）。
  - `connectedCallback` 拉取；监听 window `'repository-refresh'` 事件重新拉取 working 列表，但**自身绝不派发任何 window 事件**（护栏 #5，只读组件）。
  - 组件不含 diff 查看器、不含暂存操作（S1 只读；P2 加暂存交互）。

- [ ] **Step 1: 写失败测试**

  mock `__TAURI_INTERNALS__.invoke`（仿 gn-commit-details 测试的 override 模式），断言：
  ```ts
  it('working mode groups status entries into Staged/Unstaged/Untracked with counts', ...)
  it('commit mode loads getCommitFiles for commitOid and lists them', ...)
  it('clicking an entry emits file-selected / commit-file-selected with the right payload', ...)
  it('changing repositoryPath clears the list and refetches (no stale entries)', ...)
  it('dispatches no window events (refresh-loop guard)', () => {
    // 监听 window 'repository-refresh'/'repository-changed' spy，交互后 spy 计数为 0
  });
  ```

- [ ] **Step 2: 跑测试确认失败**

  Run: `npx.cmd web-test-runner "src/components/panels/__tests__/gn-detail-dock.test.ts"`
  Expected: FAIL

- [ ] **Step 3: 实现组件**

  样式走 `sharedStyles` + tokens（`--color-*`/`--spacing-*`），列表区 `overflow-y:auto`，组头 sticky。文案英文硬编码（'Staged'/'Unstaged'/'Untracked'/'No changes'）。

- [ ] **Step 4: 跑测试确认通过**

  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add src/components/panels/gn-detail-dock.ts src/components/panels/__tests__/gn-detail-dock.test.ts
  git commit -m "feat(layout): add read-only detail dock file list"
  ```

---

### Task 4: diff/blame/fileHistory 迁入详情区，撤掉全屏覆盖层

**Files:**
- Modify: `src/components/panels/gn-detail-dock.ts`（新增 diff 区：宿主 `gn-diff-view`/`gn-blame-view`/`gn-file-history` + dock 头部）
- Modify: `src/app-shell.ts`（CSS L515-588 `.diff-area*` 删除或改造；模板 L6339-6396 三模式覆盖层删除，改为渲染 `<gn-detail-dock>`；dock 事件绑定到现有 handler）
- Test: `src/components/panels/__tests__/gn-detail-dock.test.ts`（扩展）、`src/__tests__/app-shell-diff-dock.test.ts`（新建）

**Interfaces:**
- Consumes: Task 3 的 dock；app-shell 现有状态字段 `diffFile`(L752)/`diffCommitFile`(L753)/`diffFilePartiallyStaged`(L754)/`blameFile`(L758)/`blameCommitOid`(L759)/`fileHistoryPath`、`getDiffTitle()`(L4847)/`getDiffPath()`(L4857)/`handleCloseDiff()`(L4826)/`handleFileSelected()`(L4757)/`handleCommitFileSelected()`(L4789)/`handleShowBlame()`(L5132)/`handleShowFileHistory()`(L6063)。
- Produces: dock 新增属性（冻结）：
  ```ts
  @property() view: 'diff' | 'blame' | 'fileHistory' | 'none' = 'none';
  @property() diffFile: StatusEntry | null = null;
  @property() diffCommitFile: { commitOid: string; filePath: string } | null = null;
  @property({ type: Boolean }) hasPartialStaging = false;
  @property() title = ''; @property() path = '';
  // 事件：'close'（头部 ✕ 按钮）、透传 gn-diff-view 的 'file-edited'/'status-changed'/'file-cleared'
  ```
  app-shell 绑定：`@close=${this.handleCloseDiff}`、`@file-edited/@status-changed=${() => this.handleRefresh()}`、`@file-cleared=${this.handleCloseDiff}`、`@file-selected=${this.handleFileSelected}`、`@commit-file-selected=${this.handleCommitFileSelected}`。
  `dialogs.isOpen('diff'/'blame'/'fileHistory')` 三个 flag 语义不变（palette/清扫/键位全部照旧），只改渲染位置：flag 决定 dock 的 `view` 属性与 dock 是否显示内容区。dock 常驻挂载（不再条件卸载——避免重蹈「隐藏即卸载」的 mount-timing 死信箱，护栏 #2）。

- [ ] **Step 1: 写失败测试**

  `app-shell-diff-dock.test.ts`（shell 集成，仿 output-panel 测试）：
  ```ts
  it('renders gn-detail-dock inside the center panel (not a full-screen overlay)', ...)
  it('setting diffFile via handleFileSelected path shows the diff INSIDE the dock; no .diff-area element exists', ...)
  it('closing the diff emits the unsaved-edits warning path (warnIfDiscardingEdits still reachable)', ...)
  it('dock mode switches to commit when diffCommitFile is set, and back when cleared', ...)
  ```
  dock 测试扩展：`view='blame'` 渲染 gn-blame-view；`view='fileHistory'` 渲染 gn-file-history；`view='none'` 显示占位（'Select a file to view its diff'）。

- [ ] **Step 2: 跑测试确认失败**

  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-diff-dock.test.ts"` → FAIL

- [ ] **Step 3: 实现**

  1. dock 内加头部（title/path/✕，样式从 app-shell `.diff-header*` 迁移）+ 内容区按 `view` 条件挂三个现有组件（属性绑定照抄现模板 L6359-6393）。
  2. app-shell：删除 `.diff-area` 绝对定位三模式模板（L6339-6396），在 `.graph-area` 之后渲染 dock；dock 高度样式留待 Task 5（先固定 240px 亦可，Task 5 接管）。`.diff-area`/`.diff-content` CSS 删除，`.diff-header*` 移入 dock。
  3. 中栏结构变为：banner → graph-area（flex:1）→ dock（flex-shrink:0）。
  4. **不改** `handleCloseDiff`/`openWorkingTreeDiff`/`handleCommitFileSelected` 内部逻辑（flag 语义不变）。

- [ ] **Step 4: 跑测试确认通过 + 回归**

  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-diff-dock.test.ts"` → PASS
  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-pull-stash-copy.integration.test.ts"` → PASS（diffCommitFile 状态断言不受影响）
  Run: `npm.cmd test`（全量）→ 除已知偶发外全绿；若有测试断言 `.diff-area` 存在，改为断言 dock 内对应组件。

- [ ] **Step 5: 提交**

  ```bash
  git add src/components/panels/gn-detail-dock.ts src/app-shell.ts src/__tests__/app-shell-diff-dock.test.ts src/components/panels/__tests__/gn-detail-dock.test.ts
  git commit -m "feat(layout): dock diff/blame/file-history into detail pane"
  ```

---

### Task 5: 详情区尺寸拖拽 + 记忆（dock 高度 + 文件列宽）

**Files:**
- Modify: `src/app-shell.ts`（resize 机制 L4561-4631 扩展 `'dock'`/`'dockFile'` 两型；dock 高度/列宽状态 + localStorage）
- Modify: `src/components/panels/gn-detail-dock.ts`（列内横向把手）
- Test: `src/__tests__/app-shell-panel-persistence.test.ts`（扩展）

**Interfaces:**
- Consumes: Task 1 工具；新键：`gn-detail-dock-height`（clamp 120–600，默认 240）、`gn-dock-file-width`（clamp 200–400，默认 280）、`gn-detail-dock-visible`（boolean，默认 true）。
- Produces: `resizing` 联合类型扩为 `'left' | 'right' | 'dock' | 'dockFile' | 'output' | null`；dock 高度经 `.center-panel` 内 dock 元素 `style="height: Npx"`；列宽经 dock 的 `fileColumnWidth` 属性；dock 可见性经 `detailDockVisible` 状态（设计 §1.2 第 6 项「单栏模式切换」的详情区一半；左/右栏切换已有 Ctrl+J 与 palette `toggleRightPanel`，不动）。

- [ ] **Step 1: 写失败测试**（扩展 `src/__tests__/app-shell-panel-persistence.test.ts`）

  ```ts
  it('dock height drag persists to gn-detail-dock-height and clamps to [120,600]', ...)
  it('stored out-of-range dock height falls back to 240', ...)
  it('dock file column width persists to gn-dock-file-width, clamps [200,400]', ...)
  it('detail dock visibility persists and hides the dock (center panel keeps graph area)', ...)
  ```
  拖拽逻辑测试方式：直接调 `(el as any).applyPendingResize()` 前后断言状态值（现有 left/right 拖拽无单测，沿用直调内部方法的低成本模式）。

- [ ] **Step 2: 跑测试确认失败**

  Run: `npx.cmd web-test-runner "src/__tests__/app-shell-panel-persistence.test.ts"`
  Expected: FAIL

- [ ] **Step 3: 实现**

  1. `handleResizeStart/Move/End` 加 `'dock'`（mousemove 用 clientY，向下拖增大）与 `'dockFile'`（clientX，向右拖增大）分支；dock 高度把手为横向条（cursor `row-resize`，CSS 新增 `.resize-handle-v`），列把手复用 `resize-handle-h`。
  2. `handleResizeEnd` 对两新键走 `saveNumber`。
  3. `detailDockVisible`：初始化 `loadBoolean('gn-detail-dock-visible', true)`；palette 新增 `toggle-detail-dock` 命令（label 'Toggle Detail Pane'）；隐藏时 dock 元素 `display:none`（**不卸载**，护栏 #2 同款理由）。

- [ ] **Step 4: 跑测试确认通过**

  Expected: PASS

- [ ] **Step 5: 提交**

  ```bash
  git add src/app-shell.ts src/palette-commands.ts src/components/panels/gn-detail-dock.ts src/__tests__/app-shell-panel-persistence.test.ts
  git commit -m "feat(layout): resizable detail dock with remembered geometry"
  ```

---

### Task 6: 输出面板常驻窄栏 + 可展开 + 高度记忆

**Files:**
- Create: `src/components/panels/gn-output-bar.ts`
- Modify: `src/app-shell.ts`（CSS `.output-panel-container` L388-395 高度改记忆值 + 顶部拖拽把手；模板 L6407-6417 保持门控但移出 center-panel，放到 `.main-content` 之后、status-bar 之前；窄栏在 activeRepository 块内常驻）
- Modify: `src/palette-commands.ts`（L144 toggle 逻辑不变，确认 label 仍为 'Toggle Output Panel'）
- Test: `src/components/panels/__tests__/gn-output-bar.test.ts`（新建）、`src/__tests__/app-shell-output-panel.test.ts`（扩展：窄栏存在性/展开收起联动）

**Interfaces:**
- Consumes: `output-log.service` 的 `getLogEntries`/`subscribeOutputLog`（gn-output-panel 同款订阅）；`dialogs.isOpen/setOpen('outputPanel')`（flag 语义不变，repoScoped 清扫不变）。
- **设计偏差记录**（设计 §1.2 第 7 项）：设计原文是「outputPanel 迁出 dialogStore 成为常驻容器」。本计划改为：**常驻的是窄栏**（无条件渲染，只要有活动仓库），dialogStore flag 降级为「展开态」开关保留。理由：flag 承载 repoScoped 清扫（最后 tab 关闭时防面板复活）与 palette 联动，迁出需重新实现清扫，收益不抵风险；「常驻容器」的意图由窄栏满足。大一统仍不做。
- Produces:
  ```ts
  @customElement('gn-output-bar')
  class GnOutputBar extends LitElement {
    @property() repositoryPath = '';
    // 事件：'toggle'（点击展开/收起，bubbles+composed）
    // 内容：状态点（最新条目 success/failure）+ 最新命令行（repo 过滤后）+ 条目计数 + 展开箭头
    // 无条目时显示 'Output' 占位；高度 28px，样式对齐 .status-bar
  }
  ```
  app-shell：`.main-content` 之后渲染 `${this.activeRepository ? html`<gn-output-bar ... @toggle=${...}></gn-output-bar>` : ''}`，再 `${dialogs.isOpen('outputPanel') ? output-panel-container : ''}`，最后 status-bar。展开容器高度用 `gn-output-panel-height`（clamp 120–600，默认 240），容器顶边 4px 横向拖拽把手调高（复用 Task 5 resize 分支模式，新增 `'output'` 型）。

- [ ] **Step 1: 写失败测试**

  bar 组件测试：
  ```ts
  it('shows the latest repo-filtered entry command and status dot', ...)
  it('emits toggle on click; renders placeholder when log is empty', ...)
  ```
  shell 测试扩展（保留现有 4 个用例不动，新增）：
  ```ts
  it('the slim bar is always rendered with an active repo, and absent on the welcome screen', ...)
  it('the bar toggle button opens/closes the expanded panel (flag + element)', ...)
  it('expanded panel height persists to gn-output-panel-height', ...)
  ```

- [ ] **Step 2: 跑测试确认失败** → Step 3 实现 → Step 4 通过 + 回归 `npx.cmd web-test-runner "src/__tests__/app-shell-output-panel.test.ts"`（原有用例必须仍绿：面板元素在 toggle 前仍为 null——窄栏是 `gn-output-bar`，不冲突）。

- [ ] **Step 5: 提交**

  ```bash
  git commit -m "feat(layout): persistent output bar with expandable panel"
  ```

---

### Task 7: 全量验证 + 打包交付

**Files:** 无新增（验证任务）

- [ ] **Step 1: typecheck** — Run: `npm.cmd run typecheck` → 0 错误
- [ ] **Step 2: 全量测试** — Run: `npm.cmd test` → 全绿（基线 7007 + 本计划新增；如有失败先修再进下一步，禁止带病打包）
- [ ] **Step 3: e2e** — Run: `npm.cmd run test:e2e` → 除已知 CPU 争用偶发外全绿；失败项单跑复核
- [ ] **Step 4: 品牌守卫 + i18n 契约**（含在全量内，确认通过即可）
- [ ] **Step 5: 生产构建** — 确认无 gitcraft 进程占用 exe（`Get-Process gitcraft -ErrorAction SilentlyContinue`；**有进程先告知用户再关**），构建安装版
- [ ] **Step 6: 冒烟清单交用户**：打开仓库 → 中栏上图为提交列表、下图为详情区 → 点右栏文件 diff 出现在详情区（非全屏）→ 点提交文件同上 → 底部窄栏显示最新 git 命令 → 点击展开/拖高 → 重启后栏高/栏宽/可见性保持
- [ ] **Step 7: 提交收尾**（如验证期间有修复）+ 更新 `docs/DESIGN-P1.md` S1 状态 + SDD 账本入账