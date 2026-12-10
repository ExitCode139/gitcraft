# S5a 设计文档：刷新管道（P1-1 轻量刷新 + P1-2 并行化）

> 日期：2026-12-10
> 前置：IPC 审计报告（DESIGN-P1.md §6 附录 A）。本设计的全部锚点已于 2026-12-10 逐一核实（审计报告写于 12-08，行号已漂移，且有一项已被修复）。
> 验收方式：性能指标前后对比（IPC 调用计数测试钉死 + 大仓库实测）。

## 0. 审计落点核实结果（侦察修正）

| 审计项 | 审计锚点 | 现状（已核实） |
|---|---|---|
| stage 一行触发完整 handleRefresh | gn-diff-view stage → `status-changed` | **仍在**。`gn-diff-view` stage/unstage hunk/line 成功后派发 `status-changed`（bubbles+composed）→ app-shell `<gn-detail-dock>` 上的 `@status-changed=${() => this.handleRefresh()}`（L6650）→ 完整刷新 |
| 文件保存触发完整刷新 | `file-edited` | **仍在**。diff 编辑器保存 → `file-edited`（L1653）→ 同上（L6649） |
| 提交选中触发完整刷新 | gn-commit-detail.ts:953 | **已修复**（P1-S3 期间）。`handleCommitSelected`（L4849）现在只更新 selectedCommit(s) 状态，零 IPC。本切片不再处理 |
| @selection-file-changed | app-shell | **已不存在**（锚点失效），跳过 |
| handleRefresh 串行四步 | handleRefresh | **确认串行**：`await openRepository` → `await loadRepositoryRemotes` → `graphCanvas.refresh()`（同步启动）→ `searchIndexService.refresh()`（不 await）→ 派发 `repository-refresh` → `await ensureAutoFetchRunning` |

### 当前一次「diff 面板 stage 一个 hunk」的完整代价

1. `stageHunk` IPC（必要的）
2. `status-changed` → **完整 handleRefresh**：
   - `open_repository`（大仓库重读全部状态，vscode = 6,394 分支枚举）
   - `get_remotes`
   - **graph 全量重载**（`loadCommits` 从头重走全部历史——stage 不改任何 ref，图根本不会变）
   - `refresh_search_index`（提交索引——stage 不改提交）
   - `repository-refresh` 窗口事件（analytics/dashboard/dock/file-status 全部响应）
   - `is_auto_fetch_running`
3. 后端 watcher 另行派发 `index-changed` → gn-file-status 去抖 `loadStatus`（**这才是正当的 status 更新**）

即：一次 stage = 1 次必要 IPC + 5 次无关 IPC + 1 次全量图重走。watcher 路径本身已覆盖 status 刷新，完整 handleRefresh 几乎纯冗余。

## 1. P1-1：dock 的 @file-edited / @status-changed 改接轻量刷新

### 设计

app-shell 新增私有方法 `refreshWorkingTreeState()`：

```ts
private workingTreeRefreshTimer: number | null = null;

/** 工作树/索引局部变化（dock 的 stage/unstage、diff 保存）后的最窄刷新：
 *  只让文件列表重读一次 status。ref/提交/图都不变，不做完整刷新。 */
private refreshWorkingTreeState(): void {
  if (this.workingTreeRefreshTimer !== null) return;
  this.workingTreeRefreshTimer = window.setTimeout(() => {
    this.workingTreeRefreshTimer = null;
    window.dispatchEvent(new CustomEvent('status-refresh'));
  }, 300); // 与 GnFileStatus.STATUS_REFRESH_DEBOUNCE_MS 对齐
}
```

绑定改为：

```ts
@file-edited=${() => this.refreshWorkingTreeState()}
@status-changed=${() => this.refreshWorkingTreeState()}
```

### 决策与依据

- **复用既有 `status-refresh` 窗口事件**（gn-file-status L1125 已监听 → `refresh()` → `loadStatus()`，带序列守卫）。该机制已被 squash、restore-file、AI staging、commit 面板使用，是既有的"窄刷新"通道，不新造轮子。
- **去抖 300ms trailing**：连 stage 多个 hunk 时，原完整 handleRefresh 经 `refreshInFlight` 合并为一次；去抖保持同样的"爆发→一次读"语义，避免 N 次全量 status 扫描（22k 文件仓库）。
- **右面板未挂载时**：`status-refresh` 无人监听——无碍。watcher 的 badge hydration 路径（app-shell L1292：右面板隐藏时 `scheduleBadgeHydration`）已覆盖标签页脏点；用户重新打开右面板时 gn-file-status 连接即加载。
- **不再派发 `repository-refresh`**：逐一核对其监听方在"无 ref 变化"场景下都无需重载——
  - gn-context-dashboard：只重载 ahead/behind（`loadRemoteStatus`），stage/保存不改 ahead/behind ✓
  - gn-analytics-panel：提交统计，不变 ✓
  - gn-detail-dock：stage 后自行 `loadWorkingDiff()`（gn-diff-view L2142），不依赖窗口事件 ✓
  - gn-file-status 的 `boundMarkStatusDirty`：watcher `index-changed` 已覆盖 ✓
- **graph/search-index/openRepository 全部跳过**：stage 与保存都不改 ref、不改提交、不改分支——这三样的数据源一个都没变。

### 明确不做

- 其他 `handleRefresh` 调用方（refs-changed、branch-created、tab 激活 stale 刷新等）保持完整刷新——它们确实改了 ref/提交。
- `@git-identity-changed`（L7276）与 `@jira-config-changed`（L7386）→ handleRefresh 的疑似过度挂钩：记为后续清理项，不进本切片（Jira 配置与 git 状态无关，但改它需要单独确认语义）。

## 2. P1-2：handleRefresh 并行化

### 现状（串行 await 链）

```
await openRepository(path)        ← 最重（大仓库分支枚举）
await loadRepositoryRemotes(path) ← 独立 IPC
graphCanvas.refresh()             ← 同步启动，不 await
searchIndexService.refresh(path)  ← 不 await
dispatch repository-refresh
await ensureAutoFetchRunning(path)← 独立 IPC
```

### 设计

```ts
// 图重走与搜索索引不消费 openRepository 的结果，提前启动；
// 三个独立 IPC 读取并行。
this.graphCanvas?.refresh?.();
searchIndexService.refresh(path);          // 仍 fire-and-forget
const [, , ] = await Promise.all([
  openRepoStep(refreshingPath),           // 原 L5217-5226 整段（含 store 写守卫与 toast）
  this.loadRepositoryRemotes(refreshingPath),
  this.ensureAutoFetchRunning(refreshingPath),
]);
// repository-refresh 派发保持在数据落 store 之后（语义不变）
```

### 护栏（既有测试钉住的语义，全部保持）

- **路径先捕获**：`refreshingPath` 在任何 await 之前捕获（tab 切换竞态，app-shell-multi-repo.test.ts L1241 钉住）✓
- **store 写守卫**：openRepository 结果只在 active repo 仍是 refreshingPath 时写入 ✓
- **refreshInFlight/refreshQueued 合并**：不变 ✓
- **错误 toast**：openRepository 失败仍 toast ✓
- `ensureAutoFetchRunning` 提前：它只读 settings 与 openRepositories 成员资格（repo 已打开，成员稳定），提前启动 auto-fetch 无副作用 ✓
- `graphCanvas.refresh()` 提前：canvas 的 `loadCommits` 只用自己的 `repositoryPath` 属性走 IPC，不读前端 store 的 repo 状态 ✓

## 3. 测试计划（TDD，先红后绿）

### Task 1：P1-1 窄刷新（RED → GREEN）

新文件 `src/__tests__/app-shell-working-tree-refresh.test.ts`：

1. **RED 1**：dock 派发 `status-changed` → 断言 `open_repository` / `get_commit_history` / `get_remotes` / `refresh_search_index` 调用数 **不增加**（现状：各 +1）。
2. **RED 2**：dock 派发 `status-refresh` 可见——监听 window `status-refresh` 事件，断言派发（去抖后）。
3. **RED 3**：连发 5 次 `status-changed` → `status-refresh` 只派发 1 次（去抖合并）。
4. **RED 4**：`file-edited` 同样走窄路径。
5. 回归：现有 `handleRefresh` 行为测试（multi-repo race 等）必须全绿。

### Task 2：P1-2 并行化（RED → GREEN）

1. **RED 1**：`handleRefresh` 启动后、`get_remotes` 未 resolve 时，断言 `get_commit_history`（graph refresh 的 IPC）已发出——证明 graph 启动不再排在 openRepository 之后。
2. **RED 2**：defer `open_repository` 与 `get_remotes`，断言 handleRefresh 完成时间 ≈ max(两者) 而非和（用 deferred mock 的 resolve 顺序断言：先 resolve remotes、后 resolve openRepository，两者都应被发起）。
3. 回归：tab 切换竞态测试、refreshInFlight 合并测试全绿。

### 验收：性能前后对比

- 单元测试钉死 IPC 计数（stage 场景：完整刷新 5+ IPC + 图重走 → 窄刷新 1 IPC）。
- 大仓库（vscode）实测一次：stage 一个 hunk，对比修复前后到文件列表更新的耗时（可用现有 perf 日志或手动计时）。

## 4. 风险与回滚

| 风险 | 缓解 |
|---|---|
| watcher 失效时 status 不更新 | 窄路径不依赖 watcher：`status-refresh` 是显式派发；watcher 只是第二道防线 |
| 某监听方依赖 stage 后的 repository-refresh | 已逐一核对（§1），无 |
| 并行化改变错误时序 | Promise.all 的 openRepository 错误处理原样保留；remotes/autofetch 各自容错（loadRepositoryRemotes 内部 catch） |
| 回滚 | 两个 Task 独立提交，可单独 revert |

## 5. 范围外（后续切片）

- P1-3 命令面板缓存（branches 读 store、listTrackedFiles TTL）→ S5b
- P1-4 stage 去重拉取（显式加载与 watcher 防抖双拉合一）→ S5b（注：P1-1 落地后此项语义需重新评估——watcher 与显式 status-refresh 可能已经合一）
- P1-5 乐观 UI（stage/unstage 先翻转本地、失败回滚）→ S5c
- `@git-identity-changed` / `@jira-config-changed` 过度挂钩清理 → 择机