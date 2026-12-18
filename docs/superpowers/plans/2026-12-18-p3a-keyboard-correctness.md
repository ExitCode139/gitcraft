# P3-a 键盘正确性批实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复键盘流的两个正确性缺陷(K1 no-op 绑定吞键、K2 palette 快捷键提示不随 rebind),补齐四个低风险高频绑定(K5:new-tag / switch-branch / redo-last-action),并补 e2e 覆盖缺口(K7 可行子集)。

**Architecture:** 全部改动落在键盘层三处:`keyboard.service.ts`(注册表:删死绑定、加新绑定、新增 `getDisplayString`)、`ui-shell.ts`(registerDefaultShortcuts 接线:删 no-op 处理器、加新处理器;undo/redo 提取为 shell 方法供 palette 与键盘共享)、`palette-commands.ts`(6 处硬编码提示改为服务动态取值;undo/redo 条目改调 shell 方法)。零组件行为变更、零 Rust 变更、零服务(git)变更。

**Spec:** `docs/superpowers/specs/2026-12-17-p3-gap-inventory.md`(K1/K2/K5/K7 + 裁决 Q-P3-1/Q-P3-4)。

## Global Constraints

- 零回归:既有绑定行为不动(reflog=Ctrl+Z 裁决 Q-P3-4);vim 模式不动;shortcuts 对话框/菜单加速器派生链不动。
- 组件局部键是唯一实现:commit-list 的 Enter/Ctrl+C、working-copy composer 的 Ctrl+Enter、diff-view 的 `[`/`]` 全部不动。
- 深色主题 token / 英文 UI 文案 / 约定式提交 / `GitCraft Dev <dev@gitcraft.local>` / 显式 `git add` / followup-cleanup spec 永不入提交 —— 沿全程门禁。
- 门禁:每 Task 相关单测文件绿 + 全量 `npm.cmd test` 0 failed(基线 6697 只增不减)+ typecheck 0 + eslint 变更文件 0/0;push 前全量 e2e sweep(基线 1498);用户面向完成后三步分离构建(vite → cargo detached → `tauri bundle`)+ NSIS `/S` 静装。

## Review Focus

1. **K1 删除的边界**:只删「注册了空处理器却 preventDefault」的两条('select' Enter、'commit' Ctrl+Enter)。若 keyboard.service 的守卫或测试对这两个 id 有别的依赖(如 vim select 动作),必须逐一核对而不是连带删除。
2. **K2 的动态提示必须在 build 时取**:palette 命令表由 `buildPaletteCommands(shell)` 构建(palette 每次打开时),`getDisplayString` 在其内调用即可拿到当前(含 rebind)绑定;不得在任何模块顶层缓存。
3. **K5 新键位无冲突**:Ctrl+Shift+T / Ctrl+Shift+B / Ctrl+Shift+Z 均未占用(现有 Ctrl+Shift+F/P/U/N/S;NATIVE_EDITING_KEYS 只影响输入框内,输入框守卫本就让位)。`mod+shift+z` 在 NATIVE_EDITING_KEYS 里 → 输入框内仍归文本域,预期行为。
4. **K5 单一实现**:redo 的 ref-op 锁 + toast + refresh 逻辑提取为 shell 方法,palette 条目改调它 —— 两条通道一份实现,K7 的 e2e 才能钉同一语义。
5. **会话/守卫语义**:新绑定一律走 `requiresRepository` 包装(与 fetch/push 同款:welcome 屏按键给出解释性 toast 而非静默)。

## File Structure

- **Modify** `src/services/keyboard.service.ts` — 删 'select'/'commit' 注册;`registerDefaultShortcuts` 参数表同步;新增 `getDisplayString(id)`;新增可选参数 `createTag/switchBranch/redoLastAction` 的注册。
- **Modify** `src/ui/chrome/ui-shell.ts` — 删两个 no-op 处理器;新增三个处理器 + `handleRedoLastGitAction`(供 palette 共享);registerDefaultShortcuts 接线。
- **Modify** `src/palette-commands.ts` — 6 处硬编码 `shortcut:` 改 `getDisplayString`;undo-last-action/redo-last-action 条目改调 shell 方法。
- **Modify** `src/services/__tests__/keyboard.service.test.ts` — 死绑定消失、新绑定注册、getDisplayString 单测。
- **Create** `src/__tests__/app-shell-keyboard-p3a.test.ts` — shell 接线测试(镜像 app-shell-stash-apply-request.test.ts 的 harness):tag 对话框开、palette 预填、redo 调 git 服务。
- **Create** `e2e/tests/keyboard-p3a.spec.ts` — K7 e2e(可行子集,见测试矩阵)。

## 裁决记录(本计划,builder 级)

| # | 裁决 | 依据 |
|---|------|------|
| S5A-R1 | K1 修法 = **注销**('select'、'commit' 两条从 registerDefaultShortcuts 移除,参数表删除 `selectCommit`/`commit`),不改为接真实动作 | 两个空处理器的注释自证「handled by graph/commit panel」——组件局部键就是实现;全局注册只剩 preventDefault 副作用。vim 的 `select` 动作走 setVimActions,与本条无关,不动 |
| S5A-R2 | K2 取值 API = 新增 `keyboardService.getDisplayString(id: string): string \| undefined`(内部 getBinding + formatShortcut);未注册 → undefined → palette 不显示提示 | 服务注释(:39-45)明确「唯一来源」原则;formatShortcut 形参是 Shortcut(要求 action 等字段),直接传 ShortcutBinding 会类型不符,包装一层免除调用点 cast |
| S5A-R3 | K5 键位:new-tag=**Ctrl+Shift+T**、switch-branch=**Ctrl+Shift+B**、redo-last-action=**Ctrl+Shift+Z** | T/B/Z 均无冲突;Z 系对齐「redo」肌肉记忆(Q-P3-4:Ctrl+Z=reflog 维持);undo-last-action 保持 palette-only(惯用键被裁决占用,不抢) |
| S5A-R4 | switch-branch 绑定动作 = `openCommandPalette('Switch to ')`(与分支列表右键的 SWITCH_BRANCH_PALETTE_QUERY 同通道)| 直接 checkout 需要分支选择 UI;palette 预填是既有、已测的路径,零新 UI |
| S5A-R5 | redo 提取 = shell 公有方法 `handleRedoLastGitAction()`(requiresRepository + claimRefOperation + redoLastAction + toast + refresh),palette 条目与键盘绑定共用 | 单一实现(Review Focus #4);undo 条目同批改为 `handleUndoLastGitAction()` 对称提取 |
| S5A-R6 | K7 e2e 子集 = s/u 正向路径、Ctrl+Shift+T(tag 对话框)、Ctrl+Shift+B(palette 预填)、Ctrl+B(左栏折叠)、K1 回归(Ctrl+Enter 不再被全局吞——断言 palette 仍可由 Ctrl+P 打开且无 JS 错误即可,吞键本身无可见断言面)| e2e 只钉真实输入可达的行为;纯服务内语义(如 preventDefault 消失)由单测钉 |
| S5A-R7 | getDisplayString 的 palette 接线点 = buildPaletteCommands 内部逐条替换;`mod` 前缀的 isMac 分叉交给 formatShortcut(它自带平台判断) | 现状 `${mod}⇧N` 与 formatShortcut 的 '⇧'(mac)/'Shift'(win)拼法略异——以 formatShortcut 为唯一格式权威,接受显示微调 |

## 测试矩阵

**单元 — keyboard.service.test.ts(追加):**

| # | 场景 | 期望 |
|---|------|------|
| 1 | registerDefaultShortcuts 后查 'select'/'commit' | `getBinding('select')`/`getBinding('commit')` 均 undefined |
| 2 | 新绑定注册(提供 createTag/switchBranch/redoLastAction) | 'new-tag'/'switch-branch'/'redo-last-action' 可 getBinding,键位符合 R3 |
| 3 | 新绑定缺省时不注册 | 不提供参数 → 三个 id 均 undefined(可选参数语义,沿 openShortcuts 先例) |
| 4 | getDisplayString('refresh') | 返回含 'R' 的格式串;rebind 后返回新键位;未注册 id → undefined |

**单元 — app-shell-keyboard-p3a.test.ts(新建):**

| # | 场景 | 期望 |
|---|------|------|
| 5 | 触发 createTag 绑定动作 | create-tag 对话框 open |
| 6 | 触发 switchBranch 绑定动作 | palette 打开且查询串 'Switch to ' 预填 |
| 7 | handleRedoLastGitAction(mock redo_last_action 成功) | 调 git.redoLastAction;success toast;refresh 触发 |
| 8 | handleRedoLastGitAction(仓库忙) | warnRepositoryBusy,不调 git |

**e2e — keyboard-p3a.spec.ts:**

| # | 场景 | 断言 |
|---|------|------|
| 9 | 按键 `s`(默认 working-copy 模式) | stage_files 一次;行入 Staged(K7:s 正向) |
| 10 | 按键 `u` | unstage_files 一次 |
| 11 | Ctrl+Shift+T | create-tag 对话框可见 |
| 12 | Ctrl+Shift+B | palette 打开且输入框值 'Switch to ' |
| 13 | Ctrl+B | 左栏 class 切换(hidden) |

## Tasks

### Task 1:K1 — 注销 no-op 死绑定

- [ ] RED:矩阵 1 写入 keyboard.service.test.ts;跑文件确认失败(当前两 id 存在)。
- [ ] GREEN:registerDefaultShortcuts 删 'select'/'commit' 注册与 `selectCommit`/`commit` 参数;ui-shell.ts 删两处空处理器与接线;核对 vim setVimActions 的 select 不再引用已删参数(若引用,改传 navigate 语义或留空 no-op,以最小 diff 为准并在提交信息说明)。
- [ ] 门禁:文件测试绿 → 全量单测 → typecheck → eslint。
- [ ] 提交:`fix: drop the no-op global select/commit bindings that swallow Enter and Ctrl+Enter`。

### Task 2:K2 — palette 提示随 rebind

- [ ] RED:矩阵 4 写入 keyboard.service.test.ts;跑确认失败(getDisplayString 不存在)。
- [ ] GREEN:服务加 `getDisplayString(id)`;palette-commands.ts 六处 `shortcut:` 硬编码改 `keyboardService.getDisplayString('refresh'|'new-branch'|'settings'|'search'|'toggle-left'|'reflog')`。
- [ ] 门禁:同上 + shortcuts 对话框测试文件复跑(消费链回归)。
- [ ] 提交:`fix: derive command palette shortcut hints from the keyboard service`。

### Task 3:K5 — 新绑定 + redo/undo 单一实现

- [ ] RED:矩阵 2-3、5-8 写入;跑确认失败。
- [ ] GREEN:shell 提取 `handleUndoLastGitAction`/`handleRedoLastGitAction`(体自 palette 条目迁移,逻辑零改动);registerDefaultShortcuts 加三个可选参数与注册(键位 R3);shell 接线(requiresRepository 包装);palette undo/redo 条目改调 shell 方法。
- [ ] 门禁:同上 + palette 相关测试文件复跑。
- [ ] 提交:`feat: bind tag creation, branch switching and redo to keyboard shortcuts`。

### Task 4:K7 — e2e

- [ ] Create e2e/tests/keyboard-p3a.spec.ts(矩阵 9-13)。
- [ ] 跑 spec 全绿;typecheck + eslint。
- [ ] 提交:`test: e2e for the P3-a keyboard bindings`。

### Task 5:全量门禁 + 构建 + 推送

- [ ] 全量单测 + typecheck + eslint 全部变更文件;全量 e2e sweep(--list 计数先行,基线 1498 + 新增)。
- [ ] 三步构建:vite → cargo detached(marker 文件 + 有界等待窗口)→ `tauri bundle`;验证 2 bundles + NSIS 时间戳/哈希 → `/S` 静装。
- [ ] `git push origin master`;ledger 收尾。

## 验收标准(本片)

- Enter/Ctrl+Enter 不再被全局吞掉(组件局部行为不变);palette 提示随用户 rebind 实时变化;Ctrl+Shift+T/B/Z 三个新键可用且走既有守卫链;undo/redo 两通道一份实现。
- 全部门禁绿;每 Task 独立提交;P3 后续切片(b/c/d)按计划文档推进。