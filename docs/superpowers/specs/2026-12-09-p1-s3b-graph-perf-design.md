# P1-S3b 图谱性能 — 实现设计（钉死版）

> 2026-12-09 · 上游：`docs/superpowers/specs/2026-12-08-p1-s3-graph-optimization-design.md` §S3b（用户已批准，范围标注「待 profile 后钉死」）· 本文钉死 harness 形态与流程；具体优化点按基线 profile 结果在候选池中选定。

## 意图

用数据说话：先把 5 万提交级仓库的图谱性能基线量出来，再按结果选优化点逐项实施，
每项带前后指标对比。不做没有指标支撑的优化。

## 目标

1. 可重复生成的合成大仓库脚本（~5 万提交）。
2. 自动化基线 profile：布局耗时、首屏追赶、滚动 FPS、minimap、内存，指标落盘 `docs/`。
3. 按基线结果从候选池选定 1–3 个优化点，逐项 TDD，每项附前后指标。
4. 验收：指标对比表 + 图谱测试/e2e 全绿 + 用户用真实 vscode 仓库目验流畅度。

## 非目标（继承上游 spec，另有钉死项）

- 渲染之外的性能改动（Rust 后端 get_commits / IPC 序列化）——候选池全是前端面；
  若 profile 意外指向后端，回报用户另立切片，不在本片顺手改。
- minimap 重做、布局算法改进、图谱视觉重设计（S4）。
- 默认 e2e 套件里跑重性能 spec（见「harness 隔离」）。

## 样例仓库

### 1. 合成仓库（基线）

`scripts/gen-large-repo.mjs`（沿用 scripts/ 的 .mjs 交付模式，随片提交、可重复生成）：

- git plumbing 批量构造：`hash-object` → `mktree` → `commit-tree` → `update-ref`，
  不 checkout 工作区（纯对象库即可，gitcraft 图谱只读提交历史）。
- 形态：默认 50,000 提交；~20 条活跃分支并行推进；每 ~50 提交一次 merge；
  日期跨度 ~2 年、每日多提交、时间戳单调；固定种子 → 每次生成逐字节确定。
- 数据多样性见「数据集多样性对齐真实仓库」节（~1,000 作者 Zipf、混合消息长度）。
- `--count N` 可调（10k 档位用于规模梯度）；输出到指定目录（默认临时目录），不入库。
- 生成后打印 `git rev-list --count` 自检。

### 2. 真实仓库（叠加验证）

用户本地 `vscode` 克隆（microsoft/vscode：173,527 commits、18,491 merges、
活跃至今）。用途：**用户目验流畅度**（打开仓库、滚动、搜索、切分支——gitcraft 真实
后端全链路，覆盖合成 mock 摸不到的 Rust/IPC 面）。不纳入自动 profile（无法向真实
Tauri 后端注入 mock），不做指标断言。

## Profile Harness 设计

### 隔离（钉死）

新增 `e2e/playwright.perf.config.ts`（testMatch `**/perf/*.spec.ts`），**不进默认
e2e 套件**——5 万提交渲染会把常规套件拖慢且引入抖动；基线 e2e（1688）稳定性优先。
运行命令：`npx playwright test --config=e2e/playwright.perf.config.ts`。

### 场景（e2e/tests/perf/graph.spec.ts）

### 分页契约必须如实模拟（builder check 裁决 #1）

真实加载是分页的：首屏 `getCommitHistory({limit})`，滚动触发 `loadMoreCommits`
（`skip` + 500/2000 一批），**每批追加后对全部已加载提交重算布局**，另有后台
`get_commit_total` 撑开虚拟滚动条。tauri-mock 现忽略 limit/skip 且无
get_commit_total，一次性灌 50k 会因无条件 append 造成重复提交而直接破坏场景。
因此 mock 必须实现 `limit`/`skip`/`get_commit_total` 三个分页臂（数据形态
留给 builder：预生成 JSON 或程序化构造均可）。

### 指标采集点（两个稳态，不是一个）

| 指标 | 采集方式 |
|---|---|
| **T1 首屏到稳态** | 打开仓库 → 首批渲染 + catch-up 追赶完成（可见行数达稳态）的墙钟时间——用户「打开仓库多久能开始看」 |
| **T2 全量加载** | mock 分页驱动滚动到底（~50k 全加载）的墙钟时间——用户「滚一遍历史有多卡」，也是链式批量重排的痛点面 |
| 布局计算耗时 | `LayoutMetrics.computeTimeMs` 按**每次计算**统计：T1 单次、T2 期逐批分布（max/p95/累计总和）、最终全量单次；10k/50k 两档 |
| 滚动 FPS + 响应 | CDP `Tracing` 域程序化滚动采样，统计掉帧率与 p95 帧时间（T1 静置 + T2 滚动期分别采） |
| minimap 刷新成本 | 滚动期 minimap 重绘次数与单次耗时（perfMonitor 或包一层计数） |
| 内存 | CDP `Performance.getMetrics` 的 JSHeapUsedSize（T1 稳态 + T2 滚动后） |

结果落盘 `docs/perf/s3b-baseline.json`（随片提交）；优化后同命令重跑生成
`s3b-after.json`，对比表进 `docs/`（片内交付）。

### 数据集多样性对齐真实仓库（builder check 裁决 #2）

渲染器的头像缓存上限 500、截断缓存上限 4000（按作者/消息文本键控）；若合成数据
作者少、消息短且均一，两处缓存恒热，LRU/渲染分块候选会被系统性误判。因此：

- 作者数 **~1,000**，Zipf 长尾分布（对齐 vscode 数千作者规模的相对压力），
  头像抓取在 harness 中屏蔽（网络面不属于本片）；
- 消息长度混合：常规 subject ≤72 字符，merge 消息含数百字符长文本（对齐
  vscode 的 merge message 形态），保证截断缓存承受真实压力。

### 指标缺口处理

若某项指标现无埋点（如 LRU 命中率），优先用黑盒代理指标；确需插桩则做**常驻轻量
计数器**（不引入诊断日志依赖），插桩本身随片保留并在文档标注。

## 优化决策流程（门控）

1. 交付 harness + 脚本 + **基线指标表** → 向用户回报数字；
2. 按数据从候选池（渲染分块 / 脏区重绘 / LRU 命中率 / minimap 降频，或 profile 揭示
   的新热点）选定 1–3 项，向用户提出选择（可否决）；
3. 逐项 TDD 实施，每项独立提交 + 前后指标；
4. 验收：`docs/` 对比表 + 单测/e2e 全绿 + 用户 vscode 目验。

## 护栏

- 默认 e2e 套件与单测基线不得因本片变慢或变 flaky。
- 优化不得改变图谱可观测行为（命中、键盘导航、选择、minimap 交互）——现有图谱
  测试全量回归。
- 不加依赖除非必要（CDP 走 Playwright 自带 `CDPSession`，零新依赖）。
- 提交身份/信息规范不变（GitCraft Dev，约定式前缀）。

## 留给实现者

- mock 数据构造细节（预生成 JSON vs 程序化构造）与 10k/50k 档位切换方式；
- CDP tracing 的采样窗口与掉帧阈值定义；
- LRU 命中率等缺口指标的埋点位置；
- 合成脚本的 plumbing 调用批次与并行度（分钟级预算内）。