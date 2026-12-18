# P2b 切片 3:文件→暂存(working-copy 模式)实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 working-copy 面板实现「拖 Changes/Untracked 行到 Staged 组 → 暂存该文件」:行级拖源、Staged 组区域落点(高亮/禁止态)、复用既有乐观暂存路径执行。单组件闭环,无 shell 接线。

**Architecture:** 拖源 = `.wc-file` 行(仅 Changes/Untracked 组、非冲突行)设 `draggable`,dragstart 写 `{type:'file', data:{path}}` payload(服务 `'file'` 类型已就位,零扩展);落点 = Staged 组整体区域(新增 `.wc-group` 包装容器,含 label/行/空态),dragover 接受 + 高亮,其他组禁止态(不 preventDefault);执行 = 复用 `handleRowStage` 的 `applyOptimistic` 路径(乐观翻转 → `stage_files` → 后台 reconcile,失败回滚 + toast)。**Q2 原生文件拖入与 `spike-dropzone-probe` 移除不在本片**(设计 §1 L18:仅门控原生路径,待用户手测)。

**Tech Stack:** Lit 3(Tower UI)、web-test-runner + @open-wc/testing(单元)、Playwright(Chromium,e2e)、Tauri v2 mock。

**Spec:** `docs/superpowers/specs/2026-12-17-p2b-drag-system-design.md` §5 切片 3(L91-95)+ §6 横切约束。

## Global Constraints

- **纯增量扩展**:不动 `drag-drop.service.ts`(branch-list 受保护消费者,设计 §4 builder-check Q3 裁决;本片 `'file'` 类型已存在,无需扩展);不迁移既有在产拖拽。
- **深色主题为默认**:新拖拽样式全部经 UI token(切片 2 `.dragging` opacity / 2px accent 指示线先例),不得新增硬编码颜色字面量。
- **零新反馈通道**:执行反馈完全复用 `applyOptimistic` 既有 toast 契约(失败 = revert + `showToast(error)`);不新增事件、不新增 shell 接线。
- **模式可见性**:wc pane 仅 working-copy 模式可见(既有),e2e 无需切模式。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`;约定式前缀英文信息;显式 `git add` 路径,禁 `-A`;未跟踪的 followup-cleanup spec 永不入提交。
- 门禁:每 Task 单测文件绿 + 全量 `npm.cmd test` 0 failed(基线只增不减,当前 6669)+ `npm.cmd run typecheck` 0 + `npx.cmd eslint` 变更文件 0/0;push 前全量 e2e sweep(基线 1494);用户面向完成后 `tauri:build` + NSIS `/S` 静装。
- e2e 拖拽用 Playwright 真实输入(`locator.dragTo`,切片 1/2 已验证 Chromium 原生 HTML5 DnD 可靠)。

## Review Focus(最可能咬到真实使用者的输入/失效模式)

1. **冲突行入段**:Changes 组含 conflicted 条目(`changesEntries` 不排除),冲突行的 Stage 按钮不渲染 —— 拖源必须对称排除,否则把 merge editor 禁地做成拖拽可达。pin:单元「conflicted 行不可拖」。
2. **Staged 行误为拖源**:双向不做(非目标,L33)——Staged 行 draggable=false。pin:单元「Staged 行不可拖」。
3. **非 file 拖拽落到 Staged 组**:branch/commit 拖拽会话中拖过 wc pane,落点必须静默禁止(不 preventDefault)。pin:单元「branch dragover 禁止」。
4. **乐观翻转与真实状态分歧**:`stage_files` 失败必须回滚(S5c 既有契约);drop 路径与按钮路径共用同一函数即天然继承。pin:单元「失败回滚 + toast」。
5. **拖拽会话残留**:drop/dragend 后 `dragDropService` 会话与 `.dragging`/高亮 class 必须清空(否则后续 dragover 误判)。pin:单元「drop 后会话结束」。

## File Structure

- **Modify** `src/ui/center/ui-working-copy.ts` — 拖源(draggable + dragstart/dragend)、落点(`.wc-group` 容器 + dragover/dragenter/dragleave/drop)、执行(复用 `applyOptimistic`)、样式(`.dragging` opacity + Staged 组高亮,token 化)。
- **Modify** `src/ui/center/__tests__/ui-working-copy.test.ts` — 追加 describe「file drag → stage (P2b slice 3)」(测试矩阵见下)。
- **Create** `e2e/tests/wc-file-drag-stage.spec.ts` — 真实 dragTo:成功暂存(命令参数 + 行移动)/ 同组禁止。
- **mock 零改动**:`stage_files` case 已有状态变更(tauri-mock.ts L422-428),`get_status` 返回扁平 entries(L344)。

## 裁决记录(本计划,builder 级)

| # | 裁决 | 依据 |
|---|------|------|
| S3-R1 | payload = `{type:'file', data:{path}}`,单行拖拽(无多选) | 服务 `'file'` 类型已就位(L6);wc 面板无多选状态(`selectedFile` 单值),多选拖拽需先做多选 UI,超出本片 |
| S3-R2 | 落点 = Staged 组**整体区域**(label + 行 + 空态);为此给每组加 `.wc-group` 包装容器 | 组区域比单 label 宽容且语义一致(「放进 Staged」);`renderGroup` 现返回裸 fragment,加 wrapper 是 additive DOM 变更,既有选择器(`.wc-group-label[data-group]`、e2e `.wc-file`)不受影响 |
| S3-R3 | **不加 ref-op 锁**,与 Stage 按钮路径一致 | wc 面板唯一持锁操作是 discard(破坏性);stage/unstage 快速幂等,按钮路径(`handleRowStage`)本就不持锁 —— 拖拽与按钮同路径同守卫,不引入差异 |
| S3-R4 | 冲突行不可拖(`isConflicted` 排除) | 冲突行的 Stage 按钮不渲染(renderRow L736);拖源对称排除,merge editor 禁地不做成拖拽可达 |
| S3-R5 | 禁止态 = 不 preventDefault(浏览器原生 not-allowed),**无提示文案** | 无 reorder 式「不可见内容」场景;设计横切约束的手感三件套中禁止态光标由原生提供;提示节流 machinery 对单态禁止无收益 |
| S3-R6 | 执行 = 复用 `handleRowStage` 的 `applyOptimistic(optimisticStageEntries, () => stageFiles(repoPath, {paths:[path]}), ...)` | 零新反馈通道;乐观翻转/回滚/reconcile 全继承 S5c 既有契约(行移动动画沿用 = 翻转即移动) |
| S3-R7 | 落点守卫:仅接受 `dragDropService.getCurrentDrag()?.type === 'file'`;branch/commit 会话静默禁止 | 设计 §4:affordance CSS 不得泛用 `body.dragging`(分支行换肤回归);落点按 payload 类型判定,与切片 1/2 的组件自接线模式一致 |
| S3-R8 | Q2 原生文件拖入 + `spike-dropzone-probe` 移除**不在本片** | 设计 §1 L18:Q2 手测仅门控切片 3 原生路径;探针是手测工具,移除须在 Q2 定案后(否则用户无法手测) |

## 后端契约备忘(实读核实,2026-12-17)

- `stageFiles(repoPath, {paths})` → `invoke('stage_files', {path, paths})`(repository.ts L395-400);后端幂等,空 paths 无操作。
- mock `stage_files`:unstaged → staged 状态变更(L422-428);`get_status` 返回 `[...staged, ...unstaged]` 扁平 entries(L344)——`applyOptimistic` 后台 reconcile 经 `loadStatus` → `get_status` 读到变更后状态。
- `optimisticStageEntries`(L84-120):untracked → 'new'、MM 合并、AD 双删、conflicted 不翻 —— 拖拽执行与按钮执行共用,规则零分歧。

## 测试矩阵(单元,追加至 ui-working-copy.test.ts)

| # | 场景 | 期望 |
|---|------|------|
| 1 | Changes 行 dragstart | `draggable=true`;payload `{type:'file',data:{path}}`;`dragDropService.getCurrentDrag()` 非空 |
| 2 | Untracked 行 | 同 1 |
| 3 | Staged 行 | `draggable` 未设(false) |
| 4 | 冲突行(Changes 组) | `draggable` 未设 |
| 5 | dragend | 会话结束(`getCurrentDrag()` null);`.dragging` class 移除 |
| 6 | file 拖拽 dragover Staged 组 | preventDefault;`dropEffect='move'`;组高亮 class |
| 7 | file 拖拽 dragover Changes/Untracked 组 | 不 preventDefault(禁止态) |
| 8 | branch 类型拖拽 dragover Staged 组 | 不 preventDefault(静默) |
| 9 | drop 于 Staged 组 | `stage_files` invoke `{paths:[path]}`;乐观翻转(行入 Staged);会话结束 + 高亮清除 |
| 10 | drop 于 Staged 组内某行 | 同 9(容器覆盖行) |
| 11 | `stage_files` 失败 | 翻转回滚;error toast(既有契约 pin 一次) |
| 12 | dragleave Staged 组 | 高亮清除 |

## e2e 矩阵(wc-file-drag-stage.spec.ts)

| # | 场景 | 断言 |
|---|------|------|
| 1 | 拖 Changes 行到 Staged 组 label | `stage_files` 调用一次且 `args.paths=[path]`;该行出现在 Staged 组(mock 状态变更 + reconcile) |
| 2 | 拖 Changes 行到另一 Changes 行 | `stage_files` 零调用(禁止态,无 drop) |

## Tasks

### Task 1:拖源 — Changes/Untracked 行可拖

- [ ] RED:测试矩阵 1-5 写入 `ui-working-copy.test.ts`(describe「file drag → stage (P2b slice 3)」);跑文件确认新测试失败。
- [ ] GREEN:`ui-working-copy.ts` — `renderRow` 对非冲突、非 Staged 行设 `draggable=true` + `@dragstart`/`@dragend`;dragstart 写 payload(`dataTransfer.setData('application/json', ...)` + `effectAllowed='move'`,镜像 `makeDraggable` L129-136 的契约)并 `dragDropService.startDrag({type:'file', data:{path}})`;行加 `.dragging` class(opacity,token);dragend 清 session + class。
- [ ] 门禁:文件测试绿 → 全量 `npm.cmd test` → typecheck → eslint 变更文件。
- [ ] 提交:`feat: make working-copy change rows draggable for stage drop`(显式 add)。

### Task 2:落点 — Staged 组接受 file 拖拽

- [ ] RED:测试矩阵 6-8、12 写入;跑文件确认失败。
- [ ] GREEN:`renderGroup` 加 `.wc-group` 包装容器(`data-group` 属性保留在 label 上,既有选择器不动);Staged 组容器绑 `@dragover`(file 类型 + 会话有效 → preventDefault + `dropEffect='move'` + `.drop-target` class)/`@dragenter`/`@dragleave`(relatedTarget 在容器内则忽略,镜像 `makeDropZone` L188-197)/`@drop`(本片先 preventDefault + 清理,执行在 Task 3);其他组容器不绑(天然禁止)。样式:Staged 组 `.drop-target` 高亮(accent 边框/背景 token,不硬编码颜色)。
- [ ] 门禁:同 Task 1。
- [ ] 提交:`feat: accept file drags on the staged group in working copy`。

### Task 3:执行 — drop 走乐观暂存路径

- [ ] RED:测试矩阵 9-11 写入;跑文件确认失败。
- [ ] GREEN:Staged 组 `@drop` → 解析 payload(取 `data.path`;解析失败/非 file 静默返回)→ 复用 `applyOptimistic(optimisticStageEntries, () => stageFiles(repoPath, {paths:[path]}), 'Failed to stage file')`;`dragDropService.endDrag()` + 清高亮(finally);repoPath 为空则静默。
- [ ] 门禁:文件测试绿 → 全量单测 → typecheck → eslint。
- [ ] 提交:`feat: stage dropped files through the optimistic stage path`。

### Task 4:e2e

- [ ] Create `e2e/tests/wc-file-drag-stage.spec.ts`(矩阵 1-2;默认 mock 的 status 数据先读确认 unstaged 条目存在,必要时 customMocks 注入)。
- [ ] 跑 `npm.cmd run test:e2e -- e2e/tests/wc-file-drag-stage.spec.ts` 全绿;typecheck(含 e2e tsconfig)+ eslint。
- [ ] 提交:`test: e2e for file-to-stage drag in working copy`。

### Task 5:全量门禁 + 构建 + 推送

- [ ] 全量 `npm.cmd test`(基线只增不减)+ typecheck + eslint 全部变更文件。
- [ ] 全量 e2e sweep(`--list` 计数先行;基线 1494 + 新增)。
- [ ] `npm.cmd run tauri:build`(注意:单命令 600s 上限可能不够 —— 先 `cargo build --release` 预热,再 tauri:build)→ 验证 "Finished 2 bundles" + NSIS exe 时间戳/哈希 → NSIS `/S` 静装 `%LOCALAPPDATA%\GitCraft`。
- [ ] `git push origin master`。
- [ ] ledger 收尾行。

## 验收标准(本片)

- Changes/Untracked 行可拖到 Staged 组并暂存(乐观行移动);Staged 行/冲突行不可拖;非 file 拖拽静默禁止。
- 既有 wc 行为零回归(按钮 stage/unstage/discard、composer、status-refresh 通道)。
- 全部门禁绿;每 Task 独立提交。
- Q2 原生路径与探针移除:待用户手测后另片处理(S3-R8)。