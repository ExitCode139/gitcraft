# GitCraft P1-S3b 图谱性能基线（Baseline）

> 采集方式一句话：Playwright + tauri-mock 注入合成 50k 提交仓库（`e2e/tests/perf/dataset.ts`，
> seed=42，形态与 `scripts/gen-large-repo.mjs` 对齐），页内 `performance.now()` 计时，
> CDP `Performance.getMetrics` 采堆，自调度 rAF 环采帧间隔。
> 复跑命令：`npx.cmd playwright test --config=e2e/playwright.perf.config.ts`
> 对比跑：`$env:GITCRAFT_PERF_OUT='docs/perf/s3b-after.json'; npx.cmd playwright test --config=e2e/playwright.perf.config.ts`

## 环境

| 项 | 值 |
|---|---|
| 机器 | DESKTOP-HFNBDFD（win32 10.0.26300） |
| CPU | AMD Ryzen 9 5900XT 16-Core（32 逻辑核） |
| 内存 | 127.9 GiB |
| 采集时间 | 2026-12-09T08:40:30Z |
| 数据集 | 50,000 常规提交 + 999 merge ≈ 50,999；~20 分支；~1000 作者（Zipf 长尾） |

## 指标

| 指标 | 值 | 说明 |
|---|---|---|
| **T1 首屏稳态** | **121.4 ms** | 仓库注册 → 首页布局 + 首帧落定 |
| T1 布局计算 | 2.7 ms | 首页 1000 提交的 lane 分配 |
| **T2 全量加载墙钟** | **11,742.1 ms** | 滚动驱动 load-more 直至 50,999 提交全部加载 |
| T2 布局样本 | 35 批；max 9.2 / p95 8.8 / sum 170.0 ms | 全量重算 + 增量 append 两种通道 |
| 滚动掉帧率 | 5.1% | 间隔 > 1.5× 中位数的帧占比（587 帧样本） |
| 滚动 p95 帧时间 | 33.2 ms | |
| Minimap | 563 次重绘，avg 0.23 ms | 单次成本极低 |
| 堆（T1 稳态） | 87.5 MB | JSHeapUsedSize，**采样前强制 GC（保留堆）** |
| 堆（T2 后） | 137.2 MB | **+49.7 MB 保留**（50k Commit 对象 + refs + 缓存） |

## T2 热点归因（`docs/perf/s3b-t2-attribution.json`）

CDP trace（devtools.timeline）覆盖整个 T2 滚动期，按事件名聚合（复跑：
`npx.cmd playwright test --config=e2e/playwright.perf.config.ts e2e/tests/perf/t2-attribution.spec.ts`）：

| 热点 | 总耗时 | 次数 | 解读 |
|---|---|---|---|
| `EventDispatch scroll` | 2,322.8 ms | 569 | **主线程最大单项**；每次滚动派发 avg ~4 ms（`handleNativeScroll` 本体仅 19.5 ms——开销在派发链上的其他监听/后续编排） |
| `FireAnimationFrame` | 1,419.1 ms | 1,197 | 渲染编排 |
| GC 合计（scavenge+MC+major） | ~2,800 ms | — | 与 +49.7 MB 保留堆一致的对象翻转压力 |
| `FunctionCall <unnamed>` | 1,070.2 ms | 1,629 | 匿名/原生调用 |
| Commit+Layout+Paint+Layerize | ~790 ms | — | 合成渲染占比小 |
| 布局 lane 分配（快照口径） | 170 ms | 35 | 仍 ~1.4% |

**结论**：T2 墙钟 ≠ 计算悬崖——滚动派发链（2.3s）与 GC 压力（2.8s）是两大真实成本；渲染合成与布局都不是瓶颈。

self-time 细分（`s3b-t2-selftime.json`）：scroll 派发 p50 仅 0.04ms，成本全在长尾
（p95 34.9ms / p99 128.6ms / max 152ms），且慢派发窗口与 GC scavenge 暂停强相关；
JS 处理器本体合计仅 ~20ms（~36µs/次）。据此实施 **Task 5：scroll 监听器 passive 化**
（合成器不再等主线程），前后对比 `s3b-after.json`：T2 11.3s / 掉帧率 5.1% /
保留堆 +49.6MB——均在噪声内，无回归；passive 的收益在真实滚动手感（目验判据）。

## 关键观察（供优化点选择）

1. **布局不是瓶颈**：T2 全程布局计算合计仅 170 ms / 墙钟 11.7 s（≈1.4%）。
   首屏 2.7 ms 也远低于任何交互阈值。
2. **滚动派发链是主线程最大单项**（2.3s / 569 次，avg 4ms）——候选：把滚动处理
   合并到 rAF、审查派发链上的其他监听器（滚动条同步、a11y 镜像等）。
3. **GC 压力 ~2.8s + 保留堆 +49.7MB**：50k 提交全量驻留、对象翻转频繁——
   候选：分页驻留/LRU、紧凑化 Commit 记录。
4. **滚动视觉健康**：掉帧率 5.1%、p95 33 ms、minimap 0.23 ms/次——渲染层暂无需动。
5. T2 墙钟含 harness 自身的 8ms 滚动节奏与 mock IPC，不能直接当真实后端数字；
   真实仓库（vscode 173k）目验是最终判据。

## 对比说明

优化后以 `GITCRAFT_PERF_OUT=docs/perf/s3b-after.json` 重跑同一命令，
对比两份 JSON 的同名字段；`machine`/`capturedAt` 不同属正常。