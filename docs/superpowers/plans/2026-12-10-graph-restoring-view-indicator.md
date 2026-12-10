# Restoring View 指示器 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 切回已访问仓库 tab 后、视口整体超出缓存行且后台再验证未落地的"空白窗口"期间，在画布底部显示 "Restoring view..." 轻量指示，消除死机感。

**Architecture:** 新增 `@state() isRestoringView` 标志：切 tab 缓存分支中视口整体超出已加载行时置位（该分支本就不 clamp、不启动链，等再验证落地后经 `recoverViewportAfterReload` 续链）；模板显示条件带三重实时守卫（视口仍空白 && 无 isLoadingMore && 无 isLoading），链重启/clamp 回落/用户滚回行上时自动让位或隐藏；仓库切换时复位。不改再验证/孤儿化/版本守卫架构。

**实时守卫的渲染耦合（自审确认的关键机制）:** 守卫 `isViewportEntirelyBeyondLoaded()` 写在模板里，只有 Lit 重渲染才会重新求值。滚动/clamp 本身不直接 requestUpdate，但 `onScroll` 无条件 `scheduleRender()` → rAF `renderGraph()`，而 `renderGraph` 更新 `@state` 的 `visibleNodes`/`fps`/`renderTimeMs`（L755-757、L4407/4420/4421）→ 触发 Lit 更新（一帧内）。因此每次滚动/clamp 后守卫必然重新求值，**无需额外 requestUpdate**。代价：测试中 DOM 断言必须用 `waitUntil` 轮询（等 rAF + Lit 提交），不能用单个 `await el.updateComplete`（滚动时更新尚未调度，updateComplete 会立即 resolve 并读到陈旧 DOM）。

**Tech Stack:** Tauri 2 + Lit（`gn-graph-canvas.ts` 单文件组件）+ web-test-runner/chai/sinon 测试栈。

**Spec:** `docs/superpowers/specs/2026-12-10-graph-restoring-view-indicator-design.md`（已批准，commit `932be1c`）

## Global Constraints

- 测试基线：graph 套件 **136**、全量 `npm.cmd test` **7200**、`npm.cmd run typecheck` 零错误。新增 4 测试 → 140 / 7204。
- 命令一律用 `npm.cmd` / `npx.cmd`（Windows）；非 ASCII 文件禁用 `Set-Content`/`Get-Content -Raw`，用 edit/write 工具。
- chai 断言风格：`.to.equal` / `.to.be.true` / `.to.be.greaterThan` / `.to.be.at.most`（无 `toBe`）。
- UI 文案英文（"Restoring view..."）；禁止复制 Tower 图标/美术/文案原文。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`（已配置）；提交信息英文、约定式前缀。
- 构建判据：日志 `Finished 2 bundles`（cargo stderr 误报以日志为准）；NSIS `/S` 静默覆盖安装前**必须先告知用户关闭 gitcraft.exe**。
- 本环境 git 怪癖：fast-import 的 `from`/`merge` 不可用；时间戳必须整数。

## Review Focus

spec 暗示但单靠主路径测试盖不住的失效模式，逐条钉到归属任务：

1. **多批链中途的让位优先级**：restoring 标志仍为 true（仅仓库切换复位）而 `isLoadingMore=true` 时，必须显示 "(X of Y)" 而非 "Restoring view..."。→ Task 1 测试 1 的 chainHold 阶段（`isLoadingMore` 挂起期间断言两指示器互斥）。
2. **标志跨仓库泄漏**：A 仓库置位后切到 B，标志必须复位，B 的缓存分支不得继承。→ Task 1 测试 2。
3. **后台再验证失败**：失败路径 `clampScrollOntoLoadedRows` 把视口拉回行上后，指示必须隐藏，且后台失败不得在健康缓存图上 paint 错误横幅（`loadError` 保持 null）。→ Task 1 测试 3。
4. **窗口期内用户上滚回缓存行**：实时守卫必须隐藏指示，且浅滚动不得触发 catch-up 链（区分"守卫隐藏"与"isLoadingMore 让位"两种机制）。→ Task 1 测试 4（row 10，距 loadedBottom ~1580px > 500 阈值不触链，同时断言无 "Loading more commits..."）。
5. **再验证挂起期间反复切 tab**（A→B→A，首个再验证仍挂起）：未设测试。同一代码路径幂等重跑——标志在每次缓存分支重新置位，陈旧再验证被版本守卫丢弃。风险低，评审时人工确认即可。
6. **渲染耦合纪律**：DOM 断言一律 `waitUntil`（机制见 Architecture 段）。若未来有人移除 `onScroll` 的 `scheduleRender` 或 `visibleNodes` 等 @state，守卫会"冻结"——模板注释中已写明该耦合。

设计文档测试条目映射：设计 1+2（窗口期显示 + 交接计数）→ 测试 1；设计 3（clamp 路径）→ 测试 3（失败-clamp 变体；"历史耗尽"真 clamp 在浏览器滚动钳制下几乎不可达，以失败路径为可测代表）；设计 4（历史变更）→ 既有测试 `reloads to the first page when revalidation finds the history changed` 已盖视口回填，模板守卫共用，不新增；设计 5（复位）→ 测试 2；设计 6（滚动漂移）→ 测试 4。

---

### Task 1: "Restoring view..." 指示器（TDD）

**Files:**
- Modify: `gitcraft/src/components/graph/gn-graph-canvas.ts`（标志声明 ~L820、仓库切换复位 ~L1222、缓存分支置位 ~L1314-1317、模板 ~L4730）
- Test: `gitcraft/src/components/graph/__tests__/gn-graph-canvas.test.ts`（`per-repo view state preservation` describe，L2588-2871；新测试插在 `resumes the catch-up chain...` 测试之后、L2871 `});` 之前）

**Interfaces:**
- Consumes: 既有 `setupMultiRepoMocks(totals)` / `renderSizedCanvas(commitCount)` / `scrollToRow(el, row)` / `switchRepo(el, path)` / `waitUntil(pred, what)`（超时 throw）/ `catchUpPageCalls()` / `internalsOf(el)` / `visibleNodeCount(el)`（实时计算 `virtualScroll.getRenderData`，无需 canvas 渲染）（均在 preservation describe 内）；`mockInvoke`/`clearHistory`/`findCommands`（文件级）；`invokeCommand` 把 mock throw 包装为 `{ success: false, error: { code, message } }`（tauri-api.ts L63-98）；`loadMoreCommits` 的 fetch 参数 `{ path, limit, skip, allBranches }`，finally 仅版本匹配时清 `isLoadingMore`（L2042-2053）；`applyCachedGraph` 恢复 `commitTotal`（计数器分母来源）并置 `loadError = null`（L1535-1562）。
- Produces: `isRestoringView: boolean`（私有 `@state`，测试经 `ViewInternals` 类型断言读取）；底部指示器 DOM（`.loading-indicator` 内 `span` 文本 "Restoring view..."）；测试 helper `hasIndicator(el, text)` 与 `parkInBlankWindow()`（后续切片可复用）。

- [ ] **Step 0: 提交计划文档**

```bash
git add docs/superpowers/plans/2026-12-10-graph-restoring-view-indicator.md
git commit -m "docs: add restoring-view indicator plan"
```

- [ ] **Step 1: 扩展测试 helpers 与 ViewInternals，写 4 个失败测试**

全部加在 `per-repo view state preservation` describe 内（L2871 `});` 之前，紧随 `resumes the catch-up chain to the remembered depth after a mid-load switch` 测试之后）。

(a) `ViewInternals` 类型（L2591-2606）追加三个字段：

```ts
      isLoadingMore: boolean;
      isRestoringView: boolean;
      loadError: string | null;
```

(b) 新 helper（放在 `catchUpPageCalls()` 之后、`switchRepo` 之前）：

```ts
    function hasIndicator(el: GnGraphCanvas, text: string): boolean {
      return Array.from(el.shadowRoot!.querySelectorAll('.loading-indicator span'))
        .some((s) => (s.textContent ?? '').includes(text));
    }

    /**
     * Parks the canvas in the blank-window state: drag deep with the
     * catch-up fetch in flight, switch away mid-load (the cached entry
     * keeps only its first page while the scroll memory remembers the
     * depth), switch back — the cached render blanks the viewport and the
     * background revalidation holds it blank. Returns release handles;
     * every test that parks MUST release (and, if armed, the chain hold)
     * before finishing so no fetch stays pending across tests.
     */
    async function parkInBlankWindow(): Promise<{
      el: GnGraphCanvas;
      internals: ViewInternals;
      releaseRevalidation: () => void;
      armChainHold: () => void;
      releaseChainHold: () => void;
      failRevalidation: () => void;
    }> {
      setupMultiRepoMocks({ [REPO_PATH]: 500, [SMALL]: 250 });
      const ungated = mockInvoke;
      let releaseCatchUp!: () => void;
      const catchUpHold = new Promise<void>((resolve) => {
        releaseCatchUp = resolve;
      });
      let releaseRevalidate!: () => void;
      const revalidateHold = new Promise<void>((resolve) => {
        releaseRevalidate = resolve;
      });
      let releaseChain!: () => void;
      const chainHold = new Promise<void>((resolve) => {
        releaseChain = resolve;
      });
      let revalidateArmed = false;
      let chainArmed = false;
      let revalidateFails = false;
      mockInvoke = async (command: string, args?: unknown) => {
        const a = args as { path?: string; skip?: number } | undefined;
        if (command === 'get_commit_history' && a?.path === REPO_PATH) {
          if ((a?.skip ?? 0) > 0) {
            await catchUpHold; // resolved permanently after the first switch-away
            if (chainArmed) await chainHold;
          }
          if ((a?.skip ?? 0) === 0 && revalidateArmed) {
            await revalidateHold;
            if (revalidateFails) {
              throw { code: 'GIT_ERROR', message: 'revalidation blip' };
            }
          }
        }
        return ungated(command, args);
      };

      const el = await renderSizedCanvas(100);

      // Drag deep with the catch-up fetch in flight, then switch away
      // mid-load: the abandoned fetch resolves into the version guard and
      // the cached entry keeps only its first page
      scrollToRow(el, 400);
      await new Promise((r) => setTimeout(r, 10));
      await switchRepo(el, SMALL);
      releaseCatchUp();
      await new Promise((r) => setTimeout(r, 50));

      // Switch back: the cached render blanks the viewport past the cached
      // rows and the background revalidation holds it blank
      clearHistory();
      revalidateArmed = true;
      el.repositoryPath = REPO_PATH;
      await el.updateComplete;
      await el.updateComplete;

      return {
        el,
        internals: internalsOf(el),
        releaseRevalidation: () => {
          revalidateArmed = false;
          releaseRevalidate();
        },
        armChainHold: () => {
          chainArmed = true;
        },
        releaseChainHold: releaseChain,
        failRevalidation: () => {
          revalidateFails = true;
        },
      };
    }
```

(c) 测试 1——窗口期显示 + 让位交接 + 链完成（Review Focus 1）：

```ts
    it('shows the restoring indicator during the blank window and hands over to the catch-up counter', async () => {
      const { el, internals, armChainHold, releaseChainHold, releaseRevalidation } =
        await parkInBlankWindow();

      // Blank window: viewport past the cached rows, revalidation in flight
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      // Revalidation lands unchanged; the resumed chain is held mid-fetch
      // so the handover is observable: the counter takes over, the
      // restoring indicator yields (flag stays true until a repo switch)
      armChainHold();
      releaseRevalidation();
      await waitUntil(() => internals.isLoadingMore, 'the resumed catch-up chain');
      await waitUntil(
        () =>
          hasIndicator(el, 'Loading more commits...') &&
          !hasIndicator(el, 'Restoring view...'),
        'the counter to take over'
      );

      // Chain completes: rows fill, the viewport lands, no indicator remains
      releaseChainHold();
      await waitUntil(
        () => internals.sortedNodesByRow.length === 500,
        'the catch-up to finish'
      );
      await waitUntil(
        () =>
          !hasIndicator(el, 'Restoring view...') &&
          !hasIndicator(el, 'Loading more commits...'),
        'both indicators to clear'
      );
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });
```

(d) 测试 2——仓库切换复位（Review Focus 2）：

```ts
    it('clears the restoring flag when switching to another repository', async () => {
      const { el, internals, releaseRevalidation } = await parkInBlankWindow();
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      releaseRevalidation();
      await new Promise((r) => setTimeout(r, 50));
      await switchRepo(el, SMALL);

      expect(internals.isRestoringView).to.be.false;
      expect(hasIndicator(el, 'Restoring view...')).to.be.false;
    });
```

(e) 测试 3——再验证失败 clamp 后隐藏、无错误横幅（Review Focus 3）：

```ts
    it('hides the restoring indicator when the revalidation fails and clamps the viewport', async () => {
      const { el, internals, failRevalidation, releaseRevalidation } =
        await parkInBlankWindow();
      const deepTop = internals.scrollState.getScroll().scrollTop;
      expect(deepTop).to.be.greaterThan(0);
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      failRevalidation();
      releaseRevalidation();
      await waitUntil(
        () => internals.scrollState.getScroll().scrollTop < deepTop,
        'the failure clamp to pull the viewport onto the rows'
      );
      await waitUntil(
        () => !hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to hide'
      );

      // A background failure must not paint an error banner over a healthy
      // cached graph ...
      expect(internals.loadError).to.be.null;
      // ... the viewport lands on real rows ...
      expect(visibleNodeCount(el)).to.be.greaterThan(0);
    });
```

(f) 测试 4——窗口期上滚回行上隐藏（Review Focus 4）：

```ts
    it('hides the restoring indicator when the user scrolls back onto the cached rows', async () => {
      const { el, internals, releaseRevalidation } = await parkInBlankWindow();
      expect(internals.isRestoringView).to.be.true;
      await waitUntil(
        () => hasIndicator(el, 'Restoring view...'),
        'the restoring indicator to show'
      );

      // Scroll back onto the cached rows mid-window — shallow enough (row
      // 10 of 100 loaded, ~22px rows, 400px viewport, ~1580px from the
      // 500px load-more threshold) that the scroll does NOT trigger a
      // catch-up fetch, so the hide must come from the live viewport
      // guard, not from an isLoadingMore handover
      scrollToRow(el, 10);
      await waitUntil(
        () => !hasIndicator(el, 'Restoring view...'),
        'the live viewport guard to hide the indicator'
      );
      expect(hasIndicator(el, 'Loading more commits...')).to.be.false;

      releaseRevalidation();
      await new Promise((r) => setTimeout(r, 20));
    });
```

- [ ] **Step 2: 运行，确认 RED**

Run: `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`（workdir `gitcraft/`）
Expected: 4 个新测试 FAIL——`expect(internals.isRestoringView).to.be.true` 立即失败（undefined）。既有 136 测试不受影响（helpers 只增不改）。

- [ ] **Step 3: 实现（4 处编辑，均在 `gn-graph-canvas.ts`）**

(a) 标志声明——L820 `@state() private isLoadingMore = false;` 之后：

```ts
    // True while a restored deep view sits past the cached rows and the
    // background revalidation / resumed catch-up chain is bringing the
    // rows back (blank-window affordance)
    @state() private isRestoringView = false;
```

(b) 仓库切换复位——L1222 `this.isLoadingMore = false;` 之后：

```ts
      // The restoring affordance belongs to the repo being LEFT; the new
      // repo's cached branch re-arms it below if its own viewport is blank
      this.isRestoringView = false;
```

(c) 缓存分支置位——L1314-1317 改为：

```ts
        if (!this.isViewportEntirelyBeyondLoaded()) {
          this.clampScrollOntoLoadedRows();
          this.checkLoadMore();
        } else {
          // Viewport entirely past the cached rows: keep the remembered
          // depth (a clamp would discard it) and show a lightweight
          // indicator while the background revalidation / resumed chain
          // brings the rows back — otherwise the blank canvas reads as a
          // frozen app for the whole IPC round-trip
          this.isRestoringView = true;
        }
```

（willUpdate 内置位 @state → Lit 同周期重跑 willUpdate/render，指示器随首次提交渲染出现。）

(d) 模板——isLoadingMore 块（L4719-4730）之后、`<div class="graph-toolbar">`（L4732）之前：

```ts
          ${this.isRestoringView &&
          !this.isLoadingMore &&
          !this.isLoading &&
          this.isViewportEntirelyBeyondLoaded()
            ? html`
                <!--
                  Blank-window affordance: yields to the (X of Y) counter
                  once the resumed chain starts, and hides itself the
                  moment the viewport lands back on loaded rows (clamp,
                  failure recovery, or the user scrolling up — every
                  scroll schedules a canvas render whose @state
                  bookkeeping re-evaluates this guard).
                -->
                <div class="loading-indicator">
                  <div class="spinner"></div>
                  <span>Restoring view...</span>
                </div>
              `
            : ''}
```

不加 role/aria（与既有 `.loading-indicator` 一致；画布 aria-label 已承担播报，见全屏 overlay 的注释）。

- [ ] **Step 4: 运行，确认 GREEN**

Run: `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas.test.ts' --group default`
Expected: **140/140** 通过（136 基线 + 4 新增）。

- [ ] **Step 5: 全量验证**

Run: `npm.cmd test` → Expected: **7204/7204**（7200 基线 + 4）。
Run: `npm.cmd run typecheck` → Expected: 零错误。

- [ ] **Step 6: 更新 ledger 并提交**

向 `.superpowers/sdd/2026-12-10-graph-per-repo-view-state/progress.md` 追加一小节：restoring 指示器切片（RED→GREEN、140/7204、设计映射、Review Focus 5 人工确认项、渲染耦合机制）。

```bash
git add src/components/graph/gn-graph-canvas.ts src/components/graph/__tests__/gn-graph-canvas.test.ts
git commit -m "feat(graph): show a restoring indicator while a deep restored view revalidates"
```

---

### Task 2: 构建、覆盖安装与用户验收

**Files:**
- 无源码改动；产物：NSIS 安装包 + `%LOCALAPPDATA%\GitCraft\` 已安装版。

**Interfaces:**
- Consumes: Task 1 的提交（master HEAD）。
- Produces: 用户真机验收通过的已安装版。

- [ ] **Step 1: 告知用户并等待确认关闭 gitcraft.exe**

提示语：「需要重新构建并覆盖安装，请关闭 gitcraft.exe。」等用户确认后再继续。

- [ ] **Step 2: 构建**

Run: `npm.cmd run tauri:build`（约 8-9 分钟，后台运行）。
判据：日志出现 `Finished 2 bundles`（EXIT 码不作为唯一判据，已知误报）。

- [ ] **Step 3: 静默覆盖安装**

```powershell
Start-Process -FilePath 'C:\Users\Edmond\Documents\默认项目\gitcraft\src-tauri\target\release\bundle\nsis\GitCraft_0.1.0_x64-setup.exe' -ArgumentList '/S' -Wait
Get-ChildItem "$env:LOCALAPPDATA\GitCraft" | Select-Object Name, LastWriteTime
```

核对安装时间戳与本次构建一致（installed 与 release exe 哈希不一致属正常）。

- [ ] **Step 4: 用户真机验收**

验收脚本（vscode 仓库，20 万级提交）：
1. 深拖滑块使 catch-up 链加载中 → 切到别的 tab → 切回 vscode tab。
2. **预期**：切回后空白窗口期间底部出现 "Restoring view..."；随后无缝换成 "Loading more commits... (X of Y)" 直至追平；滑块停在拖动位置。
3. 对照：视口仍在已加载行内时切回 → 不出现 Restoring 指示（直接渲染缓存）。

- [ ] **Step 5: 收尾**

验收通过后更新 ledger；之后进入 S5b 切片（P1-3 命令面板缓存 + P1-4 stage 去重，语义需重评）。