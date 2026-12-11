# S5c 设计文档：乐观 UI（P1-5 stage/unstage 即时生效）

> 日期：2026-12-11
> 前置：DESIGN-P1.md §6 P1-5 定义（:109）；S5b 的 dirty/clean 世代机制（d5f0979）与 ensureStatusFresh 契约（app-shell.ts:4997）。本设计的全部锚点已于 2026-12-11 逐一核实。
> 方案裁决：brainstorming 三方案（A 翻转+静默校验 / B 纯翻转 / C 视觉占位），用户选定 **A**。
> 验收方式：行为测试（TDD 先红后绿）+ 装机手动验收（点 Stage 行同帧入 Staged 区）。

## 0. 现状（已核实）

### 0.1 stage/unstage 调用面清单

右侧面板 `gn-file-status.ts`——全部是「IPC → 成功全量 `loadStatus()` → 失败 toast」，IPC 返回前列纹丝不动：

| 入口 | 位置 | 备注 |
|---|---|---|
| 单文件 Stage / Unstage | `handleStageFile`:1755 / `handleUnstageFile`:1782 | 多选且命中时委托 `handleStageSelected`/`handleUnstageSelected`；conflicted 走 `redirectConflictedToMergeEditor`:1708 |
| 目录 Stage / Unstage | `handleStageDirectory`:992 / `handleUnstageDirectory`:1014 | `getFilesUnderPath`:981 从**过滤后**列表收集（filter-aware） |
| 多选 Stage / Unstage | `handleStageSelected`:2027 / `handleUnstageSelected`:2045 | 成功后从 `selectedFiles` 剔除再 `loadStatus` |
| 行右键 Stage / Unstage | `handleContextStage`:2133 / `handleContextUnstage`:2151 | `@contextmenu`（行绑定 :2414/:2516）→ `renderContextMenu`:2794；自带 conflicted 重定向（:2137-2140） |
| Stage All / Unstage All | `handleStageAllShown`:1877 / `handleUnstageAllShown`:1880 → `stageFileSet`:1923 / `unstageFileSet`:1948 | window 事件；app-shell 先调 `ensureStatusFresh`（S5b 契约） |

左侧树 `gn-file-tree.ts`：

| 入口 | 位置 | 备注 |
|---|---|---|
| 右键 Stage / Unstage | `handleStage`:396 / `handleUnstage`:413 → `runMutation`:377 | busy 锁；成功 `load()` + `announceRefresh()`；失败 toast；conflicted 走 merge-editor 路由 |

### 0.2 可复用的对账基础设施（已存在，本切片不改语义）

- `runLoadStatus`:1540——per-path seq 守卫（:1545-1560）、store 镜像 `repositoryStore.updateRepoData`（:1595-1599，tab 脏徽章数据源）、delta 渲染 `areStatusEntriesEqual`（:1610-1624）、完成时**总是**派发 `status-changed`（:1628-1637，bubbles+composed）。
- `statusDirtySeq`/`statusCleanSeq`（:1504-1505）+ `ensureStatusFresh`:1518——世代去重；`debouncedLoadStatus`:1416 在 watcher 事件**时刻**即 bump dirty（:1422）。
- `loadStatus`:1530——无条件全量 `getStatus`；spinner 仅首次加载（:1550-1552），后续加载天然静默。

### 0.3 后端映射（`src-tauri/src/commands/staging.rs`，已核实）

- `get_staged_status`:273——`is_index_new`→`'new'`、`is_index_modified`→`'modified'`、`is_index_deleted`→`'deleted'`、`is_index_renamed`→`'renamed'`、`is_index_typechange`→`'typechange'`；`is_staged: true`。
- `get_unstaged_status`:306——`is_wt_new`→`'untracked'`、`is_wt_modified`→`'modified'`、…；`is_staged: false`。
- **同一路径可同时产出 staged + unstaged 两条 entry**（部分暂存）：`get_status`:42-50 对每个 path 各 push 一次。

### 0.4 当前一次「点 Stage」的代价

点击 → 等 IPC（`git add` + `index.write`，staging.rs:337-359）→ 等 `get_status` 全量 walk → 行才移动。期间用户看到零变化；大仓库可达数百 ms～秒级。左侧树 stage 还额外付 watcher 双拉（见 D7，DESIGN-P1.md:167 在案）。

## 1. 方案（用户已确认：A）

- **A. 翻转 + 静默校验（选定）**：点击立即翻转本地数组（行在 staged/unstaged 间移动 + `isStaged` 翻转 + untracked↔new 重映射），IPC 同时发出；成功后用现有 `loadStatus` 静默对账；失败全量重载 + error toast 回滚。
- B. 纯翻转（否决）：IPC 后不对账、全信本地翻转——与 git 真实状态（部分暂存合并、外部并发修改）分歧时无纠正机制。
- C. 视觉占位（否决）：行不移动只加 pending 样式——Tower 对照行为是行立即移动，占位不解决「看起来没反应」。

回滚策略：**统一「重载对账」而非手动逆翻转**（逆翻转需复制全部合并语义的逆向，易错；reload 是单真源）。

## 2. 详细设计

### D1 翻转语义（只动 StatusEntry 两个字段；renamed 除外）

- stage：`isStaged: false→true`；`status: 'untracked'→'new'`（对应后端 `wt_new`→`index_new`，即 `?`→`A`）。
- unstage：`isStaged: true→false`；`status: 'new'→'untracked'`。
- 其余状态（modified/deleted/typechange）只翻 `isStaged`，status 原样。
- **`renamed` entry 一律不翻转**（双向）：走原慢路径（IPC → `loadStatus` → toast），与 conflicted 同等待遇。理由：`unstage_files` 只重置被报告的路径——unstage 一个 staged rename 的新路径时它走 `remove_path`，服务器真值返回**两条** entry（旧路径 staged-`deleted` + 新路径 `untracked`），1→2 分裂无法被任何合并规则预测；强翻会虚报「staged 变更已消失」而实际仍有 staged deletion 在场。对账重载虽是纠正机制，但 rename 低频、错误瞬态不值得。

依据：§0.3 映射——非 renamed 的翻转结果与 `get_status` 将返回的内容一致（位置问题见 D2），对账时 delta 比较零差异，不会触发第二次渲染闪烁。已知的内容级残差（双方面 entry 合并，见 D2）由对账纠正，接受。

### D2 合并语义与落位（部分暂存防重复行、防对账跳行）

`get_status` 对同一路径可产出两条 entry（§0.3）。翻转 helper 必须按 path 合并，并控制落位：

- **合并**：stage(paths) 从 `unstagedFiles` 移除该 path 的 `!isStaged` entry；若 `stagedFiles` **已有**同 path entry → 不再新增，但把**保留 entry 的 status 覆写为翻转后的 status**；否则添加翻转副本。unstage 对称。
  - 覆写规则验证（三个可构造场景）：部分暂存 M+M 再 stage → 保留的 staged `modified` 被覆写为 `modified`（no-op）✓；staged `new` + unstaged `modified` 再 unstage → 服务器真值 `untracked`，保留 entry 覆写为 `untracked` ✓；部分暂存 M+M 再 unstage → 保留 `modified` ✓。
  - 已知残差：staged `new` + unstaged `deleted` 再 unstage → 服务器真值为空（文件已不存在），乐观态会短暂多出一条 `untracked` 行，由对账移除。瞬态、自愈，接受。
- **落位**：翻转副本按 **path 顺序插入**目标数组（而非 append 到末尾）。列表视图按基础数组顺序渲染行（`getAllVisibleFiles`:1278-1297 依次 push staged/unstaged，组件不排序），且 `areStatusEntriesEqual`:1663-1677 是**位置敏感**的——append 到末尾会让每次对账都判定有差异、替换数组，行从分区末尾跳到服务器位置，第二次移动，正是 D1 要防的闪烁。服务器顺序依据：index 恒按 path 排序、NTFS 工作树扫描一般呈 path 序，path 序插入即近似命中；个别仓库扫描序偏离时，对账替换是纠正机制（残差，接受；若验收发现，后续可评估 delta 比较改序无关，不进本片）。
- `renamed` 不进翻转集（D1）：批量操作含 renamed 时，IPC 仍发送全部 paths，仅视觉翻转跳过它们，由对账收口。

### D3 右侧面板：共享 helper + 8 个入口

新增私有 helper（gn-file-status）：

```
optimisticallyMove(paths: string[], toStaged: boolean): void
```

- 执行 D1+D2，**写基础数组** `stagedFiles`/`unstagedFiles`（`filteredStagedFiles`/`filteredUnstagedFiles` 是过滤 getter，自动重算）；
- bump `statusDirtySeq`（理由见 D5）；
- 镜像 store：`updateRepoData(repoPath, { status, stagedFiles, unstagedFiles })`（tab 脏徽章同帧更新）；
- 派发 `status-changed`，detail 用翻转后计数 `{ stagedCount, totalCount }`。

接线：10 个 handler（单文件×2、目录×2、多选×2、All×2、行右键×2）各自在**算出 paths 之后、IPC 之前**调用一次。helper 内部跳过 `renamed` entry（D1）——批量集里 renamed 路径照常走 IPC，仅不做视觉翻转。

顺序契约：

- 依赖旧列表的计数（如 `stageFileSet`:1924 的 `total`）必须在翻转**前**捕获；
- 翻转集合 = 实际发送的 `paths`（`stageablePaths`:1722 已滤除 conflicted）——沿用 `stageFileSet`:1936-1940 注释的教训，skipped 的 conflicted 文件绝不进翻转集；
- `handleStageSelected`/`handleUnstageSelected` 成功后对 `selectedFiles` 的剔除保留原样（翻转后这些 path 已不在对应 filtered 列表，批量计数自动排除）。

`status-changed` 乐观派发的安全性：`gn-right-panel.handleStatusChanged`:387 徽章同帧更新；stage/unstage 的 `totalCount` 不变（行只在区间移动），`hasUnseenChanges` 只在增加时触发 → 不会误报「 unseen」；对账 `loadStatus` 完成后会以服务器真值再派发一次，两条路径终态一致。

### D4 成功 / 失败路径

- **成功**：保留现有 `await this.loadStatus()`（静默，无 spinner）即对账。**零新增 IPC**：仍是 1 mutation + 1 `get_status`，与今日相同；收益是感知延迟（行同帧移动 vs 等两个 IPC 往返）。
- **失败**：error toast（现有）+ **新增** `await this.loadStatus()` 回滚（今日失败分支不重载是因为列表没动过；翻转后必须还原）。IPC 前捕获 `repoPath`（沿用 discard 的 :1818-1821 模式）：`this.repositoryPath === repoPath` 时才回滚重载；否则跳过——隐藏 repo 靠 D5 的 dirty 缺口在下次新鲜度检查时自愈。

### D5 翻转 bump `statusDirtySeq` 的理由

本地翻转使「列表已经过服务器校验」的声明失效。bump dirty 后：

- 成功路径：对账 `loadStatus` 捕获的 `dirtyAtStart` 含此次 bump → 完成后 `clean === dirty` → `ensureStatusFresh` 不会幻触发重载；
- 失败路径：若回滚重载被跳过（IPC 期间切了 repo），`clean !== dirty` 持续成立 → app-shell 的 `ensureStatusFresh`（:4997 调用面）等新鲜度检查自动重载，**自愈**；
- watcher 交互：翻转窗口内的外部事件照常再 bump dirty；对账 load 能观察到 → 语义与 S5b 一致（debouncedLoadStatus:1420-1422 的同款理由：「已知过期从事件时刻起算」）。

### D6 左侧树（gn-file-tree）

- `handleStage`/`handleUnstage` 先翻转 `entries`（扁平 `StatusEntry[]`:222；D1+D2 同款规则：`renamed` 不翻、按 path 合并 + 覆写保留 entry status、翻转副本按 path 序插入），再走现有 `runMutation`。
- `runMutation`:377 增加可选参数 `optimistic?: { flip: () => void }`：`fn()` 之前执行 flip；失败分支 toast 后 `await this.load()` 回滚。busy 锁、`announceRefresh()`、conflicted 重定向全部原样。
- 树没有 `ensureStatusFresh` 类消费者，翻转**不** bump 世代（保持最小；对账 `load()` 天然覆盖）。

### D7 顺手项：gn-file-tree watcher 防抖接 dirty/clean 去重

现状：`handleWatcherEvent`:251 → 300ms 防抖（:247）→ **无条件** `load()`（:262-265）。左侧树 stage 一个文件付两次 status walk（显式 `load()` + watcher index-changed 触发的防抖 load）——DESIGN-P1.md:167 已记录为「若后续做 S5c 可顺手」的后续项。

设计：移植右侧 S5b 模式（d5f0979）——

- 新增 `treeDirtySeq`/`treeCleanSeq`；
- watcher 事件（:251-258 过滤后）即 bump dirty；
- 防抖回调内 `treeCleanSeq === treeDirtySeq` → 跳过 load；
- `load()`:298 入口捕获 `dirtyAtStart`，成功后置 `treeCleanSeq = dirtyAtStart`。

残留（不在本片扩大）：watcher 事件晚于 `load()` 完成到达时仍会付一次防抖重载——右侧今日同款残留，接受。

## 3. 非目标（明确不进本片）

- **hunk/行级 stage**（gn-diff-view、gn-change-feed-dialog:319 的 hunk 路径）——数据结构不同（DiffFile/hunk），另切片。
- **discard**——带 confirm + `tryAcquireRefOp` 锁，破坏性操作风险剖面不同，不动。
- **提交流**，含 `gn-commit-panel.handleStageGroup`:1846（AI 拆分「stage 此组」= unstage 其余 + stage 本组的复合操作，两段 IPC 有中间失败态）——保留全量重载。
- **`gn-conflict-resolution-dialog`:1004 的 unstage**——对话框面。
- **冲突文件本身**：`redirectConflictedToMergeEditor` 原样，不翻转、不发 IPC。

## 4. 测试计划（TDD，先红）

右侧面板（`src/components/__tests__/gn-file-status.test.ts`；现有 freshness / debounce-dedup 测试须保持绿）：

1. stage 单文件：点击后、`mockInvoke` resolve 前，行已出现在 Staged 区**且落在 path 序位置**（非 append 末尾）；resolve 后 `getStatus` 再次被调（对账）且无 spinner。
2. unstage 单文件：对称；`'new'`→`'untracked'` 重映射。
3. stage untracked 文件：`?` 行翻转为 `new` 并入 Staged 区。
4. 部分暂存合并：同 path 双 entry 时 stage 其 unstaged 侧，不出现重复行，且保留 entry 的 status 被覆写为翻转后 status（unstage 场景：staged `new` + unstaged `modified` → 保留 entry 变 `untracked`）。
5. Stage All（含 conflicted）：只有非 conflicted 翻转；skipped toast 计数不变；conflicted 留在原地。
6. 多选 / 目录 / **行右键**（`handleContextStage`:2133 / `handleContextUnstage`:2151）入口：翻转范围 = 过滤后 paths（filter-aware）。
7. IPC 失败：toast + 回滚重载，列表还原服务器真值。
8. store 镜像：翻转后 `repositoryStore` 的 `stagedFiles`/`unstagedFiles` 同步更新。
9. `status-changed`：翻转后以新计数派发。
10. renamed 排除：unstage 一个 staged rename → 不翻转（行留在原地），走原 IPC → `loadStatus` → toast 路径。

左侧树（`src/components/sidebar/__tests__/gn-file-tree.test.ts`）：

11. 右键 Stage → entry 字母同帧翻转 + busy 锁保留；失败 → toast + `load` 回滚。

顺手项：

12. 左树 mutation 的 `load()` 完成后 watcher 防抖到达 → 不再第二次 `getStatus`（clean===dirty 跳过）。
13. 纯外部 watcher 事件（无 mutation）→ 防抖后恰好一次 `getStatus`。

## 5. 验收标准

- 点 Stage/Unstage（右 10 入口 + 左树 2 入口）→ 行同帧移动 / 字母同帧翻转，零可感知等待（renamed 除外——走慢路径，与 conflicted 同款豁免）。
- 失败时列表回滚 + toast，无残留翻转态（含 IPC 期间切 repo 的自愈路径）。
- IPC 调用计数不变（1 mutation + 1 对账 `get_status`）；左树 watcher 双拉消除（测试 12 钉死）。
- 全量测试绿（当前基线 7220/0——DESIGN-P1.md:165 记录的 7240 含诊断清理 `dbd19c4`/`e8a33fc` 移除的 20 个诊断测试，不要追这个差）、typecheck 0。
- 手动验收：真实仓库装机点验——untracked、部分暂存、conflicted 路由、目录/多选/Stage All、左树右键。

## 6. Builder check 裁决记录（2026-12-11，只读审查 subagent）

审查者对照源码核实了全部锚点（行号有轻微漂移但内容全部成立），并追踪了 `status-changed` / store 镜像的完整消费者图。三个实质问题 + 一个 Minor，全部自决如下：

| # | 问题 | 裁决 |
|---|---|---|
| 1 | §0.1 清单漏了行右键 `handleContextStage`:2133 / `handleContextUnstage`:2151（独立的 IPC → loadStatus → toast 路径） | **事实缺口，纳入**：文件级 stage/unstage 正是本片已确认范围。接线变为右面板 10 handler（§0.1/§4/§5 已同步） |
| 2 | D1「完全一致」不变量对 staged rename 的 unstage（服务器真值 1→2 条分裂）与双方面 entry 角落不成立 | **renamed 双向一律不翻转**（走慢路径，沿用 conflicted 豁免先例）；双方面合并改为「保留 entry 覆写翻转后 status」（三场景验证见 D2）；残差（staged new + unstaged deleted 的瞬态多行）由对账纠正，接受 |
| 3 | D2 未指明落位；append 末尾 + `areStatusEntriesEqual` 位置敏感 → 每次对账行二次跳动，正是 D1 要防的闪烁 | **path 序插入**（D2）；`areStatusEntriesEqual` 保持原样（共享 S5b 语义，最小切片）；服务器序偏离的残差以对账替换为纠正机制，验收若现再议 |
| Minor | 验收基线 7220 与 DESIGN-P1.md:165 的 7240 不符 | 文档已澄清：7240 含诊断清理移除的 20 个测试，当前基线 7220/0 |

审查同时确认无风险项：乐观 `status-changed` 没有监听者会触发额外 walk（`@status-changed`→`refreshWorkingTreeState` 绑在 dock 兄弟子树）；filter 仅 path 子串匹配，翻转不会把行滤丢；`totalCount` 在翻转中不增，不会误触 `hasUnseenChanges`；D7 的测试在 S5b 已发布 dedup 测试（gn-file-status-debounce-dedup.test.ts:69-84）同款事件序下可满足。