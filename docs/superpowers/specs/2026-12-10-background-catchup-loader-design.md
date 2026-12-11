# 切走后台续载（Background Catch-up Loader）— 设计文档

> 状态：待用户批准 · 2026-12-10 · 小改动（短设计）
> 关联：`2026-12-10-graph-restoring-view-indicator-design.md`（指示器 = 本切片的兜底 UX）

## 意图与为什么

从某仓库 tab 切走时，正在进行的 catch-up 链（`loadMoreCommits` 循环）被版本守卫
刻意孤儿化：隐藏视图不再耗 IPC。切回时 preserve 分支经 `recoverViewportAfterReload`
从记忆深度**重启**链——用户看到 "(X of Y)" 继续增长直至追平。用户预期（2026-12-10
报告）：**切走后加载不应停**，切回应基本就绪。本设计让切走后的续载在后台继续，
把切回时的等待前移到用户离开期间。

## 目标 / 非目标 / 反目标

- **目标**：切走时若记忆视口超出已加载行且 `hasMore`，后台续载器继续按页抓取，
  **只写 `graphCache` entry**（零渲染、零 layout、零 store 写入）；切回时
  `applyCachedGraph` 直接渲染更完整的缓存，可见链从续载深度继续。
- **非目标**：不改可见 repo 的链逻辑（`loadCommits`/`loadMoreCommits`/版本守卫）；
  不改再验证/preserve 分支；不改 Rust 后端（IPC 命令现成）；不改 LRU 机制。
- **反目标**：不做"无限后台加载"（vscode 有 20 万+ commits，无目标深度会全量走
  历史）；不为隐藏 repo 弹任何用户通知（toast 属于可见 repo 的反馈通道）。

## 约束

- 内存红线：续载只追加进 LRU 管理的既有 entry，最坏情形 = 8 个缓存 repo 各追到
  其记忆深度——与用户曾逐个浏览的占用相同，LRU 逐出即兜底。
- 测试基线：graph 套件 140、全量 7204、typecheck 零错误。
- 法律红线不变（gitnado MIT；Tower 素材零复制；本切片无新 UI 文案）。

## 方案取舍

- **A. 缓存写入型后台续载器（已选）**：新模块按 repoPath 循环抓页、只追加
  `graphCache` entry。地基已存在：`loadMoreCommits` 每批本就同步缓存
  （L2003-2008），`graphCache` 模块级、按路径索引、LRU 8。改动集中、无渲染耦合。
- **B. 组件状态按 repo 化（所有 @state 变 per-repo map）**：让"隐藏 repo 的组件
  实例"继续跑原链。大重构，回归面覆盖整个画布。排除。
- **C. 切回时才补载（现状）+ 指示器**：已实施（da89c56），不满足"切走不挂起"
  的预期。保留为兜底而非替代。

## 设计（builder 已定的实现决策）

### 1. 缓存模块抽离（前置小重构）

`GraphCacheEntry`、`graphCache`、`cacheGraphPage`、`evictGraphCache`、
`clearGraphCacheForTests`、`GRAPH_CACHE_MAX_REPOS` 从 `gn-graph-canvas.ts`
迁至新模块 `src/graph/graph-cache.ts`；`gn-graph-canvas.ts` re-export 既有导出
（`evictGraphCache`/`clearGraphCacheForTests` 的现有 import 点不破）。动机：
续载器需要读写缓存，若反向 import canvas 模块会形成循环依赖。

### 2. 新模块 `src/graph/background-history-loader.ts`

- **状态**：模块级 `Map<string, { generation: number }>`——每路径至多一个活跃
  续载器；`generation` 用于取消（切回/逐出时 bump，在途 IPC 返回后见代不匹配
  即丢弃结果、不写缓存）。
- **入口** `startBackgroundCatchUp(path, targetRows)`：已存在活跃续载器则直接
  返回（幂等，防快速来回切的双开）。
- **循环**（伪码）：

```
while (!cancelled && entry = graphCache.get(path)):
  batch = min(2000 * 2^轮次, 16000)          // 沿用 catchUpBatchSize  escalation
  result = getCommitHistory({ path, limit: batch,
                              skip: entry.commits.length, allBranches: true })
  if (generation 已变) return                 // 取消：丢弃，不写缓存
  if (!result.success) return                 // 瞬态失败即停链，无热重试
  if (!result.data?.length) { entry.hasMore = false; return }   // 历史耗尽
  entry.commits = [...entry.commits, ...result.data]
  entry.commitTotal = <已知时更新>
  entry.hasMore = entry.commitTotal !== null
    ? entry.commits.length < entry.commitTotal
    : result.data.length >= batch
  if (entry.commits.length >= targetRows) return
```

- **取消** `cancelBackgroundCatchUp(path)`：bump 该路径 generation。切回时调用。
- **不做**：渲染、layout、`commitsStore` 写入、事件派发、toast。
- 批量 escalation 理由：与可见链一致；若后端 `skip` 语义为从头走，大批次显著
  减少总行走量（builder 按实测可调整，不影响接口语义）。

### 3. `gn-graph-canvas.ts` 接线

- **切走钩子**（`willUpdate` 仓库切换分支，保存 `scrollTop` 之后）：
  取 previousPath 的 entry；若 `entry.hasMore && entry.commits.length > 0` 且
  记忆视口底缘超出已加载行
  （`ceil((scrollTop - PADDING) / ROW_HEIGHT) + 视口行数 > entry.commits.length`），
  计算 `targetRows = 视口底缘行 + 200`（缓冲：切回后用户可能再滚一两屏），
  调 `startBackgroundCatchUp(previousPath, targetRows)`。
  视口在已加载行内 → 不启动（没有进行中的工作，续载无意义）。
- **切回交接**（同分支，`repositoryPath` 变更处理区）：对**新** path 调
  `cancelBackgroundCatchUp`——可见组件接管（`applyCachedGraph` 渲染续载成果，
  `recoverViewportAfterReload` 续可见链）。在途 IPC 结果被代守卫丢弃，不产生
  "缓存比可见视图多一页"的不一致。
- **逐出**：无需显式钩子——entry 被 LRU 逐出后循环下轮 `graphCache.get` 落空
  即停；tab 关闭走 `evictGraphCache` 同理。
- **指示器不动**：`isRestoringView` 保留，语义收窄为兜底（续载器没跑完就切回、
  续载失败、或切走时未达启动条件）。

### 4. 边界与一致性

- 首次访问的 repo 无 entry → 不启动续载（前台正常加载路径）。
- 隐藏期间上游推新 commit → 切回时再验证的首页 OID 比对失配 → 整图重载，
  续载追加作废（无害，缓存被替换）。
- 快速 A→B→A→B：每次切走重启（幂等守卫防双开），每次切回取消。
- 续载失败静默：切回后可见链自然重试；失败不污染任何可见状态。

## 测试计划（先红后绿）

现有 mock 设施（`invokeHistory`/`setupMultiRepoMocks`/`clearHistory`）直接可用：

1. 视口超出行 + hasMore 的 repo 切走 → 续载启动（`invokeHistory` 出现
   `skip = 已加载数` 的后续调用）。
2. 续载追至 targetRows 后停止（不再发 IPC）。
3. 历史耗尽（空页）→ 停止且 entry.hasMore = false。
4. entry 被逐出 → 循环停止。
5. 切回 → `cancelBackgroundCatchUp` 生效：切回后无新 IPC，在途结果被丢弃。
6. 切回渲染更深缓存：`totalLoadedCommits` 含续载追加页。
7. 视口在已加载行内切走 → 不启动续载。
8. 快速来回切 → 无双开（同路径同时只有一个 generation）。

## 留给 builder 的裁量

- escalation 基数/上限可微调（默认对齐可见链 2000→16000）。
- targetRows 缓冲 200 行可实测调整。
- 续载器单测的时序控制（mock IPC 的 defer/resolve 粒度）按现有测试模式定。