# S5b Palette Cache + Stage Dedup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 命令面板打开零阻塞（branches 读 store、tracked files TTL 缓存）+ 侧栏 stage/unstage/discard 消除 watcher 防抖冗余第二次 `get_status`。

**Architecture:** 四层独立改动：①cache.service.ts 复活 `trackedFilesCache` 单例并收口在 `listTrackedFiles` 服务函数；②app-shell `handleRefresh` 挂 `invalidateRepositoryCache` 失效钩子；③`openCommandPalette` branches 改 store 读 + 空回退 IPC；④gn-file-status 防抖定时器回调内 dirty/clean 序列跳过。Task 1→2 线性依赖（2 消费 1 的失效函数）；Task 3、4 独立。

**Tech Stack:** Tauri 2 + Lit + WebView2；web-test-runner/chai；文件级 `__TAURI_INTERNALS__` mock 模式。

**Spec:** `docs/superpowers/specs/2026-12-10-s5b-palette-cache-stage-dedup-design.md`（已批准，commit `47f858b`）

## Global Constraints

- 测试基线：全量 `npm.cmd test` **7214**、graph 143、`npm.cmd run typecheck` 零错误；本片新增测试后基线相应上调（计划内每任务给出预期新增数）。
- 命令一律 `npm.cmd`/`npx.cmd`（Windows）；测试运行用 `npx.cmd web-test-runner <file>`（服务/组件测试无需 `--group`）。
- 提交身份 GitCraft Dev <dev@gitcraft.local>（`git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit`），英文约定式提交信息，master 直提。
- 无后端改动、无 UI 文案、无新依赖。
- `listTrackedFiles` 签名不变：`(path: string) => Promise<CommandResult<string[]>>`。
- 缓存键一律 `createCacheKey(path, 'tracked-files')`（既有 `createCacheKey` 会转义路径中的冒号）。

## Review Focus

规格暗示但没有单一任务测试直接覆盖、最可能咬到真实用户的失效模式（每行钉到 owning task 的测试）：

1. **失败/过期加载误标 clean → 防抖跳过吃掉刷新**：`get_status` 失败或结果被更新代际取代时 `statusCleanSeq` 不得置位，否则 watcher 防抖跳过会让列表停在旧状态直到下一个事件。→ Task 4 Step 1 测试 5（失败不跳过）+ 测试 2（fetch 期间 bump 不跳过）。
2. **checkout/操作后 tracked files 缓存陈旧**：切分支或任何状态变更操作后开面板，文件列表必须是新的。→ Task 2 Step 1（handleRefresh 失效）+ Task 1 Step 1（invalidateRepositoryCache 按仓库前缀失效）。
3. **store branches 陈旧**：分支在别处创建/删除/checkout 后开面板看到旧列表。缓解已存在——`gn-branch-list` 监听 `repository-refresh` 重载并重镜像 store（gn-branch-list.ts:846、:1232-1236），且 `handleRefresh` 必派发该事件（app-shell.ts:5270-5277）。→ 不新增测试，Task 3 的注释写明该依赖；人工验收覆盖（新建分支→开面板）。
4. **缓存命中返回共享数组被调用方改动**：`listTrackedFiles` 命中缓存返回同一实例；当前唯一调用方（面板）只读。→ 服务函数 JSDoc 写明"返回值只读"；不新增测试。
5. **跨 tab 切换丢刷新**：A 仓库 watcher 定时器未触发时切到 B，B 的加载把全局 clean 追平，A 的定时器若跳过——切回 A 时是否丢数据。已验证安全：`updated()` 在 repositoryPath 变化时无条件 `statusDirtySeq++` 并 `loadStatus()`（gn-file-status.ts:1469、:1478），切回必重载。→ Task 4 测试 3（repository-refresh 窗口期不跳过）从机制上钉住 dirty 语义。

---

### Task 1: trackedFilesCache + listTrackedFiles 缓存收口

**Files:**
- Modify: `src/services/cache.service.ts`（新增单例；`invalidateRepositoryCache`、`clearAllCaches` 纳入）
- Modify: `src/services/git/repository.ts:178-182`（`listTrackedFiles` 加缓存）
- Modify: `src/__tests__/app-shell-multi-repo.test.ts:125-127`（顶层 beforeEach 加 `clearAllCaches()`——测试隔离，见 Step 3 末）
- Test: `src/services/__tests__/tracked-files-cache.test.ts`（新建）

**Interfaces:**
- Consumes: 既有 `LRUCache`、`createCacheKey`、`CommandResult<T>`（`{success, data?, error?}`，api.types.ts:8-12）。
- Produces: `trackedFilesCache: LRUCache<string[]>`（cache.service.ts 导出，maxSize 16、ttl 2 分钟）；`listTrackedFiles(path)` 签名不变、命中缓存时零 IPC。Task 2 依赖 `invalidateRepositoryCache` 现在会清 trackedFilesCache。

- [ ] **Step 1: 写失败测试**

新建 `src/services/__tests__/tracked-files-cache.test.ts`。文件级 mock 必须在任何 import 之前（仓库惯例）：

```ts
const invoked: string[] = [];
let statusResponses: Array<unknown> = [];

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string) => {
    invoked.push(command);
    if (command === 'list_tracked_files') {
      const next = statusResponses.shift();
      if (next instanceof Error) return Promise.reject(next);
      return Promise.resolve(next ?? null);
    }
    return Promise.resolve(null);
  },
  transformCallback: () => 0,
};

import { expect } from '@open-wc/testing';
import { listTrackedFiles } from '../git/repository.ts';
import { trackedFilesCache, invalidateRepositoryCache, clearAllCaches } from '../cache.service.ts';
```

describe `listTrackedFiles cache`，5 个测试（beforeEach：`invoked.length = 0; statusResponses = []; clearAllCaches();`）：
1. `caches a successful result and serves the next call without IPC`：`statusResponses = [['a.txt', 'b.txt']]` → 第一次调用 `{success:true, data:['a.txt','b.txt']}` 且 `invoked` 含 1 次 `list_tracked_files`；第二次调用 data 相同且 `list_tracked_files` 计数仍 1。
2. `does not cache failures`：`statusResponses = [new Error('boom')]` → 结果 `success === false`；再补 `statusResponses = [['x.txt']]` 调用 → 又发 1 次 IPC 且 data `['x.txt']`（失败未污染缓存）。
3. `invalidateRepositoryCache clears the repo's entry only`：先缓存 `/repo/one`；`invalidateRepositoryCache('/repo/one')`；再调用 `/repo/one` → 发 IPC；`trackedFilesCache.get(createCacheKey('/repo/two','tracked-files'))` 不受影响（需先给 two 也缓存一条）。
4. `clearAllCaches clears tracked files`：缓存后 `clearAllCaches()` → `trackedFilesCache.getStats().size === 0`。
5. `keys are path-scoped`：`/repo/one` 与 `/repo/two` 各缓存一条后互不串（one 命中不发 IPC、two 命中不发 IPC）。

- [ ] **Step 2: 运行确认失败**

Run: `npx.cmd web-test-runner src/services/__tests__/tracked-files-cache.test.ts`
Expected: FAIL——`trackedFilesCache` 未导出（import 报错）/缓存行为断言红。

- [ ] **Step 3: 实现**

`src/services/cache.service.ts`：
- 在 `searchResultCache` 之后新增：
```ts
export const trackedFilesCache = new LRUCache<string[]>({
  maxSize: 16,
  ttl: 2 * 60 * 1000, // 2 minutes (backstop; handleRefresh invalidates on any mutation)
});
```
- `invalidateRepositoryCache` 追加 `trackedFilesCache.invalidatePrefix(prefix);`
- `clearAllCaches` 追加 `trackedFilesCache.clear();`

`src/services/git/repository.ts` 的 `listTrackedFiles` 改为（签名不变）：
```ts
/** List the repo's tracked files. Results are cached per repo path
 * (TTL 2min backstop; app-shell's handleRefresh invalidates on any state-
 * mutating operation). The returned array is SHARED between cached hits —
 * treat it as read-only. */
export async function listTrackedFiles(
  path: string,
): Promise<CommandResult<string[]>> {
  const key = createCacheKey(path, 'tracked-files');
  const cached = trackedFilesCache.get(key);
  if (cached) return { success: true, data: cached };
  const result = await invokeCommand<string[]>('list_tracked_files', { path });
  if (result.success && result.data) {
    trackedFilesCache.set(key, result.data);
  }
  return result;
}
```
（从 `../cache.service.ts` import `trackedFilesCache, createCacheKey`——注意 repository.ts 的相对路径是 `src/services/git/`，cache.service 在 `src/services/`，即 `../cache.service.ts`，与 security-credentials.ts:2 同款。）

**测试隔离（同提交内）**：`src/__tests__/app-shell-multi-repo.test.ts` 的多个用例对同一路径（如 `/repo/a`）调 `list_tracked_files` 并断言 IPC 发出/门控 resolver 被触发（:2517、:2524-2560、:2576、:2608、:2656、:2713、:2744）——缓存引入后同文件后续用例会命中缓存导致断言失败或 waitUntil 超时。修法：该文件**顶层** `beforeEach`（:125-127，现只有 `dialogs.reset()`）追加 `clearAllCaches()`（import 自 `../services/cache.service.ts`）。顶层（而非 :130 describe 内）以确保覆盖全文件。

- [ ] **Step 4: 运行确认通过 + 回归**

Run: `npx.cmd web-test-runner src/services/__tests__/tracked-files-cache.test.ts` → 5 过。
Run: `npx.cmd web-test-runner src/services/__tests__/cache.service.test.ts` → 全过（既有）。
Run: `npx.cmd web-test-runner src/__tests__/app-shell-multi-repo.test.ts` → 全过（隔离修复生效）。
Run: `npm.cmd run typecheck` → 零错误。

- [ ] **Step 5: 提交**

```bash
git add src/services/cache.service.ts src/services/git/repository.ts src/services/__tests__/tracked-files-cache.test.ts src/__tests__/app-shell-multi-repo.test.ts
git commit -m "feat: cache listTrackedFiles results per repo path"
```

---

### Task 2: handleRefresh 失效钩子

**Files:**
- Modify: `src/app-shell.ts`（import + `handleRefresh` :5204-5288）
- Test: `src/__tests__/app-shell-refresh-cache-invalidation.test.ts`（新建）

**Interfaces:**
- Consumes: Task 1 的 `trackedFilesCache`、`invalidateRepositoryCache`、`createCacheKey`。
- Produces: `handleRefresh()` 对当前 active 仓库失效 trackedFilesCache（无行为签名变化）。

- [ ] **Step 1: 写失败测试**

新建 `src/__tests__/app-shell-refresh-cache-invalidation.test.ts`，mock 模式照抄 `app-shell-palette-open-file.test.ts`（`invokeCallArgs`/`mockResponses`/`failures` + `__TAURI_INTERNALS__` 先于 import）。imports：`AppShell`、`../app-shell.ts`、`uiStore, repositoryStore`、`trackedFilesCache, createCacheKey` from `../services/cache.service.ts`、`mockRepo` 同款工厂。

beforeEach：清 `invokeCallArgs`/`mockResponses`/`failures`、`uiStore.setState({toasts: []})`、`repositoryStore.getState().reset()`、`clearAllCaches()`（从 cache.service import）。

3 个测试：
1. `handleRefresh invalidates the active repo's tracked-files cache`：`trackedFilesCache.set(createCacheKey('/repo/one','tracked-files'), ['a.txt'])`；`el = document.createElement('gn-app-shell')`，`(el as any).activeRepository = { repository: mockRepo('/repo/one','one') }`；`await (el as any).handleRefresh()`；断言 `trackedFilesCache.get(createCacheKey('/repo/one','tracked-files'))` 为 `undefined`。
2. `handleRefresh without an active repo is a no-op and does not throw`：不设 activeRepository → `await (el as any).handleRefresh()` 不抛；`trackedFilesCache` 中预置条目仍在。
3. `handleRefresh leaves other repos' caches intact`：预置 `/repo/one` 与 `/repo/two` 两条；active `/repo/one`；handleRefresh 后 one 被清、two 仍在。

（handleRefresh 内部 IPC：`open_repository`/`get_remotes` 等默认 mock 返回 null → invokeCommand 包成 `{success:true, data:null}`，不触错误 toast；`graphCanvas?.refresh` 为 undefined 安全；`searchIndexService.refresh` 走 mock invoke 返回 null。若实测有额外必需 mock，按最小补齐。）

- [ ] **Step 2: 运行确认失败**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-refresh-cache-invalidation.test.ts`
Expected: 测试 1、3 FAIL（缓存未被清）；测试 2 可能已过（无操作即无失效）。

- [ ] **Step 3: 实现**

`src/app-shell.ts`：
- 顶部 import 区加 `import { invalidateRepositoryCache } from './services/cache.service.ts';`
- `handleRefresh` 内，`refreshingPath` 捕获之后（:5219 之后）、任何 await 之前插入：
```ts
    // S5b: any state-mutating operation may have changed the tracked-file
    // set (checkout, commit, external tools) — drop this repo's cached
    // listTrackedFiles result so the next palette open re-reads it.
    if (refreshingPath) {
      invalidateRepositoryCache(refreshingPath);
    }
```
（决策记录：放在捕获后立即执行而非 dispatch 前后——刷新一开始就代表状态可能已变，在途缓存条目一律视为可疑；且无 active 仓库时 `refreshingPath === null` 自然跳过。）

- [ ] **Step 4: 运行确认通过 + 回归**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-refresh-cache-invalidation.test.ts` → 3 过。
Run: `npx.cmd web-test-runner src/__tests__/app-shell-palette-open-file.test.ts` → 全过（既有面板测试不回归）。
Run: `npm.cmd run typecheck` → 零错误。

- [ ] **Step 5: 提交**

```bash
git add src/app-shell.ts src/__tests__/app-shell-refresh-cache-invalidation.test.ts
git commit -m "feat: invalidate tracked-files cache on repository refresh"
```

---

### Task 3: 命令面板 branches 改 store 读 + 空回退

**Files:**
- Modify: `src/app-shell.ts`（`openCommandPalette` :5486-5533）
- Test: `src/__tests__/app-shell-palette-branch-source.test.ts`（新建）

**Interfaces:**
- Consumes: `OpenRepository.branches: Branch[]`（repository.store.ts:14）；Task 1 的 `listTrackedFiles` 缓存（面板文件条目不再每次全量 IPC）。
- Produces: `openCommandPalette(initialQuery?)` 行为：store branches 非空 → 零 `get_branches` IPC；为空 → 回退 IPC（保留 requestId/path 守卫与失败 toast）。`paletteBranches`/`paletteTrackedFiles` 属性名不变。

- [ ] **Step 1: 写失败测试**

新建 `src/__tests__/app-shell-palette-branch-source.test.ts`。mock 模式照抄 `app-shell-palette-open-file.test.ts`；`mockResponses` 预置：
```ts
mockResponses['get_branches'] = () => [{ name: 'ipc-branch', shorthand: 'ipc-branch', isHead: true, isRemote: false, targetOid: 'abc', upstream: null, isStale: false }];
mockResponses['list_tracked_files'] = () => ['a.txt'];
```
（Branch 字段形状照 gn-branch-list/repository.store 测试里的 Branch 字面量。）

helper：
```ts
function shellWithBranches(branches: Branch[]): AppShell {
  const el = document.createElement('gn-app-shell') as AppShell;
  (el as any).activeRepository = { repository: mockRepo('/repo/one', 'one'), branches };
  return el;
}
```
（`activeRepository` 直接赋值绕过 store 订阅——与既有 palette 测试同款；`openCommandPalette` 只读 `this.activeRepository`。）

4 个测试（每个末尾 `await (el as any).openCommandPalette()` 后断言；beforeEach 清 invoked/mock/toasts/reset store，并 `clearAllCaches()`——防同文件用例间 trackedFilesCache 串扰）：
1. `uses store branches without an IPC when the store has them`：`shellWithBranches([storeBranch])` → 打开后面板 branches = store 条目；`invokeCallArgs` 中 `get_branches` 计数 0；`list_tracked_files` 计数 1（缓存已清，必为一次真实 IPC——文件仍走服务）。
2. `falls back to IPC when store branches are empty`：`shellWithBranches([])` → `get_branches` 计数 1；`paletteBranches` = IPC 条目。
3. `falls back to IPC when branches is undefined`：`activeRepository` 无 branches 字段（`{ repository: mockRepo(...) }`）→ 同测试 2。
4. `store hit with IPC failure elsewhere does not toast for branches`：`failures['get_branches']` 不设，但 store 有 branches → 打开后 error toast 计数 0（store 路径根本不碰 get_branches，失败 toast 不可能出现）。

- [ ] **Step 2: 运行确认失败**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-palette-branch-source.test.ts`
Expected: 测试 1 FAIL（现状恒发 get_branches）；2/3/4 现状可能已过。

- [ ] **Step 3: 实现**

`openCommandPalette`（app-shell.ts:5486-5533）改造，保持既有注释语义：

```ts
    if (this.activeRepository) {
      const path = this.activeRepository.repository.path;
      // S5b: the always-mounted branch list mirrors branches into the store
      // (gn-branch-list.ts), and background repos get them via badge
      // hydration; every mutating operation re-mirrors through
      // `repository-refresh`. Read the store instead of re-walking refs on
      // every palette open; fall back to IPC only when the store has none
      // (branch-list load failure / very first frame).
      const storeBranches = this.activeRepository.branches ?? [];
      const [branchResult, filesResult] = await Promise.all([
        storeBranches.length > 0
          ? Promise.resolve(null)
          : gitService.getBranches(path),
        gitService.listTrackedFiles(path),
      ]);
      // …既有 requestId/path 守卫不动…
      if (storeBranches.length > 0) {
        this.paletteBranches = storeBranches;
      } else if (branchResult) {
        // …既有 branchResult.success / 失败 toast 分支逐字保留…
      }
      // …filesResult 分支不动…
```

实现要点：`storeBranches` 在 await 前捕获（路径守卫已保证 await 期间仓库未换）；`branchResult === null` 只在 store 命中时出现，既有 `if (branchResult.success)` 块外套一层 null 判断即可，失败 toast 逻辑原样保留在 IPC 分支内。

- [ ] **Step 4: 运行确认通过 + 回归**

Run: `npx.cmd web-test-runner src/__tests__/app-shell-palette-branch-source.test.ts` → 4 过。
Run: `npx.cmd web-test-runner src/__tests__/app-shell-palette-open-location.test.ts src/__tests__/app-shell-palette-open-file.test.ts src/__tests__/app-shell-palette-integrations.integration.test.ts` → 全过。
Run: `npx.cmd web-test-runner src/__tests__/app-shell-multi-repo.test.ts` → 全过（其面板用例 seed `branches: []` → 走 IPC 回退路径，行为不变；:2524 的竞态守卫用例同理仍走 IPC）。
Run: `npm.cmd run typecheck` → 零错误。

- [ ] **Step 5: 提交**

```bash
git add src/app-shell.ts src/__tests__/app-shell-palette-branch-source.test.ts
git commit -m "feat: read command palette branches from the repository store"
```

---

### Task 4: watcher 防抖 dirty/clean 跳过

**Files:**
- Modify: `src/components/sidebar/gn-file-status.ts:1417-1428`（`debouncedLoadStatus` 定时器回调）
- Test: `src/components/sidebar/__tests__/gn-file-status-debounce-dedup.test.ts`（新建）

**Interfaces:**
- Consumes: 既有 `statusDirtySeq`（:1499）/`statusCleanSeq`（:1500）/`runLoadStatus` 的 clean 置位语义（:1600，仅成功+最新）。
- Produces: `debouncedLoadStatus` 定时器到期时若 `statusCleanSeq === statusDirtySeq` 则跳过加载。`loadStatus`/`ensureStatusFresh`/`refresh` 公开行为不变。

**语义依据（recon 已验证，实现者不必重查）**：
- `statusCleanSeq = dirtyAtStart` 仅在成功且 `isLatestForPath` 时执行——失败（:1563-1581 早退）与过期（:1554-1555 早退）都不置位。
- 跳过检查必须在**定时器回调内**：入口同步判会与"加载在途期间 watcher 再 bump"竞态。
- 跨 tab 安全：`updated()` 路径切换无条件 `statusDirtySeq++`（:1469）+ `loadStatus()`（:1478）。

- [ ] **Step 1: 写失败测试**

新建 `src/components/sidebar/__tests__/gn-file-status-debounce-dedup.test.ts`。mock 照抄 `gn-file-status-freshness.test.ts`（文件级 `__TAURI_INTERNALS__`，`invoked` 计数 + `statusPayload`），另加门控能力：

```ts
let invoked: string[] = [];
let statusPayload: unknown = [];
let gate: { promise: Promise<void>; release: () => void } | null = null;

(globalThis as Record<string, unknown>).__TAURI_INTERNALS__ = {
  invoke: (command: string) => {
    invoked.push(command);
    if (command === 'get_status') {
      if (gate) return gate.promise.then(() => statusPayload);
      return Promise.resolve(statusPayload);
    }
    return Promise.resolve(null);
  },
  transformCallback: () => 0,
};
```

`mounted()` helper 照抄 freshness 测试（fixture + `ensureStatusFresh()` 落定）。`DEBOUNCE = 300`（与 `STATUS_REFRESH_DEBOUNCE_MS` 一致），等待用 `await new Promise((r) => setTimeout(r, 400))`。触发 watcher 路径直接调私有箭头属性：`(el as any).handleWatcherEvent({ repoPath: '/repo/a', eventType: 'index-changed' })`。

beforeEach：`invoked = []; statusPayload = []; gate = null;`。

5 个测试：
1. `a watcher-triggered debounce after an explicit load is skipped`：mounted → `invoked.length = 0` → 触发 watcher 事件 → `await (el as any).loadStatus()`（显式加载，捕获含 bump 的 dirty）→ 等 400ms → `get_status` 计数 **1**（仅显式那次）。
2. `a watcher event arriving during the fetch is NOT skipped`：**顺序关键——watcher 事件必须在 loadStatus 启动之后触发**（否则 bump 落在 dirtyAtStart 捕获之前，会被合法跳过）：设 gate（不 release）→ `const p = (el as any).loadStatus()`（在途，dirtyAtStart 已捕获）→ 触发 watcher 事件（dirty 再 bump + 设定时器）→ `gate.release()` → `await p`（首载完成，clean=旧 dirty ≠ 新 dirty）→ 等 400ms → 计数 **2**（定时器到期时 clean<dirty，照常加载；gate promise 已 resolve，第二次加载直接返回 payload）。
3. `a repository-refresh during the debounce window still loads`：mounted → `invoked.length = 0` → 触发 watcher 事件 → `window.dispatchEvent(new CustomEvent('repository-refresh'))`（stage-all 路径 bump dirty）→ 等 400ms → 计数 **1**（定时器到期时 dirty≠clean，加载发生）。
4. `a pure external edit (watcher only) still loads`：mounted → `invoked.length = 0` → 触发 watcher 事件 → 等 400ms → 计数 **1**（无显式加载追平，跳过条件不成立）。
5. `a failed load does not mark clean — the debounce still reloads`：mounted → `statusPayload` 置为会让 `invokeCommand` 返回失败的形态——本文件 mock 直接 resolve，失败通过 gate-reject 实现：改 mock 支持 `let failNext = false;` 时 `get_status` 返回 `Promise.reject({ code:'x', message:'boom' })` → `invoked.length = 0` → 触发 watcher 事件 → `await (el as any).loadStatus().catch(() => {})`（显式加载失败，clean 不置位）→ `failNext = false` → 等 400ms → 计数 **2**（失败未标 clean，定时器照常重试）。

- [ ] **Step 2: 运行确认失败**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-debounce-dedup.test.ts`
Expected: 测试 1 FAIL（现状双拉，计数 2 ≠ 1）；2/3/4/5 现状已过（它们钉的是"不该跳过"的场景）。

- [ ] **Step 3: 实现**

`gn-file-status.ts` 的 `debouncedLoadStatus`（:1417-1428）定时器回调改为：

```ts
    this.statusRefreshTimeout = setTimeout(() => {
      this.statusRefreshTimeout = null;
      // S5b: a load that completed after this watcher event fired already
      // observed its generation (clean === dirty) — the list is current, so
      // the second get_status a stage/unstage/discard would otherwise cause
      // is skipped. Any signal since that load (another watcher event,
      // repository-refresh, a tab switch) leaves them unequal and we load.
      if (this.statusCleanSeq === this.statusDirtySeq) return;
      this.loadStatus();
    }, GnFileStatus.STATUS_REFRESH_DEBOUNCE_MS);
```

其余（入口的 clearTimeout + `statusDirtySeq++`）逐字保留。

- [ ] **Step 4: 运行确认通过 + 回归**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-debounce-dedup.test.ts` → 5 过。
Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-freshness.test.ts` → 全过（ensureStatusFresh 契约不回归）。
Run: `npm.cmd run typecheck` → 零错误。

- [ ] **Step 5: 提交**

```bash
git add src/components/sidebar/gn-file-status.ts src/components/sidebar/__tests__/gn-file-status-debounce-dedup.test.ts
git commit -m "feat: skip redundant watcher-debounced status load after an explicit one"
```

---

### Task 5: 全量验证 + 构建 + 安装 + 用户验收

**Files:** 无代码改动（验证与交付）。

- [ ] **Step 1: 全量测试**

Run: `npm.cmd test`
Expected: 全过；总数 = 7214 + 本片新增（Task 1: 5，Task 2: 3，Task 3: 4，Task 4: 5 = **+17 → 7231**；若实测有出入，以实际为准并记 ledger）。

- [ ] **Step 2: typecheck**

Run: `npm.cmd run typecheck` → 零错误。

- [ ] **Step 3: 构建**

Run: `npm.cmd run tauri:build`（后台）。
判据：日志出现 `Finished 2 bundles at:`（EXIT 码不可靠，PowerShell 会把 tauri 的 stderr 信息误报为 NativeCommandError）。

- [ ] **Step 4: 安装**

先确认 `gitcraft.exe` 未在运行（`Get-Process gitcraft`）；**若在运行，必须先告知用户关闭，不得擅自 kill**。然后：
`Start-Process src-tauri\target\release\bundle\nsis\GitCraft_0.1.0_x64-setup.exe -ArgumentList '/S' -Wait`
核对 `%LOCALAPPDATA%\GitCraft\gitcraft.exe` 时间戳更新为新构建。

- [ ] **Step 5: 用户验收（vscode 仓库）**

① Ctrl+K 打开命令面板即时弹出（无等待空白），分支/文件条目齐全；② 新建文件并 stage 后再开面板能搜到新文件；③ 切分支后开面板文件列表是新的；④ stage 一个文件，列表更新速度与之前一致（无回归、无陈旧）；⑤ 侧栏 stage-all / diff 面板 stage hunk 后文件列表照常更新。

- [ ] **Step 6: 收尾**

ledger 记录验收结论；更新 `docs/DESIGN-P1.md` §S5 状态节（S5b 完成）；剩余 S5c（P1-5 乐观 UI）另开切片。