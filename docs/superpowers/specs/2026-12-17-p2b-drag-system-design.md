# P2b 拖拽系统设计(Tower 式拖拽,生产实现)

状态:**待用户批准**
日期:2026-12-17
前置:P0+P1 收官(tag `v0.1.0` @ `ab40eb9`);P2a spike 结论(2026-12-12 spec §8);Tower 重写(gn-graph-canvas 删除,DOM 提交列表接管);2026-12-17 布局批次(增长列互换 / 等比缩放 / 深色主题 token / 左栏 200px 地板)。

## 1. 背景与路线修订

P2a spike 五问结论(2026-12-13):Q1 canvas 拖源可行、Q3 跨 shadow 落点可行、Q4 手感三件套可行、Q5 reorder/cherry-pick 后端就绪(均无 UI 调用点)、Q2 原生文件拖入待用户手测。

**路线修订(本设计的核心变化)**:Tower 重写(2026-12-14)已将 `gn-graph-canvas` 整体删除,提交行变为 DOM(`ui-commit-list`,`role="listbox"`/`role="option"`)。Q1 的「canvas dragstart + hitTest 解析」路线**作废**,改为 **DOM 行原生 `draggable` 路线**:

- 无需 hit-test、无需暴露 `resolveCommitAt` 封装;
- 拖影用 DOM 行快照(`setDragImage`),比 canvas 自绘简单;
- reorder 插入点 = 行级上/下指示器,比 canvas 泳道坐标简单;
- 风险与工作量双降。Q3(跨 shadow dataTransfer)、Q4(dropEffect 禁止态 / dragover 高亮 / setDragImage)结论不受影响,仍然有效。

Q2(资源管理器原生文件拖入 WebView2)仍待手测——**仅门控切片 3 的原生路径**,不阻塞切片 1/2/4 与切片 3 的应用内路径。探针(`spike-dropzone-probe`,现挂于 ui-shell L6552,注释已标 "remove before P2b")在切片 3 移除。

## 2. 目标 / 非目标

**目标**

1. 落地 DESIGN.md §7.2 四个拖拽交互:提交→分支 cherry-pick、提交→提交 reorder、文件→暂存组、stash→分支应用。
2. 手感三件套(落点高亮、禁止态光标、拖拽预览)做成共享基建,样式全部走主题 token(深浅色通用)。
3. 每切片独立提交、独立门禁(unit + typecheck + eslint + 相关 e2e);push 前全量 sweep。

**非目标**

- 不新增后端 git 命令(`reorder_commits`、`cherry_pick` 族、`stage_files`、stash apply 全部就绪);**不改 Rust**。
- 不恢复 canvas;不为详情 dock 增加拖拽源(P2b 不在 dock 上发起拖拽)。
- **不动既有在产拖拽**:分支→分支 drag-merge(ui-branch-list `activeDragBranch` 模式)、交互式 rebase 对话框内拖拽排序——已工作,回归风险隔离;不迁移到共享层(后续切片可选)。
- 不做拖拽式取消暂存(Staged 组→Changes 方向);暂存为单向,取消暂存走既有按钮。需要时另立切片。
- 子模块拖拽不支持(子模块分组本身按 S2 设计隐藏)。

## 3. 现状布局锚点(2026-12-17 侦察)

| 面 | 组件 | 挂载条件 | P2b 角色 |
|---|---|---|---|
| 提交列表 | `ui-commit-list`(center `.graph-area`) | 仅 `graph` 模式可见(其余模式 graph-area CSS 隐藏) | 拖源(切片 1/2)+ 落点(切片 2) |
| 分支列表 | `ui-sidebar` 分支树(左栏) | 常驻(左栏可见时) | 落点(切片 1/4) |
| 工作副本 | `ui-working-copy`(Staged/Changes/Untracked 分组) | 仅 `working-copy` 模式(默认模式) | 拖源+落点(切片 3,应用内) |
| Stash 列表 | `ui-stash-list` | 仅 `stashes` 模式 | 拖源(切片 4) |
| 详情 dock | `ui-right-pane` | 全模式常驻 | 非拖拽面 |
| 拖拽服务 | `drag-drop.service.ts`(`DragItemType`/`DropAction`/`makeDraggable`/`makeDropZone`) | 有单测;**服务状态已有生产消费者**(branch-list 用 `startDrag`/`endDrag`/`getCurrentDrag`,ui-branch-list.ts:14/:2525/:2532/:2553);仅 `makeDraggable`/`makeDropZone` 辅助函数无调用点 | P2b 共享层(**纯增量扩展**,见 §4) |
| cherry-pick 对话框 | `ui-cherry-pick-dialog` | shell 常驻挂载,但**从未被 `.open()`**(仅 `@query` 引用)——切片 1 是首个调用者 | 切片 1 drop 确认流复用 |

关键事实:

- `reorderCommits(path, baseCommit, commitOrder)`(branches-tags.ts:427)——base 为被重排段最老提交的**排他父提交**,commitOrder 为从老到新的完整 OID 序列;返回 `ReorderResult { success, new_tip, reordered_count, has_conflicts }`。
- `drag-drop.service.ts` 的 `DragItemType` 已含 `'branch' | 'commit' | 'file'`,`DropAction` 已含 `'merge' | 'rebase' | 'cherry-pick' | 'stage' | 'unstage'`——预建但未接线。
- 中栏宽度语义(布局批次后):graph 模式 center `flex:1` + dock 定宽;非 graph 模式 center 定宽 `gn-center-panel-width`(480,[400,960])+ dock 为增长列。等比缩放按窗口因子缩放用户设定宽度。

## 4. 方案选型

| 方案 | 取舍 | 结论 |
|---|---|---|
| **A. 复活并扩展 `drag-drop.service.ts`** | 基建在位且有单测;payload 类型化(`application/json` 通道,spike Q3 已验证跨 shadow 可读回);`makeDraggable`/`makeDropZone` 把监听绑在元素自身,符合 Q3 结论 | **选用** |
| B. 每组件自接线(branch-list `activeDragBranch` 模式) | 已在产验证,但每切片重复一套 payload/高亮/禁止态逻辑,无共享 affordance | 否 |
| C. pointer 事件自绘 | spike 已证 HTML5 DnD 无平台缺口(Q1/Q3/Q4),自绘纯增成本 | 否 |

决定与理由:

- 四个新拖拽统一走 drag-drop.service:服务扩展 `DragItemType += 'stash'`、`DropAction += 'apply-stash'`(命名实施时定);affordance 样式(dragover 高亮类、`dropEffect='none'` + `cursor:not-allowed`)做成服务级辅助 + token 化 CSS。
- **纯增量扩展(builder-check 裁决 Q3)**:服务状态已有生产消费者——`ui-branch-list` 用 `startDrag`/`endDrag`/`getCurrentDrag` 支撑 local↔remote drag-merge。对 `startDrag`/`endDrag` 语义或 `body.dragging`/`data-drag-type` 契约的任何改动都会回归分支拖拽,直接违反「既有拖拽零回归」验收。因此:扩展只加不改;branch-list 视为**受保护消费者**,切片 1 为其补回归测试;affordance CSS **不得**泛用 `body.dragging`/`[data-drag-type]` 选择器(否则分支行在拖拽中会被错误换肤),新样式只挂新类。
- 既有分支→分支拖拽**不迁移、不重构**(非目标;动它只有回归风险没有收益)。
- 服务级 `currentDrag` 模块状态 + dataTransfer 双通道并存:跨组件读取以 dataTransfer 为准(服务状态仅作 affordance 判定),与 Q3 结论一致。

## 5. 切片划分

### 切片 1:共享拖拽基建 + 提交→分支 cherry-pick

- 服务扩展(stash 类型可此片就位,切片 4 消费)+ affordance 辅助(token 化 CSS:落点高亮、禁止态光标、拖影)。
- **拖源**:`ui-commit-list` 行 `draggable="true"`;dragstart 写 `{ type: 'commit', oid, summary }`。HEAD 提交可拖(cherry-pick 任意提交合法);操作进行中(rebase/merge/cherry-pick in progress)拖源禁用或落点禁止态。
- **落点**:分支列表本地分支行(dragover 高亮;drop → 打开 `ui-cherry-pick-dialog` 复用既有确认流 → `cherry_pick` 服务)。远程分支落点不在本片(后续可选)。
- **⚠ 待用户决策(builder-check Q1)**:后端 `cherry_pick(path, commit_oid, ...)` 只作用于**当前分支**(无分支参数,§2 禁改 Rust);`ui-cherry-pick-dialog.open(commit)` 也不带分支。拖到**非 HEAD 分支行**的语义未定:HEAD-only(非 HEAD 行禁止态,「提交→分支」收窄为「提交→当前分支」)vs checkout-first(确认 → 切到目标分支 → cherry-pick,branch-list drag-merge 先例 ui-branch-list.ts:2691-2758,但切片变大:脏树守卫/两段锁/确认文案)。决策前本片按占位设计,落点行为标注「待定」。
- **护栏**:drop 处理走 `claimOperation` 操作锁(同分支列表 drop 模式);冲突时复用既有冲突对话框入口。
- **spike 清理**:跨 shadow 探针蒸馏为正式回归测试入本片;`spike-drag-probe.test.ts` 的 canvas 探针部分删除。
- e2e:graph 模式,Playwright HTML5 拖拽(真实输入驱动)行→分支行→cherry-pick 对话框出现/执行。

### 切片 2:提交→提交 reorder

- **拖源**:同切片 1。**落点**:`ui-commit-list` 行——dragover 行上/下半区 → 插入指示线(class 切换)。
- **drop 语义**(DESIGN §7.2「拖提交 A 到提交 B 上 → 排序」):被拖提交从原位移出,插入到目标位置;中间提交相对顺序保持。order 计算为**纯函数**(输入:OID 序列 + 被拖 OID + 插入位置;输出:新序列),单测覆盖。
- **执行**:`reorderCommits(path, base, newOrder)`;base = 新序列中最老被重排提交的排他父。UI 约束:仅 graph 模式、工作区 clean 守卫由后端既有(`reorder_commits` 双守卫:operation-in-progress + clean worktree),前端前置检查给出友好提示而非裸报错。
- **merge 守卫(builder-check 裁决 Q2)**:`reorder_commits` 把段内每个提交按**单亲** cherry-pick 重放(history_rewrite.rs:356-363 仅用 `parent(0)`),段内 merge 会被**线性化**——破坏性且非预期。因此:base..HEAD 范围内含任何多亲提交 → 禁止 reorder 拖拽(drop 禁止态 + 提示「含合并的历史请用交互式 rebase」)。merge 历史的重排走既有交互式 rebase 对话框(todo 保留 merge 命令)。守卫落在纯函数 + drop 逻辑 + 测试矩阵三处。
- **过滤/分页守卫(builder-check 裁决 Q4)**:后端要求 `commit_order` 与完整 `revwalk(HEAD, hide base)` 拓扑集合**集合相等**;而列表带客户端 `searchFilter`/`refFilter` 过滤 + 分页加载(`INITIAL_LIMIT=1000`/`PAGE_LIMIT=500`)——过滤激活或列表未全量加载时,可见相邻行之间可能藏着不可见提交,naive 插入计算必错(后端拒绝或更糟:完整但错误)。因此:**过滤激活或仍有「加载更多」时禁用拖源**(guard + 提示),e2e 加一例。切片 1 不受影响(cherry-pick 只需 OID,不需位置)。
- **冲突回退**:`has_conflicts` → 错误 toast + 状态重拉(操作横幅呈现);对照 Rust 测试 `test_reorder_commits_reverse_two`(rewrite_tests.rs:1363)与实跑复核语义。
- 交互模式参照交互式 rebase 对话框(既有 DOM 拖拽排序)——参照模式,不共享代码。

### 切片 3:文件→暂存(working-copy 模式)

- **应用内**(不依赖 Q2):`ui-working-copy` Changes/Untracked 行拖源 → Staged 组区域落点 → `stage_files`(S5c 乐观更新既有,行移动动画沿用)。双向不做(非目标)。
- **原生文件拖入**(Q2 门控):手测通过(HTML5 drop 可达)→ wc pane 挂 Files dropzone,按路径暂存;若 Tauri 拦截(HTML5 静默)→ 评估 `window-drop.service`(既有仓库文件夹拖入监听)通道;双静默 → 原生路径记录为不可行,仅交付应用内路径。
- **本片移除** `spike-dropzone-probe`(ui-shell import + 模板挂载)。

### 切片 4:stash→分支应用

- **拖源**:`ui-stash-list` 行(`{ type: 'stash', ... }`)。**落点**:分支列表行 → 既有 `applyStash` 流(含冲突处理)。
- **⚠ 待用户决策(builder-check Q1 关联)**:后端 `apply_stash(path, index, drop_after)` 按**索引**作用于当前 checkout(无分支参数)。若切片 1 选 checkout-first,本片有具体陷阱:脏树下 `checkoutWithAutoStash` 会压入新 stash,索引整体移位,按索引 apply 会命中错误的 stash(代码库已知索引不稳:冲突事件用 `stashOid` 定位);oid 化 apply 需改 Rust(§2 禁止)。因此若选 checkout-first,本片只能 clean-tree-only——产品决策,随 Q1 一并定。
- 护栏:操作锁;stash 面板条件挂载不影响拖源(拖拽发生时面板必可见);drop 后走既有 refresh 通道。

## 6. 横切约束(布局批次 + 既有护栏)

1. **深色主题**:所有拖拽样式经 UI token,不得新增硬编码颜色字面量(审计基线:仅白开关旋钮 + Microsoft 登录按钮 2 处)。
2. **等比缩放**:分隔线拖拽与行拖拽为不同元素,无事件冲突;e2e 加「分隔线拖拽不触发行拖拽」防护用例。
3. **模式可见性**:提交拖拽仅 graph 模式、文件拖拽仅 wc 模式、stash 拖拽仅 stashes 模式——模式语义既有,不加新文案;e2e 先切模式再拖。
4. **刷新风暴防护**:drop 操作完成后走既有 `handleRefresh` single-flight + source 约定(DESIGN-P1 §3 护栏 5)。
5. **挂载时序**:拖源/落点组件的挂载-派发时序复查(护栏 2);落点侧(分支列表)常驻,无死信箱风险;拖源侧条件挂载(stashes/wc)在模式内,拖拽只会发生在可见时。
6. **左栏 200px 地板**:分支落点不会被挤压到不可用(布局批次已保证)。
7. **过时护栏**:DESIGN-P1 §3 护栏 3(HEADER_HEIGHT 双写)随 canvas 删除作废,切片实施时不再对照。

## 7. 测试策略

- **单元**(web-test-runner):payload 往返、守卫分支(操作锁/禁止态)、reorder order 纯函数、affordance class 切换、服务扩展类型。
- **e2e**(Playwright + tauri mock 复用):HTML5 拖拽用真实输入驱动(Chromium 原生 drag 会话);选择器穿透 open shadow root(Playwright 默认行为)。分支列表既有拖拽无 e2e 先例(仅 Tauri 窗口级拖入有),切片 1 建立技术先例。
- **门禁**:每切片 = 单测全量(基线只增不减)+ typecheck 0 + eslint 变更文件 0 + 相关 e2e;push 前全量 e2e sweep;用户面向修复后 `tauri:build` + NSIS `/S` 静装目验。

## 8. 验收标准

- 四个交互全部可用;手感三件套齐备且深浅色主题均正常。
- 既有拖拽(分支→分支、rebase 对话框)零回归。
- 全部门禁绿;每切片独立提交(约定式前缀,英文信息)。
- Q2 手测结果记录于本文档 §1(切片 3 原生路径据此定案)。

## 9. 用户参与点

- **Q2 手测**(不阻塞切片 1/2/4 与切片 3 应用内路径):已装机版本带探针,拖文件入窗回报屏显文字即可。
- 每切片交付后默认连续推进;仅在出现需要决策的分叉时停下询问。

## 10. 开放问题

**待用户决策:**

1. **builder-check Q1:非 HEAD 分支落点语义**(切片 1/4)——HEAD-only vs checkout-first,详见切片 1/4 的「⚠ 待用户决策」段;checkout-first 会连带切片 4 变为 clean-tree-only(stash 索引移位陷阱)。

**builder 实施时定(不阻塞批准):**

2. `reorder_commits` 的 `has_conflicts` 精确语义(冲突时工作区状态/恢复路径)——切片 2 以 Rust 测试 + 实跑复核。
3. `ui-commit-list` 虚拟化形态——builder-check 已证分页加载(`INITIAL_LIMIT=1000`/`PAGE_LIMIT=500`)+ 客户端过滤;切片 1 实施时确认渲染形态,reorder 插入位置按可见窗口计算。
4. 服务扩展的 `DropAction` 命名与 affordance CSS 落点(服务级 class vs 组件级)——切片 1 实施时定;**约束:纯增量,branch-list 受保护**(§4)。

**已由 builder-check 核验关闭:**

- ~~`ui-cherry-pick-dialog` open API 参数形态~~ → `.open(commit)` 不带分支,`currentBranch` 仅用于标签;shell 从未 `.open()` 过它,切片 1 是首个调用者。
- 切片 3 工作副本面(单选模型、`stage_files` 按路径、S5c 乐观移动)与模式/布局锚点——核验与文档一致。