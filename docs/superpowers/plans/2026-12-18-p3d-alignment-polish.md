# P3-d 对齐收尾批实施计划(rebase todo + palette 四入口 + 冲突键 + a11y/帮助面)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 收掉差距清单 P3-d 五项:R1 进行中 rebase 的 todo 查看/编辑 UI;命令面板四条专项入口(rebase/blame/PR/冲突向导);C1 合并编辑器块级键;K8 快捷键对话框 a11y;K9 帮助面补局部键。

**Architecture(侦察结论 `ses_d77d11d3`):**
- R1:三命令 `get_rebase_state/get_rebase_todo/update_rebase_todo` 后端+TS wrapper 全在、前端零消费;交互 rebase 对话框硬连线规划模式(`open(onto)` → `get_rebase_commits` → `execute_interactive_rebase`),但 `EditableRebaseCommit ↔ RebaseTodoEntry` 形状可映射 → 加**续作模式**复用现有行渲染,不建新组件。横幅(ui-shell.ts:5914-5984)加 Manage Todo 按钮。
- Palette:`PaletteCommandHost`(palette-commands.ts:33)是 shell 面的唯一契约;四条入口全走新 host 方法(与既有 77 条同构)。rebase 入口需要 `onto` ref → 用 graph 选中 commit;blame 入口需要文件 → 用 dock 已钉的 diff 文件。
- C1:`ui-merge-editor.ts` 零键盘(grep 确认无 keydown/tabindex/role);块级键需要新「当前块」游标状态。对话框全局快捷键在 overlay 打开时已被服务静音(keyboard.service.ts:503)——本地键无冲突。
- K8:快捷键对话框裸 overlay(无 role/aria/焦点);`ui-modal` 原语已带 role="dialog"/aria-modal/Tab 陷阱/焦点保存恢复(ui-modal.ts:170-282)→ 采纳原语。rebind 目标 div → `<button>`;reset 按钮 hover 才可见 → `:focus-within` 同步可见。
- K9:帮助面 = `getAllBindings()` 分组 + vim 段;缺局部键(hunk `[`/`]`、s/u hunk、Ctrl+C SHA、Alt+↑/↓)与 vim 的 `/`/`o`。

**Spec:** `docs/superpowers/specs/2026-12-17-p3-gap-inventory.md` §2.1-R1/§2.4-C1/§2.5/K8/K9。

## Global Constraints

- **零 Rust 变更**:R1 只用三悬空命令的既有 TS wrapper;merge-close/PR 富字段不在本片(Q-P3-3 裁决的 merge-close 需要不存在的 Rust 命令,记为后续)。
- 交互 rebase 对话框**规划模式零回归**(现有 2 个测试文件钉死);续作模式是新增 `open` 变体 + 新增渲染分支。
- 合并编辑器块键不得影响其拖拽/点击路径;既有 ui-merge-editor.test.ts 全绿。
- palette id 是原生菜单契约(palette-commands.ts:79-85):新 id 只增不改,不碰既有 id。
- a11y 改造后 ui-keyboard-shortcuts-dialog.test.ts 的键记录行为必须原样通过。
- 英文 UI 文案;约定式提交;`GitCraft Dev <dev@gitcraft.local>`;显式 `git add`;followup-cleanup spec 永不入提交。
- 门禁:每 Task 相关单测文件绿 + 全量 `npm.cmd test` 0 failed(基线 6737)+ typecheck 0 + eslint 变更文件 0/0;push 前全量 e2e sweep(基线 1512);三步分离构建 + NSIS `/S` 静装。

## Review Focus

1. **续作模式的锁与竞态**:rebase 暂停态时仓库被 ref-op 锁观察(ui-lock-observation.test.ts 钉对话框接线);续作模式的 load/save 不得与冲突对话框的 continueRebase 同时跑——Manage Todo 只在无冲突暂停时提供?不——有冲突时横幅给的是 Resolve Conflicts;Manage Todo 按钮仅在 `hasConflicts === false` 时出现(S5D-R1b),避免两条路同时改 todo。pin:单测断言 hasConflicts 时按钮不渲染。
2. **done 条目不可编辑**:get_rebase_todo 的 done 段渲染为只读(灰色 + 无 select);update_rebase_todo 只提交未完成条目?——后端契约是整表重写(git-rebase-todo 全行),必须把 done 条目原样带回(S5D-R1c)。pin:单测断言 update 载荷含 done 行。
3. **palette rebase 入口的 onto 语义**:`get_rebase_commits(path, onto)` 的 onto 是 rev;用选中 commit 的 oid。无选中 → toast 引导(「Select a commit in the graph first」),不开空对话框。pin:两条单测。
4. **blame 入口三态**:blame 已开 → 关;有钉住 diff 文件 → 对该文件开;都没有 → toast。pin:三态单测。
5. **块游标的渲染联动**:merge editor 的 currentSegmentIndex 必须有视觉高亮 + scrollIntoView;键盘 o/t/b 走既有 resolveConflictSegment(id, …) 路径(锁/toast 语义零新增)。pin:单测断言命令与按钮路径一致。
6. **ui-modal 采纳的回归面**:快捷键对话框的 overlay-stack 注册/Escape 路径与 ui-modal 的栈是否重叠(双注册)?若 ui-modal 自带栈管理,移除对话框自身的 pushOverlay/removeOverlay。pin:isTopOverlay 行为单测。

## File Structure

- **Modify** `src/ui/dialogs/ui-interactive-rebase-dialog.ts` — 续作模式(`openInProgress()`、todo 加载/渲染/save+continue)。
- **Modify** `src/ui/chrome/ui-shell.ts` — 横幅 Manage Todo 按钮 + 4 个 palette host 方法接线。
- **Modify** `src/palette-commands.ts` — 4 条新入口 + host 接口扩展。
- **Modify** `src/ui/panels/ui-merge-editor.ts` — 块游标 + 键盘(o/t/b/方向键/j/k)。
- **Modify** `src/ui/dialogs/ui-keyboard-shortcuts-dialog.ts` — ui-modal 采纳 + button 化 rebind 目标 + `*` 的 AT 文本 + 局部键/vim 补全段。
- **测试**:rebase 对话框 2 文件追加、palette host 接线测试、merge-editor 测试追加、shortcuts 测试追加、shell 横幅按钮测试;e2e 新 spec + 存量核对。

## 裁决记录(本计划,builder 级)

| # | 裁决 | 依据 |
|---|------|------|
| S5D-R1 | R1 = 交互 rebase 对话框加**续作模式**(openInProgress:getRebaseState+getRebaseTodo → 行渲染复用 → updateRebaseTodo → continueRebase);不建新组件 | 行/动作/拖拽渲染全可复用;新组件是第二套真相 |
| S5D-R1b | 横幅 Manage Todo 按钮仅在 `rebaseState.hasConflicts === false` 时渲染;有冲突走 Resolve Conflicts | 避免 todo 编辑与冲突解决双写同一暂停态 |
| S5D-R1c | update_rebase_todo 载荷 = done 条目原样 + 用户编辑后的未完成条目(后端整表重写契约) | git-rebase-todo 是全量文件 |
| S5D-R2 | palette「Interactive Rebase」onto = graph 选中 commit 的 oid;无选中 → toast 引导,不开空对话框 | 对话框无 branch picker;选中 commit 是键盘流里唯一的「从这里 rebase」语义锚点 |
| S5D-R3 | palette「Toggle Blame」三态:已开→关;有钉住 diff 文件→开;无→toast | handleShowBlame/handleCloseBlame 已存在,只补路由 |
| S5D-R4 | palette「Resolve Conflicts」直连 handleOpenConflictDialog(既有拒绝守卫 toast);「Open Pull Requests」合成 mode-change 事件 | 两路径 shell 内已存在,host 方法只做转发 |
| S5D-R5 | 四条入口全走 host 方法(PaletteCommandHost 扩展),不用 inline this——与 77 条既有入口同构、可单测 | 一致性 |
| S5D-R6 | 合并编辑器块键:游标 = `currentSegmentIndex`(方向键/j/k 移动 + 高亮 + scrollIntoView);`o`/`t`/`b` 作用于当前块走既有 resolveConflictSegment;容器可聚焦(tabindex=0 + 焦点进对话框时落容器) | C1 的最小完整闭环;块游标是键盘可用的前提 |
| S5D-R7 | K8 采纳 `ui-modal` 原语(role/aria-modal/Tab 陷阱/焦点保存恢复);若其自带 overlay 栈则移除对话框自身的 pushOverlay/removeOverlay;rebind 目标 div→`<button>`;reset 按钮 `:focus-within` 可见;`*` 加 sr-only「(customized)」 | ui-modal 是现成原语,重复造陷阱无意义 |
| S5D-R8 | K9 补两段:静态「Within views」段(hunk `[`/`]`、hunk `s`/`u`、Ctrl+C SHA、Alt+↑/↓ 文件导航)进 vim 段的 `/`/`o` | 只列真实存在的键;帮助面是文档不是新功能 |

## 测试矩阵(要点,实现时按文件展开)

- rebase 对话框:续作模式加载渲染(done 只读)、编辑动作后 save 载荷含 done 行、Save & Continue 走 continueRebase、hasConflicts 时 Manage Todo 不渲染(shell 侧)、规划模式回归。
- palette:4 条入口存在且 id 正确;rebase 无选中 toast;blame 三态;PR 模式切换;冲突转发。
- merge editor:游标移动/边界、o/t/b 命令与按钮路径一致、滚动联动。
- shortcuts:role/aria-modal 断言、初始焦点、Tab 陷阱(deepActiveElement)、rebind button 可聚焦可回车、`*` sr-only 文本、局部键段渲染。
- e2e:rebase todo 流程一例、palette 入口一例、块键一例、shortcuts a11y 抽查;存量 spec 核对无隐性红。

## Tasks

### Task 1:R1 — rebase 续作模式 ✅ `9e8e350`

- [x] RED:对话框续作测试 + shell 横幅按钮测试;跑确认失败。
- [x] GREEN:openInProgress + todo 加载/渲染(done 只读)+ updateRebaseTodo + continueRebase;横幅 Manage Todo(hasConflicts=false 才显示)。
- [x] 门禁:rebase 相关测试文件全绿 + 全量单测 + typecheck + eslint。
- [x] 提交:`feat: view and edit the todo list of an in-progress rebase`。

### Task 2:palette 四专项入口 ✅ `0f429e4`

- [x] RED:入口存在性 + rebase 无选中 toast + blame 三态 + PR/冲突转发;跑确认失败。
- [x] GREEN:host 方法 + 4 条入口。
- [x] 门禁:palette 相关文件全绿 + 全量 + typecheck + eslint。
- [x] 提交:`feat: add rebase, blame, pull requests and conflict wizard entries to the command palette`。

### Task 3:C1 — 合并编辑器块键 ✅ `be623ff`

- [x] RED:游标/边界/o/t/b/滚动;跑确认失败。
- [x] GREEN:currentSegmentIndex + keydown + 高亮 + resolveConflictSegment 复用。
- [x] 门禁:merge-editor 测试全绿 + 全量 + typecheck + eslint。
- [x] 提交:`feat: keyboard control for conflict blocks in the merge editor`。

### Task 4:K8+K9 — 快捷键对话框 a11y 与帮助面 ✅ `fc06c52` + 修复 `fix: keep the shortcuts dialog host visible when open`

- [x] RED:role/aria/焦点/陷阱/button 化/sr-only/局部键段;跑确认失败。
- [x] GREEN:ui-modal 采纳 + 键记录行为不动 + 两段帮助内容。
- [x] 门禁:shortcuts 测试全绿 + 全量 + typecheck + eslint。
- [x] 提交:`feat: accessible shortcuts dialog with local-key help`。

### Task 5:e2e ✅ `e2e/tests/p3d-alignment.spec.ts`(7 例绿)

- [x] 新建/扩展 spec(rebase todo、palette 入口、块键、a11y 抽查);存量核对(toolbar 快捷键 2 例随宿主盒修复复绿)。
- [x] 提交:`test: e2e for the P3-d polish batch`。

### Task 6:全量门禁 + 构建 + 推送 ✅

- [x] 全量单测 6762/0 + typecheck 0 + eslint 0(12 个改动文件);全量 e2e sweep **1519/1519**(基线 1512 + 新增 7)。
- [x] 三步构建(vite 1.49s → cargo release 10m39s → tauri bundle "Finished 2 bundles")+ NSIS `/S` 静装(`%LOCALAPPDATA%\GitCraft\gitcraft.exe`,37066752 字节与新构建精确一致);`git push origin master` `4a6a77f..feddc4a`;ledger 收尾。

## 验收标准(本片)

- 暂停中的 rebase 可回 todo 界面查看/编辑并续作;palette 四条专项入口可用;合并编辑器纯键盘可解块;快捷键对话框 role/aria/焦点/键盘可达且列出局部键;全部门禁绿;每 Task 独立提交。