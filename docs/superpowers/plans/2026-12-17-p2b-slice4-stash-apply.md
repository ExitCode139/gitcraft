# P2b 切片 4:stash→分支应用实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 实现「拖 stash 行到 HEAD 分支行 → 对当前 checkout 应用该 stash」:stash 行拖源(`{type:'stash'}`)、分支列表 HEAD-only 落点(复用切片 1 的禁止态/高亮模式)、shell 中转至 stash 列表的既有 apply 流(含冲突处理与刷新通道)。

**Architecture:** 拖源 = `ui-stash-list`(center 区,stashes 模式条件挂载——拖拽发生时必可见,设计 L101)的 `.stash-item` 行;落点 = `ui-branch-list`(左栏常驻)HEAD 分支行——**完全镜像切片 1 的 commit 落点路径**(activeXDrag getter、HEAD-only、busy 禁止态、wire-first drop 解析);执行 = 分支列表派发 `stash-apply-request` → shell `@query('ui-stash-list')` 中转(.stageAll/unstageAll 直接调用先例)→ stash 列表公开方法 `applyStashFromDrag(stash)` → 复用既有 `runApplyStash`(锁 + resolveStashIndex + applyStash + 冲突对话框派发 + `stash-applied` 刷新事件)。不切分支(S4-R6),故无 stash 索引移位陷阱(设计 L100)。

**Tech Stack:** Lit 3(Tower UI)、web-test-runner + @open-wc/testing(单元)、Playwright(Chromium,e2e)、Tauri v2 mock。

**Spec:** `docs/superpowers/specs/2026-12-17-p2b-drag-system-design.md` §5 切片 4(L97-101)+ §6 横切约束。

## Global Constraints

- **服务扩展严格 additive**:仅 `DragItemType` 增加 `'stash'`;`startDrag`/`endDrag`/`body.dragging`/`data-drag-type` 契约不动(分支拖拽受保护消费者,设计 §4)。affordance CSS 不得泛用 `body.dragging`/`[data-drag-type]` 选择器——新样式只挂组件内新类。
- **分支列表受保护**:branch→branch drag-merge 路径零改动——stash 路径在既有 handler 内作为独立分支存在(与切片 1 commit 路径同款隔离)。
- **深色主题为默认**:新拖拽样式经 UI token(切片 2/3 先例),无硬编码颜色。
- **零新反馈通道**:执行反馈完全复用 `runApplyStash` 既有契约(success toast / conflict warning + 对话框 / error toast / `stash-applied` → `handleCenterListRefresh`)。
- **模式可见性**:stash 拖拽仅 stashes 模式可能(列表仅在此挂载);e2e 先切模式再拖(设计 §6.3)。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`;约定式前缀英文信息;显式 `git add` 路径,禁 `-A`;未跟踪的 followup-cleanup spec 永不入提交。
- 门禁:每 Task 单测文件绿 + 全量 `npm.cmd test` 0 failed(基线只增不减,当前 6683)+ typecheck 0 + eslint 变更文件 0/0;push 前全量 e2e sweep(基线 1496);用户面向完成后构建 + NSIS 静装(**构建走三步分离法**:`npm run build` → `cargo build --release` → `tauri bundle`,规避 tauri:build 单命令 600s 上限——vite 预构建使 build.rs 重跑触发 crate 重编译,LTO 下单次编译可超 600s)。

## Review Focus(最可能咬到真实使用者的输入/失效模式)

1. **操作进行中 drop**:branch 列表落点 busy 必须禁止态(切片 1 先例:L2566-2573)——否则 apply 与在飞操作并发写同一 worktree。pin:落点 busy 单测。
2. **非 HEAD 行 drop**:HEAD-only(切片 1 Q1 同裁决)——不切分支是设计前提(L100),非 HEAD 行禁止。pin:落点非 HEAD 单测 + e2e 一例。
3. **wire 通道权威**:drop 时 dataTransfer 解析优先、服务状态兜底(设计 §4 L68,切片 1 review fix 同款)——非 stash wire item 不得误入 stash 路径。pin:drop 单测。
4. **stash 索引漂移**:apply 用 `resolveStashIndex`(oid 解析)而非 payload 里的 index——拖拽飞行期间新 stash 压入会重编号(既有守卫,L774)。pin:执行单测走 resolveStashIndex 路径。
5. **会话残留**:drop/dragend 后服务会话与高亮必须清空(否则后续 dragover 误判)——切片 1 同款 finally 语义。pin:拖源/落点清理单测。
6. **冲突路径继承**:drag-apply 冲突 → warning toast + `open-conflict-dialog`(stash 未 drop,对话框完成时保留)——runApplyStash 既有分支,drag 路径自动继承。pin:执行冲突单测。

## File Structure

- **Modify** `src/services/drag-drop.service.ts` — `DragItemType` += `'stash'`(additive,一行)。
- **Modify** `src/ui/sidebar/ui-stash-list.ts` — 行拖源(`.draggable` + dragstart/dragend + `.dragging` 样式)+ `handleApplyStash` 重构为 `runApplyStash(stash)` + 公开 `applyStashFromDrag(stash)`。
- **Modify** `src/ui/sidebar/ui-branch-list.ts` — `activeStashDrag` getter;dragover/dragenter/drop 的 stash 分支(镜像 commit 路径);高亮复用 `cherryDropTarget`。
- **Modify** `src/ui/chrome/ui-shell.ts` — `@query('ui-stash-list')` + `@stash-apply-request` 绑定 + 中转 handler。
- **Modify** `src/ui/sidebar/__tests__/ui-stash-list.test.ts` — 拖源 + applyStashFromDrag 单测(追加 describe)。
- **Create** `src/ui/sidebar/__tests__/ui-branch-list-stash-drop.test.ts` — 落点单测(镜像 `ui-branch-list-commit-drop.test.ts` 的 harness)。
- **Create** `src/__tests__/app-shell-stash-apply-request.test.ts` — shell 中转接线测试(镜像 `app-shell-reorder-complete.test.ts`)。
- **Create** `e2e/tests/stash-drag-apply.spec.ts` — 真实 dragTo:成功应用(命令参数断言)/ 非 HEAD 禁止。
- **mock 零改动**:`get_stashes`(L350)与 `apply_stash`(L614)case 已存在;`defaultMockData.stashes` 默认 `[]`,e2e 用 customMocks 注入。

## 裁决记录(本计划,builder 级)

| # | 裁决 | 依据 |
|---|------|------|
| S4-R1 | payload = `{type:'stash', data: Stash}`(整个 Stash 对象:{index, message, oid}) | apply 流用 oid 经 `resolveStashIndex` 解析真实索引(L774),message 供 aria/toast;整对象最简且与 branch/commit 拖源同形 |
| S4-R2 | 落点高亮复用 `cherryDropTarget` 状态与既有样式类 | 服务每会话只载一个类型(L2563 注释),stash 会话与 commit 会话互斥;同款 HEAD 行视觉语言,零新 CSS |
| S4-R3 | shell 中转 = `@query('ui-stash-list')` 引用 + 直接方法调用 | stageAll/unstageAll 直接调用先例(组件契约注释 L18-26);stash 列表条件挂载但拖拽时必在 stashes 模式(设计 L101),@query 必命中 |
| S4-R4 | stash 列表公开 `applyStashFromDrag(stash)`,内部重构 `handleApplyStash` → `runApplyStash(stash)` | 执行体(锁/解析/apply/toast/冲突对话框/事件)零改动;context-menu 路径行为不变(既有测试钉死) |
| S4-R5 | busy 守卫只在落点侧(源保持 draggable) | 切片 1 R1 同款裁决:源禁用会误杀;落点禁止态 + 原生 no-drop 光标即完整语义 |
| S4-R6 | HEAD-only 落点,不切分支 | 设计 L100 明示;不切分支 → 无 `checkoutWithAutoStash` 压入新 stash 的索引移位陷阱 |
| S4-R7 | e2e 切模式 = `mode-change` detail `'stashes'`(CENTER_MODES 成员,L263) | `enterGraphMode` 同款事件通道(tauri-mock/test-helpers 先例) |

## 测试矩阵

**单元 — ui-stash-list.test.ts(追加 describe「stash drag → apply (P2b slice 4)」):**

| # | 场景 | 期望 |
|---|------|------|
| 1 | stash 行 | `.draggable=true`;dragstart 写 `{type:'stash',data:{...stash}}` + `startDrag` |
| 2 | dragend | 会话结束;`.dragging` 移除 |
| 3 | `applyStashFromDrag(stash)` | `apply_stash` invoke `{path, index(经 resolveStashIndex), dropAfter:false}`;success toast;`stash-applied` 事件 |
| 4 | `applyStashFromDrag` 冲突 | warning toast(contain 'conflict');`open-conflict-dialog` 派发(operationType 'stash', stashOid, dropStashOnComplete false) |
| 5 | context-menu Apply 回归 | 既有路径行为不变(既有测试已钉,重构后复跑) |

**单元 — ui-branch-list-stash-drop.test.ts(新建,镜像 commit-drop harness):**

| # | 场景 | 期望 |
|---|------|------|
| 6 | stash 会话 dragover HEAD 行 | preventDefault + `dropEffect='move'` + 高亮 |
| 7 | stash 会话 dragover 非 HEAD 行 | 不 preventDefault(禁止态) |
| 8 | stash 会话 + 操作进行中 dragover HEAD 行 | 不 preventDefault + 无高亮 |
| 9 | stash drop HEAD 行(wire 通道) | `stash-apply-request` 派发 detail.stash;`endDrag`;高亮清除 |
| 10 | stash drop 非 HEAD 行 | 无事件、无 apply |
| 11 | 非 stash wire(commit item)落到 HEAD 行 | 走 commit 路径,不派发 stash-apply-request |

**单元 — app-shell-stash-apply-request.test.ts(新建):**

| # | 场景 | 期望 |
|---|------|------|
| 12 | `stash-apply-request` 事件 | shell 调 `stashList.applyStashFromDrag(stash)`(stub 钉调用) |

**e2e — stash-drag-apply.spec.ts:**

| # | 场景 | 断言 |
|---|------|------|
| 13 | stashes 模式,拖 stash 行到 HEAD 分支行 | `apply_stash` 一次且 index 正确;success toast |
| 14 | 拖 stash 行到非 HEAD 分支行 | `apply_stash` 零调用 |

## Tasks

### Task 1:服务类型 + 拖源

- [ ] RED:ui-stash-list.test.ts 追加矩阵 1-2;跑文件确认失败。
- [ ] GREEN:`DragItemType` += `'stash'`;`.stash-item` 行 `.draggable` + `@dragstart`/`@dragend`(payload 契约镜像切片 3:`application/json` + `effectAllowed='move'` + `startDrag`);`.dragging` opacity 样式(token)。
- [ ] 门禁:文件测试绿 → 全量单测 → typecheck → eslint。
- [ ] 提交:`feat: make stash rows draggable for branch apply drop`。

### Task 2:执行重构 — runApplyStash + applyStashFromDrag

- [ ] RED:矩阵 3-4 写入;跑文件确认失败。
- [ ] GREEN:`handleApplyStash` 体重构为 `runApplyStash(stash)`(逻辑零改动);公开 `async applyStashFromDrag(stash: Stash)`。
- [ ] 门禁:同上(既有 context-menu Apply 测试必须仍绿)。
- [ ] 提交:`refactor: extract runApplyStash for the drag-apply entry`。

### Task 3:落点 — 分支列表 stash 分支

- [ ] RED:新建 ui-branch-list-stash-drop.test.ts(矩阵 6-11,镜像 commit-drop harness);跑确认失败。
- [ ] GREEN:`activeStashDrag` getter;dragover/dragenter/drop 增加 stash 分支(镜像 commit 路径:HEAD-only、busy 禁止、wire-first、`stash-apply-request` 派发、endDrag + 高亮清除);dragend 清理不变(高亮变量复用)。
- [ ] 门禁:同上 + **分支拖拽回归测试复跑**(ui-branch-list 相关全部测试文件)。
- [ ] 提交:`feat: accept stash drags on the HEAD branch row`。

### Task 4:shell 中转

- [ ] RED:新建 app-shell-stash-apply-request.test.ts(矩阵 12);跑确认失败。
- [ ] GREEN:`@query('ui-stash-list') stashList?` + `@stash-apply-request` 绑定 + `handleStashApplyRequest`(调 `stashList?.applyStashFromDrag(e.detail.stash)`)。
- [ ] 门禁:同上。
- [ ] 提交:`feat: route stash apply requests from the branch list to the stash panel`。

### Task 5:e2e

- [ ] Create e2e/tests/stash-drag-apply.spec.ts(矩阵 13-14;customMocks 注入 stashes;mode-change 'stashes')。
- [ ] 跑 spec 全绿;typecheck(含 e2e tsconfig)+ eslint。
- [ ] 提交:`test: e2e for stash-to-branch apply drag`。

### Task 6:全量门禁 + 构建 + 推送

- [ ] 全量单测 + typecheck + eslint 全部变更文件;全量 e2e sweep(`--list` 计数先行,基线 1496 + 新增)。
- [ ] 三步构建:`npm run build` → `cargo build --release`(后台,分离进程 + 有界等待窗口兜底)→ `tauri bundle`;验证 "Finished 2 bundles" + NSIS 时间戳/哈希 → `/S` 静装。
- [ ] `git push origin master`;ledger 收尾。

## 验收标准(本片)

- stashes 模式下拖 stash 行到 HEAD 分支行 → apply_stash 执行(乐观无——apply 走既有刷新),success toast,列表重载;冲突 → warning + 对话框。
- 非 HEAD 行/busy 禁止态;branch→branch 拖拽与 context-menu Apply 零回归。
- 全部门禁绿;每 Task 独立提交。
- P2b 四切片完成(切片 3 原生路径仍待 Q2 手测)。