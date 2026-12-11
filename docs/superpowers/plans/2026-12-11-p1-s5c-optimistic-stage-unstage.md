# S5c 乐观 UI（stage/unstage 即时生效）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 点 Stage/Unstage 后文件行同帧移动/字母同帧翻转（右面板 10 入口 + 左树 2 入口），IPC 成功后静默对账、失败重载回滚，并消除左树 watcher 双拉。

**Architecture:** 组件内「翻转 + 静默校验」：点击时立即按 D1/D2 规则改写本地数组（`isStaged` 翻转 + `untracked↔new` 重映射 + 按 path 合并覆写 + path 序插入），同时镜像 store、bump dirty 世代、派发 `status-changed`；IPC 照发，成功后现有 `loadStatus`/`load` 对账（零新增 IPC），失败 toast + 守卫式重载回滚。renamed/conflicted entry 永不翻转，走原慢路径。

**Tech Stack:** TypeScript + Lit（Web Components）、Tauri 2 IPC、@open-wc/testing + chai + web-test-runner。

**Spec:** `docs/superpowers/specs/2026-12-11-p1-s5c-optimistic-stage-unstage-design.md`（§6 裁决记录具有约束力：renamed 豁免、path 序插入、合并覆写、基线 7220/0）

## Global Constraints

- 在 master 上工作；提交一律 `git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "..."`；英文约定式提交信息；LF→CRLF warning 可忽略。
- 任务间连续执行，不中途请示；全部任务完成后整体审查一次（用户已授权）。
- 测试：全量 `npm.cmd test`（~85s）；单文件 `npx.cmd web-test-runner <file>`；typecheck `npm.cmd run typecheck`。当前基线 **7220/0**、typecheck 0。
- 测试文件里 `__TAURI_INTERNALS__` mock 必须设在组件 import **之前**（模块顶层）；断言用 chai `expect`。
- 防抖相关测试用真实计时器，等待 > 300ms（惯例：`DEBOUNCE_WAIT_MS = 400`，见 `gn-file-status-debounce-dedup.test.ts:45`）。
- 代码注释与 UI 文案一律英文（设计/计划文档中文）。
- 非 ASCII 文件禁用 shell 重写，一律用 edit 工具逐处修改。
- 构建判据：日志含 `Finished 2 bundles`（PowerShell EXIT 1 是 stderr 误报）；NSIS `/S` 静默安装到 `%LOCALAPPDATA%\GitCraft\`；装前查 `Get-Process gitcraft`，运行中必须先告知用户。
- TDD：每个任务先写失败测试（红）再实现（绿）。

## Review Focus

规格 implied 但没有现成测试覆盖、最可能咬人的输入类/失败模式（每条注明钉死它的任务）：

1. **IPC 期间双击/重复触发**：翻转把行移走后第二次手势打不到同一行；右面板无 busy 锁（现状如此），重复 stage IPC 幂等。期望：无重复行、对账收敛。（Task 1 测试 T1b）
2. **IPC 期间切 repo**：失败回滚不得重载错误 repo；隐藏 repo 靠 dirty 缺口 + `ensureStatusFresh` 自愈。（Task 1 测试 T1c）
3. **翻转窗口内 watcher 事件**：对账 load 必须观察到事件（clean 含 bump）→ 防抖跳过，不多付 walk；语义与 S5b 一致。（Task 4 测试 T4c 钉右面板交互、T4a 钉左树）
4. **filter 激活时的目录/批量入口**：翻转范围 = 过滤后 paths，被滤掉的行不得移动。（Task 2 测试 T2f）
5. **conflicted entry 混进 unstage paths**（`handleContextUnstage`/`handleUnstageFile` 无 conflicted 守卫，现状如此）：翻转必须跳过 `isConflicted`，行留在原地走慢路径。（Task 2 测试 T2g）

---

## File Structure

| 文件 | 动作 | 职责 |
|---|---|---|
| `src/components/sidebar/gn-file-status.ts` | Modify | 新增 `optimisticallyMove` 私有 helper；10 个 handler 接线 + 失败回滚（repoPath 捕获 + 守卫式 `loadStatus`） |
| `src/components/sidebar/gn-file-tree.ts` | Modify | 新增 `optimisticallyFlip` 私有 helper；`runMutation` 加可选 `flip` 参数；watcher 防抖接 `treeDirtySeq`/`treeCleanSeq` |
| `src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts` | Create | 右面板乐观翻转测试（Task 1/2） |
| `src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts` | Create | 左树翻转 + watcher 去重测试（Task 3/4） |
| `docs/DESIGN-P1.md` | Modify | §6 P1-5 与 S5 状态节记录本切片落地（Task 5） |

不新建共享模块：右面板（双数组）与左树（扁平数组）的翻转形状不同，各自文件内私有 helper（YAGNI）。

---

### Task 1: 右面板翻转 helper + 单文件 stage/unstage 接线

**Files:**
- Modify: `src/components/sidebar/gn-file-status.ts`（helper 加在 `stageFileSet` 之前的私有方法区；接线 `handleStageFile`:1755 / `handleUnstageFile`:1782）
- Test: Create `src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`

**Interfaces:**
- Consumes: 现有 `runLoadStatus`（seq 守卫 + store 镜像）、`statusDirtySeq`（:1504）、`loadStatus`:1530、`repositoryStore.getState().updateRepoData(path, { status, stagedFiles, unstagedFiles })`。
- Produces: `private optimisticallyMove(paths: string[], toStaged: boolean): void`——Task 2 的其余 8 个 handler 直接调用；失败回滚模式 `const repoPath = this.repositoryPath` → 失败分支 `if (this.repositoryPath === repoPath) await this.loadStatus()`。

**翻转规则（binding，来自 spec D1/D2）：**
- stage：`isStaged→true`，`status: 'untracked'→'new'`；unstage：`isStaged→false`，`status: 'new'→'untracked'`；其余 status 原样。
- **跳过** `status === 'renamed'` 与 `isConflicted` 的 entry（留在源数组，走慢路径）。
- 合并：目标数组已有同 path entry → 不新增，把保留 entry 的 `status` 覆写为翻转后 status；否则添加翻转副本。
- 落位：新增副本按 path 升序插入目标数组（线性扫描第一个 `out[i].path > add.path` 处 splice；无则 push）——**不得 append 末尾**（`areStatusEntriesEqual`:1663 位置敏感，append 会导致对账后行二次跳动）。
- helper 副作用（一次做完）：重写 `this.stagedFiles`/`this.unstagedFiles`（新数组引用，触发 Lit）；`this.statusDirtySeq++`；store 镜像 `updateRepoData(this.repositoryPath, { status: [...stagedFiles, ...unstagedFiles], stagedFiles, unstagedFiles })`；派发 `status-changed`（`detail: { stagedCount, totalCount }`，bubbles+composed）。

- [ ] **Step 1: 写失败测试**

Create `src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`。脚手架照 `gn-file-status-freshness.test.ts`（`__TAURI_INTERNALS__` 顶层先设、`mounted()` fixture `/repo/a` + `ensureStatusFresh()` 收口），但 `stage_files`/`unstage_files` 用可控 gate（照 `gn-file-status-debounce-dedup.test.ts:20` 的 `gate` 模式），以便在 IPC resolve **前**断言 DOM。`get_status` 返回 per-test payload。

测试（handler 经 `(el as any).handleStageFile(entry, new MouseEvent('click'))` 触发，与既有私有调用惯例一致；DOM 断言用 `.section`（[0]=Staged、[1]=Changes）内 `.file-item` 文本）：

- T1a `flips a single file into the Staged section before the IPC resolves`：payload `[{ path: 'a.txt', status: 'modified', isStaged: false, isConflicted: false }]`；gate 住 `stage_files`；调用后 `await el.updateComplete`；断言 Staged 区含 `a.txt`、Changes 区不含；release gate → await → 断言 `get_status` 再被调（对账）且 `el.loading === false`。
- T1b `a repeated stage gesture does not duplicate the row`：同 payload；gate 住；连续两次 `handleStageFile(entry, ...)`（不 await 第一次）；release；断言 Staged 区 `a.txt` 恰一行、`stage_files` 被调 2 次（幂等、无重复行）。
- T1c `failure rolls back only when the repo is still current`：两个子断言——(i) 同 repo 失败：gate reject（invoke 返回 `Promise.reject({ code:'X', message:'boom' })`，经 `invokeCommand` 变 `{success:false}`）→ 断言 `get_status` 再被调（回滚）且 entry 回到 Changes 区；(ii) 切 repo 失败：调用后 `el.repositoryPath = '/repo/b'`，reject → 断言回滚**未**发（无多余 `get_status`）且 `(el as any).statusCleanSeq !== (el as any).statusDirtySeq`（自愈已武装）。
- T1d `unstages a new file back to untracked`：payload staged `{ path:'n.txt', status:'new', isStaged:true }`；`handleUnstageFile` → gate resolve 前断言 Changes 区含 `n.txt`，内部 entry `status === 'untracked'`。
- T1e `stages an untracked file as new`：payload unstaged `{ path:'u.txt', status:'untracked' }` → 断言 Staged 区出现且内部 `status === 'new'`、`isStaged === true`。
- T1f `merges a partially staged path without a duplicate row`：payload 双 entry（`p.txt` staged+unstaged 均 modified）→ stage 之 → 断言 Staged 区 `p.txt` 恰一行；再构造 `q.txt`（staged `new` + unstaged `modified`）→ unstage 之 → 断言保留 entry `status === 'untracked'` 且全列表 `q.txt` 恰一行。
- T1g `inserts the flipped copy at its path-order position`：staged `['b.txt','m.txt']`、unstaged `['a.txt','c.txt']` → stage `a.txt` → 断言 Staged 区行序 `a.txt, b.txt, m.txt`；release 后（对账 payload 同序）断言行序不变（零二次跳动）。
- T1h `mirrors the flip into the repository store and emits status-changed`：翻转后（IPC 未 resolve）断言 `repositoryStore.getState()` 对应 repo 的 `stagedFiles` 含 `a.txt`；`el.addEventListener('status-changed')` 捕获 detail `{ stagedCount: 1, totalCount: 1 }`。

- [ ] **Step 2: 跑红**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`
Expected: FAIL（翻转未发生——行仍在原区 / store 未更新）。

- [ ] **Step 3: 实现 `optimisticallyMove` + 单文件接线**

在 `gn-file-status.ts` 私有方法区（`stageFileSet`:1923 之前）加 helper，签名与规则见上方 Interfaces 块。算法（合并 + path 序插入一次写清）：

```ts
private optimisticallyMove(paths: string[], toStaged: boolean): void {
  if (paths.length === 0 || !this.repositoryPath) return;
  const wanted = new Set(paths);
  const source = toStaged ? this.unstagedFiles : this.stagedFiles;
  let target = toStaged ? this.stagedFiles : this.unstagedFiles;
  const added: StatusEntry[] = [];
  const nextSource = source.filter((e) => {
    if (!wanted.has(e.path) || e.status === 'renamed' || e.isConflicted) return true;
    const flipped: StatusEntry = {
      ...e,
      isStaged: toStaged,
      status: toStaged
        ? e.status === 'untracked' ? 'new' : e.status
        : e.status === 'new' ? 'untracked' : e.status,
    };
    const idx = target.findIndex((t) => t.path === e.path);
    if (idx >= 0) {
      target = target.map((t, i) => (i === idx ? { ...t, status: flipped.status } : t));
    } else {
      added.push(flipped);
    }
    return false;
  });
  if (added.length > 0) {
    const out = [...target];
    for (const add of added) {
      let i = 0;
      while (i < out.length && out[i].path < add.path) i++;
      out.splice(i, 0, add);
    }
    target = out;
  }
  const stagedFiles = toStaged ? target : nextSource;
  const unstagedFiles = toStaged ? nextSource : target;
  this.stagedFiles = stagedFiles;
  this.unstagedFiles = unstagedFiles;
  // The list is no longer server-verified until the reconcile load confirms it
  // (spec D5): a skipped rollback (repo switched mid-IPC) leaves clean !== dirty
  // so the next ensureStatusFresh reloads.
  this.statusDirtySeq++;
  repositoryStore.getState().updateRepoData(this.repositoryPath, {
    status: [...stagedFiles, ...unstagedFiles],
    stagedFiles,
    unstagedFiles,
  });
  this.dispatchEvent(
    new CustomEvent('status-changed', {
      detail: {
        stagedCount: stagedFiles.length,
        totalCount: stagedFiles.length + unstagedFiles.length,
      },
      bubbles: true,
      composed: true,
    }),
  );
}
```

接线 `handleStageFile`（`handleUnstageFile` 同款、`toStaged: false`）：在 conflicted 重定向之后、IPC 之前——

```ts
const repoPath = this.repositoryPath;
this.optimisticallyMove([file.path], true);
const result = await gitService.stageFiles(repoPath, { paths: [file.path] });
if (result.success) {
  await this.loadStatus();
} else {
  showToast(result.error?.message ?? 'Failed to stage file', 'error');
  // Roll the flip back against server truth — but only for the repo this
  // gesture ran in; a switched-away repo self-heals via the dirty gap.
  if (this.repositoryPath === repoPath) await this.loadStatus();
}
```

注意：`status-changed` 的 import/`repositoryStore` 若文件尚未引入则补 import（`runLoadStatus` 已用 `repositoryStore`，大概率已存在）。

- [ ] **Step 4: 跑绿**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`
Expected: PASS（T1a–T1h 全绿）；再跑 `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-freshness.test.ts src/components/sidebar/__tests__/gn-file-status-debounce-dedup.test.ts` 确认 S5b 契约未被破坏（helper bump dirty 不得让 freshness 测试变红——若有红，检查 bump 时机是否在 `runLoadStatus` 捕获 `dirtyAtStart` 之前）。

- [ ] **Step 5: 全量回归 + typecheck**

Run: `npm.cmd test`（预期 7220 + 新增全绿）；`npm.cmd run typecheck`（0 错误）。

- [ ] **Step 6: Commit**

```bash
git add src/components/sidebar/gn-file-status.ts src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "feat: flip file rows optimistically on stage/unstage in changes panel"
```

---

### Task 2: 右面板其余 8 个 handler 接线

**Files:**
- Modify: `src/components/sidebar/gn-file-status.ts`——`handleStageDirectory`:992 / `handleUnstageDirectory`:1014、`handleStageSelected`:2027 / `handleUnstageSelected`:2045、`handleContextStage`:2133 / `handleContextUnstage`:2151、`stageFileSet`:1923 / `unstageFileSet`:1948
- Test: Modify `src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`（追加 describe 块）

**Interfaces:**
- Consumes: Task 1 的 `optimisticallyMove(paths: string[], toStaged: boolean): void` 与失败回滚模式。
- Produces: 无新接口（纯接线）。

**接线规则（每处相同三步）：**
1. 在算出 `paths` 之后（`stageablePaths` 过滤后 / `getFilesUnderPath` 收集后）、IPC 之前：`const repoPath = this.repositoryPath; this.optimisticallyMove(paths, <toStaged>);`
2. IPC 用 `repoPath`（与回滚守卫同源）。
3. 失败分支在 toast 后加 `if (this.repositoryPath === repoPath) await this.loadStatus();`

既有成功路径语义**全部保留**：`stageFileSet` 的 `total` 已在首行捕获（:1924，先于翻转，天然合规）；`handleStageSelected`/`handleUnstageSelected` 成功后的 `selectedFiles` 剔除保留；`reportFilteredScope`/`reportEmptyFilteredScope`/conflicted-skipped toast 文案与计数不变；`handleStageDirectory` 的 `stageablePaths` 过滤保留。`handleStageAllShown`/`handleUnstageAllShown`（:1877/:1880）是传 `filteredUnstagedFiles`/`filteredStagedFiles` 的薄包装，不单独接线。

- [ ] **Step 1: 写失败测试**

在 `gn-file-status-optimistic.test.ts` 追加 `describe('optimistic flip — remaining entry points')`：

- T2a `directory stage flips only the files under the path`：payload `src/x.ts`、`src/y.ts`（unstaged modified）+ `other/z.ts`；`(el as any).handleStageDirectory('src', new MouseEvent('click'))` → gate resolve 前断言 `src/x.ts`、`src/y.ts` 入 Staged 区，`other/z.ts` 不动；`stage_files` args `paths` deep-equal `['src/x.ts','src/y.ts']`。
- T2b `directory unstage flips back`：对称（staged `src/*` → Unstage 目录 → 回 Changes）。
- T2c `multi-select stage flips exactly the selected filtered files`：`(el as any).selectedFiles = new Set(['a.txt'])`，payload 另含未选中的 `b.txt` → `handleStageSelected()` → 断言仅 `a.txt` 移动、成功后 `selectedFiles` 剔除保留（断言 `selectedFiles.size === 0`）。
- T2d `context-menu stage/unstage flip the row`：设 `(el as any).contextMenu = { visible: true, x: 0, y: 0, file: <unstaged entry>, isStaged: false }`（以实际 `ContextMenuState` 形状为准）→ `handleContextStage()` → 断言翻转；conflicted file → `handleContextStage()` → 断言走 `open-conflict-dialog` 事件、**无** IPC、**无**翻转。
- T2e `stage all flips every stageable file and keeps the conflicted toast`：payload 3 个非 conflicted + 1 个 conflicted（unstaged 区）→ `(el as any).stageFileSet(filteredUnstagedFiles)`（或直接调 `stageFileSet(this.unstagedFiles)` 经 getter）→ 断言 conflicted 行留在 Changes 区、其余 3 行入 Staged、`stage_files` paths 不含 conflicted、skipped toast 计数仍为 1（若既有测试已钉 toast 文案，此处只钉 IPC paths + 翻转范围）。
- T2f `an active filter hides files from the flip`：照 `gn-file-status.test.ts` 既有 filter 测试设置过滤（`filterQuery`），目录 stage 只翻过滤命中的行，被滤掉的同目录行**不**移动。
- T2g `conflicted entries never flip even when present in unstage paths`：payload 含 conflicted entry（`isConflicted: true, status: 'conflicted'`），直接 `(el as any).unstageFileSet([conflictedEntry])` → 断言无翻转（行留在原区）但 IPC 照发（现状语义）。
- T2h `renamed entries are never flipped (slow path preserved)`：payload staged `{ path:'r.txt', status:'renamed', isStaged:true }` → `handleUnstageFile(rEntry, ...)` → 断言：行**留在** Staged 区（未翻转）、`unstage_files` 仍被调（paths 含 `r.txt`）、`get_status` 对账被调。
- T2i `bulk failure rolls back`：`stageFileSet` 的 `stage_files` reject → 断言回滚重载发生、行回到 Changes 区。

- [ ] **Step 2: 跑红**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`
Expected: 新增 T2a–T2i FAIL（尚未接线），T1 保持绿。

- [ ] **Step 3: 接线 8 个 handler**

按上方「接线规则」逐处修改（edit 工具，勿整文件重写）。每处 diff 应为 3–5 行。

- [ ] **Step 4: 跑绿**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts`
Expected: 全绿。

- [ ] **Step 5: 全量回归 + typecheck**

Run: `npm.cmd test`；`npm.cmd run typecheck`。Expected: 全绿 / 0。

- [ ] **Step 6: Commit**

```bash
git add src/components/sidebar/gn-file-status.ts src/components/sidebar/__tests__/gn-file-status-optimistic.test.ts
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "feat: extend optimistic flip to directory, selection, context-menu and bulk stage actions"
```

---

### Task 3: 左树翻转（gn-file-tree）

**Files:**
- Modify: `src/components/sidebar/gn-file-tree.ts`——`optimisticallyFlip` 新增（私有方法区）；`runMutation`:377 加第三参数；`handleStage`:396 / `handleUnstage`:413 接线
- Test: Create `src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts`

**Interfaces:**
- Consumes: Task 1 确立的翻转规则（D1/D2：renamed/conflicted 跳过、合并覆写、path 序插入）——但作用对象是**扁平** `entries: StatusEntry[]`（:222），无 store 镜像、无 dirty bump、无 status-changed（树没有这些消费者，spec D6）。
- Produces: `private optimisticallyFlip(paths: string[], toStaged: boolean): void`；`runMutation(fn, failureLabel: string, flip?: () => void)`——`flip` 在 `fn()` 之前调用，失败分支 toast 后 `await this.load()` 回滚（仅当传入 `flip`）。`runMutation` 现有调用方只有 handleStage/handleUnstage（已核实），加可选参数零破坏。

- [ ] **Step 1: 写失败测试**

Create `gn-file-tree-optimistic.test.ts`。脚手架照 `gn-file-tree.test.ts:12-68`（`invokeHistory`/`mockInvoke` 顶层、`renderTree()`、`groupOf()`），但 `stage_files`/`unstage_files` 用 gate 以便 resolve 前断言。fixture entries 自备（含 staged/unstaged/new/renamed/conflicted 各一）。触发方式照既有模式：`.file-row` 上 dispatch `contextmenu` → 点 `.context-menu-item`（文本含 Stage/Unstage）。分组断言用 `groupOf(el, 'Staged'|'Changes'|'Untracked')`。

- T3a `flips a tree row into the Staged group before the IPC resolves`：unstaged `modified` 行 → 右键 Stage → gate 未放时断言该行已在 Staged 组、字母 `M`；release → 断言 `get_status` 再被调（对账 `load()`）。
- T3b `unstages a new file back to untracked`：staged `{ path:'docs/new.md', status:'new', isStaged:true }` → 右键 Unstage → 断言移入 Untracked 组、内部 entry `status === 'untracked'`。
- T3c `skips renamed and conflicted entries`：staged `renamed` 行右键 Unstage → 行留在 Staged 组、IPC 照发、对账照走；conflicted 行右键 Stage → 走 merge-editor 重定向（`open-conflict-dialog` 事件）、无 IPC 无翻转。
- T3d `failure rolls back the flip`：`stage_files` reject → 断言 toast 后 `get_status` 再被调、行回到原组。
- T3e `path-order insert in the flat list`：entries `['src/a.ts'(staged),'src/c.ts'(staged)]` + `['src/b.ts'(unstaged)]` → stage `b.ts` → 断言扁平顺序 `a, b, c`（DOM 行序或内部数组）。

- [ ] **Step 2: 跑红**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`optimisticallyFlip(paths, toStaged)`——与 Task 1 helper 同规则，作用于扁平数组：

```ts
private optimisticallyFlip(paths: string[], toStaged: boolean): void {
  if (paths.length === 0) return;
  const wanted = new Set(paths);
  const next: StatusEntry[] = [];
  const added: StatusEntry[] = [];
  for (const e of this.entries) {
    if (
      wanted.has(e.path) &&
      e.isStaged !== toStaged &&
      e.status !== 'renamed' &&
      !e.isConflicted
    ) {
      const flipped: StatusEntry = {
        ...e,
        isStaged: toStaged,
        status: toStaged
          ? e.status === 'untracked' ? 'new' : e.status
          : e.status === 'new' ? 'untracked' : e.status,
      };
      const retained = next.find(
        (o) => o.path === e.path && o.isStaged === toStaged,
      );
      if (retained) retained.status = flipped.status; // merge overwrite (D2)
      else added.push(flipped);
      continue;
    }
    next.push(e);
  }
  if (added.length > 0) {
    for (const add of added) {
      let i = 0;
      while (i < next.length && next[i].path < add.path) i++;
      next.splice(i, 0, add);
    }
  }
  this.entries = next;
}
```

> **修正（审查后续，`9a16a28`）**：上方 `retained = next.find(...)` 有缺陷，勿照抄——后端同路径的 staged 条目先于 unstaged 输出（`src-tauri/src/commands/staging.rs:45-50`），unstage 方向处理源条目时目标侧（unstaged）尚未进入 `next`，合并落空 → 重复行。实现已改为查完整 `this.entries`（`retained` 与后续 `next.push(e)` 是同一引用，两种顺序下覆写都命中）；renamed 目标另加「永不改标」守卫（`ba989d4`）。见 `docs/DESIGN-P1.md` S5c 审查后续节。

`runMutation` 改造（签名 + flip 时机 + 失败回滚）：

```ts
private async runMutation(
  fn: () => Promise<{ success: boolean; error?: { message?: string } }>,
  failureLabel: string,
  flip?: () => void,
): Promise<void> {
  if (this.busy || !this.repositoryPath) return;
  this.busy = true;
  try {
    flip?.();
    const result = await fn();
    if (result.success) {
      await this.load();
      this.announceRefresh();
    } else {
      showToast(result.error?.message ?? `Failed to ${failureLabel}`, 'error');
      // Undo the optimistic flip against server truth (spec D6).
      if (flip) await this.load();
    }
  } finally {
    this.busy = false;
  }
}
```

`handleStage` 接线（conflicted 重定向之后）：`await this.runMutation(() => gitService.stageFiles(this.repositoryPath!, { paths: [file.path] }), 'stage changes', () => this.optimisticallyFlip([file.path], true));`——`handleUnstage` 同款 `false`。

- [ ] **Step 4: 跑绿**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts src/components/sidebar/__tests__/gn-file-tree.test.ts`
Expected: 新文件全绿 + 既有 gn-file-tree.test.ts 全绿（既有 stage 测试断言 `stage_files` 1 次 + status 重载 > 1 次，翻转不改变 IPC 计数，应天然兼容；若红，检查是否误改了 busy/announce 语义）。

- [ ] **Step 5: 全量回归 + typecheck**

Run: `npm.cmd test`；`npm.cmd run typecheck`。Expected: 全绿 / 0。

- [ ] **Step 6: Commit**

```bash
git add src/components/sidebar/gn-file-tree.ts src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "feat: flip working-copy tree rows optimistically on stage/unstage"
```

---

### Task 4: 左树 watcher 防抖接 dirty/clean 去重（顺手项）

**Files:**
- Modify: `src/components/sidebar/gn-file-tree.ts`——字段区（:247-249 附近）、`handleWatcherEvent`:251、防抖回调:262-265、`load()`:298
- Test: Modify `src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts`（追加 describe 块）

**Interfaces:**
- Consumes: S5b 已发布的右侧同款模式（`gn-file-status-debounce-dedup.test.ts` 为行为参照）。
- Produces: `private treeDirtySeq = 1;` / `private treeCleanSeq = 0;`——语义：`clean === dirty` ⟺「有一次 load 在上个 dirty 信号之后完成」。

**规则：**
- watcher 事件（`handleWatcherEvent` 的 repoPath + eventType 过滤**之后**、防抖调度之前）：`this.treeDirtySeq++`（「已知过期从事件时刻起算」，:1420-1422 同款理由）。
- 防抖回调：`treeCleanSeq === treeDirtySeq` → return（跳过）；否则 `void this.load()`。
- `load()`：入口（repoPath 守卫后）捕获 `const dirtyAtStart = this.treeDirtySeq;`；**仅成功分支**（repoPath 再守卫通过后）置 `this.treeCleanSeq = dirtyAtStart;`。失败分支不写 clean——下一次防抖自然重试。
- 收益钉死：左树 stage 一个文件 = 1 次 status walk（mutation 的 `load()` 观察到自家 `index-changed` 事件 → 防抖跳过），消除 DESIGN-P1.md:167 在案的双拉。

- [ ] **Step 1: 写失败测试**

追加 `describe('gn-file-tree watcher dedup')`（用 `dispatchForTests` from `../../../services/watcher.service.ts`，照 `gn-file-tree.test.ts:29` 的 import；等待常量 400ms）：

- T4a `skips the debounced reload when the mutation's own load caught up`：mount（初始 load 1 次）；清计数；dispatch `index-changed` 事件（repoPath=REPO）；随即 `(el as any).load()` 并 await（模拟 mutation 对账，它捕获含 bump 的世代）；等 400ms；断言 `get_status` 总数 == 2（初始 + 对账），**无**第三次。
- T4b `an external-only watcher event still reloads once`：mount；清计数；dispatch 事件；等 400ms；断言 `get_status` == 1。
- T4c `a burst of events collapses to one reload`：mount；清计数；连续 dispatch 3 次事件；等 400ms；断言 == 1。

- [ ] **Step 2: 跑红**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts`
Expected: T4a FAIL（现在会多付一次 walk）；T4b/T4c 可能已绿（防抖本就合并），保持绿即可。

- [ ] **Step 3: 实现**

按上方「规则」四处 edit：字段、`handleWatcherEvent` bump、防抖回调 skip、`load()` 世代记录。

- [ ] **Step 4: 跑绿**

Run: `npx.cmd web-test-runner src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts src/components/sidebar/__tests__/gn-file-tree.test.ts src/components/sidebar/__tests__/gn-file-tree-discard-parity.test.ts`
Expected: 全绿。

- [ ] **Step 5: 全量回归 + typecheck**

Run: `npm.cmd test`；`npm.cmd run typecheck`。Expected: 全绿 / 0。

- [ ] **Step 6: Commit**

```bash
git add src/components/sidebar/gn-file-tree.ts src/components/sidebar/__tests__/gn-file-tree-optimistic.test.ts
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "perf: dedupe working-copy tree watcher reloads with dirty/clean generations"
```

---

### Task 5: 整体收尾——全量验证、文档、构建、交付验收

**Files:**
- Modify: `docs/DESIGN-P1.md`（§6 P1-5 状态 + S5 状态节，照既有切片记录格式：commit 链、关键裁决、偏差）

**Interfaces:**
- Consumes: Task 1–4 的全部产出。
- Produces: 可安装构建 + 验收材料。

- [ ] **Step 1: 全量测试 + typecheck 终验**

Run: `npm.cmd test`（预期 7220 + 本切片新增测试，0 失败）；`npm.cmd run typecheck`（0 错误）。

- [ ] **Step 2: 更新 DESIGN-P1.md**

照 S5b/S5a 的记录惯例：P1-5 标记完成、S5 状态节追加本切片条目（commit 链、方案 A 裁决、renamed/conflicted 豁免、path 序插入、左树双拉消除），并勾掉 §6 遗留项中「S5c 顺手接左树 watcher 去重」（:167）。

- [ ] **Step 3: Commit docs**

```bash
git add docs/DESIGN-P1.md
git -c user.name="GitCraft Dev" -c user.email="dev@gitcraft.local" commit -m "docs: record S5c optimistic stage/unstage in DESIGN-P1"
```

- [ ] **Step 4: 构建**

Run: `npm.cmd run build`
Expected: 日志含 `Finished 2 bundles`（EXIT 1 为 PowerShell stderr 误报，以日志为准）。

- [ ] **Step 5: 交付用户验收（人工，非自动步骤）**

查 `Get-Process gitcraft`；若在运行，**先告知用户**再装。NSIS `/S` 静默安装到 `%LOCALAPPDATA%\GitCraft\`。然后按 spec §5 手动验收清单点验：右面板单文件/目录/多选/右键/Stage All 的翻转即时性、untracked `?`→`A`、部分暂存不重复行、失败回滚 + toast、renamed 走慢路径、conflicted 路由不变、左树右键翻转、大仓库点验无卡顿。

---

## Self-Review 记录

- **Spec 覆盖**：D1/D2→Task 1（helper 规则 + T1f/T1g）；D3 十入口→Task 1（2）+ Task 2（8，T2a–T2e）；D4 成功/失败→T1a/T1c/T2i/T3d；D5 dirty bump→helper 内 + T1c(ii)；D6 左树→Task 3；D7 顺手项→Task 4；非目标→未触碰（hunk/discard/提交流/冲突对话框零改动）；§4 测试 1–13→T1a–T1h（1,2,3,4,8,9 + 落位）、T2a–T2i（5,6,7,10 + 回滚）、T3a–T3e（11）、T4a–T4c（12,13）。Review Focus 1–5→T1b/T1c/T4a+T4b/T2f/T2g。无缺口。
- **类型一致**：`optimisticallyMove(paths: string[], toStaged: boolean)`（右）与 `optimisticallyFlip(paths: string[], toStaged: boolean)`（左）命名有意区分（作用对象不同）；`runMutation` 第三参数 `flip?: () => void` 与既有两调用方兼容；store 镜像字段 `status/stagedFiles/unstagedFiles` 与 `updateRepoData` 签名一致。
- **比例**：计划 ≈ spec 的 1.5 倍，代码块仅限算法规格（helper 算法、runMutation 改造）与接线模板——均为测试不能完全决定的部分；测试步骤给断言不给全文。合规。