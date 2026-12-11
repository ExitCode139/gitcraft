# S5b 设计：命令面板缓存 + stage 去重拉取（P1-3 + P1-4）

> 状态：待批准。上游依据：`docs/DESIGN-P1.md` §6 附录 A 工作项 3/4（S5 IPC 审计）。
> 切片定位：S5b（S5a = P1-1/P1-2 已交付 cf57619/1a60c00/c064090；S5c = P1-5 乐观 UI 另开）。

## 意图与为什么

两个纯性能问题，都来自 IPC 审计：

1. **命令面板打开延迟（P1-3）**：`openCommandPalette`（app-shell.ts:5486-5533）每次打开都 `await` 两个 IPC（`getBranches` + `listTrackedFiles`）才 `dialogs.open('commandPalette')`——大仓库下用户按 Ctrl+K 到面板出现之间有可感空白。branches 数据 store 里已有活镜像；tracked files 每次全量走 IPC。
2. **stage 双拉（P1-4）**：侧栏 stage/unstage/discard 成功后显式 `loadStatus()`（gn-file-status.ts 18 处调用点），而 git 写操作本身触发 watcher `index-changed`/`workdir-changed` → `debouncedLoadStatus` 300ms 后**再拉一次** `get_status`。每次操作 2 次全量状态走查（vscode 仓库 22k 文件量级）。

**P1-4 语义重评结论（S5a 遗留注记的裁决）**：P1-1 只合一了 dock 侧路径（`@file-edited` → `refreshWorkingTreeState` → `status-refresh` 窗口事件 → `refresh()`）；watcher 防抖与侧栏显式加载的双拉**原样存在**，P1-4 仍需做。

## 目标 / 非目标 / 反目标

**目标**：
- 命令面板打开零阻塞（branches 走 store，tracked files 命中缓存时无 IPC）。
- 一次侧栏 stage/unstage/discard 只产生 1 次 `get_status`（显式那次），watcher 防抖的冗余第二次被跳过。
- 既有语义零回归：stage-all 窗口期重载、ensureStatusFresh、路径钉扎、store 镜像全部保留。

**非目标**：
- tauri-api.ts 通用 in-flight 去重（方案 C，已否决，见下）。
- 命令面板其他数据源改造（graph commits 镜像、搜索索引——已各自有缓存/镜像）。
- 后端改动、UI 文案、新依赖。

**反目标**（做出来即失败）：
- 任何"列表陈旧不可见"的回归：跳过/缓存后文件列表或面板数据必须与真实状态在既有窗口内一致（缓存 TTL 窗口与防抖跳过语义均不得引入可观测的错误状态）。

## 约束

- 测试基线：graph 143、全量 7214、typecheck 零错误；本片新增测试后基线相应上调。
- 提交身份 GitCraft Dev <dev@gitcraft.local>，英文约定式提交；master 按切片惯例。
- 测试栈 web-test-runner/chai，文件级 `mockInvoke` 模式。

## 方案（Approaches）

### P1-3 命令面板缓存

**branches——store 读取 + 空回退（已定）**：
- `openCommandPalette` 改读 `this.activeRepository.branches`；**为空时回退 IPC `getBranches`**（分支列表加载失败/首帧兜底，回退路径保留既有 requestId/path 守卫与失败 toast）。
- 依据（recon 证实）：active 仓库 branches 由常驻 `gn-branch-list` 镜像进 store（gn-branch-list.ts:1232-1236）；后台仓库由 badge hydration 维护（app-shell.ts:1469-1471）。`OpenRepository.branches` 字段既有（repository.store.ts:14）。
- 否决"始终 IPC + TTL 缓存"：store 数据是活的，缓存只会引入陈旧窗口而无收益。

**tracked files——TTL 缓存 + repository-refresh 失效（已定）**：
- cache.service.ts 新增 `trackedFilesCache = new LRUCache<string[]>({ maxSize: 16, ttl: 2 * 60 * 1000 })`（复用既有 LRUCache/createCacheKey 基建——审计点名的"复活"）。
- 缓存收口在 `gitService.listTrackedFiles`（services/git/repository.ts:178）内部：命中即返，未命中走 IPC 并写缓存。全库唯一生产调用点就是命令面板（app-shell.ts:5493），收口在 service 层未来调用点也自动受护。
- 失效钩子两条：①`invalidateRepositoryCache` 补上 `trackedFilesCache.invalidatePrefix(prefix)`（既有函数，当前生产零调用——本片让它活过来）；②app-shell 的 `handleRefresh`（repository-refresh 派发处，app-shell.ts:5271 附近）调用 `invalidateRepositoryCache(path)`——任何状态变更操作后该仓库的 tracked files 缓存即清。TTL 2 分钟只是兜底。
- 陈旧窗口评估：新 stage 的文件经 diff 面板操作会触发 handleRefresh → 失效；checkout 走 handleRefresh → 失效。窗口外场景（外部工具加文件）由 TTL 2 分钟兜底。可接受。

### P1-4 stage 去重——三选一，用户已选 A

| 方案 | 做法 | 裁决 |
|---|---|---|
| **A. dirty/clean 序列跳过（选定）** | 防抖定时器回调内，若 `statusCleanSeq === statusDirtySeq` 则跳过本次加载 | 复用既有机制、零新状态；stage-all 等窗口期操作 bump dirty 的语义天然保留 |
| B. 显式加载清防抖计时器 | runLoadStatus 开始时清 statusRefreshTimeout | 备选（若 A 的测试钉死暴露语义漏洞再启用） |
| C. tauri-api 通用 in-flight 去重 | 同参数在途共享 promise | 否决：通用去重可能破坏需要顺序新鲜结果的调用方 |

**A 的关键语义（recon 已验证）**：
- `statusCleanSeq = dirtyAtStart` 仅在**成功 + 最新**（`isLatestForPath`）路径置位（gn-file-status.ts:1554-1555 早退、:1563-1581 失败早退均在置位之前）——失败/过期加载不会误标 clean。
- **跳过检查必须放在定时器回调内**（:1424-1427），不能在 `debouncedLoadStatus` 入口同步判——入口判会与"加载在途期间 watcher 再 bump"竞态。

**行为推演**：
- 侧栏 stage：git 写 index → watcher 事件 bump dirty + 设 300ms 定时器 → 显式 loadStatus 捕获 dirtyAtStart（含该 bump）→ 成功置 clean=dirtyAtStart → 定时器触发，clean===dirty → **跳过**。1 次 IPC。✅
- watcher 事件在显式加载 fetch 期间到达：dirty > dirtyAtStart → clean<dirty → 定时器触发**加载**。新变更不丢。✅
- 窗口期 stage-all / repository-refresh：`boundMarkStatusDirty` bump dirty（:1120-1122、:1132）→ clean≠dirty → 加载。既有"窗口期必须重载"语义保留。✅
- 纯外部文件编辑（无显式加载）：无 clean 追平 → 定时器照常加载。✅

## 改动面（builder 参考）

1. `src/services/cache.service.ts`：+trackedFilesCache 单例；invalidateRepositoryCache/clearAllCaches 纳入。
2. `src/services/git/repository.ts`：listTrackedFiles 加缓存收口（命中即返；失败**不写缓存**）。
3. `src/app-shell.ts`：openCommandPalette branches 改 store 读 + 空回退 IPC；handleRefresh 加 invalidateRepositoryCache(path)。
4. `src/components/sidebar/gn-file-status.ts`：debouncedLoadStatus 定时器回调内加 clean===dirty 跳过。
5. 测试：cache.service（新单例行为）、listTrackedFiles（命中/未命中/失败不缓存/失效）、palette（store 命中零 IPC、空回退、失败 toast 保留）、gn-file-status（stage 后 watcher 防抖跳过、fetch 期间 bump 不跳过、stage-all 窗口期不跳过）。

**留给 builder 决定**：新测试的具体断言形式与 mock 门控方式；invalidateRepositoryCache 在 handleRefresh 内的调用位置（派发前/后）。

## 验收

- 全量测试 + typecheck 全绿；构建 + NSIS 安装。
- 用户真机（vscode 仓库）：① Ctrl+K 打开面板即时（无等待空白），分支/文件条目齐全；② 新建文件后 stage 再开面板能搜到新文件（repository-refresh 失效生效）；③ stage 一个文件，文件列表更新与之前一样快（IPC 从 2 次减为 1 次，肉眼应为"无变化"——本片是消冗余而非提速感知，验收判据以无回归 + 无陈旧为准）。