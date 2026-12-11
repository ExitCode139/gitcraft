# Background Catch-up Loader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 从某仓库 tab 切走时，若其记忆视口超出已加载行且 `hasMore`，后台续载器继续按页抓取并**只写 `graphCache` entry**（零渲染/layout/store），切回时 `applyCachedGraph` 直接渲染续载成果——把切回时的等待前移到用户离开期间。

**Architecture:** 三层：①`graphCache` 从 `gn-graph-canvas.ts` 抽到 `src/graph/graph-cache.ts`（纯迁移，canvas re-export 既有导出保持 import 点不破）；②新模块 `src/graph/background-history-loader.ts` 按 repoPath 跑缓存写入型续载循环（每路径至多一个活跃 run，`cancelled` 标志取消，entry 逐出即自然停）；③canvas `willUpdate` 仓库切换分支加两个钩子——切走时按 previousPath 启动续载（视口底缘行 + 200 缓冲为目标深度），切入时 `cancelBackgroundCatchUp(this.repositoryPath)`（在途结果被代守卫丢弃，可见链接管）。可见链/再验证/版本守卫/指示器零改动。

**Tech Stack:** Tauri 2 + Lit + web-test-runner/chai 测试栈；`__TAURI_INTERNALS__.invoke` 文件级 mock 模式。

**Spec:** `docs/superpowers/specs/2026-12-10-background-catchup-loader-design.md`（已批准，commit `9066e45`）

## Global Constraints

- 测试基线：graph 套件 **140**、全量 `npm.cmd test` **7204**、`npm.cmd run typecheck` 零错误。本切片新增：loader 单测 **7**（新文件）+ 集成 **3** → graph 主套件 143、全量 **7214**（以实测为准记录）。
- graph 单套件命令：`npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`（~47s）；loader 单测：`npx.cmd web-test-runner 'src/graph/__tests__/background-history-loader.test.ts'`；全量 ~83s。`web-test-runner.config.mjs` 的 `files: 'src/**/*.test.ts'` 自动收录新文件。
- 命令一律 `npm.cmd` / `npx.cmd`（Windows）；非 ASCII 文件禁用 `Set-Content`/`Get-Content -Raw`，用 edit/write 工具。
- chai 断言风格：`.to.equal` / `.to.be.true` / `.to.be.greaterThan` / `.to.be.at.most`（无 `toBe`）；DOM/异步断言用 `waitUntil` 轮询（机制见指示器计划 Architecture 段）。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`；提交信息英文、约定式前缀。
- 构建：`npm.cmd run tauri:build`，判据日志 `Finished 2 bundles`（EXIT 码误报以日志为准）；NSIS `/S` 静默覆盖安装前**必须先告知用户关闭 gitcraft.exe**。
- 本切片无新 UI 文案、无 Rust 改动、无 Tower 素材。

## Review Focus

spec 暗示但单靠主路径测试盖不住的失效模式，逐条钉到归属任务：

1. **快速来回切 tab（A→B→A→B）**：续载 run 的启动/取消竞态——双开会导致重复追加（OID 重复）或缓存/可见视图不一致。→ Task 2 单测 6（幂等）+ Task 3 T-I8（三跳切换后 OID 唯一、活跃数为 0）。已核实的去重前提：`loadMoreCommits` 的版本守卫（L1948 `if (this.loadVersion !== currentVersion) return;`）位于任何缓存写入（L2003-2008）之前——切走后落地的孤儿可见 fetch 早退、不写缓存，与 loader run 的同页 fetch 不构成双追加。
2. **切回时续载 in-flight**：取消后在途 IPC 结果必须丢弃，否则"缓存比可见视图多一页"。→ Task 2 单测 5（cancel 丢弃）+ Task 3 四个改造后的指示器测试（空白窗口持续存在 ⇔ loader 确被取消丢弃）。
3. **缓存 entry 逐出（tab 关闭 / LRU 8 上限）**：循环必须停，不得对已消失的 entry 写入或崩溃。→ Task 2 单测 3。
4. **续载中途 IPC 失败**：静默停链、无热重试、不污染任何可见状态。→ Task 2 单测 4。
5. **既有测试语义漂移**：`parkInBlankWindow` 的前提是"缓存只首页 + 视口深"——新钩子会让 loader 在切走后把缓存补满，空白窗口消失。helper 必须改造（catchUpHold 跨切回保持武装、`releaseCatchUp` 交还各测试持有）；`resumes the catch-up chain...` 测试的 `releaseGate()` 必须移到切回之后。→ Task 3 Step 1-2（改造后、接线前全绿；接线后仍全绿）。
6. **视口在已加载行内 / 首次访问 repo 切走**：不得启动续载（没有进行中的工作；无 entry 可写）。→ Task 3 T-I7 + 既有 `opens a never-scrolled repo...` 测试（其切走路径 hasMore/底缘行条件不满足，保持零 skip>0 调用）。

设计文档测试条目映射：设计 1（切走启动）→ T-I1；设计 2（targetRows 停止）→ 单测 1；设计 3（耗尽停止）→ 单测 2；设计 4（逐出停止）→ 单测 3；设计 5（切回取消+丢弃）→ 单测 5 + 改造后指示器测试；设计 6（切回渲染更深缓存）→ T-I1 后半段；设计 7（行内不启动）→ T-I7；设计 8（防双开）→ T-I8 + 单测 6。

---

### Task 1: 抽离 graph cache 模块（纯重构）

**Files:**
- Create: `gitcraft/src/graph/graph-cache.ts`
- Modify: `gitcraft/src/components/graph/gn-graph-canvas.ts`（删 L61-111 的本地定义，改 import + re-export）

**Interfaces:**
- Consumes: `Commit` / `RefsByCommit` 类型（`src/types/git.types.ts`）。
- Produces: `GraphCacheEntry`（接口原样）、`graphCache: Map<string, GraphCacheEntry>`、`GRAPH_CACHE_MAX_REPOS = 8`、`cacheGraphPage(path, entry)`、`evictGraphCache(path)`、`clearGraphCacheForTests()`——Task 2/3 依赖。

无新测试（纯迁移）；验证 = 既有套件全绿。

- [ ] **Step 0: 提交计划文档**

```bash
git add docs/superpowers/plans/2026-12-10-background-catchup-loader.md
git commit -m "docs: add background catch-up loader plan"
```

- [ ] **Step 1: 创建 `src/graph/graph-cache.ts`**

把 `gn-graph-canvas.ts` L61-111 **原样迁入**：文档注释、`interface GraphCacheEntry`（L67-81）、`GRAPH_CACHE_MAX_REPOS`、`graphCache`、`cacheGraphPage`（LRU delete+set）、`evictGraphCache`、`clearGraphCacheForTests`。文件头加：

```ts
import type { Commit, RefsByCommit } from '../types/git.types.ts';
```

- [ ] **Step 2: 改 `gn-graph-canvas.ts`**

删除 L61-111 本地定义，在文件 import 区加：

```ts
import {
  graphCache,
  cacheGraphPage,
  evictGraphCache,
  clearGraphCacheForTests,
  type GraphCacheEntry,
} from '../../graph/graph-cache.ts';
// re-export: app-shell.ts 与 4 个测试文件从本模块 import 这两个函数，迁移不破import点
export { evictGraphCache, clearGraphCacheForTests };
```

注意（已核实）：`GraphCacheEntry` 在 canvas L1550 `applyCachedGraph(cached: GraphCacheEntry)` 仍被引用，必须 import（上面的 `type GraphCacheEntry`）；`graphCache`/`cacheGraphPage` 在 canvas 内原为私有（无 export），新模块须 export 二者（Task 2 loader 与单测直接操作），canvas 只 re-export `evictGraphCache`/`clearGraphCacheForTests` 两个既有导出点。全文件 grep 确认无其他本地引用残留。

- [ ] **Step 3: 验证**

Run: `npm.cmd run typecheck` → 零错误；`npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default` → **140 全过**（行为零变化）。

- [ ] **Step 4: Commit**

```bash
git add src/graph/graph-cache.ts src/components/graph/gn-graph-canvas.ts
git commit -m "refactor: extract graph cache into shared module"
```

---

### Task 2: Background catch-up loader 模块（TDD 单测）

**Files:**
- Create: `gitcraft/src/graph/background-history-loader.ts`
- Test: `gitcraft/src/graph/__tests__/background-history-loader.test.ts`（新文件）

**Interfaces:**
- Consumes: `graphCache` / `cacheGraphPage` / `clearGraphCacheForTests`（Task 1）；`getCommitHistory(args: GetCommitHistoryCommand): Promise<CommandResult<Commit[]>>`（`src/services/git/repository.ts` L188；mock throw 经 `invokeCommand` 包装为 `{success:false,error}`，tauri-api.ts L63-98）。
- Produces（Task 3 依赖，签名锁定）:
  - `startBackgroundCatchUp(path: string, targetRows: number): void`
  - `cancelBackgroundCatchUp(path: string): void`
  - `getActiveBackgroundCatchUpCount(path: string): number`（测试钩子）
  - `clearBackgroundCatchUpForTests(): void`（全部标 cancelled + 清 map）

- [ ] **Step 1: 写测试文件（7 个测试，先红）**

文件头用 canvas 测试同款 wiring（L13-26 模式）：`__TAURI_INTERNALS__.invoke` 记录 `invokeHistory` 并委托 `mockInvoke`。

Helpers：

```ts
// 确定性 OID：oid-000000 起递增，用于重复追加检测
function makeCommits(count: number, startIndex: number): Commit[] { /* 字段形状同
  gn-graph-canvas.test.ts makeCommit（L43+）：oid/shortId/summary/message/
  timestamp(整数)/parentIds 等必填项 */ }

function seedEntry(path: string, loaded: number, total: number) {
  const entry = {
    firstPageOids: [], commits: makeCommits(loaded, 0), refsByCommit: {},
    hasMore: true, commitTotal: total, scrollTop: 0,
  };
  graphCache.set(path, entry);
  return entry; // loader 原地改同一对象，测试直接断言此引用
}

function historyCalls(): Array<{ skip?: number; limit?: number }> {
  return invokeHistory
    .filter((c) => c.command === 'get_commit_history')
    .map((c) => c.args as { skip?: number; limit?: number });
}

// 分页 mock：返回 min(limit, total - skip) 条
function setupPageMock(total: number): void {
  mockInvoke = async (command: string, args?: unknown) => {
    if (command === 'get_commit_history') {
      const a = args as { skip?: number; limit?: number };
      const count = Math.max(0, Math.min(a.limit ?? 100, total - (a.skip ?? 0)));
      return makeCommits(count, a.skip ?? 0);
    }
    return null;
  };
}

function waitUntil(pred: () => boolean, what: string): Promise<void> { /* 同 canvas 测试 L2615-2621，300 次 setTimeout(0) 轮询，超时 throw */ }
```

`beforeEach`：`graphCache.clear(); clearBackgroundCatchUpForTests(); invokeHistory.length = 0; mockInvoke = () => Promise.resolve(null);`

7 个测试（describe `'background catch-up loader'`）：

1. **`fetches pages with escalating batches until targetRows, then stops`**：`seedEntry('/r', 100, 10000)`；`setupPageMock(10000)`；`startBackgroundCatchUp('/r', 5000)`；`waitUntil(() => historyCalls().length === 2)`；断言 `historyCalls()` 深比较 `[{skip:100,limit:2000},{skip:2100,limit:4000}]`（escalation 钉死）；`waitUntil(() => getActiveBackgroundCatchUpCount('/r') === 0)`；再等 50ms 断言 calls 仍为 2、entry.commits.length === 6100。
2. **`stops on an empty page and clears hasMore`**：`seedEntry('/r', 100, 100)`；`setupPageMock(100)`（skip=100 → 空页）；`startBackgroundCatchUp('/r', 1e9)`；`waitUntil(() => entry.hasMore === false)`；断言 calls === 1、count === 0。
3. **`stops when the cache entry is evicted mid-loop`**：gate 首个 fetch（pending promise + release 句柄）；`setupPageMock(10000)` 包装 gate；start；`waitUntil(() => historyCalls().length === 1)`；`evictGraphCache('/r')`；release；等 50ms；断言 calls === 1、count === 0（entry 已消失，循环下轮 `graphCache.get` 落空即停）。
4. **`stops on IPC failure without retry`**：mockInvoke 对 `get_commit_history` throw；`seedEntry('/r', 100, 10000)`；start；等 50ms；断言 calls === 1（无热重试）、entry.commits.length === 100（无写入）、count === 0。
5. **`cancel discards the in-flight result`**：gate 首个 fetch；`startBackgroundCatchUp('/r', 500)`；`waitUntil(() => historyCalls().length === 1)`；`cancelBackgroundCatchUp('/r')`；release；等 50ms；断言 entry.commits.length === 100（在途结果被丢弃）、count === 0。
6. **`start is idempotent while a run is active`**：gate 首个 fetch；`startBackgroundCatchUp('/r', 500)` 两次；断言 count === 1；等 50ms 断言 calls === 1；release；`waitUntil(() => entry.commits.length === 2100)`（target 500 ≤ 首批 2000 追加后达标，循环终止）；断言 count === 0。
7. **`cancel then start runs a fresh pass`**：gate 首个 fetch；`startBackgroundCatchUp('/r', 500)`；cancel；再 start（count 回 1）；release；`waitUntil(() => entry.commits.length === 2100)`；等 50ms；断言 OID 唯一（`new Set(commits.map(c=>c.oid)).size === commits.length`，取消的 run 不产生重复追加）、count === 0。

- [ ] **Step 2: 跑测试验证 RED**

Run: `npx.cmd web-test-runner 'src/graph/__tests__/background-history-loader.test.ts'`
Expected: 套件失败——`Failed to resolve import '../background-history-loader.ts'`（模块尚不存在）。

- [ ] **Step 3: 实现 `src/graph/background-history-loader.ts`**

```ts
import { getCommitHistory } from '../services/git/repository.ts';
import { graphCache } from './graph-cache.ts';

interface LoaderRun { cancelled: boolean; }
const activeLoads = new Map<string, LoaderRun>();
const BASE_BATCH_SIZE = 2000;
const MAX_BATCH_SIZE = 16000;

export function startBackgroundCatchUp(path: string, targetRows: number): void {
  if (!path || activeLoads.has(path)) return;   // 幂等：每路径至多一个活跃 run
  const run: LoaderRun = { cancelled: false };
  activeLoads.set(path, run);
  void runLoop(path, run, targetRows);
}

export function cancelBackgroundCatchUp(path: string): void {
  const run = activeLoads.get(path);
  if (run) { run.cancelled = true; activeLoads.delete(path); }
}

export function getActiveBackgroundCatchUpCount(path: string): number {
  return activeLoads.has(path) ? 1 : 0;
}

export function clearBackgroundCatchUpForTests(): void {
  for (const run of activeLoads.values()) run.cancelled = true;
  activeLoads.clear();
}

async function runLoop(path: string, run: LoaderRun, targetRows: number): Promise<void> {
  let batchSize = BASE_BATCH_SIZE;
  try {
    while (!run.cancelled) {
      const entry = graphCache.get(path);
      if (!entry || !entry.hasMore) return;            // 逐出 / 已耗尽
      const loaded = entry.commits.length;
      if (loaded >= targetRows) return;                 // 达标
      const result = await getCommitHistory({ path, limit: batchSize, skip: loaded, allBranches: true });
      if (run.cancelled) return;                        // 取消：在途结果丢弃
      const current = graphCache.get(path);
      if (!current) return;                             // fetch 期间被逐出
      if (!result.success || !result.data) return;      // 瞬态失败：停链，无热重试
      if (result.data.length === 0) { current.hasMore = false; return; }  // 历史耗尽
      current.commits = [...current.commits, ...result.data];
      current.hasMore = current.commitTotal !== null
        ? current.commits.length < current.commitTotal
        : result.data.length >= batchSize;
      batchSize = Math.min(MAX_BATCH_SIZE, batchSize * 2);
    }
  } finally {
    if (activeLoads.get(path) === run) activeLoads.delete(path);
  }
}
```

不写渲染/layout/commitsStore/事件/toast——缓存写入型循环，隐藏期间主线程近零成本。

- [ ] **Step 4: 跑测试验证 GREEN**

Run: `npx.cmd web-test-runner 'src/graph/__tests__/background-history-loader.test.ts'`
Expected: **7 全过**。

- [ ] **Step 5: Commit**

```bash
git add src/graph/background-history-loader.ts src/graph/__tests__/background-history-loader.test.ts
git commit -m "feat: add background catch-up loader module"
```

---

### Task 3: canvas 接线 + 集成测试（TDD）

**Files:**
- Modify: `gitcraft/src/components/graph/gn-graph-canvas.ts`（import 区 + `willUpdate` 仓库切换分支，插入点 L1212 `}` 之后、L1213 `// Clear existing state` 注释之前）
- Modify: `gitcraft/src/components/graph/__tests__/gn-graph-canvas.test.ts`（改造 `parkInBlankWindow` L2718-2794、`resumes the catch-up chain...` L2915-2965 的 releaseGate 位置、`beforeEach` L2803-2805；新测试插在 L3074 `});` 之前）

**Interfaces:**
- Consumes: `startBackgroundCatchUp` / `cancelBackgroundCatchUp` / `getActiveBackgroundCatchUpCount` / `clearBackgroundCatchUpForTests`（Task 2）；`graphCache`（Task 1）；preservation describe 既有 helpers（`setupMultiRepoMocks`/`renderSizedCanvas`/`scrollToRow`/`switchRepo`/`waitUntil`/`catchUpPageCalls`/`hasIndicator`/`internalsOf`/`visibleNodeCount`）。
- Produces: willUpdate 两钩子；3 个新集成测试；改造后的 `parkInBlankWindow`（返回句柄新增 `releaseCatchUp`）。

接线代码（`willUpdate`，紧随保存 previousPath scrollTop 的块之后）：

```ts
      // Background catch-up for the repo being LEFT: if its remembered
      // viewport sits past the cached rows, keep loading in the background
      // (cache-only writes) so switching back is instant.
      if (previousPath) {
        const leavingEntry = graphCache.get(previousPath);
        if (leavingEntry && leavingEntry.hasMore && leavingEntry.commits.length > 0) {
          const scrollTop = this.scrollState?.getScroll().scrollTop ?? 0;
          const viewportHeight = this.containerEl?.clientHeight ?? 0;
          const bottomRow = Math.ceil(
            (scrollTop + viewportHeight - this.PADDING) / this.ROW_HEIGHT
          );
          if (bottomRow > leavingEntry.commits.length) {
            startBackgroundCatchUp(previousPath, bottomRow + 200);
          }
        }
      }
      // The repo being ENTERED takes over: cancel its background loader so
      // an in-flight fetch can't append behind applyCachedGraph's read.
      cancelBackgroundCatchUp(this.repositoryPath);
```

canvas import 区加：`import { startBackgroundCatchUp, cancelBackgroundCatchUp } from '../../graph/background-history-loader.ts';`

测试文件 import 区加：

```ts
import { graphCache } from '../../../graph/graph-cache.ts';
import { getActiveBackgroundCatchUpCount, clearBackgroundCatchUpForTests } from '../../../graph/background-history-loader.ts';
```

- [ ] **Step 1: 改造既有测试设施（先于新测试，保证改造本身中性）**

(a) `parkInBlankWindow` 改造——核心：**catchUpHold 不再在切走后立即释放**，跨切回保持武装（孤儿 fetch 与 loader fetch #1 同被冻结），切回取消 loader 后空白窗口前提不变：

- 删除 L2768 的 `releaseCatchUp();`（切走后那行）。
- 返回对象新增 `releaseCatchUp: () => void`（即原句柄）。
- 文档注释补一句：切走时后台续载器启动但其 fetch 被 catchUpHold 冻结；切回取消它；各测试负责在结束前释放全部挂起（含 releaseCatchUp）。

(b) `resumes the catch-up chain...` 测试：`releaseGate();`（L2948）从"切走后"移到"切回后"——即 `el.repositoryPath = REPO_PATH; await el.updateComplete;`（L2953-2954）之后。注释更新：切走后 loader 启动（gated）、切回取消；releaseGate 后孤儿/loader#1/续链 fetch 全部落地，只有续链的追加存活。断言不变（deepTop、500 行、`catchUpPageCalls() > 0`——续链 fetch 在 clearHistory 之后）。

(c) `beforeEach`（L2803-2805）加 `clearBackgroundCatchUpForTests();`。

- [ ] **Step 2: 跑 graph 套件验证改造中性**

Run: `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`
Expected: **140 全过**——改造（catchUpHold 跨切回武装、releaseGate 后移、beforeEach 清理钩子）在接线前行为中性：无 loader 时孤儿 fetch 的冻结/丢弃语义与旧流程一致。若此处有红，先修改造再往下（新测试的 RED 判据依赖一个全绿的基线）。

- [ ] **Step 3: 写 3 个新集成测试（先红）+ 更新 4 个指示器测试的释放时序**

新测试（`per-repo view state preservation` describe 内、L3074 `});` 之前）。gate 模式：包装 `mockInvoke`，`get_commit_history && path===REPO_PATH && skip>0` 时 `await gate`。

**T-I1 `continues loading in the background when switching away from a deep view`**：
```ts
setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
// gate 挂起 skip>0 的 REPO 调用
const el = await renderSizedCanvas(100);
scrollToRow(el, 400);
await new Promise((r) => setTimeout(r, 10));   // 孤儿 fetch 在途
await switchRepo(el, SMALL);                    // 切走：loader 启动，fetch 同被 gate
releaseGate();                                  // 孤儿被版本守卫丢弃；loader 追加
await waitUntil(
  () => (graphCache.get(REPO_PATH)?.commits.length ?? 0) === 500,
  'the background loader to fill the cache'
);
expect(el.repositoryPath).to.equal(SMALL);      // 仍在别的 tab
clearHistory();
await switchRepo(el, REPO_PATH);                // 切回：渲染更深缓存
// eslint-disable-next-line @typescript-eslint/no-explicit-any
expect((el as any).commits.length).to.equal(500);
expect(hasIndicator(el, 'Restoring view...')).to.be.false;  // 视口在行上，无指示
```

**T-I7 `does not start the background loader when the viewport is within the loaded rows`**：
```ts
setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
const el = await renderSizedCanvas(100);        // 从未滚动：视口在顶部行内
clearHistory();
await switchRepo(el, SMALL);
expect(
  findCommands('get_commit_history').filter((c) => {
    const a = c.args as { path?: string; skip?: number } | undefined;
    return a?.path === REPO_PATH && (a?.skip ?? 0) > 0;
  }).length
).to.equal(0);
```
（clearHistory 在切走**前**——钩子在 willUpdate 同步启动 loader，其首个 fetch 会落在 clearHistory 之后，可被检测。）

**T-I8 `runs a single loader pass across rapid tab switches`**：
```ts
setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
// 同款 gate
const el = await renderSizedCanvas(100);
scrollToRow(el, 400);
await new Promise((r) => setTimeout(r, 10));
await switchRepo(el, SMALL);        // loader run#1 启动（gated）
await switchRepo(el, REPO_PATH);    // 取消 run#1；续链启动（gated）
await switchRepo(el, SMALL);        // 孤儿化续链；loader run#2 启动（gated）
releaseGate();                      // 孤儿/#1/续链丢弃；run#2 唯一写入者
await waitUntil(
  () => (graphCache.get(REPO_PATH)?.commits.length ?? 0) === 500,
  'the second loader pass to fill the cache'
);
await new Promise((r) => setTimeout(r, 50));
expect(getActiveBackgroundCatchUpCount(REPO_PATH)).to.equal(0);
const commits = graphCache.get(REPO_PATH)?.commits ?? [];
expect(new Set(commits.map((c) => c.oid)).size).to.equal(commits.length);  // 无重复追加
```

4 个指示器测试的释放时序更新（接线后 loader 已存在，各测试必须释放全部挂起）：
- **handover 测试**：指示器断言后 → `releaseCatchUp()`（孤儿+#1 丢弃，缓存保持 100）→ `armChainHold()` → `releaseRevalidation()` → 后续不变（续链 fetch 过已解除的 catchUpHold、被 chainHold 冻结 → 计数接管 → `releaseChainHold()` → 500 行、指示清空）。
- **flag-clear 测试**：`releaseRevalidation()` → 50ms → `releaseCatchUp()` → `switchRepo(el, SMALL)`（切走钩子为 REPO 启动 run#3，hold 已解除、即刻跑完，无悬挂）→ 断言不变。
- **revalidation-fail 测试**：`failRevalidation()` → `releaseRevalidation()` → clamp/隐藏断言不变 → 结束前 `releaseCatchUp()`。
- **scroll-back 测试**：`scrollToRow(el, 10)` → 隐藏断言不变 → 结束前 `releaseCatchUp()`。

- [ ] **Step 4: 跑 graph 套件验证 RED**

Run: `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`
Expected: **T-I1 与 T-I8 失败**（无接线 → loader 不存在 → 缓存停留 100 → waitUntil 超时）；T-I7 空过（守卫钉）；既有 140（含改造后的 helper/resumes/指示器测试）全过——改造在接线前行为中性。

- [ ] **Step 5: 接线实现（上方"接线代码"块）**

- [ ] **Step 6: 跑 graph 套件验证 GREEN**

Run: 同 Step 4。Expected: **143 全过**。

- [ ] **Step 7: 全量验证**

Run: `npm.cmd test` → 预期 **7214**（7204 + 7 单测 + 3 集成；以实测记录）；`npm.cmd run typecheck` → 零错误。

- [ ] **Step 8: Commit**

```bash
git add src/components/graph/gn-graph-canvas.ts src/components/graph/__tests__/gn-graph-canvas.test.ts
git commit -m "feat: continue catch-up loading in background when switching tabs"
```

---

### Task 4: 构建、安装与用户验收

- [ ] **Step 1: 构建**

Run: `npm.cmd run tauri:build`（后台，~数分钟）。判据：日志 `Finished 2 bundles`；产物 `src-tauri/target/release/bundle/nsis/GitCraft_0.1.0_x64-setup.exe` 时间戳更新。

- [ ] **Step 2: 告知用户关闭 gitcraft.exe，NSIS `/S` 静默覆盖安装**

`Start-Process <安装包> -ArgumentList '/S' -Wait`；核对 `%LOCALAPPDATA%\GitCraft\gitcraft.exe` 时间戳 = 新构建。

- [ ] **Step 3: 用户验收脚本（vscode 仓库，203k commits）**

1. 冷开 vscode repo → 深拖 scrollbar 至远处（计数增长中）→ **切到别的 tab 停留 2-3 秒** → 切回：应**直接**看到深处行（后台已追平），或仅剩短暂 Restoring/计数（离开时间不够追平时）。
2. 对照旧行为：离开期间不再"切回才继续 loading"。
3. 指示器回归：极快切回（后台未追平）仍见 Restoring view... → (X of Y) 交接。
4. 行内切走切回：无指示、即时渲染（既有 preserve 行为不回归）。

- [ ] **Step 4: 验收通过后追加切片 ledger**

`.superpowers/sdd/2026-12-10-graph-per-repo-view-state/progress.md` 追加：切片名、提交链（design `9066e45` → plan → Task 1-3 commits）、测试数（143/7214 实测）、构建/安装时间戳、用户验收结论。