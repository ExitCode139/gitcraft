# P2b 切片 2:提交→提交 reorder 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在 tower 提交列表(graph 模式)实现「拖提交 A 到提交 B 上 → 重排历史」:行级插入指示线、纯函数 order 计算、merge/过滤/分页/操作锁四重守卫、`reorder_commits` 执行与冲突回退。

**Architecture:** 拖源复用切片 1 的提交行 drag payload(`{type:'commit', data: Commit}`);落点与指示线在 `ui-commit-list` 内部(同组件跨行拖拽);order 计算抽为纯函数模块(独立单测,宇宙 = HEAD 可达集,R5);**执行 = 组件直接模式**(R8,仓库主导先例):`tryAcquireRefOpOrWarn` 锁 → `reorderCommits(path, base, commitOrder)` → 按结果 `graph-notice` toast(R6)→ 派发 `reorder-complete` → shell `refreshConflictDialogRepo` 规范重载(`handleRefresh` → `commitList.refresh()`,含 revalidateSelection)。

**Tech Stack:** Lit 3(Tower UI)、web-test-runner + @open-wc/testing(单元)、Playwright(Chromium,e2e)、Tauri v2 mock。

**Spec:** `docs/superpowers/specs/2026-12-17-p2b-drag-system-design.md` §5 切片 2(L81-89)+ §6 横切约束 + §10 开放问题 1/2。

## Global Constraints

- **不改 Rust、不新增后端命令**(设计 §2/§5 约束;`reorder_commits` 已就绪)。纯增量扩展前端;`drag-drop.service.ts` 若需扩展严格 additive(branch-list 受保护消费者)。
- **深色主题为默认**:所有新拖拽样式经 UI token(`var(--color-*)` 等),不得新增硬编码颜色字面量(审计基线:仅 2 处白名单;切片 1 已用 `.drop-target-cherry`/`.drop-indicator.cherry` 先例)。
- **守卫三处落点**(设计 L86):merge 守卫落在纯函数 + drop 逻辑 + 测试矩阵。
- **Q4 守卫解释裁决(本计划定,builder 级)**:设计 L87「过滤激活或仍有加载更多时禁用拖源」按**落点侧禁止**实现——提交行保持 `draggable="true"`(切片 1 的 cherry-pick 在过滤下必须继续可用,设计 L87 自注「切片 1 不受影响」+ 切片 1 既有测试 `payload is written even under an active filter` 钉死);过滤激活/未全量加载时,commit 行落点 dragover 不 preventDefault(禁止态)+ 提示。e2e 加一例(设计 L87 要求)。
- **no-op 守卫**:同位 drop(计算后序列不变)不执行——后端对同序重排也会**重写全部段内提交 OID**(`test_reorder_commits_same_order` 证实),UI 必须跳过(指示线不显示、drop 忽略)。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`;约定式前缀英文信息;显式 `git add` 路径,禁 `-A`;未跟踪的 `docs/superpowers/specs/2026-12-15-followup-cleanup-design.md` 永不入提交。
- 门禁:每 Task 单测文件绿 + 全量 `npm.cmd test` 0 failed(基线只增不减,当前 6636)+ `npm.cmd run typecheck` 0 + `npx.cmd eslint` 变更文件 0/0;push 前全量 e2e sweep;用户面向完成后 `tauri:build` + NSIS `/S` 静装。
- e2e 拖拽用 Playwright 真实输入(`locator.dragTo`,切片 1 已验证 Chromium 原生 HTML5 DnD 可靠);分隔线防护用例切片 1 已有(`cherry-pick-drag.spec.ts`),本片不重复。

## Review Focus

规格暗示但单任务测试未必覆盖、最可能咬到真实使用者的五类输入/失效模式(每行配 pin 测试,归属任务见各 Task):

1. **过滤激活时拖拽**:可见相邻行之间藏着不可见提交,naive 插入必错(后端拒绝或静默错序)→ 期望:落点禁止态 + 提示,绝不出错序命令。pin:落点守卫单测 + e2e 一例。
2. **分页未全量加载**:loaded 集 ≠ base..HEAD 全集 → 后端集合校验失败(裸报错)→ 期望:同禁止态。pin:落点守卫单测 + e2e 一例(与 1 合并亦可,但守卫条件不同,各 pin 一次)。
3. **段内含 merge 提交**(含被拖者本身是多亲):单亲重放会**线性化 merge**——破坏性且非预期 → 期望:禁止 + 「含合并的历史请用交互式 rebase」提示。pin:纯函数测试矩阵 + drop 逻辑测试。
4. **操作进行中 / 工作区脏**:后端双守卫报错 → 期望:前端前置友好提示(操作锁 warning toast;脏树提示沿用后端友好文案经 toast 呈现,不裸抛)。pin:锁拒绝单测 + has_conflicts/错误分支单测。
5. **重放冲突**(`has_conflicts: true`):后端已恢复 HEAD(代码阅读:冲突即 `checkout_head(force)` 还原 + 返回 success:false,不抛错、不动 ref)→ 期望:错误 toast + 状态重拉(操作横幅呈现),UI 不假装成功。pin:has_conflicts 分支单测;后端语义以既有 Rust 测试基线 + 代码阅读记录(开放问题 1 的裁决,见 Task 0)。
6. (附加)**no-op drop**:同位重排仍重写 OID → 期望跳过。pin:纯函数 `changed:false` + drop 逻辑跳过测试。
7. (附加)**根提交入段 / base 不可算**:无排他父 → 期望禁止。pin:纯函数测试。

## File Structure

- **Create** `src/ui/center/commit-reorder.ts` — order 纯函数模块:`computeReorder(...)`(输入:列表序列 + 被拖 OID + 目标 OID + 插入侧;输出:判别联合 `{ok, base, commitOrder, changed} | {ok:false, reason}`)。单文件单职责,独立单测,不依赖 Lit。
- **Create** `src/ui/center/__tests__/commit-reorder.test.ts` — 纯函数测试矩阵(上移/下移/相邻/到顶/到底/no-op/merge 入段/根提交/段边界)。
- **Modify** `src/ui/center/ui-commit-list.ts` — 行落点(@dragover/@dragleave/@drop)+ 插入指示线渲染(class 切换,主题 token)+ 守卫(过滤/分页/merge/no-op/源行自身)+ 执行编排(服务调用或事件派发,依 Task 1 侦察定)+ 样式块新增指示线/dragging 态。
- **Modify** `src/ui/center/__tests__/ui-commit-list.test.ts` — 落点守卫/指示线/执行编排单测(既有文件追加 describe)。
- **Modify** `src/ui/chrome/ui-shell.ts` — `@reorder-complete` 绑定 + `handleReorderComplete`(镜像 `handleRebaseComplete`);Test: `src/__tests__/app-shell-reorder-complete.test.ts`(新建)。
- **Create** `e2e/tests/commit-reorder.spec.ts` — 真实 dragTo:成功重排(命令参数逐字断言)/ merge 禁止 / 过滤禁止 / 分页禁止 / 冲突回退(toast)。
- **Modify** `e2e/fixtures/tauri-mock.ts` — 新增 `reorder_commits` case(确认缺失:rewrite 组只有 cherry_pick/revert/reset/merge/rebase/abort_*);`defaultMockData.refsByCommit` + `get_refs_by_commit` 改读 state(R7)。

## 裁决记录(本计划)

| # | 裁决 | 依据 |
|---|------|------|
| R1 | Q4「禁用拖源」= 落点侧禁止态,源保持 draggable | 设计 L87 自注「切片 1 不受影响」+ 切片 1 既有过滤下 payload 测试;源禁用会杀死过滤下的 cherry-pick |
| R2 | no-op drop 跳过(指示线抑制) | 后端同序重排仍重写 OID(`test_reorder_commits_same_order` 实跑通过,2026-12-17);重写 = 无谓的全段 OID 变更 |
| R3 | 开放问题 1(has_conflicts 语义)以代码阅读 + 既有 Rust 测试基线关闭;不新增 Rust 测试 | 「不改 Rust」约束优先;冲突恢复路径已核实(`history_rewrite.rs:340-350`:checkout_head(force) 还原、ref 不动、返回 `success:false, hasConflicts:true`,不抛错);**实跑基线:8 个 reorder Rust 测试全过(2026-12-17,cargo test --lib test_reorder_commits)**;前端以 mock 测 hasConflicts 分支 |
| R4 | base = 段内最老受影响提交的排他父;commitOrder = 新序列自该位置起的尾段(老→新) | 后端契约:commit_order 与 revwalk(HEAD, hide base) 集合相等(`history_rewrite.rs:298-319`);两种表述在单亲链上等价 |
| R5 | **reorder 宇宙 = HEAD 可达集**(非全加载集);`getHeadOid()` 为 null → 禁止 + 提示 | 后端宇宙 = revwalk(HEAD, hide base);列表是 all-branches walk(含未合并 side tip),naive 全列表计算必触发后端集合校验拒绝或错序。headReachable 内无 merge 时宇宙必为单链(否则存在多亲汇聚节点,被 Q2 守卫拦截),故插入索引模型良定义。规格 Q4 守卫清单未列 side-branch 情形——按「合理使用者期望 + 后端契约」补上 |
| R6 | 反馈/toast 通道 = 既有 `graph-notice` 事件(shell `handleGraphNotice` → `showToast`,ui-shell.ts:3938-3941) | ui-commit-list 无 showToast 导入、以 graph-notice 为原生通道(组件惯例);提示节流 = 每次拖拽会话一次(`reorderHintShown` 标志,dragstart/dragend 重置) |
| R7 | e2e mock 扩展:`defaultMockData.refsByCommit`(默认 `{}`)+ `get_refs_by_commit` case 改读 state;新增 `reorder_commits` case | mock 硬编码 `{}`(tauri-mock.ts:328)→ e2e 中 `getHeadOid()` 恒 null → R5 下任何 reorder 都被禁止;state 经 `JSON.parse(JSON.stringify({...defaultMockData, ...customMocks}))` 合并(L225),新键自动可被 customMocks 覆盖,默认值保持既有行为 |
| R8 | 执行落点 = ui-commit-list 直接执行(锁 + 服务 + toast + `reorder-complete` 事件),非 shell 派发 | 仓库主导模式(侦察结论):简单操作 → 组件直接服务调用 + `tryAcquireRefOpOrWarn` + 自 toast + 完成事件供 shell 协调(cherry-pick 派发例外是因为有对话框);rebase 对话框同款(直接调用 + 事件);graph 重载走 shell 规范路径(`reorder-complete` → `refreshConflictDialogRepo` → `handleRefresh` → `commitList.refresh()`,含 revalidateSelection) |

## 后端契约备忘(实读核实,2026-12-17)

- `reorder_commits(path, base_commit, commit_order)`(`history_rewrite.rs:246-397`):
  - 守卫:repo state ≠ Clean → 报错;工作区有未提交变更(IGNORED/CURRENT 除外)→ 报错;order 空 → 报错;OID 不可解析/不存在 → 报错。
  - **集合校验**:`revwalk(HEAD).hide(base)`(TOPOLOGICAL|REVERSE)的 OID 集必须与 commit_order 集合相等,否则报错(前端宇宙计算=R5 必须精确复现)。
  - 重放:逐个 `merge_trees(parent(0).tree, current_base.tree, commit.tree)`——**单亲线性化**(段内 merge 被压平 → Q2 守卫的根据);冲突即 `checkout_head(force)` 还原 + 返回 `{success:false, newTip:原HEAD, reorderedCount:0, hasConflicts:true}`(不抛错,ref 不动)。
  - 成功:移动分支 ref(或 detached)→ force checkout → post-commit 钩子一次。
- `reorderCommits(path, baseCommit, commitOrder)` 服务包装(`branches-tags.ts:427-437`,barrel 再导出被 `git-service-modules.test.ts:105` 钉住);**无任何 UI 调用点**(侦察确认)。
- `invokeCommand` 失败返回 `{success:false, error:{code,message}}` **不抛错**(`tauri-api.ts:92-98`)——结果分支按此写。
- `Commit.parentIds: string[]`(`git.types.ts:49`);merge 判定 `parentIds.length > 1` 为各 surface 内联惯例(无共享 util)。
- `getHeadOid()`(`ui-commit-list.ts:768-773`):扫 `refsByCommit` 找 `isHead` 的 ref;`RefInfo = {name, shorthand, refType, isHead, isAnnotated?, tagMessage?}`(`git.types.ts:142-151`);`RefsByCommit = Record<string, RefInfo[]>`。
- 列表内部(`ui-commit-list.ts`):`searchFilter`(L314,仅 `query` 客户端生效)、`refFilter`(L311,reachability walk `reachableFromTip` L537-551 可参照)、`hasMore`(L330,**全量加载 ⇔ false**)、`hasCompletedLoad`(L332)、`commits`(L328,**新→老**拓扑序)、`renderRow`(L887,`data-oid`,窗口化 ROW_HEIGHT 40/32 固定——**指示线不得改行高**,用 absolute 覆盖层)、`refresh()`(L782,重写后重载路径,含 revalidateSelection)、`notify({message,type})`(L530-532,graph-notice)。
- 锁:`tryAcquireRefOpOrWarn(repoPath)`(拒绝自动 warning toast)/`releaseRefOp`(`ref-lock.ts:46-63`);组件直接操作惯例 = claim 时捕获 path、try/finally release(working-copy discard `ui-working-copy.ts:637-661` 为最简先例)。
- e2e mock:`get_commit_history` 支持 `{limit, skip}` 分页(L309-318);`get_commit_total` 返回 `state.commitTotal ?? null`(L319-322;设 `commitTotal` > 已载数 → `hasMore=true`);`injectCommandMock`/`injectCommandError`(test-helpers.ts:119/155)可覆写任意命令。

---

### Task 1:reorder 纯函数模块(TDD)

**Files:**
- Create: `src/ui/center/commit-reorder.ts`
- Test: `src/ui/center/__tests__/commit-reorder.test.ts`(新文件,纯函数单测,无需 Tauri mock——模块不碰服务/DOM)

**Interfaces:**
- Consumes:`Commit`(`src/types/git.types.ts`,字段 `oid`/`parentIds`)。
- Produces(后续任务依赖,名字与类型钉死):
  ```ts
  export type ReorderFailureReason = 'not-reachable' | 'merge-in-range' | 'no-base' | 'noop';
  export type ReorderComputation =
    | { ok: true; base: string; commitOrder: string[] }
    | { ok: false; reason: ReorderFailureReason };
  export function computeReorder(
    sequenceNewestFirst: Commit[],
    headOid: string | null,
    draggedOid: string,
    targetOid: string,
    insertSide: 'above' | 'below',
  ): ReorderComputation;
  ```

- [ ] **Step 1: 写失败测试矩阵**(文件骨架 + 下列用例,数据用最小 Commit 工厂 `{oid, parentIds, summary} as Commit`):

  | 用例 | 输入(老→新链) | 期望 |
  |------|----------------|------|
  | 上移一格 | old=[A,B,C](新→老 = [C,B,A]);拖 B,目标 C,side 'above' | `{ok:true, base:A.oid, commitOrder:[C,B]}`(老→新;new=[A,C,B],首差 k=1) |
  | 下移一格 | old=[A,B,C,D];拖 C,目标 B,side 'below' | `{ok:true, base:A.oid, commitOrder:[C,B,D]}`(new=[A,C,B,D],首差 k=1,base=parent(B)=A;段含 D——base 之上全段重写) |
  | 拖到顶 | old=[A,B,C,D];拖 D,目标 A,side 'above' | `{ok:true, base:A.oid, commitOrder:[D,B,C]}`(new=[A,D,B,C],首差 k=1,base=parent(B)=A) |
  | 拖到底(根入段) | old=[A(根),B,C,D];拖 A,目标 D,side 'below' | `{ok:false, reason:'no-base'}`(new=[B,C,A,D],首差 k=0,A 为根无父) |
  | no-op(相邻同位) | old=[A,B,C];拖 C,目标 B,side 'above'(C 本就在 B 之上) | `{ok:false, reason:'noop'}`(new=old) |
  | no-op(自拖) | old=[A,B,C];拖 C,目标 C | `{ok:false, reason:'noop'}` |
  | 段内 merge | old=[A,M(2 亲),B];拖 B,目标 A | `{ok:false, reason:'merge-in-range'}`(new=[A,B,M],k=1,段含 M) |
  | merge 在段外(更老) | old=[X(2 亲),A,B,C];拖 C,目标 A,side 'above' | `{ok:true, base:A.oid, commitOrder:[C,B]}`(new=[X,A,C,B],k=2;X 在 base 之下不被重放) |
  | 根提交上移 | old=[A(根),B];拖 A,目标 B,side 'above' | `{ok:false, reason:'no-base'}`(new=[B,A],k=0,A 无父) |
  | side tip 不可达 | 加载 [C,B,A,S(side tip,非 HEAD 可达)];拖 S | `{ok:false, reason:'not-reachable'}` |
  | 目标不可达 | 同上,拖 B 目标 S | `{ok:false, reason:'not-reachable'}` |
  | headOid null | 任意 | `{ok:false, reason:'not-reachable'}` |
  | 集合/方向 sanity | 5 提交链 old=[A,B,C,D,E];拖 D,目标 E,side 'above' | `{ok:true, base:C.oid, commitOrder:[E,D]}`(new=[A,B,C,E,D],k=3;集合 == 段集合,老→新) |

  算法(实现者按此写 body;上表具体期望值以算法为准逐例核算后写死进断言):
  1. `headOid === null` → not-reachable。
  2. headReachable:自 headOid 沿 `parentIds` 栈walk(界限 = 传入序列的 oid 集;参照 `reachableFromTip` L537-551 的形态),按**序列原序**(新→老)过滤 → `reachableInOrder`;拖/目标不在其中 → not-reachable。
  3. `old = [...reachableInOrder].reverse()`(老→新);`p = old.indexOf(dragged)`;`t = old.indexOf(target)`。
  4. `insertIdx = insertSide === 'above' ? t + 1 : t`(老→新坐标;'above'=视觉上更高=更年轻=老→新中更靠后)。
  5. 移除 dragged;若 `p < insertIdx` 则 `insertIdx--`;`new = 插入 dragged at insertIdx`。
  6. **`k = 首个使 new[i] !== old[i] 的索引`**(无差异 → noop;⚠️ 不用 min(p,t)——反例:old=[A,B,C,D],拖 C 到 A 之上 → new=[A,C,B,D],min(p,t)=0 会误把根提交 A 划入受影响段;首差 k=1 正确,base=parent(B)=A)。
  7. merge 守卫:`new.slice(k)` 任一 `parentIds.length > 1` → merge-in-range(Q2;段外的 merge 不拦——base 以下不被重放)。
  8. `base = old[k].parentIds[0]`;不存在(根提交入段)→ no-base。
  9. 返回 `{ok:true, base, commitOrder: new.slice(k).map(c => c.oid)}`(老→新,服务契约;集合 == revwalk(HEAD).hide(base),后端校验必过——单亲线性段)。

- [ ] **Step 2: 跑测试确认 RED** — Run: `npx.cmd web-test-runner src/ui/center/__tests__/commit-reorder.test.ts --static-logging` → Expected: 失败(模块不存在/函数未定义)。
- [ ] **Step 3: 实现 `commit-reorder.ts`** — 按上述算法;纯函数,零依赖(只 import type Commit)。JSDoc 头注明:宇宙 = HEAD 可达(R5 依据)、单亲链良定义论证、老→新契约。
- [ ] **Step 4: 跑测试确认 GREEN** — 同上 → 全过。
- [ ] **Step 5: 全量单测 + 提交** — `npm.cmd test` → 0 failed(基线 6639+新增);`git add src/ui/center/commit-reorder.ts src/ui/center/__tests__/commit-reorder.test.ts` → `git commit -m "feat: add pure reorder computation for commit drag"`。

---

### Task 2:行落点 + 插入指示线 + 守卫(ui-commit-list,不含执行)

**Files:**
- Modify: `src/ui/center/ui-commit-list.ts`(状态 + 行绑定 + dragover/dragleave/drop 占位 + 样式块)
- Test: `src/ui/center/__tests__/ui-commit-list.test.ts`(追加 describe;复用既有 `mountList`/`rows`/`mockResponses` 设施)

**Interfaces:**
- Consumes:Task 1 的 `computeReorder`;切片 1 的拖源(`handleRowDragStart` 扩展);`isRefOpRunning`(`src/utils/ref-lock.ts`);`notify()`(graph-notice,R6)。
- Produces:`@state draggedOid: string | null`、`@state reorderInsert: { oid: string; side: 'above' | 'below' } | null`、私有 `reorderHintShown: boolean`;行 class `reorder-above`/`reorder-below`/`dragging`;Task 3 在 `@drop` 里接执行。

- [ ] **Step 1: 写失败测试**(追加 describe `'commit reorder drop targets (P2b slice 2)'`;refsByCommit mock 需给 HEAD 行打 `isHead: true`——扩展该文件的 `mockResponses.get_refs_by_commit`;commits 用 3-4 条线性历史):
  1. `dragover upper half shows the above-indicator` — 对目标行派发 dragover(clientY = rect.top + 2)→ 行带 `reorder-above`、无 `reorder-below`。
  2. `dragover lower half shows the below-indicator` — clientY = rect.bottom - 2 → `reorder-below`。
  3. `the dragged row itself shows no indicator` — 源行 dragover → 无指示 class。
  4. `filter active forbids the drop and hints once` — 设 `searchFilter.query='fix'` → dragover 不 preventDefault + 发出一次 graph-notice(内容含 'filter');再 dragover 一次 → **不再**发(R6 节流)。
  5. `not fully loaded forbids the drop` — `get_commit_total` 返回 50(> 已载 3)→ hasMore=true → dragover 不 preventDefault + 一次提示。
  6. `operation in progress forbids silently` — `tryAcquireRefOp(path)` 持锁 → dragover 不 preventDefault + **无** graph-notice(与切片 1 忙态修复一致:静默禁止态)。
  7. `merge in range forbids and hints` — 历史含 2 亲提交 → dragover 不 preventDefault + 提示含 'interactive rebase'。
  8. `noop slot shows no indicator (R9)` — 相邻同位(新→老 [C,B,A],拖 C,目标 B 上半区 = C 现位)→ computeReorder 返回 noop → **无指示 class、不 preventDefault**(R9:noop 槽与禁止态同视;执行端无需跳过分支)。
  9. `dragend clears all reorder state` — 指示线出现后派发 dragend → `reorderInsert` 清空、行 class 移除。
  10. `side tip is not a valid target` — 加载含非 HEAD 可达提交 → 对其 dragover 不 preventDefault + 提示。

- [ ] **Step 2: 跑测试确认 RED** — Run: `npx.cmd web-test-runner src/ui/center/__tests__/ui-commit-list.test.ts --static-logging` → 新用例失败,既有用例(含切片 1 拖源 4 例)仍绿。
- [ ] **Step 3: 实现** —
  - `handleRowDragStart` 追加:`this.draggedOid = commit.oid; this.reorderHintShown = false;`(服务 payload 不动——切片 1 契约)。
  - 新增 `@dragover`/`@dragleave`/`@drop`(行绑定,模板绑定惯例同切片 1)+ `handleRowDragOver(e, commit)`/`handleRowDragLeave(e, commit)`/`handleRowDropPlaceholder(e, commit)`(Task 3 替换 placeholder)。
  - `handleRowDragOver` 守卫顺序(任一不过 → return 不 preventDefault):① `draggedOid` 为 null(非本组件拖源);② `commit.oid === draggedOid`(自拖);③ 过滤激活(`searchFilter?.query?.trim() || refFilter`)→ 提示 'Reorder needs the full history — clear the filter first';④ `!hasCompletedLoad || hasMore` → 提示 'Reorder needs the full history — keep scrolling until it is fully loaded';⑤ `isRefOpRunning(this.repositoryPath)` → 静默;⑥ `headOid = getHeadOid()`;`computeReorder(this.commits, headOid, draggedOid, commit.oid, side)`(side 由 `e.clientY` 与 `e.currentTarget.getBoundingClientRect()` 中点判定);ok:true → preventDefault + `dropEffect='move'` + `reorderInsert = {oid, side}`;ok:false → 按 reason 处理(R6 节流:`if (!this.reorderHintShown) { notify(...); reorderHintShown = true; }`):noop → 静默禁止态(无指示线、无提示,R9);merge-in-range → 提示 'History contains merges — use interactive rebase';no-base → 提示 'Cannot reorder from the root commit';not-reachable → 提示 'Only commits on the current branch history can be reordered'。
  - `handleRowDragLeave`:离开该行时清 `reorderInsert`(按 oid 匹配,不用 relatedTarget 坐标)。
  - `@dragend` 扩展:清 `draggedOid`/`reorderInsert`/`reorderHintShown` + `dragDropService.endDrag()`(既有)。
  - 样式(主题 token,绝对覆盖层不改行高):`.commit-row { position: relative; }`(若已有则不重复)、`.commit-row.reorder-above::before` / `.reorder-below::after`(`content:''; position:absolute; left/right: 0; height: 2px; background: var(--color-primary); top: 0 / bottom: 0;`)、`.commit-row.dragging { opacity: 0.5; }` + 源行在 dragstart 加 `dragging` class(模板绑定 `class=${... this.draggedOid === commit.oid ? 'dragging' : ''}`)。
- [ ] **Step 4: 跑测试确认 GREEN** — 文件全绿 + `npm.cmd test` 全量 0 failed。
- [ ] **Step 5: typecheck + eslint + 提交** — `npm.cmd run typecheck` 0;`npx.cmd eslint src/ui/center/ui-commit-list.ts src/ui/center/__tests__/ui-commit-list.test.ts` 0/0;`git add` 两文件 → `git commit -m "feat: add reorder drop targets with insertion indicators to the commit list"`。

**R9(裁决,随 Task 2 定):** noop 槽位与禁止态同视(无指示线、不 preventDefault),执行端无需 noop 跳过分支——computeReorder 的 noop 判定在 dragover 即拦截。

---

### Task 3:执行 + 结果处理 + shell 接线

**Files:**
- Modify: `src/ui/center/ui-commit-list.ts`(drop 执行替换 placeholder)
- Modify: `src/ui/chrome/ui-shell.ts`(`@reorder-complete` 绑定 + handler)
- Test: `src/ui/center/__tests__/ui-commit-list.test.ts`(执行分支)、`src/__tests__/app-shell-reorder-complete.test.ts`(接线,新建;参照 `app-shell-cherry-pick-drag.test.ts` 形态)

**Interfaces:**
- Consumes:`reorderCommits`(`src/services/git/branches-tags.ts:427`,barrel `gitService` 亦可——用直接 import,与 working-copy 惯例一致)、`tryAcquireRefOpOrWarn`/`releaseRefOp`(`src/utils/ref-lock.ts`)、`notify()`。
- Produces:事件 `reorder-complete`,`detail: { repositoryPath: string }`,bubbles+composed;shell handler `handleReorderComplete`(镜像 `handleRebaseComplete` L2809-2812 → `refreshConflictDialogRepo(detail?.repositoryPath ?? null)`)。

- [ ] **Step 1: 写失败测试** —
  - 组件侧(追加 describe `'reorder execution (P2b slice 2)'`;mock `reorder_commits` 响应):
    1. `drop executes reorder_commits with base and oldest-to-newest order` — 3 线性提交 + HEAD ref mock;dragstart 行 B → dragover 行 C(above)→ drop;断言 invoke 捕获 `reorder_commits` 且 `args.baseCommit`/`args.commitOrder` 与 computeReorder 期望一致(老→新)。
    2. `success toasts and dispatches reorder-complete` — mock 返回 `{success:true,newTip:'new',reorderedCount:2,hasConflicts:false}` → graph-notice success(含 'Reordered') + 元素收到 `reorder-complete`(detail.repositoryPath 正确)。
    3. `conflict toasts error and still dispatches for refetch` — mock 返回**内层 ReorderResult 冲突形态** `{success:false, newTip:'<HEAD oid>', reorderedCount:0, hasConflicts:true}`(invoke 本身成功 → CommandResult `{success:true, data:<该形态>}`;后端 history_rewrite.rs:344-349 冲突即此返回)→ graph-notice error(含 'conflict')+ `reorder-complete` 仍派发(shell 重拉)。
    4. `invoke-level error toasts the backend message` — mock 返回 `{success:false,error:{code:'X',message:'Working directory has uncommitted changes.'}}` → graph-notice error 含该 message。
    5. `lock held at drop refuses with warning and no command` — 持锁 → drop → 无 `reorder_commits` invoke + warning 提示(tryAcquireRefOpOrWarn 行为)+ 拖拽态清理。
    6. `drag state is cleared after drop` — 任一成功路径后 `dragDropService.getCurrentDrag()` 为 null、指示线 class 清除。
  - shell 侧(新文件 `app-shell-reorder-complete.test.ts`,Tauri mock 全 null + 仓库 fixture,参照 cherry-pick 接线测试):
    7. `reorder-complete on the commit list triggers a refresh` — 挂 shell → 取 shadow 内 `ui-commit-list`,stub 其 `refresh`(或经 `refreshConflictDialogRepo` 路径断言 `handleRefresh` 被调用——以可断言为准)→ 派发 `reorder-complete` → 断言刷新发生 + teardown 无未处理拒绝(collectUnhandledRejections)。

- [ ] **Step 2: 跑测试确认 RED** — 两文件 → 新用例失败。
- [ ] **Step 3: 实现** —
  - 组件:`handleRowDrop(e, commit)`(替换 placeholder):preventDefault;重算 `computeReorder`(守卫纵深:过滤/分页/忙再查一次);ok → `const lockedRepo = this.repositoryPath; if (!tryAcquireRefOpOrWarn(lockedRepo)) { 清理并 return; }` → `try { const result = await reorderCommits(lockedRepo, base, commitOrder); 按 Step 1 四分支 toast; dispatchEvent(reorder-complete {repositoryPath: lockedRepo}); } finally { releaseRefOp(lockedRepo); }` → 清理(`dragDropService.endDrag()`、`draggedOid=null`、`reorderInsert=null`)。失败/冲突路径同样清理 + 派发事件(shell 重拉;冲突时后端已还原 HEAD,重拉为安全网——R3)。
  - shell:`@reorder-complete=${this.handleReorderComplete}` 绑在 `ui-commit-list` 挂载处(graph-notice 绑定 ~L5876 同区);`handleReorderComplete(e: CustomEvent<{repositoryPath?: string}>): void { this.refreshConflictDialogRepo(e.detail?.repositoryPath ?? null); }` 置于 `handleCherryPickComplete` 旁,JSDoc 注明规范路径(R8)。
- [ ] **Step 4: 跑测试确认 GREEN** — 组件文件 + shell 测试文件全绿。
- [ ] **Step 5: 全量单测 + typecheck + eslint + 提交** — `npm.cmd test` 0 failed;typecheck 0;eslint 三文件 0/0;`git add src/ui/center/ui-commit-list.ts src/ui/chrome/ui-shell.ts src/ui/center/__tests__/ui-commit-list.test.ts src/__tests__/app-shell-reorder-complete.test.ts` → `git commit -m "feat: execute commit reorder from the drop with conflict fallback"`。

---

### Task 4:e2e + mock 扩展

**Files:**
- Modify: `e2e/fixtures/tauri-mock.ts`(`defaultMockData.refsByCommit: {}`、`get_refs_by_commit` case 改读 state、新增 `reorder_commits` case)
- Create: `e2e/tests/commit-reorder.spec.ts`

**Interfaces:**
- Consumes:切片 1 的 e2e 先例(`enterGraphMode`/`startCommandCapture`/`findCommand`/`injectCommandMock`;`locator.dragTo` 真实 HTML5 DnD)。
- Produces:mock 数据键 `refsByCommit`(customMocks 可覆写)、`reorder_commits` 默认成功响应 `{success:true, newTip:'reordered-tip', reorderedCount:<args.commitOrder.length>, hasConflicts:false}`。

- [ ] **Step 1: mock 扩展** —
  - `defaultMockData` 增 `refsByCommit: {} as Record<string, Array<{ name: string; shorthand: string; refType: string; isHead: boolean }>>`(默认 `{}` = 既有行为零变化;state 合并机制见 R7)。
  - `case 'get_refs_by_commit': return state.refsByCommit;`(原 `return {}`)。
  - 重写命令组(L646 区)增 `case 'reorder_commits':` 返回上述成功形态(`reorderedCount` 从 `args.commitOrder` 长度取)。
- [ ] **Step 2: 写 e2e spec**(共享 fixture:3 线性提交,新→老 `[C('ccc111',parents:['bbb222']), B('bbb222',parents:['aaa333']), A('aaa333',parents:[])]`;`refsByCommit: { ccc111: [{name:'refs/heads/main', shorthand:'main', refType:'branch', isHead:true}] }` → headOid=ccc111;经 `setupOpenRepository(page, { commits: [...], refsByCommit: {...} })` 注入;`enterGraphMode()`)。用例:
  1. `dragging a commit above another reorders via reorder_commits` — dragTo 行 B → 行 C 上半 → `findCommand('cherry… 不,reorder_commits')` 恰 1 条,`args = { path, baseCommit: 'aaa333', commitOrder: ['ccc111','bbb222'] }`(老→新;逐字断言)。
  2. `a merge in the history forbids the reorder` — commits 含 2 亲提交(宇宙内)→ dragTo → 无 `reorder_commits` + 提示 toast 出现('interactive rebase')。
  3. `an active filter forbids the reorder` — `page.evaluate` 给 `ui-commit-list` 设 `searchFilter = {query:'fix',...}` → dragTo → 无命令。
  4. `an incomplete history forbids the reorder` — `commitTotal: 50` 注入(hasMore=true)→ dragTo → 无命令。
  5. `a conflicted reorder toasts the abort` — `injectCommandMock(page, { reorder_commits: { success:true, newTip:'head', reorderedCount:0, hasConflicts:true } })` → dragTo → error toast 含 'conflict'(文案断言用实现后的实际文案)。
- [ ] **Step 3: 跑 e2e** — `npx.cmd playwright test --config=e2e/playwright.config.ts e2e/tests/commit-reorder.spec.ts` → 5 例全绿(dev server :1420 reuseExistingServer)。若 `dragTo` 对窗口化行不稳定(切片 1 未遇),回退合成 DragEvent(先例:cherry-pick-drag.spec.ts 注释),回退写进提交信息。
- [ ] **Step 4: 提交** — `git add e2e/fixtures/tauri-mock.ts e2e/tests/commit-reorder.spec.ts` → `test: e2e for commit-to-commit reorder drag`。

---

### Task 5:切片门禁 + 打包目验 + 推送

- [ ] **Step 1:** `npm.cmd test` 全量 → 0 failed(基线 6639 + 本片新增)。
- [ ] **Step 2:** `npm.cmd run typecheck` → 0 errors。
- [ ] **Step 3:** `npx.cmd eslint` 变更文件(commit-reorder.ts、ui-commit-list.ts、ui-shell.ts、tauri-mock.ts、4 个测试文件、新 shell 测试)→ 0 errors 0 warnings。
- [ ] **Step 4:** 全量 e2e sweep → 1489+5 新增 passed / 0 failed / 0 skipped(基线核对法:先 `--list` 拿总数,再对账;切片 1 先例:「3 skipped」旧基线注记已过时,以 --list 实数为准)。
- [ ] **Step 5:** `npm.cmd run tauri:build`(后台 ~8min;判成功以 "Finished 2 bundles" + 产物时间戳 + 哈希为准,忽略 stderr 管线伪退出码 1)→ NSIS `/S` 静装到 `%LOCALAPPDATA%\GitCraft` → 用户目验(graph 模式拖提交到另一提交行 → 指示线 → 执行/冲突提示)。
- [ ] **Step 6:** `git push origin master`。

---

## 计划外事项(记录,不做)

- 段内 merge 的交互式 rebase 入口联动(提示文案已指向既有对话框;不做自动跳转)。
- checkout-first / 远程分支落点(切片 1 跟进片,同)。
- `setDragImage` 自定义拖影(YAGNI,切片 1 已记)。
- reorder 的多选/范围拖拽(DESIGN §7.2 只要求单提交拖动)。
- Rust 侧冲突路径新测试(R3:「不改 Rust」约束;冲突语义已代码核实 + 前端 mock 覆盖)。