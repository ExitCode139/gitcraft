# P1-S3b 图谱性能 harness + 基线 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 交付可重复的大仓库 profile 能力（合成脚本 + 自动化 harness + 基线指标表），为后续按数据选定的优化点提供前后对比基准。

**Architecture:** git plumbing 脚本生成 ~5 万提交的确定性合成仓库；tauri-mock 如实实现分页契约（limit/skip/get_commit_total）；独立 Playwright perf 配置驱动 T1（首屏稳态）/T2（全量加载）两场景，CDP 采 FPS 与内存，指标落盘 `docs/perf/`。本计划到基线交付为止——优化点在基线数字回报用户后另增任务（设计门控）。

**Tech Stack:** Node (.mjs, node --test)、git plumbing、Playwright + CDP (`CDPSession`)、现有 web-test-runner 单测。

**Spec:** `docs/superpowers/specs/2026-12-09-p1-s3b-graph-perf-design.md`

## Global Constraints

- Windows PowerShell：用 `npm.cmd` / `npx.cmd`，禁 .ps1 脚本。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`，约定式前缀，信息英文。
- **零新 npm 依赖**（CDP 走 Playwright 自带 API）。
- 默认单测基线只增不减（当前 7146）；默认 e2e 基线 1688 passed / 3 skipped 不得变慢或变 flaky。
- 默认 e2e 套件**不得**包含 perf spec（重渲染会拖垮常规套件稳定性）。
- 图谱可观测行为（命中/键盘/选择/minimap 交互）不得改变。
- 提交身份与 i18n 规则不变（本片无新 UI 文案，不触发 i18n 流程）。

## Review Focus

- mock 的 `get_commit_history` 改为尊重 limit/skip 后，默认套件里数据集小于 limit 的既有测试行为必须不变 —— Task 2 契约 spec + 默认套件全量回归钉死。
- 新增 `get_commit_total` 臂在默认数据下必须返回 null（保持 `commitTotal` 不被误设、`hasMoreCommits` 语义不变）—— Task 2 契约 spec 钉死。
- perf spec 若泄入默认套件，常规 e2e 会超时/flaky —— Task 2 用 `--list` 断言默认配置不含 perf。
- 合成数据集若作者少/消息短，头像缓存（上限 500）与截断缓存（上限 4000）恒热，LRU 候选被误判 —— Task 1/3 各自断言多样性参数。
- 生成脚本若不确定（同种子不同 HEAD），基线不可复现 —— Task 1 确定性测试钉死。
- perf harness 若真实抓头像（网络面），FPS 数据被网络噪声污染 —— Task 3 关闭 showAvatars 钉死。

---

### Task 1: 合成大仓库生成脚本

**Files:**
- Create: `scripts/gen-large-repo.mjs`
- Create: `scripts/gen-large-repo.test.mjs`
- Modify: `package.json`（`test:contract` 列表追加 `scripts/gen-large-repo.test.mjs`）

**Interfaces:**
- Produces: CLI `node scripts/gen-large-repo.mjs --count N [--seed S] [--out DIR]`，默认 count=50000、seed=42、out=临时目录；stdout 末行 `GEN_OK commits=<n> merges=<m> branches=<b> head=<oid>`；退出码非 0 表示失败。

- [x] **Step 1: 写失败测试** `scripts/gen-large-repo.test.mjs`（node:test + child_process.execFile）：

```js
// 断言（小 count 保证秒级）：
// 1. 确定性：同 --count 600 --seed 7 跑两次到不同目录 → head oid 相同
// 2. 计数：rev-list --count HEAD --all ≥ count（HEAD 链即 count 附近）
// 3. 形态：rev-list --merges > 0；branch 数 ≈ 20（git branch | wc 落在 [15,25]）
// 4. 多样性：git log --format='%an' | sort -u | wc -l ≥ min(count, 200)
//    （count=600 时按比例缩：≥ 200 即可，公式 min(count/3, 1000) 向下取整到 ≥ 100）
```

- [x] **Step 2: 跑测试确认失败** — `node --test scripts/gen-large-repo.test.mjs`，Expected: FAIL（脚本不存在）。

- [x] **Step 3: 实现 `scripts/gen-large-repo.mjs`**：

> **实施偏差记录**：本环境 `git fast-import`（2.56.1.windows.1）不支持显式父命令
> （`from`/`merge` 均报 unsupported/expected-data 错误），无法表达 merge 提交；
> 且逐提交 `commit-tree` 子进程在 50k 量级过慢。改为**直接写 loose 对象**
> （进程内 sha1+zlib 写 blob/tree/commit + loose refs），已用 `git fsck`/`rev-list`
> 验证正确性与确定性，2000 提交 1.6s（50k 预计 ~40s，优于 <3min 目标）。

纯对象库构造（无工作区）：`git hash-object -w --stdin`（文件内容）→ `git mktree` →
`git commit-tree`（树 + 父 + 作者/提交者 + 日期）→ `git update-ref`。要点：

- 参数：`--count`（默认 50000）、`--seed`（默认 42，xorshift/ mulberry32 即可）、`--out`（默认 `os.tmpdir()/gitcraft-large-repo-<seed>-<count>`）。
- 先 `git init`（`--bare` 或普通均可，图谱只读历史；用普通仓库 + 空工作区避免 checkout）。
- 形态（设计钉死）：~20 条分支并行推进；每 ~50 提交一次 merge（第二父指向另一分支头）；
  日期跨度 ~2 年、时间戳单调递增、每日多提交；固定种子 → 逐字节确定。
- 多样性（设计钉死）：作者 ~1000（Zipf 长尾：`freq ∝ 1/rank`，rank 由种子洗牌），
  常规 subject ≤72 字符；每 10 个提交混入 1 条数百字符长 merge 消息。
- 批量性能：每 ~500 个对象一批用 `git fast-import --batch` 或 `hash-object --stdin-paths`
  减少进程开销；目标 50k 提交 < 3 分钟。
- 结束打印 `GEN_OK` 自检行（含 rev-list 计数）。

- [x] **Step 4: 跑测试确认通过** — `node --test scripts/gen-large-repo.test.mjs` → PASS；
  再跑 `node scripts/gen-large-repo.mjs --count 2000 --out <临时>` 手动冒烟（<30s）。

- [x] **Step 5: 回归** — `npm.cmd run test:contract` 全绿（含新测试）。

- [x] **Step 6: Commit**

```bash
git add scripts/gen-large-repo.mjs scripts/gen-large-repo.test.mjs package.json
git commit -m "perf(graph): synthetic large-repo generator for S3b profiling"
```

---

### Task 2: tauri-mock 分页契约 + perf 配置隔离

**Files:**
- Modify: `e2e/fixtures/tauri-mock.ts`（`get_commit_history` 分支 L304-305；新增 `get_commit_total` 分支；`defaultMockData` 增 `commitTotal: null`）
- Modify: `e2e/playwright.config.ts`（增 `testIgnore: ['**/perf/**']`）
- Create: `e2e/playwright.perf.config.ts`
- Create: `e2e/tests/graph-pagination-contract.spec.ts`（默认套件内，轻量）

**Interfaces:**
- Consumes: 无（首任务之后的基础层）。
- Produces: mock 契约——`get_commit_history` 尊重 `{limit, skip}`（`state.commits.slice(skip, skip+limit)`；两参数都缺省时返回全量，兼容旧行为）；`get_commit_total` 返回 `state.commitTotal ?? null`（默认 null → 组件 `typeof number` 检查失败 → 与今日未 mock 行为等价）。perf 配置：`testDir` 同 `e2e/tests`，`testMatch: '**/perf/*.spec.ts'`，`timeout: 300_000`，`workers: 1`，webServer 同默认。

- [x] **Step 1: 写失败测试** `e2e/tests/graph-pagination-contract.spec.ts`：

```ts
// 用例 1（limit 生效）：注入 10 条 commits；打开 repo 后把 canvas 元素
// commitCount 设为 3 并 refresh()（参考 e2e/tests/graph.spec.ts:1028 的
// evaluate 手法）；断言图谱数据源 commitsStore/元素读到 3 条而非 10 条。
// 用例 2（get_commit_total null 兼容）：默认 mock 数据下打开 repo，
// 断言不出现分页续拉（graph 元素 totalLoadedCommits ≤ commits 总数，
// 无 graph-notice 错误）。
```

- [x] **Step 2: 跑测试确认失败** — `npx.cmd playwright test --config=e2e/playwright.config.ts e2e/tests/graph-pagination-contract.spec.ts`，Expected: 用例 1 FAIL（mock 忽略 limit 返回全量 10 条）。

- [x] **Step 3: 实现 mock 两分支 + `commitTotal: null` 默认值**（按 Interfaces 描述）。

- [x] **Step 4: 跑契约测试确认通过**。

- [x] **Step 5: perf 配置隔离** — 默认配置加 `testIgnore: ['**/perf/**']`；创建 `e2e/playwright.perf.config.ts`。验证：
  - `npx.cmd playwright test --config=e2e/playwright.config.ts --list 2>&1 | Select-String perf` → 无输出；
  - `npx.cmd playwright test --config=e2e/playwright.perf.config.ts --list` → 0 tests（perf 目录还没 spec，正常）。

- [x] **Step 6: 回归** — `npx.cmd playwright test --config=e2e/playwright.config.ts e2e/tests/graph.spec.ts e2e/tests/commit.spec.ts e2e/tests/repo-tabs.spec.ts` 全绿（分页改动最可能波及的三个 spec）。

- [x] **Step 7: Commit**

---

### Task 3: perf 数据集模块 + 布局计时快照 + T1 场景

**Files:**
- Create: `e2e/tests/perf/dataset.ts`
- Modify: `src/components/graph/gn-graph-canvas.ts`（常驻轻量计时计数器 + 公开快照 getter）
- Create: `src/components/graph/__tests__/gn-graph-canvas-perf-snapshot.test.ts`
- Create: `e2e/tests/perf/graph.spec.ts`（T1 场景）

**Interfaces:**
- Consumes: Task 2 的 mock 分页契约与 perf 配置。
- Produces:
  - `buildPerfDataset(options: { count: number; seed?: number }): { commits: MockCommit[]; commitTotal: number }` — 确定性生成，形态对齐设计：~20 分支、每 ~50 提交 merge、~1000 作者 Zipf、subject ≤72 字符、每 10 提交 1 条数百字符 merge 长消息、时间戳单调、oid 为种子化 40-hex。
  - `GnGraphCanvas.getGraphPerfSnapshot(): GraphPerfSnapshot`（新公开方法）：

```ts
export interface GraphPerfSnapshot {
  /** 最近一次布局计算耗时（ms） */
  lastComputeMs: number;
  /** 本页会话内全部布局计算耗时（含 load-more 逐批重算），上限 500 个样本 */
  computeSamplesMs: number[];
  totalLoadedCommits: number;
  commitTotal: number | null;
  /** renderer perfMonitor 透传 */
  fps: number;
  avgFrameMs: number;
}
```

  组件内在 `processLayout` 完成处把 `metrics.computeTimeMs` push 进 `computeSamplesMs`（封顶 500，环形语义：超限时丢最旧）。

- [x] **Step 1: 写失败单测** `gn-graph-canvas-perf-snapshot.test.ts`（参考现有 `gn-graph-canvas.test.ts` 的 mock invoke 骨架）：

```ts
// 用例 1：mock 返回 5 条 commits + get_commit_total → 5；挂载后
// getGraphPerfSnapshot() 的 computeSamplesMs.length ≥ 1 且 lastComputeMs ≥ 0。
// 用例 2：scroll 触发 load-more（mock 分页返回增量）后 computeSamplesMs
// 增加（逐批重算被计数）。
```

- [x] **Step 2: 跑单测确认失败** — `npx.cmd web-test-runner 'src/components/graph/__tests__/gn-graph-canvas-perf-snapshot.test.ts'`，Expected: FAIL（方法不存在）。

- [x] **Step 3: 实现快照 getter + 计数器**（按 Interfaces；`fps/avgFrameMs` 透传 `this.renderer?.getPerformanceStats()`，renderer 未就绪时给 0）。跑单测 → PASS。

> **实施偏差记录**：load-more 常规路径走 `appendLanes`（增量，不经 `processLayout`），
> 故增量分支也计时并记入样本（否则「逐批重算被计数」不成立）；样本语义=
> 全量重算 + 增量追加两种布局通道的耗时。

- [x] **Step 4: 写 dataset 模块自检测试** `e2e/tests/perf/dataset.test.ts`（node --test 跑不了 TS——改用 web-test-runner 跑 `e2e/tests/perf/__tests__/dataset.test.ts`，或直接在该测试里以 vitest 风格；跟随仓库现有 e2e fixture 不跑单测的惯例：**改为在 Task 3 Step 6 的 e2e 场景里断言**，dataset.ts 头部注释声明不变量）。最终落点：`e2e/tests/perf/graph.spec.ts` T1 场景内断言注入数据满足「唯一作者数 ≥ 900、含长度 > 200 字符的消息」——多样性不被无声退化。

- [x] **Step 5: 实现 T1 场景** `e2e/tests/perf/graph.spec.ts`：

```ts
// setupTauriMocks(page, { commits: buildPerfDataset({count: 50000}).commits,
//   commitTotal: 50000, settings: { ...showAvatars: false } })
// T1 定义（钉死）：page.evaluate 里打 performance.mark('t1-start') 后触发
// open_repository 流程（沿用 test-helpers.ts 现有打开仓库手法）；
// 稳态判定 = canvas 元素 isLoading === false 且再等 2 个 rAF；
// 记录墙钟 T1ms + getGraphPerfSnapshot()。
// 断言：T1ms > 0；快照 totalLoadedCommits === 1000（首批 commitCount）；
// 数据集多样性断言（Step 4）。
// 输出暂存 console.log(JSON)（Task 4 收拢为落盘）。
```

- [x] **Step 6: 跑 perf 场景** — `npx.cmd playwright test --config=e2e/playwright.perf.config.ts` → PASS；记录 T1 数字量级合理性（应远大于小仓库场景）。实测：t1Ms=122.3、lastComputeMs=2.9、totalLoaded=1000、commitTotal=50999、fps=66。

- [x] **Step 7: 回归** — `npm.cmd test`（单测只增：+2 → 7148 全绿）；`npx.cmd playwright test --config=e2e/playwright.config.ts e2e/tests/graph.spec.ts`（57 passed）。

- [x] **Step 8: Commit**

```bash
git add src/components/graph/gn-graph-canvas.ts src/components/graph/__tests__/gn-graph-canvas-perf-snapshot.test.ts e2e/tests/perf/
git commit -m "perf(graph): layout timing snapshot and first-screen perf scenario"
```

---

### Task 4: 全指标采集 + 基线落盘

**Files:**
- Modify: `e2e/tests/perf/graph.spec.ts`（T2 场景 + CDP 采集 + 落盘）
- Create: `docs/perf/s3b-baseline.json`（运行产物，随片提交）
- Create: `docs/perf/s3b-baseline.md`（人读对比表模板 + 基线数字）

**Interfaces:**
- Consumes: Task 3 的 T1 与快照。
- Produces: `docs/perf/s3b-baseline.json` 结构（Task 4 后优化对比复用）：

```json
{
  "capturedAt": "ISO", "machine": "…", "dataset": { "count": 50000, "seed": 42 },
  "t1FirstScreenMs": 0, "t1ComputeMs": 0,
  "t2FullLoadMs": 0, "t2ComputeSamples": { "max": 0, "p95": 0, "sum": 0 },
  "scroll": { "droppedFrameRate": 0, "p95FrameMs": 0 },
  "minimap": { "redraws": 0, "avgMs": 0 },
  "heap": { "t1SteadyBytes": 0, "afterT2Bytes": 0 }
}
```

  输出路径 = `process.env.GITCRAFT_PERF_OUT ?? 'docs/perf/s3b-baseline.json'`（优化后重跑用 `GITCRAFT_PERF_OUT=docs/perf/s3b-after.json`）。

- [x] **Step 1: 实现 T2 场景** — T1 之后程序化滚动：每步 `viewport × 3` px 触发 load-more，轮询 `totalLoadedCommits === commitTotal`（上限 240s，超时记 FAIL 并输出部分指标）；记录 T2 墙钟与快照 computeSamples 分布（max/p95/sum）。

- [x] **Step 2: CDP 采集** — T2 滚动期 `CDPSession`：`Tracing.start`（categories 含 `disabled-by-default-devtools.timeline.frame`）/`stop` → 解析帧事件得掉帧率与 p95 帧时间；`Performance.enable` + `getMetrics` 在 T1 稳态与 T2 结束后各采一次 `JSHeapUsedSize`。minimap：滚动期经快照透传的 renderer minimap 计数（若 CanvasRenderer 无现成计数，加两个常驻字段 `minimapRedrawCount/minimapTotalMs`，在 `renderMinimap` 首尾计时，随快照输出——轻量常驻，符合设计「缺口指标埋点」条款）。

> **实施偏差记录**：① 帧数据改用页内自调度 rAF 环采帧间隔（掉帧率 = 间隔 > 1.5×中位数占比），
> 未用 CDP Tracing——headless 下 DrawFrame 事件不可靠，rAF 数据更真实且零解析成本；
> 堆采样仍按计划用 CDP `Performance.getMetrics`。② minimap 埋点落在组件 `renderMinimap`
> （实际绘制方）而非 CanvasRenderer，`GraphPerfSnapshot` 增 `minimap: {redraws, avgMs}`。
> ③ T1+T2 合并为单测试（同一 page 顺序两阶段，T1 经 `window.__perfFindInDeep` 共享给 T2）。

- [x] **Step 3: 落盘** — spec 末尾 `fs.writeFileSync(outPath, JSON.stringify(metrics, null, 2))`。

- [x] **Step 4: 跑基线** — `npx.cmd playwright test --config=e2e/playwright.perf.config.ts` → PASS（32.7s）。实测：T1=137.2ms/布局 2.7ms；T2=11,877.8ms（37 批，sum 168.3ms）；掉帧率 5.6%/p95 帧 33.3ms；minimap 567 次/0.24ms；堆 109→200MB。**头号发现：布局仅占 T2 墙钟 ~1.4%，瓶颈在 IPC 大页/可见区数据抓取/渲染编排，优化前需火焰图归因。**

- [x] **Step 5: 写 `docs/perf/s3b-baseline.md`** — 基线数字表 + 采集方法一句话 + 「优化后同命令重跑对比」说明。

- [x] **Step 6: 回归** — `npm.cmd test` 7148 全绿；`graph.spec.ts` 57 passed（组件 renderMinimap 改动回归）。

- [x] **Step 7: Commit** — `38e4bb1 perf(graph): S3b baseline profiling harness with T1/T2 metrics`

```bash
git add e2e/tests/perf/graph.spec.ts src/graph/canvas-renderer.ts docs/perf/
git commit -m "perf(graph): S3b baseline profiling harness with T1/T2 metrics"
```

---

### 门控（已回报，用户已选定）

基线交付后：向用户回报 `s3b-baseline.md` 数字 → 从候选池选定 1–3 项 → 增补任务条目（Task 5）→ 用户用真实 vscode 仓库目验后收尾。
**用户选定：滚动路径优化**（归因第一大项 EventDispatch scroll 2.3s/569 次）。

---

### Task 5（增补）: 滚动路径优化

**Files:**
- Modify: `e2e/tests/perf/t2-attribution.spec.ts`（self-time 归因）
- Modify: 滚动路径相关组件（具体文件由 Step 1 归因结果定）
- Create: `docs/perf/s3b-t2-selftime.json`、`docs/perf/s3b-after.json`（对比运行产物）

> **前提澄清**：现有归因是包络口径——`EventDispatch scroll`（2.3s）包含其子事件，
> 而 `handleNativeScroll` 本体仅 19.5ms。优化前必须先做 **self-time**（扣除子事件）
> 归因，找到滚动派发链里真正的自身耗时函数，否则可能优化错对象。

- [x] **Step 1: self-time 归因** — 完成（`docs/perf/s3b-t2-selftime.json`）。
  关键发现：scroll 派发 p50 仅 0.04ms，成本全在长尾（p95 34.9ms / p99 128.6ms）；
  JS 处理器 `handleNativeScroll` 合计仅 20ms/546 次（~36µs）——派发链 JS 已近最优
  （渲染走 rAF、stats 抓取 300ms 去抖、load-more 有 isLoadingMore 守卫）。
  长尾与 GC scavenge 暂停强相关（慢派发窗口内可见多次 6-7ms MinorGC）。

- [x] **Step 2: 定策略并实现** — 选定：**scroll 监听器改 passive**。
  红：`gn-graph-canvas.test.ts` 新增「scroll listener registration」用例
  （spy `addEventListener`，断言所有 scroll 监听 `{passive:true}`）→ 失败确认。
  绿：`gn-graph-canvas.ts` setupEventListeners 中 `.scroll-container` 的 scroll
  监听加 `{ passive: true }`（处理器从不 preventDefault，安全）。
  收益：合成器线程不再等主线程监听器即可滚动——改善真实滚动手感与派发延迟，
  但不改变程序化滚动 harness 的数字（诚实记录，不夸大）。

- [x] **Step 3: 前后对比** — `GITCRAFT_PERF_OUT=docs/perf/s3b-after.json`：
  T1 128.0ms、T2 11,322.9ms、掉帧率 5.1%、p95 帧 33.3ms、保留堆 +49.6MB
  ——与基线（121.4 / 11,742.1 / 5.1% / 33.2 / +49.7MB）在噪声内，无回归。

- [x] **Step 4: 回归 + Commit** — 单测 7149 全绿（+1 新用例）、typecheck 0 错、
  perf 套件通过。真实仓库目验由用户在便携 exe 上执行（下一动作）。