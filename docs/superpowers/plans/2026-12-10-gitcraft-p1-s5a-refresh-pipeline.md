# P1-S5a 刷新管道实施计划（P1-1 轻量刷新 + P1-2 并行化）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 dock 的 `@file-edited`/`@status-changed` 从完整 `handleRefresh` 改接最窄的 status 刷新（stage 一个 hunk 从 5+ IPC + 图全量重走降到 1 IPC），并把 `handleRefresh` 内三个独立 IPC 读取并行化。

**Architecture:** app-shell 新增去抖的 `refreshWorkingTreeState()`（复用既有 `status-refresh` 窗口事件通道）；`handleRefresh` 把 graph/搜索索引提前启动、`open_repository ∥ get_remotes ∥ is_auto_fetch_running` 并行，路径先捕获、store 写守卫、错误合并语义全部保持。两个独立提交，可单独回滚。

**Tech Stack:** Lit + web-test-runner（`@open-wc/testing`，chai 仅 `.to.equal`/`.include` 风格）+ Tauri invoke mock。

**Spec:** `docs/superpowers/specs/2026-12-10-p1-s5a-refresh-pipeline-design.md`

## Global Constraints

- Windows PowerShell：用 `npm.cmd` / `npx.cmd`，禁 .ps1 脚本。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`（`git -c user.name=... -c user.email=...`），约定式前缀，信息英文。
- 单测命令：`npx.cmd web-test-runner '<路径>' --group default`；全量 `npm.cmd test`（基线 7184 passed，只增不减）；typecheck `npm.cmd run typecheck`；构建 `npm.cmd run tauri:build`。
- chai 无 `toBe`/`closeTo`，只用 `.to.equal`/`.to.be.true`/`.include` 等既有风格。
- 重启/关闭用户的 gitcraft.exe 前必须先告知；安装用 NSIS `/S` 静默 + 轮询安装进程退出后核对 installed exe LastWriteTime。
- 图谱/分支列表等可观测行为不得改变；本片无新 UI 文案。

## Review Focus

- 右面板隐藏时从 dock stage：`status-refresh` 无人监听，标签页脏点必须仍由 watcher 的 badge hydration 路径（app-shell L1292）更新——Task 1 钉住"窄路径无条件派发事件、不抛错"，面板隐藏路径列入 Task 3 人工验收。
- `handleRefresh` 在无活动仓库时（`refreshingPath === null`）不得发起 remotes/autofetch，但仍须派发 `repository-refresh`——Task 2 测试钉死。
- 并行化后 tab 切换：`get_remotes` 结果必须写回捕获路径而非新活动 tab（`loadRepositoryRemotes` 本身 path-keyed）——既有 tab 切换竞态测试 + Task 2 新增"remotes 在 open 未决时已发起"测试共同钉死。
- 持续超过去抖窗口的 stage 爆发：每个安静窗口恰好 1 次 `status-refresh`（真 trailing 去抖，非节流）——Task 1 测试钉死。
- `searchIndexService.refresh` 的目标从"await 后的 activeRepository"改为"捕获的 refreshingPath"（path-pin 修正）：tab 切换中途不得把搜索刷新打到新仓库——Task 2 测试钉死调用参数。

---

### Task 1: P1-1 dock 事件的窄刷新通道

**Files:**
- Create: `src/__tests__/app-shell-working-tree-refresh.test.ts`
- Modify: `src/app-shell.ts`（新增 `workingTreeRefreshTimer` 字段 + `refreshWorkingTreeState()` 方法；改 L6649-6650 两个绑定；`disconnectedCallback` 清 timer）

**Interfaces:**
- Consumes: 既有 `status-refresh` 窗口事件（gn-file-status L1125 已监听 → `refresh()` → `loadStatus()`，序列守卫）。
- Produces: `private refreshWorkingTreeState(): void` —— trailing 去抖 300ms 后 `window.dispatchEvent(new CustomEvent('status-refresh'))`；字段 `private workingTreeRefreshTimer: number | null = null`。

- [ ] **Step 1: 写失败测试** `src/__tests__/app-shell-working-tree-refresh.test.ts`

Harness 照 `app-shell-multi-repo.test.ts`：模块级 `invokeCallArgs` + `mockResponses`，`__TAURI_INTERNALS__` mock 在 import 之前；`createAppShell()` + `document.body.appendChild` + `await el.updateComplete`；dock 取 `el.shadowRoot!.querySelector('gn-detail-dock')`；`beforeEach` 清 `invokeCallArgs`、`mockResponses`、`localStorage`、`uiStore` toasts。种子仓库照 `mockRepo()`（path `/repo/a`）。

```ts
// 测试 1（RED 核心）：status-changed 不再触发完整刷新
it('status-changed from the dock does not run the full repository refresh', async () => {
  // 渲染带仓库的 shell，await updateComplete，清空 invokeCallArgs
  // dock.dispatchEvent(new CustomEvent('status-changed', { bubbles: true, composed: true }))
  // await new Promise(r => setTimeout(r, 400))  // 过去抖窗口
  // 断言：invokeCallArgs 中 open_repository / get_commit_history / get_remotes 计数均为 0
  //（现状各 ≥1 → RED）
});

// 测试 2：窄事件确实派发
it('status-changed dispatches the narrow status-refresh event once', async () => {
  // window.addEventListener('status-refresh', spy)；dispatch status-changed；等 400ms
  // 断言 spy 调用 1 次（现状 0 次 → RED）
});

// 测试 3：真 trailing 去抖——爆发合并为安静窗口一次
it('collapses a burst of status-changed into one status-refresh per quiet window', async () => {
  // dispatch ×3 → 等 150ms → dispatch ×2 → 等 400ms
  // 断言 status-refresh 恰好 1 次
});

// 测试 4：file-edited 同样走窄路径
it('file-edited from the dock uses the narrow path', async () => {
  // dispatch file-edited（detail: { path, repositoryPath }）；等 400ms
  // 断言 open_repository/get_commit_history 计数 0，status-refresh 1 次
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-working-tree-refresh.test.ts" --group default`
Expected: 4 个用例全 FAIL（现状走完整 handleRefresh：无 status-refresh 事件、open_repository/get_commit_history 被调）。

- [ ] **Step 3: 实现 `refreshWorkingTreeState()`**

在 `src/app-shell.ts` 的 `handleRefresh` 附近新增（字段 + 方法）。注意是**真 trailing 去抖**（每次事件重置 timer），与设计文档草图的 `if (timer !== null) return` 不同——草图是节流语义，计划以本步为准：

```ts
private workingTreeRefreshTimer: number | null = null;

/** dock 报告的工作树/索引局部变化（stage/unstage、diff 保存）。
 *  最窄刷新：去抖后派发既有 status-refresh 窗口事件，让文件列表重读
 *  一次 status。ref/提交/图都没变——不做 openRepository/remotes/graph。
 *  watcher 的 index-changed 路径是第二道防线。 */
private refreshWorkingTreeState(): void {
  if (this.workingTreeRefreshTimer !== null) {
    clearTimeout(this.workingTreeRefreshTimer);
  }
  this.workingTreeRefreshTimer = window.setTimeout(() => {
    this.workingTreeRefreshTimer = null;
    window.dispatchEvent(new CustomEvent('status-refresh'));
  }, 300); // 与 GnFileStatus.STATUS_REFRESH_DEBOUNCE_MS 对齐
}
```

绑定改为（L6649-6650）：

```ts
@file-edited=${() => this.refreshWorkingTreeState()}
@status-changed=${() => this.refreshWorkingTreeState()}
```

`disconnectedCallback` 中追加 `if (this.workingTreeRefreshTimer !== null) { clearTimeout(this.workingTreeRefreshTimer); this.workingTreeRefreshTimer = null; }`。

- [ ] **Step 4: 跑测试确认通过**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-working-tree-refresh.test.ts" --group default`
Expected: 4 passed。再跑相关回归：`npx.cmd web-test-runner "src/__tests__/app-shell-diff-dock.test.ts" "src/components/panels/__tests__/gn-detail-dock.test.ts" --group default` → 全绿。

- [ ] **Step 5: 提交**

```bash
git add src/app-shell.ts src/__tests__/app-shell-working-tree-refresh.test.ts
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "perf(app-shell): route dock working-tree events through narrow status refresh (P1-1)"
```

---

### Task 2: P1-2 handleRefresh 并行化

**Files:**
- Create: `src/__tests__/app-shell-refresh-parallel.test.ts`
- Modify: `src/app-shell.ts:5200-5272`（`handleRefresh` 内部重排）

**Interfaces:**
- Consumes: 既有 `loadRepositoryRemotes(repoPath)`（内部 catch，永不 reject）、`ensureAutoFetchRunning(path)`、`graphCanvas.refresh()`、`searchIndexService.refresh(repoPath)`。
- Produces: `handleRefresh()` 对外语义不变（`async (): Promise<void>`，refreshInFlight/refreshQueued 合并、`repository-refresh` 派发带 `source: 'app-shell'` + `repoPath`）。

**实现形态**（重排 `handleRefresh` try 块，语义逐条保持）：

```ts
let refreshingPath: string | null = null;
if (this.activeRepository) {
  refreshingPath = this.activeRepository.repository.path;   // 路径先捕获（既有竞态测试钉住）
}
// P1-2：图重走与搜索索引不消费 openRepository 的结果，立即启动；
// 搜索索引目标改用捕获路径（tab 切换中途不得打到新仓库）。
this.graphCanvas?.refresh?.();
if (refreshingPath) {
  searchIndexService.refresh(refreshingPath);
}
// P1-2：两个独立 IPC 读取与 openRepository 并行发起。
const remotesStep = refreshingPath ? this.loadRepositoryRemotes(refreshingPath) : Promise.resolve();
const autoFetchStep = refreshingPath ? this.ensureAutoFetchRunning(refreshingPath) : Promise.resolve();
try {
  if (refreshingPath) {
    const result = await gitService.openRepository({ path: refreshingPath });
    // ……原 store 写守卫 + 错误 toast 原样保留……
  }
  await Promise.all([remotesStep, autoFetchStep]);
  window.dispatchEvent(new CustomEvent('repository-refresh', { detail: { source: 'app-shell', ...(refreshingPath ? { repoPath: refreshingPath } : {}) } }));
} finally {
  this.refreshInFlight = false;
  endBgWork('repo-refresh');
}
// ……refreshQueued 递归段原样保留……
```

注意：`beginBgWork('repo-refresh')`/`refreshInFlight` 置位保持在最前（diag 挂钩不变）；graph/搜索/两个 step 的启动放在 `refreshInFlight` 置位之后、`try` 之前或之内均可，但 `finally` 必须仍覆盖 `Promise.all` 的 await。

- [ ] **Step 1: 写失败测试** `src/__tests__/app-shell-refresh-parallel.test.ts`

Harness 同 Task 1。种子仓库 `/repo/a` 并 `(el as any).activeRepository = { repository: mockRepo('/repo/a','a') }`。

```ts
// 测试 1（RED 核心）：get_remotes 与 open_repository 并行发起
it('starts get_remotes while open_repository is still in flight', async () => {
  // mockResponses['open_repository'] 返回 deferred（捕获 resolveOpen，不 resolve）
  // const p = (el as any).handleRefresh(); await setTimeout(0)
  // 断言：invokeCallArgs 含 get_remotes（现状：被 open_repository 挡住 → RED）
  // 清理：resolveOpen(mockRepo 结果对象 {success:true,data:...})；await p
});

// 测试 2（RED 核心）：图刷新不再排在 openRepository 之后
it('kicks off the graph refresh without waiting for open_repository', async () => {
  // (el as any).graphCanvas = { refresh: () => calls.push('graph'), getLoadedCommits: () => [] }
  // deferred open_repository；(el as any).handleRefresh()；await setTimeout(0)
  // 断言：calls 含 'graph'（现状：空 → RED）
});

// 测试 3（护栏，前后皆绿）：dispatch 必须等两个并行读取都落定
it('dispatches repository-refresh only after open_repository and get_remotes settle', async () => {
  // deferred open_repository + deferred get_remotes
  // handleRefresh()；await tick
  // 监听 window repository-refresh → dispatched 标志
  // resolveOpen()；await tick → 断言 dispatched === false（remotes 未落定）
  // resolveRemotes()；await p → 断言 dispatched === true
});

// 测试 4（护栏）：无活动仓库时不发起独立读取，但仍派发事件
it('with no active repository, skips the repo reads but still dispatches', async () => {
  // 不设 activeRepository；handleRefresh()；await p
  // 断言：invokeCallArgs 无 get_remotes/is_auto_fetch_running；window 收到 repository-refresh
});

// 测试 5（path-pin）：搜索索引刷新用捕获路径
it('pins the search-index refresh to the captured repo path', async () => {
  // 监听 searchIndexService.refresh 调用参数（spy 替换 (el 之外)——
  // searchIndexService 是模块级单例：用 stub 替换其 refresh 方法记录参数）
  // deferred open_repository；handleRefresh()
  // 断言：searchIndexService.refresh 以 '/repo/a' 被调（启动时刻即调用，参数为捕获路径）
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-refresh-parallel.test.ts" --group default`
Expected: 测试 1、2、5 FAIL（RED——deferred open_repository 未决时，旧代码走不到 get_remotes/图刷新/搜索索引）；3、4 现状即绿（护栏，钉住"并行化不得把 dispatch 提前/不得对空仓库发起读取"）。

- [ ] **Step 3: 按上方"实现形态"重排 `handleRefresh`**

原 store 写守卫、toast、`refreshInFlight`/`refreshQueued`、`beginBgWork`/`endBgWork`、`repository-refresh` detail 结构逐字保留；只改启动顺序与并行结构。

- [ ] **Step 4: 跑测试确认通过 + 既有刷新回归**

Run: `npx.cmd web-test-runner "src/__tests__/app-shell-refresh-parallel.test.ts" --group default` → 全绿。
再跑既有刷新语义回归：`npx.cmd web-test-runner "src/__tests__/app-shell-multi-repo.test.ts" "src/__tests__/app-shell-config-watch.test.ts" "src/__tests__/app-shell-ref-context-menu.integration.test.ts" --group default` → 全绿（尤其 "handleRefresh tab-switch race"）。

- [ ] **Step 5: 提交**

```bash
git add src/app-shell.ts src/__tests__/app-shell-refresh-parallel.test.ts
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "perf(app-shell): parallelize independent handleRefresh reads (P1-2)"
```

---

### Task 3: 全量回归 + 打包 + 用户验收

**Files:**
- Modify: `docs/DESIGN-P1.md`（§6 追加 S5a 实施状态节，照 S1/S2/S3a 先例）

- [ ] **Step 1: 全量单测 + typecheck**

Run: `npm.cmd test`（基线 7184 passed，只增不减——新测试文件 +9~10 用例）；`npm.cmd run typecheck`。
Expected: 全绿，EXIT:0。

- [ ] **Step 2: 构建 + 安装**

记录启动时刻 → `npm.cmd run tauri:build`（后台，判据 `Finished 2 bundles` + `EXIT:0` + 产物 mtime 新于启动时刻 + dist 含新标记 `status-refresh` 派发）。安装前确认 gitcraft 未运行（运行中则先告知用户）；NSIS `/S` 静默安装 + 轮询安装进程退出 + 核对 `C:\Users\Edmond\AppData\Local\GitCraft\gitcraft.exe` LastWriteTime。

- [ ] **Step 3: 更新设计文档状态**

`docs/DESIGN-P1.md` §6 追加"### S5a 实施状态（2026-12-10）"：两项完成、IPC 计数前后对比（stage hunk：5+ IPC + 图全量重走 → 1 IPC）、剩余小尾巴（S5b/S5c 待做）。提交：`docs: record S5a refresh-pipeline status`。

- [ ] **Step 4: 用户验收（大仓库实测）**

请用户在 vscode 仓库：① stage 一个 hunk/文件，感受文件列表更新是否更快更顺；② 右面板隐藏时 stage，确认标签页脏点仍更新；③ 正常拖分隔条无回归。用户确认后本片收尾；S5b（P1-3 命令面板缓存 + P1-4 stage 去重，注：P1-1 落地后 P1-4 语义需重新评估）另开切片。