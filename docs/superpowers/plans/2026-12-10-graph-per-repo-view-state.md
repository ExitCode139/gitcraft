# 图谱视图状态按仓库保留实施计划（切 tab 回归修复）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 切回已访问仓库瞬间恢复滚动位置 + 全部已加载 commits（不重拉深层页）；后台 revalidation 只在历史真变化时才重载视图；保持空白 bug 修复语义（无跨仓库滚动污染、clamp/checkLoadMore 兜底、新仓库/被逐出仓库从顶部打开）。

**Architecture:** `graphCache` 条目从"仅首页"扩为"完整已加载集 + 视图元数据"（`firstPageOids`/`commitTotal`/`scrollTop` 新字段）；`loadMoreCommits` 每追加一页就地更新缓存条目；`willUpdate` 切仓库时把当前 scrollTop 写回旧路径条目、从新路径条目恢复（无条目 = 0，取代 `403501a` 的硬重置）；`loadCommits` 新增 preserve 分支——background + 无搜索 + 首页 OID 未变时不覆盖已恢复的深层视图，仅刷新 refs/total。

**Tech Stack:** Lit + web-test-runner（`@open-wc/testing`，chai `.to.equal`/`.to.be.greaterThan`/`.to.be.at.most`/`.to.include` 风格）+ 全局 `mockInvoke` Tauri mock。

**Spec:** `docs/superpowers/specs/2026-12-10-graph-per-repo-view-state-design.md`

**裁决记录:** 曾考虑 v1 加 `MAX_CACHED_COMMITS_PER_REPO = 500` 截断，已撤回——截断直接违背"切回恢复全部已加载 commits"的目标；内存边界由 LRU 8 + 会话生命周期（tab 关闭逐出）兜底。若日后有内存压力，作为后续项加截断 + 部分恢复。

## Global Constraints

- Windows PowerShell：用 `npm.cmd` / `npx.cmd`，禁 .ps1 脚本；非 ASCII 文件用 edit/write 工具，禁 `Set-Content`/`Get-Content -Raw`。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`（`git -c user.name=... -c user.email=...`），约定式前缀，信息英文。
- 单文件测试：`npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`（约 42s，基线 131 全绿）；全量 `npm.cmd test`（基线 **7195**，约 120s）；typecheck `npm.cmd run typecheck`。
- 测试只走全局 `mockInvoke`/`invokeHistory` 与模块级缓存（`clearGraphCacheForTests()`/`evictGraphCache()`），不得真实启动 Tauri。
- 不动 `@git-identity-changed` / `@jira-config-changed`（后续项）；不清理临时诊断代码（独立 chore 提交）；不改 `commits.store.ts`。
- 修复版覆盖安装到 `%LOCALAPPDATA%\GitCraft`（NSIS `/S` 静默）；**安装/重启前必须先告知用户关闭 gitcraft.exe**。
- 本切片独立提交，不混入 S5a 其他改动。

## File Structure

| 文件 | 改动 |
|---|---|
| `src/components/graph/gn-graph-canvas.ts` | ① `GraphCacheEntry`（L67）扩字段；② `loadCommits` 成功路径缓存写入（L1705）+ `getCommitTotal` 回调补写条目 commitTotal（L1691）+ preserve 分支（L1590 失败检查后、L1593 `realCommits.clear()` 前）；③ `loadMoreCommits` 缓存更新（L1871 `setHasMore` 后、L1876 布局分支前）；④ `applyCachedGraph`（L1501）恢复 commitTotal + 滚动条跨度；⑤ `willUpdate` repositoryPath 分支（L1186）：旧路径 scrollTop 回写 + 恢复式 setScroll 取代硬重置（L1272-1275）+ 缓存分支 clamp/checkLoadMore（L1280-1287） |
| `src/components/graph/__tests__/gn-graph-canvas.test.ts` | 新增 `describe('per-repo view state preservation')`（放 'reload while scrolled past the loaded rows' describe 之后）：4 个测试 + describe 内自带 helpers |

## Task 1: 提交设计文档微调 + 本计划

- [ ] **Step 1: 提交**

```powershell
git add docs/superpowers/specs/2026-12-10-graph-per-repo-view-state-design.md docs/superpowers/plans/2026-12-10-graph-per-repo-view-state.md
git -c user.name='GitCraft Dev' -c user.email='dev@gitcraft.local' commit -m "docs: graph per-repo view state implementation plan"
```

## Task 2: RED——钉死回归的测试

**Files:**
- Test: `src/components/graph/__tests__/gn-graph-canvas.test.ts`

- [ ] **Step 1: 写失败测试**

在 `'reload while scrolled past the loaded rows'` describe 的收尾 `});`（约 L2585）之后插入新 describe。该文件惯例是每个 describe 自带 helpers（`internalsOf`/`waitUntil`/`scrollToRow`/`catchUpPageCalls`/`visibleNodeCount`/`renderSizedCanvas` 都作用域在旧 describe 内），新 describe 复制这套小 helper + 一个**按 `args.path` 分流的多仓库分页 mock**。

```ts
  // ── Per-repo view state preservation (tab-switch regression) ──────────
  describe('per-repo view state preservation', () => {
    const SMALL = '/small/repo';

    type ViewInternals = {
      scrollState: {
        setScroll(top: number, left: number): void;
        getScroll(): { scrollTop: number; scrollLeft: number };
      };
      virtualScroll: {
        getRenderData(viewport: unknown): { nodes: unknown[] };
        getContentSize(): { width: number; height: number };
      };
      getViewport(): { height: number };
      sortedNodesByRow: unknown[];
      hasMoreCommits: boolean;
      isLoading: boolean;
      totalLoadedCommits: number;
      PADDING: number;
      ROW_HEIGHT: number;
    };

    function internalsOf(el: GnGraphCanvas): ViewInternals {
      return el as unknown as ViewInternals;
    }

    async function waitUntil(pred: () => boolean, what: string): Promise<void> {
      for (let i = 0; i < 300; i++) {
        if (pred()) return;
        await new Promise((r) => setTimeout(r, 0));
      }
      throw new Error(`timed out waiting for ${what}`);
    }

    /**
     * Multi-repo paginated mock: each path serves its own `total`-commit
     * history in pages of `pageSize`. `changed` flips a repo's history to a
     * rewritten one (a new commit prepended) to simulate external changes.
     */
    function setupMultiRepoMocks(totals: Record<string, number>): {
      markChanged: (path: string) => void;
    } {
      const changed = new Set<string>();
      mockInvoke = async (command: string, args?: unknown) => {
        switch (command) {
          case 'get_commit_history': {
            const a = args as { path?: string; skip?: number; limit?: number } | undefined;
            const path = a?.path ?? '';
            const skip = a?.skip ?? 0;
            const limit = a?.limit ?? 100;
            let total = totals[path] ?? 0;
            if (changed.has(path)) total += 1; // history rewritten under us
            return makeMoreCommits(Math.max(0, Math.min(limit, total - skip)), skip);
          }
          case 'get_commit_total': {
            const a = args as { path?: string } | undefined;
            let total = totals[a?.path ?? ''] ?? 0;
            if (changed.has(a?.path ?? '')) total += 1;
            return total;
          }
          case 'get_refs_by_commit':
            return {};
          case 'get_commits_stats':
          case 'get_commits_signatures':
          case 'search_commits':
            return [];
          default:
            return null;
        }
      };
      return { markChanged: (path: string) => changed.add(path) };
    }

    async function renderSizedCanvas(commitCount: number): Promise<GnGraphCanvas> {
      const el = await fixture<GnGraphCanvas>(
        html`<gn-graph-canvas
          style="height: 400px"
          .repositoryPath=${REPO_PATH}
          .commitCount=${commitCount}
        ></gn-graph-canvas>`
      );
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
      return el;
    }

    function visibleNodeCount(el: GnGraphCanvas): number {
      const internals = internalsOf(el);
      return internals.virtualScroll.getRenderData(internals.getViewport()).nodes.length;
    }

    function scrollToRow(el: GnGraphCanvas, row: number): void {
      const internals = internalsOf(el);
      internals.scrollState.setScroll(internals.PADDING + row * internals.ROW_HEIGHT, 0);
    }

    function catchUpPageCalls(): number {
      return findCommands('get_commit_history').filter(
        (c) => ((c.args as { skip?: number } | undefined)?.skip ?? 0) > 0
      ).length;
    }

    async function switchRepo(el: GnGraphCanvas, path: string): Promise<void> {
      el.repositoryPath = path;
      await el.updateComplete;
      await new Promise((r) => setTimeout(r, 200));
      await el.updateComplete;
    }

    beforeEach(() => {
      clearGraphCacheForTests();
    });

    it('restores deep-loaded commits and the scroll position when switching back', async () => {
      // REGRESSION PIN: deep-scroll a repo, switch away, switch back — the
      // loaded deep pages and the scroll depth must come back with it.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Catch up to the full 500-row history
      scrollToRow(el, 400);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');
      scrollToRow(el, 400);
      const deepTop = internals.PADDING + 400 * internals.ROW_HEIGHT;

      // Switch away, then back
      await switchRepo(el, SMALL);
      clearHistory();
      await switchRepo(el, REPO_PATH);

      // The deep view is restored instantly from the cache...
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(500);
      // ...and the scroll depth comes back with it
      expect(internals.scrollState.getScroll().scrollTop).to.equal(deepTop);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);

      // The background revalidation must NOT re-fetch the deep pages
      await new Promise((r) => setTimeout(r, 100));
      expect(catchUpPageCalls()).to.equal(0);
      // The deep view survives the revalidation (preserve branch)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(500);
      expect(internals.sortedNodesByRow.length).to.equal(500);
    });

    it('reloads to the first page when revalidation finds the history changed', async () => {
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // The repo gains a commit while its tab is in the background
      await switchRepo(el, SMALL);
      const mocks = setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      mocks.markChanged(REPO_PATH);

      await switchRepo(el, REPO_PATH);
      await waitUntil(() => !internals.isLoading, 'the revalidation to finish');
      await new Promise((r) => setTimeout(r, 50));

      // History changed → the view reloads to the (rewritten) first page,
      // and the viewport is never left blank
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(100);
      expect(internals.sortedNodesByRow.length).to.equal(100);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });

    it('reopens an evicted repo fresh at the top via the loading path', async () => {
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      scrollToRow(el, 300);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // Tab close evicts the cache — scroll memory lives in the entry
      await switchRepo(el, SMALL);
      evictGraphCache(REPO_PATH);
      clearHistory();

      await switchRepo(el, REPO_PATH);
      // Loading path: first page only, opened at the top
      expect(internals.isLoading).to.be.false; // settle window
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((el as any).commits.length).to.equal(100);
      expect(internals.scrollState.getScroll().scrollTop).to.equal(0);
    });

    it('opens a never-scrolled repo at the top after a deep scroll elsewhere', async () => {
      // Guards the 403501a semantics under the new restore logic: repo B
      // was visited but never scrolled, so it must open at top even though
      // repo A sits deep.
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const el = await renderSizedCanvas(100);
      const internals = internalsOf(el);

      // Visit the small repo once (its first page is cached, scrollTop 0)
      await switchRepo(el, SMALL);
      // Back and deep-scroll the large repo
      await switchRepo(el, REPO_PATH);
      scrollToRow(el, 400);
      await waitUntil(() => internals.sortedNodesByRow.length === 500, 'the catch-up chain');

      // The cached small repo opens at its own top — never blank, never deep
      clearHistory();
      await switchRepo(el, SMALL);
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
      expect(internals.scrollState.getScroll().scrollTop).to.equal(0);
      expect(catchUpPageCalls()).to.equal(0);
    });
  });
```

- [ ] **Step 2: 运行，确认 RED**

Run: `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`
Expected: 测试 1 **FAIL**（现状：缓存只存首页 → 切回只有 100 条；滚动被 `403501a` 硬重置为 0；revalidation 坍缩视图）。测试 2/3/4 是守卫测试，现状可能已绿——它们钉住修复不得破坏的语义（变化重载 / 逐出走加载路径 / 跨仓库隔离）。若测试 2/3/4 意外红，先修测试再看实现。

## Task 3: GREEN——实现

**Files:**
- Modify: `src/components/graph/gn-graph-canvas.ts`

按以下 5 处修改（行号为改动前锚点，以锚文本定位）。

- [ ] **Step 1: 扩展 `GraphCacheEntry`（L67-71）**

```ts
interface GraphCacheEntry {
  /** OIDs of the FIRST page as fetched, in order — the revalidation
   *  baseline. cached.commits may hold deeper pages, so the comparison
   *  must run against this prefix, not the whole set. */
  firstPageOids: string[];
  /** ALL loaded commits (first page + every catch-up page), graph order. */
  commits: Commit[];
  refsByCommit: RefsByCommit;
  hasMore: boolean;
  /** True history total from the backend walk (scrollbar span). Null when
   *  it has not resolved yet. */
  commitTotal: number | null;
  /** Scroll depth remembered for this repo (restored on tab switch). */
  scrollTop: number;
}
```

- [ ] **Step 2: `loadCommits` 成功路径——缓存写入扩展 + total 补写**

L1691 `getCommitTotal(repoPath).then(...)` 回调内、`this.renderMinimap();` 之后补写条目（缓存条目的 commitTotal 可能仍是写入时的旧值/null）：

```ts
          const entry = graphCache.get(repoPath);
          if (entry) entry.commitTotal = totalResult.data;
```

L1705 `cacheGraphPage(...)` 调用改为：

```ts
      cacheGraphPage(repoPath, {
        firstPageOids: commitsResult.data.map((c) => c.oid),
        commits: commitsResult.data,
        refsByCommit: this.refsByCommit,
        hasMore: this.hasMoreCommits,
        commitTotal: this.commitTotal,
        // A fresh page set invalidates any remembered depth; the current
        // position is re-saved on the next repo switch
        scrollTop: 0,
      });
```

- [ ] **Step 3: `loadCommits` preserve 分支**

插入点：L1590 失败检查 `}` 之后、L1592-1593 `// Store real commits...` / `this.realCommits.clear();` 之前。

```ts
      // Preserve branch: a tab-switch BACKGROUND revalidation for a repo
      // whose history has not changed must not collapse the restored deep
      // view back to the first page. Compare the FIRST-page OID prefix —
      // the cached set may hold deeper pages than one fetch returns.
      if (options.background && !hasSearch) {
        const cached = graphCache.get(repoPath);
        if (cached && cached.commits.length > 0 && cached.firstPageOids.length > 0) {
          const unchanged =
            commitsResult.data.length >= cached.firstPageOids.length &&
            cached.firstPageOids.every(
              (oid, i) => commitsResult.data[i].oid === oid
            );
          if (unchanged) {
            // Refs can move without rewriting history — refresh them, plus
            // the true total, but keep the loaded commit set and view as-is
            this.refsByCommit = refsResult.success && refsResult.data ? refsResult.data : {};
            this.notifyLoadedCommitsChanged();
            getCommitTotal(repoPath).then((totalResult) => {
              if (this.loadVersion !== currentVersion) return;
              if (totalResult.success && typeof totalResult.data === 'number') {
                this.commitTotal = totalResult.data;
                this.hasMoreCommits = this.totalLoadedCommits < totalResult.data;
                this.updateVirtualTotalRows();
                const entry = graphCache.get(repoPath);
                if (entry) {
                  entry.commitTotal = totalResult.data;
                  entry.refsByCommit = this.refsByCommit;
                }
              }
            });
            this.loadError = null;
            this.renderer?.markDirty();
            this.scheduleRender();
            return;
          }
          // History changed: fall through — the full reload below replaces
          // the view with the rewritten first page (agreed semantics)
        }
      }
```

注意：搜索激活时（`hasSearch`）不进 preserve——高亮集合必须跟着 revalidation 走；`hiddenBranches` 过滤不影响（preserve 不触碰 layout）。

- [ ] **Step 4: `loadMoreCommits` 缓存更新**

插入点：L1871 `commitsStore.getState().setHasMore(...)` 之后、L1873 增量布局注释之前。版本守卫（L1822）已保证 `this.repositoryPath` 自 fetch 开始未变（仓库切换必走 willUpdate→loadCommits 递增版本，与 L1870 `appendCommits` 依赖同一保证）：

```ts
      // Keep the repo's cache entry in sync with the appended page so
      // switching away and back restores the deep view, not just page one
      const cacheEntry = graphCache.get(this.repositoryPath);
      if (cacheEntry) {
        cacheEntry.commits = [...cacheEntry.commits, ...result.data];
        cacheEntry.hasMore = this.hasMoreCommits;
        cacheEntry.commitTotal = this.commitTotal;
      }
```

- [ ] **Step 5: `applyCachedGraph` 恢复 commitTotal（L1501-1519）**

在 `this.hasMoreCommits = cached.hasMore;` 之后、`commitsStore...setCommits` 之前插入：

```ts
    // Restore the true total so the scrollbar spans the FULL history again —
    // without it the clamp would pull a deep restored position back onto the
    // cached rows even when the history is longer
    if (cached.commitTotal !== null) {
      this.commitTotal = cached.commitTotal;
      this.updateVirtualTotalRows();
      this.rebuildMinimapDots();
      this.renderMinimap();
    }
```

- [ ] **Step 6: `willUpdate` 切仓库——旧路径回写 + 恢复式滚动 + clamp/checkLoadMore**

(a) 在 repositoryPath 分支最顶部（L1187 `// Clear existing state...` 之前）回写旧路径滚动深度（`changedProperties.get('repositoryPath')` 是**旧值**；此时 scrollState 还未被重置）：

```ts
      // Remember where the user was in the repo we're leaving — scroll
      // memory lives in the cache entry, so evicting a tab drops it too
      const previousPath = changedProperties.get('repositoryPath') as string | undefined;
      if (previousPath && this.scrollState) {
        const previousEntry = graphCache.get(previousPath);
        if (previousEntry) {
          previousEntry.scrollTop = this.scrollState.getScroll().scrollTop;
        }
      }
```

(b) 把 L1265-1275 的硬重置（`setScroll(0, ...)` + 注释块）替换为恢复式：

```ts
      // A repo opened for the first time starts at the TOP of its history;
      // a previously-visited repo restores its remembered depth. Carrying
      // the PREVIOUS repo's depth across would point the viewport at rows
      // this repo never loaded (the 403501a blank-canvas bug) — the restore
      // reads this repo's OWN entry, and the clamp below guarantees the
      // viewport lands on rows that exist.
      if (this.scrollState) {
        const restoredTop = graphCache.get(this.repositoryPath)?.scrollTop ?? 0;
        this.scrollState.setScroll(restoredTop, this.scrollState.getScroll().scrollLeft);
        this.syncScrollbarPosition();
      }
```

(c) 缓存分派（L1280-1287）改为：

```ts
      commitsStore.getState().setActiveRepo(this.repositoryPath || null);
      const cached = graphCache.get(this.repositoryPath);
      if (cached) {
        this.applyCachedGraph(cached);
        // The restored depth was valid for this repo's rows; clamp guards
        // the case where fewer rows are loaded now (entry written before
        // its catch-up finished), and checkLoadMore resumes the chain
        this.clampScrollOntoLoadedRows();
        this.checkLoadMore();
        this.loadCommits({ background: true });
      } else {
        this.loadCommits();
      }
```

- [ ] **Step 7: 运行，确认 GREEN**

Run: `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`
Expected: 全部 PASS（基线 131 + 新增 4 = 135）。特别确认这些既有测试不回归：
- L2016 'still revalidates a cached repo in the background'（preserve 不增加 history 调用次数）
- L2137 'a failed background revalidation does not paint an error'（失败检查在 preserve 之前）
- L2239 'background revalidation updates the graph when the repo changed'（变化 → 重载）
- L2484 'does not carry the previous repo scroll depth...'（403501a 语义）
- L2352 'repaints the viewport after a refresh while scrolled deep'（前台 reload 仍覆写缓存为首页 + recover）

## Task 4: 全量回归 + typecheck

- [ ] **Step 1:** `npm.cmd run typecheck` — 无错误。
- [ ] **Step 2:** `npm.cmd test` — 全绿，总数 = 基线 7195 + 4 = **7199**（若有其他文件消费 GraphCacheEntry 类型会在此暴露）。
- [ ] **Step 3:** 更新 ledger `.superpowers\sdd\2026-12-10-graph-per-repo-view-state\progress.md`（记录 RED→GREEN、测试数、遗留项）。

## Task 5: 提交

```powershell
git add src/components/graph/gn-graph-canvas.ts src/components/graph/__tests__/gn-graph-canvas.test.ts .superpowers/sdd/2026-12-10-graph-per-repo-view-state/progress.md
git -c user.name='GitCraft Dev' -c user.email='dev@gitcraft.local' commit -m "fix(graph): preserve per-repo view state across tab switches

Switching back to a visited repo now restores its full loaded commit
set and scroll depth instead of collapsing to page one at the top:

- graphCache entries carry firstPageOids, the complete loaded commit
  set, commitTotal and a remembered scrollTop (eviction drops memory)
- loadMoreCommits keeps the cache entry in sync with appended pages
- tab switch writes the outgoing repo's scroll depth back to its entry
  and restores the incoming repo's own depth (0 when unseen), keeping
  the blank-viewport guards: clamp onto loaded rows + checkLoadMore
- background revalidation preserves the deep view when the first-page
  OID prefix is unchanged; a changed history still reloads to page one"
```

## Task 6: 构建 + 覆盖安装

- [ ] **Step 1: 告知用户**：「需要重新构建并覆盖安装，请关闭 gitcraft.exe。」等用户确认。
- [ ] **Step 2:** `npm.cmd run tauri:build`（约 8-9 分钟）。判据：日志 `Finished 2 bundles`；EXIT 码不作为唯一判据（已知误报），以日志 + dist 资产为准。
- [ ] **Step 3:** 记录 dist 新资产哈希标记（`src-tauri\target\release\bundle\nsis\` 下 NSIS 包 + dist assets）。
- [ ] **Step 4:** 静默覆盖安装：`Start-Process -FilePath '...\GitCraft_0.1.0_x64-setup.exe' -ArgumentList '/S' -Wait`；核对 `%LOCALAPPDATA%\GitCraft\` 资产标记与 dist 一致（installed 与 release exe 哈希不一致属正常）。
- [ ] **Step 5:** 请用户真机验收：仓库 A 深滚动 → 切 B → 切回 A，滚动位置与深层 commits 应瞬间恢复；新提交后切回应正常重载。

## Self-Review

**1. Spec coverage:**
- 切回恢复滚动位置 + 全部已加载 commits → Task 2 测试 1 + Task 3 Step 1/2/4/6。
- preserve（未变不坍缩）→ Task 3 Step 3 + 测试 1 尾段。
- 变化重载 + 不空白 → 测试 2（守卫）。
- 空白修复语义保持（跨仓库隔离/clamp/顶部打开）→ 测试 3/4 + Step 6(b)(c)。
- 逐出后走加载路径（滚动记忆随条目消失）→ Step 6(a)（记忆存条目内）+ 测试 3。
- 不动 commitsStore / identity / jira / 诊断代码 → File Structure 表排除。

**2. Placeholder scan:** 无 TBD/TODO；所有步骤含具体代码与命令。

**3. Type consistency:**
- 条目字段 `firstPageOids: string[]` / `commits: Commit[]` / `refsByCommit: RefsByCommit` / `hasMore: boolean` / `commitTotal: number | null` / `scrollTop: number` —— 与组件字段 `commitTotal: number | null`（L1256 置 null）一致。
- `this.commits` 是 `GraphCommit[]`（`commitToGraphCommit` 映射产物），测试断言用 `(el as any).commits.length`，与既有测试同款。
- `changedProperties.get('repositoryPath')` 返回**旧值**（Lit 语义），且 L1186 守卫保证非 undefined。
- preserve 分支引用 `hasSearch`（L1553 已计算）、`refsResult`、`currentVersion`、`repoPath` —— 均在插入点作用域内。

**4. 已知边界（记录，不阻塞）:**
- 切回时若保存深度超出当前已加载行（切走时 catch-up 未完成）：clamp 拉回已加载底部，checkLoadMore 续链——非空白、语义降级可接受。
- rebase 重写深层但首页 OID 不变：preserve 不误判为变化（设计文档已接受该边界）。
- 空仓库缓存条目（commits 为空）不进 preserve，每次走全量路径（空仓库代价小）。