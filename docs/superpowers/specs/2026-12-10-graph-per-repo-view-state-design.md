# 设计文档：图谱视图状态按仓库保留（切 tab 回归修复）

> 日期：2026-12-10
> 前置：`403501a` fix(graph)（切仓库硬重置滚动，修空白 bug）。用户验收发现回归：切回仓库丢滚动位置 + 丢深层已加载 commits。
> 规模：小改动（短设计）。验收方式：TDD（RED 钉死回归）+ 全量回归 + 真机验收。

## 0. 问题与根因

复现：仓库 A 深滚动（catch-up 链加载深层页）→ 切到 B → 切回 A：滚动条回到顶部，已加载的深层 commits 全部消失。

根因（三个缺口叠加，均已代码核实）：

1. **`graphCache` 只存首页**：`cacheGraphPage` 仅在 `loadCommits` 成功时写入；catch-up 链 `loadMoreCommits` 追加的深层页从不入缓存。
2. **无按仓库滚动记忆**：`scrollState` 单实例共享；`403501a` 在切仓库时硬重置为 0（修了空白，代价是丢位置）。
3. **后台 revalidation 坍缩视图**：缓存命中时 `loadCommits({background:true})` 无条件 `this.commits = 首页`，即使恢复了深层视图也会被首页覆盖。

侦察结论：`commitsStore` 虽按仓库切片（`commitsByRepo`），但 `trimSliceForCache` 把暂存切片截断到 500 条（`MAX_CACHED_COMMITS_PER_REPO`），**不能**作为深层视图的恢复源。恢复源必须是组件自己的 `graphCache`（模块级、LRU 8、tab 关闭经 `evictGraphCache` 逐出）。

## 1. 目标 / 非目标

**目标**
- 切回已访问仓库：瞬间恢复滚动位置 + 全部已加载 commits（不重拉深层页）。
- 保持空白 bug 修复语义：无跨仓库滚动污染、clamp/recover 兜底、新仓库从顶部打开。
- 历史真变化（新提交 / rebase 重写）时重载，且不空白。

**非目标**
- 跨重启持久化（DB 化是下一个优化项目；本设计为其铺路但不做）。
- 不改 `commitsStore` 的 500 条截断语义（另一关注点，别处消费）。
- 不改搜索 / 分支过滤的加载语义（前台重载路径原样）。

**反目标**
- 不追求"历史变了也保留深层视图"（行号偏移处理复杂、语义存疑）。
- v1 不加单仓库 commit 数上限（引入"部分恢复 + clamp"复杂度；LRU 8 已是边界，见 §5）。

## 2. 约束

- `graphCache` 模块级、LRU 8；`evictGraphCache` 在 tab 关闭时调用。
- 布局是顺序算法 O(行数)：恢复 = 对缓存集合重跑一次 `processLayout`（用户已确认"图谱每次都重新绘制"的模型；不缓存布局对象）。
- `isSyncingScroll` 守卫吞掉 `syncScrollbarPosition` 自写引发的 scroll 事件（既有行为，恢复流程依赖 setScroll 的 onChange 重绘）。
- `loadVersion` 机制保证旧 load 不污染新仓库（既有）。

## 3. 方案取舍

- **A（选定）：按仓库缓存完整已加载状态 + 滚动记忆 + 智能 revalidation。** 切回瞬间原样恢复；改动集中在 gn-graph-canvas.ts。
- B：只记滚动位置、深层页切回重拉。治标——每次切回重拉深层页正是缓存要避免的开销。
- C：commit 记录落库。长期方向（记录不可变、适合物化），但 bug 在视图状态层不在数据层，且需同步/可达性工程，不是本 bug 的快捷修复。立项为后续优化。

## 4. 设计（方案 A）

### 4.1 缓存扩为完整已加载集
- `GraphCacheEntry` 增加可选字段 `scrollTop?: number`——滚动记忆挂在缓存条目上，随条目一起逐出（无条目 = 全新开始，语义自洽）。
- `loadMoreCommits` 成功追加后原位更新条目：`entry.commits = [...entry.commits, ...batch]`、`entry.hasMore = this.hasMoreCommits`；仅当条目仍存在时更新（链进行中 tab 可能已关）。组件侧 `this.commits` 永远是新数组（`[...this.commits, ...batch]`），无别名风险。
- `loadCommits` 成功路径的 `cacheGraphPage(首页)` 不变——前台重载覆盖缓存 = 重载语义。

### 4.2 按仓库滚动记忆
- 切仓库（`willUpdate` 的 repositoryPath 分支，旧路径 = `changedProperties.get('repositoryPath')`）：把当前 `scrollState.getScroll().scrollTop` 写入旧仓库缓存条目（若存在）。
- 切回：`restoredTop = graphCache.get(新路径)?.scrollTop ?? 0`；现硬重置 `setScroll(0)` 改为 `setScroll(restoredTop, scrollLeft)`。
- `applyCachedGraph` 之后跑一次 `clampScrollOntoLoadedRows()` 兜底（恢复位置有效时是 no-op；防条目与滚动不一致的边角）。
- tab 关闭（`evictGraphCache`）：条目连同 scrollTop 整体消失 → 重开该仓库从顶部全新加载。

### 4.3 智能 revalidation（首页未变不坍缩）
后台 revalidation（`loadCommits({background:true})`）成功路径加分支：

- **保留条件**：`background && this.totalLoadedCommits > 拉取首页长度 && 首页未变`（拉取首页 oid 与缓存条目前缀逐条比对）。
- **未变**：保留当前深层视图——跳过 commits 替换、`commitsStore.setCommits` 写入、缓存覆盖、`recoverViewportAfterReload`；仅更新 `refsByCommit`（徽章保鲜，渲染器下次绘制自会读取）并安排重绘。`getCommitTotal` 回调照常跑（更新 commitTotal → `hasMoreCommits = totalLoadedCommits < total` 对深层视图同样正确）。
- **变了**（新提交 / rebase）：走现有全量替换路径（首页 + `recoverViewportAfterReload` 追平或 clamp），不空白。
- **判断（builder 拍板，用户已默许）**：历史变了就重载回首页语义，不尝试保留深层视图——用户再滚回原区域即可。

### 4.4 与 403501a 修复的关系
- Fix 1（硬重置顶部）被"按仓库恢复状态（无条目默认 0）"取代：新仓库仍从顶部打开，已访问仓库回到原位。`hasMoreCommits = false` 清除保留（防恢复滚动误 kick 链——恢复时条目尚未应用，链要等 applyCachedGraph 之后由滚动/恢复自然触发）。
- Fix 2（按 total 耗尽 clamp）保留为兜底。
- 恢复后调用一次 `checkLoadMore()`：若用户离开时链在进行中（视口接近已加载行底部且 hasMore），恢复链；否则 no-op。

### 4.5 兼容性核查（既有 131 测试）
- `403501a` 测试 1（tab 切换不空白）：切到 SMALL 时 SMALL 的滚动记忆为 0（从未滚动）→ 恢复 0 → visible>0 / scrollTop≤maxScrollY / catchUpPageCalls===0 全部仍成立；其后台 revalidation 走"未变保留"分支，无坍缩。
- `403501a` 测试 2（按 total 耗尽 clamp）：单仓库无切换，不受影响。
- 其余 reload/缓存测试：前台重载覆盖缓存语义不变。

## 5. 内存

完整已加载集按仓库持有：LRU 8 封顶，且只存本次会话真实加载过的量。实时视图本身已可达此规模（catch-up 无总量上限），缓存只是延长其寿命，不引入新的无界增长。若未来出现内存压力，再加单仓库上限（部分恢复 + clamp）。

## 6. 测试（TDD，先 RED）

1. **回归主测试**：A 深加载至 500 → 切 B → 切回 A：`sortedNodesByRow.length === 500`（不坍缩首页）、`visibleNodeCount > 0`、scrollTop ≈ 切走时位置（非 0）、`catchUpPageCalls() === 0`（不重拉深层页）。
2. **revalidation 未变**：首页未变 → 后台落定后深层视图保留。
3. **revalidation 变了**：首页变（顶部多一条新 commit）→ 视图替换为新首页、不空白。
4. **tab 关闭**：`evictGraphCache(A)` 后切回 A → 从顶部全新加载。
5. 既有 131 测试全绿 + 全量回归 + typecheck。

## 7. 留给 builder 的细节

- 首页未变比对的具体实现（用缓存条目前缀 vs 拉取结果）。
- 保留分支中 `refsByCommit` 更新后的重绘安排。
- 恢复滚动与 `applyCachedGraph`/clamp/checkLoadMore 的精确时序（本文 4.2/4.4 已定语义，顺序在计划里钉死）。