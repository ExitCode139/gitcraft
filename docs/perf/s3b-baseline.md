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
| **T1 首屏稳态** | **137.2 ms** | 仓库注册 → 首页布局 + 首帧落定 |
| T1 布局计算 | 2.7 ms | 首页 1000 提交的 lane 分配 |
| **T2 全量加载墙钟** | **11,877.8 ms** | 滚动驱动 load-more 直至 50,999 提交全部加载 |
| T2 布局样本 | 37 批；max 10.6 / p95 8.6 / sum 168.3 ms | 全量重算 + 增量 append 两种通道 |
| 滚动掉帧率 | 5.6% | 间隔 > 1.5× 中位数的帧占比（591 帧样本） |
| 滚动 p95 帧时间 | 33.3 ms | |
| Minimap | 567 次重绘，avg 0.24 ms | 单次成本极低 |
| 堆（T1 稳态） | 109.1 MB | JSHeapUsedSize |
| 堆（T2 后） | 200.4 MB | +91.3 MB（50k Commit 对象 + refs + 缓存） |

## 关键观察（供优化点选择）

1. **布局不是瓶颈**：T2 全程布局计算合计仅 168 ms / 墙钟 11.9 s（≈1.4%）。
   首屏 2.7 ms 也远低于任何交互阈值。
2. **T2 墙钟大头在布局之外**：候选嫌疑——mock IPC 大页序列化、
   `fetchCommitDataBatches`（stats/signatures 可见区抓取）、每批渲染/虚拟滚动重排。
   优化前应先做一次火焰图级归因（Chrome tracing 已在 harness 中可启用）。
3. **内存 +91 MB**：50k 提交全量驻留。LRU/分页驻留策略是候选优化点。
4. **滚动健康**：掉帧率 5.6%、p95 33 ms、minimap 0.24 ms/次——当前无需动渲染层。

## 对比说明

优化后以 `GITCRAFT_PERF_OUT=docs/perf/s3b-after.json` 重跑同一命令，
对比两份 JSON 的同名字段；`machine`/`capturedAt` 不同属正常。