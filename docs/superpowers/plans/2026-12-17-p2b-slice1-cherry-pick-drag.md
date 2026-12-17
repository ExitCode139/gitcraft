# P2b 切片 1 实施计划:共享拖拽基建 + 提交→分支 cherry-pick

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** graph 模式的提交列表行可拖拽;拖到侧栏 HEAD 分支行上打开 cherry-pick 对话框并可执行;既有分支拖拽零回归。

**Architecture:** 复活 `drag-drop.service.ts` 作跨组件 payload 通道(dataTransfer `'application/json'` + 服务状态作 affordance 判定,P2a Q3 已验证跨 shadow)。拖源 = `ui-commit-list` 行模板绑定 dragstart/dragend(虚拟化列表,不用 makeDraggable 的命令式绑定);落点 = `ui-branch-list` 既有手动处理器**增量**扩展 commit 分支(HEAD-only,Q1 用户裁决);shell 绑定 `cherry-pick-request` 事件打开已挂载的 `ui-cherry-pick-dialog`(切片 1 是其首个调用者)。

**Tech Stack:** Lit 3(shadow DOM)、HTML5 Drag and Drop、web-test-runner(真实 Chromium)、Playwright e2e + tauri-mock。

**Spec:** `docs/superpowers/specs/2026-12-17-p2b-drag-system-design.md`(§5 切片 1、§4 方案、§6 横切、§10 裁决)

## Global Constraints

- Windows PowerShell:用 `npm.cmd` / `npx.cmd`;禁 .ps1 脚本。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`;约定式前缀;信息英文;显式 `git add` 路径;禁 `-A`;未跟踪的 `2026-12-15-followup-cleanup-design.md` 不得扫入。
- 零新 npm 依赖;**不改 Rust**;不新增后端命令。
- 单测基线只增不减(当前 6631);默认 e2e 基线 1486 passed / 3 skipped 不得变慢或变 flaky;perf spec 不进默认套件。
- `drag-drop.service` 扩展**纯增量**;`ui-branch-list` 是受保护消费者——不重构其既有 branch→branch 处理器,不改 `startDrag`/`endDrag` 语义或 `body.dragging`/`data-drag-type` 契约;affordance CSS 不得泛用 `body.dragging`/`[data-drag-type]` 选择器。
- 不动既有分支→分支 drag-merge 与交互式 rebase 对话框拖拽代码。
- 无硬编码颜色字面量(审计基线:仅白开关旋钮 + Microsoft 登录按钮 2 处);拖拽样式全走主题 token。
- `DragItemType += 'stash'` / `DropAction += 'apply-stash'` **推迟到切片 4**(设计 §5「可此片就位」为可选项;YAGNI——本片只用既有 `'commit'` 类型与 `'cherry-pick'` 动作)。
- `spike-dropzone-probe`(Q2 载体)**本片不移除**(切片 3 职责);本片只蒸馏并删除 `spike-drag-probe.test.ts`。
- 拖拽预览:浏览器默认拖影(被拖元素快照)即满足设计 §7.2「拖拽预览」;自定义 `setDragImage` 不做(YAGNI,用户要求再议)。

## Review Focus

1. dragstart 后 dragend/zone 外落点必须清服务状态,否则 stale `currentDrag` 误导后续落点判定 → Task 1 测试 `dragend clears the drag service state`。
2. commit 拖拽经过**非 HEAD** 分支行不得 preventDefault(原生禁止态光标),drop 不得在其上触发 → Task 2 测试。
3. 操作进行中(operation-in-progress)的 commit 落点必须被 `claimOperation` 拒绝,不发事件 → Task 2 测试。
4. HEAD 分支行 `draggable="false"`(不可作分支拖源,ui-branch-list.ts:2485)但必须接受 commit drop——dragover/drop 绑定不得依赖行 draggable 属性 → Task 2 测试。
5. 过滤激活(searchFilter/refFilter)时行仍可拖(cherry-pick 只需 OID 不需位置;Q4 守卫属切片 2)→ Task 1 测试 `payload is written even under an active filter`。

## File Structure

| 文件 | 动作 | 职责 |
|---|---|---|
| `src/ui/center/ui-commit-list.ts` | 修改 | 行拖源:draggable + dragstart/dragend,payload `{type:'commit', data:Commit}` |
| `src/ui/sidebar/ui-branch-list.ts` | 修改 | commit 落点:HEAD-only 守卫、高亮、`cherry-pick-request` 事件、受保护回归 |
| `src/ui/chrome/ui-shell.ts` | 修改 | aside 绑定 `@cherry-pick-request` → `cherryPickDialog.open(commit)` |
| `src/ui/center/__tests__/ui-commit-list.test.ts` | 修改 | 拖源单测 |
| `src/ui/sidebar/__tests__/ui-branch-list-commit-drop.test.ts` | 新建 | 落点单测 + 受保护回归(聚焦文件,沿用该目录 18 个聚焦测试的命名惯例) |
| `src/ui/chrome/__tests__/app-shell-cherry-pick-drag.test.ts` | 新建 | shell 接线单测(挂载模式参照 `app-shell-output-panel.test.ts`) |
| `src/services/__tests__/drag-cross-shadow-regression.test.ts` | 新建 | 蒸馏的跨 shadow 回归(替代 spike) |
| `src/__tests__/spike-drag-probe.test.ts` | 删除 | spike 蒸馏后废弃(canvas 路线作废,Q1/Q4 结论已录 spec §8) |
| `e2e/tests/cherry-pick-drag.spec.ts` | 新建 | 端到端 + 分隔线防护 |

## Task 1: 提交行拖源

**Files:**
- Modify: `src/ui/center/ui-commit-list.ts`(renderRow ~L872-914)
- Test: `src/ui/center/__tests__/ui-commit-list.test.ts`(既有 fixture:`mountList(chain())`、`rows(el)`、tauri mock 已就位)

**Interfaces:**
- Consumes: `dragDropService` 的 `createDragData`/`startDrag`/`endDrag`/`getCurrentDrag`(`src/services/drag-drop.service.ts`,**不改该文件**)。
- Produces: dragstart payload 契约 `{ type: 'commit', data: Commit }`(JSON,`'application/json'` 通道)——Task 2/5 依赖此形态;行 `draggable="true"` 属性。

- [ ] **Step 1: 写失败测试**(ui-commit-list.test.ts 追加 4 例):
  - `commit rows carry draggable="true"` — `rows(el)[0].getAttribute('draggable')` === `'true'`。
  - `dragstart writes the commit drag payload` — `new DragEvent('dragstart', { dataTransfer: new DataTransfer(), bubbles: true, cancelable: true })` 派发到行;`getData('application/json')` 解析后 `type === 'commit'` 且 `data.oid` === 行 oid(`data-oid`);`dragDropService.getCurrentDrag()?.type === 'commit'`。
  - `dragend clears the drag service state` — dragstart 后派发 `new DragEvent('dragend', { bubbles: true })` → `dragDropService.getCurrentDrag()` 为 `null`。
  - `payload is written even under an active filter` — 带 `searchFilter` 挂载(参照既有 search-narrowing 测试的 filter 形态),可见行 dragstart payload 的 oid 与该可见行一致。
- [ ] **Step 2: 跑测试确认失败** — Run: `npx.cmd web-test-runner src/ui/center/__tests__/ui-commit-list.test.ts`;Expected: 4 新例 FAIL(`draggable` 缺失/payload 未写)。
- [ ] **Step 3: 实现** — `renderRow` 的 `<button class="commit-row">` 加:
  - `draggable="true"`
  - `@dragstart=${(e: DragEvent) => this.handleRowDragStart(e, commit)}`,处理器:
    ```ts
    private handleRowDragStart(e: DragEvent, commit: Commit): void {
      const item: DragItem = { type: 'commit', data: commit };
      e.dataTransfer?.setData('application/json', dragDropService.createDragData(item));
      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
      dragDropService.startDrag(item);
    }
    ```
  - `@dragend=${() => dragDropService.endDrag()}`
  - 文件头 import `dragDropService` 与 `DragItem` 类型(`../../services/drag-drop.service.ts`)。
  - **不用 `makeDraggable`**:虚拟化列表行随滚动重渲染,命令式 `addEventListener` 绑定会随重渲染泄漏/失效;模板绑定与 branch-list 既有模式一致。注释写明理由。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令 → 全 PASS;`npm.cmd test` 全量 → 0 failed(基线只增)。
- [ ] **Step 5: 提交** — `git add src/ui/center/ui-commit-list.ts src/ui/center/__tests__/ui-commit-list.test.ts` → `feat: make commit rows draggable with a commit drag payload`

## Task 2: 分支列表 commit 落点(HEAD-only)+ 受保护回归

**Files:**
- Modify: `src/ui/sidebar/ui-branch-list.ts`(handleDragOver ~L2535、handleDragEnter ~L2559、handleDragLeave ~L2569、handleDrop ~L2580、handleDragEnd ~L2528、renderBranchItem ~L2481-2512、styles 块)
- Test: 新建 `src/ui/sidebar/__tests__/ui-branch-list-commit-drop.test.ts`(fixture 形态参照 `ui-branch-list-drop-conflict.test.ts` 与 `ui-branch-list-guards.test.ts`)

**Interfaces:**
- Consumes: Task 1 的 payload `{ type: 'commit', data: Commit }`;`dragDropService.getCurrentDrag()`;既有 `claimOperation`/`releaseOperation`(runDrop 同型 try/finally)。
- Produces: 事件 `cherry-pick-request`,`detail: { commit: Commit }`,`bubbles: true, composed: true`,从分支行 `li` 派发——Task 3 绑定;新状态 `@state() private cherryDropTarget: string | null = null`(分支名);CSS 类 `drop-target-cherry`;drop-indicator 文案 `'Cherry-pick'`(沿用既有 Merge/Rebase indicator 的渲染模式 L2507-2509)。

- [ ] **Step 1: 写失败测试**(5 例):
  - `HEAD branch row prevents default for a commit drag` — `dragDropService.startDrag({ type: 'commit', data: commit })` 后,对 HEAD 行 `li` 派发带 `DataTransfer` 的 `dragover` → `defaultPrevented === true` 且 `dataTransfer.dropEffect === 'move'`。
  - `non-HEAD branch row does not prevent a commit drag` — 同法派发非 HEAD 行 → `defaultPrevented === false`(原生禁止态;禁止态光标由浏览器默认呈现)。
  - `dropping a commit on HEAD emits cherry-pick-request with the payload commit` — host 上监听 `cherry-pick-request`;对 HEAD 行派发 `drop`(dataTransfer 带 Task 1 形态 payload)→ 事件 `detail.commit.oid` === payload oid;派发后 `dragDropService.getCurrentDrag()` 为 `null`(endDrag 已跑)。
  - `commit drop is refused while an operation is in progress` — 置 `operationInProgress`(参照 guards 测试形态)→ HEAD 行 drop → 无事件、服务状态清理照跑。
  - `branch-to-branch drag-merge flow is unchanged (protected consumer regression)` — 非 HEAD 分支 A dragstart → 分支 B dragover(无 alt)→ drop → 走既有 merge 路径(断言锚点沿用 drop-conflict 测试的 merge 触发形态;若既有测试已完整覆盖,本例改为断言 commit 扩展未改变 `activeDragBranch` 判定路径)。
- [ ] **Step 2: 跑测试确认失败** — Run: `npx.cmd web-test-runner src/ui/sidebar/__tests__/ui-branch-list-commit-drop.test.ts`;Expected: FAIL(commit 拖拽被既有 branch-only 判定忽略)。
- [ ] **Step 3: 实现(纯增量,既有 branch 逻辑不动)**:
  - getter:
    ```ts
    private get activeCommitDrag(): Commit | null {
      const current = dragDropService.getCurrentDrag();
      return current?.type === 'commit' ? (current.data as Commit) : null;
    }
    ```
  - `handleDragOver`/`handleDragEnter` 顶部加 commit 分支:若 `activeCommitDrag` 非空——HEAD 行:`e.preventDefault()` + `e.dataTransfer.dropEffect = 'move'` + `this.cherryDropTarget = branch.name`;非 HEAD 行:直接 `return`(不 preventDefault)。**既有 `activeDragBranch` 路径原样保留**(commit 分支只在其为 null 时评估,或先于它评估但互不干扰——实施时以「branch 源优先」排序,保证零回归)。
  - `handleDragLeave`:追加清 `cherryDropTarget === branch.name` 的情形(与既有 dropTargetBranch 清理并列)。
  - `handleDrop` 顶部:若 `activeCommitDrag` 非空——仅 HEAD 行继续;`claimOperation(this.repositoryPath)` 守卫(同 runDrop try/finally);`this.dispatchEvent(new CustomEvent('cherry-pick-request', { detail: { commit }, bubbles: true, composed: true }))`;**不进入 branch merge 路径**;finally `releaseOperation`。
  - `handleDragEnd`:追加 `this.cherryDropTarget = null`。
  - render:行 class 追加 `${this.cherryDropTarget === branch.name ? 'drop-target-cherry' : ''}`;indicator span 在 `cherryDropTarget` 命中时渲染 `'Cherry-pick'`(与既有 merge/rebase indicator 同位)。
  - styles:`.drop-target-cherry` 高亮参照 `.drop-target` 既有变体(同 token 源);**无新颜色字面量**。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令 → 全 PASS;`npm.cmd test` 全量 → 0 failed。
- [ ] **Step 5: 提交** — `git add src/ui/sidebar/ui-branch-list.ts src/ui/sidebar/__tests__/ui-branch-list-commit-drop.test.ts` → `feat: accept commit drops on the HEAD branch row`

## Task 3: shell 接线

**Files:**
- Modify: `src/ui/chrome/ui-shell.ts`(aside 事件绑定区 ~L5709-5748;handler 放 `handleCherryPickComplete` 附近)
- Test: 新建 `src/ui/chrome/__tests__/app-shell-cherry-pick-drag.test.ts`(挂载模式参照 `app-shell-output-panel.test.ts` / `app-shell-center-mode.test.ts`)

**Interfaces:**
- Consumes: Task 2 的 `cherry-pick-request` 事件;既有 `@query cherryPickDialog`(:1079)+ `UiCherryPickDialog.open(commit: Commit)`(对话框 `.repositoryPath`/`.currentBranch` props 已绑定 :6534-6539,**不动**)。
- Produces: 无(终端接线;`@cherry-pick-complete`/`@cherry-pick-conflict` 既有处理复用)。

- [ ] **Step 1: 写失败测试** — 挂载 shell(既有 fixture 形态,含 active repo);对 `cherryPickDialog` 元素 stub `open`;在 aside 上派发 `cherry-pick-request`(`detail: { commit }`)→ 断言 `open` 被调用一次且参数为同一 commit 对象引用。
- [ ] **Step 2: 跑测试确认失败** — Run: `npx.cmd web-test-runner src/ui/chrome/__tests__/app-shell-cherry-pick-drag.test.ts`;Expected: FAIL(无绑定)。
- [ ] **Step 3: 实现** — aside 追加 `@cherry-pick-request=${(e: CustomEvent<{ commit: Commit }>) => this.handleCherryPickRequest(e)}`;handler:`this.cherryPickDialog?.open(e.detail.commit);`。事件从分支行 `li` 以 bubbles+composed 冒泡穿过 ui-sidebar shadow 到达 aside(既有 `branch-selected` 同路径,无需 ui-sidebar 转发)。
- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 → PASS;`npm.cmd test` 全量 → 0 failed。
- [ ] **Step 5: 提交** — `git add src/ui/chrome/ui-shell.ts src/ui/chrome/__tests__/app-shell-cherry-pick-drag.test.ts` → `feat: open the cherry-pick dialog from a branch drop request`

## Task 4: spike 蒸馏——跨 shadow 正式回归测试

**Files:**
- Create: `src/services/__tests__/drag-cross-shadow-regression.test.ts`
- Delete: `src/__tests__/spike-drag-probe.test.ts`

**Interfaces:**
- Consumes: spike Q3 用例结构(`src/__tests__/spike-drag-probe.test.ts` L50-70+ 的 source/target 双 shadow fixture);service API(`startDrag`/`createDragData`/`parseDragData`/`getCurrentDrag`/`endDrag`);`makeDropZone`(首个正式调用点)。
- Produces: 平台行为回归防护(无产品代码)。

- [ ] **Step 1: 写正式测试**(2 例,产品语汇重写 spike Q3):
  - `a drag payload written in one shadow root is readable by a drop target in another` — source 组件(shadow 内 draggable 行)dragstart 经 `dragDropService.startDrag({ type: 'commit', data })` + dataTransfer 写 payload;target 组件(shadow)用 `makeDropZone(el, ['commit'], 'cherry-pick', onDrop)`;合成 dragover(preventDefault 断言)+ drop → `onDrop` 收到同 payload(type/data 深比较)。
  - `service drag state round-trips startDrag → getCurrentDrag → endDrag` — 受保护消费者契约(branch-list 的 `activeDragBranch`/`activeCommitDrag` 依赖的状态通道):startDrag 后 getCurrentDrag 同值,endDrag 后 null。
- [ ] **Step 2: 跑测试** — Run: `npx.cmd web-test-runner src/services/__tests__/drag-cross-shadow-regression.test.ts`;Expected: PASS(平台行为验证,无新代码路径)。
- [ ] **Step 3: 删除 spike** — 删 `src/__tests__/spike-drag-probe.test.ts`;`grep -r spike-drag-probe src/` 确认零引用(canvas 探针路线作废——Q1 结论已录 spec §8;Q4 结论已录;跨 shadow 已蒸馏)。
- [ ] **Step 4: 全量单测** — `npm.cmd test` → 0 failed。
- [ ] **Step 5: 提交** — `git add src/services/__tests__/drag-cross-shadow-regression.test.ts src/__tests__/spike-drag-probe.test.ts`(删除也要 add)→ `test: distill the P2a cross-shadow drag probe into a regression test`

## Task 5: 端到端 e2e

**Files:**
- Create: `e2e/tests/cherry-pick-drag.spec.ts`(helper 参照:`graph.spec.ts` 的 `enterGraphMode()` ~L1049-1057;`context-menus.spec.ts` 的 `startCommandCaptureWithMocks`/`findCommand`/`injectCommandError`;tauri-mock 已有 `cherry_pick` case `e2e/fixtures/tauri-mock.ts:646`)

- [ ] **Step 1: 写 3 例**:
  - `dragging a commit onto the HEAD branch opens the cherry-pick dialog and executes cherry_pick` — 开仓库 fixture → `enterGraphMode()` → 定位 `ui-commit-list` 首行与侧栏 HEAD 分支行 → **首选** `page.dragAndDrop(source, target)`(Chromium 原生 HTML5 拖拽;选择器穿透 open shadow root);**若实测不可靠**(拖拽会话未触发/坐标问题),回退 `page.evaluate` 合成 DragEvent + 共享 `DataTransfer` 派发(spike 已验证该通道)——实际采用哪种写进提交信息。→ 断言对话框出现(`ui-modal`)且含提交 summary → 点确认 → `findCommand(page, 'cherry_pick')` 恰 1 条且 oid 正确。
  - `dropping a commit on a non-HEAD branch does not open the dialog` — 拖到非 HEAD 分支行 → 无 `ui-modal`、无 `cherry_pick` 命令。
  - `divider drag does not start a row drag` — 在 dock 分隔线 mousedown+move(参照 panel-layout.spec.ts 分隔线形态)→ 无 `dragstart` 落在提交行上(服务状态保持 null:经 `page.evaluate` 读 `dragDropService` 不可行时,改断言无 `cherry-pick-request`/无对话框)。
- [ ] **Step 2: 跑 e2e** — Run: `npx.cmd playwright test --config=e2e/playwright.config.ts e2e/tests/cherry-pick-drag.spec.ts`(dev server :1420 `reuseExistingServer`)→ 3 例全绿。
- [ ] **Step 3: 提交** — `git add e2e/tests/cherry-pick-drag.spec.ts` → `test: e2e for commit-to-branch cherry-pick drag`

## Task 6: 切片门禁 + 打包目验

- [ ] **Step 1:** `npm.cmd test` 全量 → 0 failed(基线 ≥ 6631 + 本片新增)。
- [ ] **Step 2:** `npm.cmd run typecheck` → 0 errors。
- [ ] **Step 3:** `npx.cmd eslint` 变更文件(ui-commit-list.ts、ui-branch-list.ts、ui-shell.ts、4 个测试文件)→ 0 errors 0 warnings。
- [ ] **Step 4:** 全量 e2e sweep `npx.cmd playwright test --config=e2e/playwright.config.ts` → 1486+新增 passed / 3 skipped,无新增 flaky。
- [ ] **Step 5:** `npm.cmd run tauri:build`(后台 ~8min;判成功以 "Finished 2 bundles" + 产物时间戳 + 哈希为准,忽略 stderr 管线伪退出码 1)→ NSIS `/S` 静装到 `%LOCALAPPDATA%\GitCraft`(先轮询 Uninstall 键消失避免位置记忆)→ 用户目验:graph 模式拖提交到 HEAD 分支 → 对话框 → 执行。
- [ ] **Step 6:** `git push origin master`。

---

## 计划外事项(记录,不做)

- 自定义 `setDragImage` 拖影(默认快照已满足设计;用户要求再议)。
- 远程分支落点、checkout-first 落点(设计 §2 非目标/跟进片)。
- `DragItemType += 'stash'`(切片 4)。
- branch-list 拖拽迁移到 `makeDraggable`/`makeDropZone`(设计 §4:不迁移)。