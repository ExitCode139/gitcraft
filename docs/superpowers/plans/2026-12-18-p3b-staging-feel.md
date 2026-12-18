# P3-b 暂存手感对齐实施计划(选中行暂存 + hunk 键 + 焦点循环)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地 §7.4「暂存/取消暂存」的 Tower 手感:working-copy 列表方向键移动选中、`s`/`u` 有选中时作用于选中行(Q-P3-2 裁决:单行选中,无选中保持全量);diff-view 焦点内 `s`/`u` 暂存/反暂存当前 hunk;F6/Shift+F6 在中栏列表与详情 dock 间循环焦点(K4)。

**Architecture:** 全部走既有「局部键盘让位」通道:keyboard.service 的 carve-out(:536-552)已把 `ui-diff-view`、`data-keyboard-nav` 元素与 `s`/`u`/方向键列入「本地处理器优先」名单——working-copy 列表容器挂 `data-keyboard-nav` + 本地 keydown(方向键移焦、s/u 选中感知),diff-view 补 s/u 本地分支(现被 carve-out 吞掉却无处理器,是现存黑洞)。零服务层新命令:stageFiles/unstageFiles/stage_hunk/unstage_hunk 全部既有。shell 仅加 F6 焦点循环绑定。

**Spec:** `docs/superpowers/specs/2026-12-17-p3-gap-inventory.md`(K3/K4 + 裁决 Q-P3-2)。

## Global Constraints

- **stageAll()/unstageAll() 公有契约不动**(app-shell-right-panel-retirement.test.ts 钉死):全量语义保留,选中感知是**新增的本地按键路径**,不改这两个方法的签名与行为。
- 冲突行对称排除:选中冲突行按 `s` → warning toast 拒绝(stageAll 同款文案语义;S3-R4 对称);`u` 对冲突行放行(既有 unstageAll 语义)。
- 受保护消费者零改动:分支拖拽、rebase 对话框拖拽、commit-list 局部键全部不动。
- 零 Rust 变更;英文 UI 文案;约定式提交;`GitCraft Dev <dev@gitcraft.local>`;显式 `git add`;followup-cleanup spec 永不入提交。
- 门禁:每 Task 相关单测文件绿 + 全量 `npm.cmd test` 0 failed(基线 6705)+ typecheck 0 + eslint 变更文件 0/0;push 前全量 e2e sweep(基线 1503);三步分离构建 + NSIS `/S` 静装。

## Review Focus

1. **carve-out 路径判定**:本地处理器只在事件 path 经过 `data-keyboard-nav`/`ui-diff-view` 时生效——working-copy 容器必须真正包住所有行(含 Untracked 组),且焦点落在行 button 上时 path 必经过容器。pin:方向键在首行/末行的边界单测。
2. **选中行失效**:选中行在按键前已被外部(终端/ watcher)移走——本地 s 路径必须在 loadStatus 后的新鲜列表里按 path 重解析,解析不到 → 回落全量语义并 toast?不——静默回落全量即可(S5B-R4)。pin:失效选中单测。
3. **diff-view s/u 的焦点前提**:dock 里 diff-view 未挂载(graph 模式无工作树 diff 时)或焦点不在内时,s/u 必须走全局路径(全量),不得静默无响应——现状 carve-out 已保证非 diff-view 焦点不吞键;diff-view 内则本地处理。pin:e2e 一例(diff 焦点 s → stage_hunk)。
4. **currentHunkIndex 越界**:`[`/`]` 导航后索引必在 hunks 范围内(既有守卫),s 路径仍要 clamp 防御(hunks 空 → 无操作)。pin:空 hunks 单测。
5. **F6 循环的落点**:dock 元素需可聚焦(tabindex="-1" 注入);center 落点按 centerMode 解析(working-copy → 列表容器;graph → commit-list)。循环不得抢输入框焦点(输入焦点时 F6 仍切表面但不动光标?——简单起见:F6 无条件切表面焦点,S5B-R6)。
6. **乐观路径复用**:选中行暂存走 applyOptimistic(optimisticStageEntries, …) 同款(slice 3 先例),反馈通道零新增。

## File Structure

- **Modify** `src/ui/center/ui-working-copy.ts` — 列表容器 `data-keyboard-nav` + `handleListKeydown`(方向键移焦/选中;s/u 选中感知);`stageSelected/unstageSelected` 私有方法(applyOptimistic 复用)。
- **Modify** `src/ui/right/ui-diff-view.ts` — 既有 keydown 处理器加 `s`/`u` 分支(当前 hunk 的 handleStageHunk/handleUnstageHunk)。
- **Modify** `src/services/keyboard.service.ts` — `registerDefaultShortcuts` 加可选 `cycleFocus` 参数 + F6/Shift+F6 注册。
- **Modify** `src/ui/chrome/ui-shell.ts` — `cycleCenterDockFocus()` + 接线;dock 可聚焦保障。
- **Modify** `src/ui/center/__tests__/ui-working-copy.test.ts` — 选中导航 + s/u 选中感知单测。
- **Modify** `src/ui/right/__tests__/ui-diff-view.test.ts` — s/u hunk 键单测。
- **Modify** `src/services/__tests__/keyboard.service.test.ts` — F6 注册单测。
- **Create** `e2e/tests/keyboard-staging.spec.ts` — 方向键+s 选中暂存、diff 焦点 s → stage_hunk、F6 循环。

## 裁决记录(本计划,builder 级)

| # | 裁决 | 依据 |
|---|------|------|
| S5B-R1 | s/u 选中感知只在 **working-copy 本地按键路径**生效;全局 s/u(焦点在外)保持全量 | Q-P3-2「有选中作用选中行」的自然读法:选中发生在你正操作该列表时;全局路径是按钮/palette 同源的兜底语义,不动契约 |
| S5B-R2 | 方向键移动 **DOM 焦点**(focus 行 button)+ selectedFile 同步 + scrollIntoView | 行本是 button:移焦后 Enter/Space 原生 click 保留(开 diff),且焦点在容器内使后续 s/u 持续走本地路径 |
| S5B-R3 | 选中冲突行按 `s` → warning toast 拒绝(与 stageAll 冲突文案同语义);`u` 放行 | stageAll 冲突排除的对称延伸;unstageAll 含冲突行的既有语义 |
| S5B-R4 | 选中行失效(loadStatus 后按 path 解析不到)→ **静默回落全量语义** | 行被外部移走时「作用选中」已无意义;回落全量与全局路径一致,不引入新 toast |
| S5B-R5 | diff-view `s`/`u` 作用于 `diff.hunks[currentHunkIndex]`,经既有 handleStageHunk/handleUnstageHunk(内部调用先例 :2403 的 `new Event('click')` 模式) | 游标已有(`[`/`]`);两个 handler 已有且带锁/toast;只补按键入口 |
| S5B-R6 | F6/Shift+F6 = 中栏列表 ↔ dock 焦点循环;无条件切换(输入焦点时也切);dock 注入 tabindex="-1" | F 系裸键无冲突(Ctrl+F 已占);循环语义比「每表面一键」省键位;输入焦点切换是 Tower 式表面跳转惯例 |
| S5B-R7 | e2e 切 diff 焦点 = 点击 working-copy 行开 diff 后 `page.locator('ui-diff-view').focus()` 或点行内非按钮区 | Playwright focus() 直达;真实手势路径由单测覆盖 |

## 测试矩阵

**单元 — ui-working-copy.test.ts(追加 describe「keyboard staging (P3-b)」):**

| # | 场景 | 期望 |
|---|------|------|
| 1 | 容器带 `data-keyboard-nav` | 属性存在(carve-out 契约) |
| 2 | ArrowDown ×2 | selectedFile = 第 3 行;焦点在该行 button |
| 3 | ArrowUp 于首行 | 选中不变(边界) |
| 4 | 选中非冲突行按 `s` | `stage_files` 一次且 paths=[选中行];其他行不动 |
| 5 | 选中已暂存行按 `u` | `unstage_files` 一次且 paths=[选中行] |
| 6 | 选中冲突行按 `s` | 无 stage_files;warning toast |
| 7 | 选中行失效后按 `s` | 回落全量:stage_files paths=全部非冲突未暂存 |
| 8 | 无选中按 `s` | 全量(现行为回归) |

**单元 — ui-diff-view.test.ts(追加):**

| # | 场景 | 期望 |
|---|------|------|
| 9 | 焦点内按 `s` | stage_hunk 一次(currentHunkIndex 的 hunk) |
| 10 | `]` 后按 `s` | stage_hunk 的 hunk 索引 = 1 |
| 11 | hunks 空按 `s` | 无命令、无崩溃 |

**单元 — keyboard.service.test.ts(追加):**

| # | 场景 | 期望 |
|---|------|------|
| 12 | 提供 cycleFocus | 'focus-cycle' 注册(F6);Shift+F6 = 'focus-cycle-back';不提供则不注册 |

**e2e — keyboard-staging.spec.ts:**

| # | 场景 | 断言 |
|---|------|------|
| 13 | ArrowDown + `s` | stage_files 一次且仅选中文件;行入 Staged |
| 14 | 点行开 diff → diff 焦点 `s` | stage_hunk 一次 |
| 15 | F6 | dock/列表焦点交替(断言 activeElement 归属) |

## Tasks

### Task 1:working-copy 方向键导航 + 选中感知 s/u

- [ ] RED:矩阵 1-8 写入;跑文件确认失败。
- [ ] GREEN:容器 `data-keyboard-nav` + `handleListKeydown`(Arrow 移焦/选中/scrollIntoView;s/u → 选中感知路径:loadStatus → path 重解析 → 冲突拒绝/失效回落/选中执行,applyOptimistic 复用)。
- [ ] 门禁:文件绿 → 全量单测 → typecheck → eslint。
- [ ] 提交:`feat: keyboard navigation and selection-aware stage/unstage in working copy`。

### Task 2:diff-view 当前 hunk 的 s/u

- [ ] RED:矩阵 9-11;跑确认失败。
- [ ] GREEN:既有 keydown 处理器加 `s`/`u` 分支(clamp 防御 + handleStageHunk/handleUnstageHunk)。
- [ ] 门禁:同上 + diff-view 全部测试文件复跑。
- [ ] 提交:`feat: stage and unstage the current hunk with s and u in the diff view`。

### Task 3:F6 焦点循环

- [ ] RED:矩阵 12 + shell 接线测试(cycleCenterDockFocus 的 activeElement 断言);跑确认失败。
- [ ] GREEN:服务可选参数 + 注册;shell `cycleCenterDockFocus()`(centerMode 解析落点、dock tabindex、两态循环)+ 接线。
- [ ] 门禁:同上。
- [ ] 提交:`feat: cycle focus between the center pane and the detail dock with F6`。

### Task 4:e2e

- [ ] Create e2e/tests/keyboard-staging.spec.ts(矩阵 13-15)。
- [ ] 跑 spec 全绿;typecheck + eslint。
- [ ] 提交:`test: e2e for selection-aware staging and focus cycling`。

### Task 5:全量门禁 + 构建 + 推送

- [ ] 全量单测 + typecheck + eslint;全量 e2e sweep(--list 先行,基线 1503 + 新增)。
- [ ] 三步构建(vite → cargo detached → `tauri bundle`)+ NSIS 哈希/静装。
- [ ] `git push origin master`;ledger 收尾。

## 验收标准(本片)

- working-copy:方向键移选中、s/u 作用选中行(冲突拒绝、失效回落、无选中全量);diff-view:s/u 暂存/反暂存当前 hunk;F6 循环焦点。
- stageAll/unstageAll 契约、拖拽、commit-list 键零回归;全部门禁绿;每 Task 独立提交。