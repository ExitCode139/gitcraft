# P2a 拖拽 spike 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 验证 P2 拖拽系统的五个技术未知数（canvas 拖拽源 / 原生文件拖入 / 跨 shadow 落点 / affordance / reorder 后端能力），产出带证据的决策文档与 P2b 切片建议。

**Architecture:** 研究性切片：静态盘点（Q5）+ 程序化一次性探针（Q1/Q3/Q4，web-test-runner 合成 DragEvent）+ 手动实测（Q2，临时 dropzone 探针装机后用户拖文件）。探针不进产品行为；结论蒸馏进 spec 尾注。

**Tech Stack:** TypeScript（Lit 3）、web-test-runner（Chromium）、Tauri 2 + WebView2、Rust（只读盘点）、PowerShell。

**Spec:** `docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md`

## Global Constraints

- 本片**零生产功能改动**：探针组件只存在于 `src/__tests__/`（Task 2）或临时挂载且收官前移除（Task 3 dropzone）；不动 gn-graph-canvas 渲染层；不碰 hunk 暂存 UI。
- UI 文案英文（dropzone 探针的屏显文字也英文）。
- 非 ASCII 文件（spec/DESIGN-P1.md）只用 edit/write 工具。
- 提交身份 `GitCraft Dev <dev@gitcraft.local>`；英文约定式提交；长消息 `git commit -F` 临时 txt。
- PowerShell `>` 重定向是 UTF-16LE——用 `2>&1 | Select-String` 管道；push stderr EXIT 1 与 LF→CRLF warning 为误报。
- 重启/关闭用户 gitcraft.exe 前必须先告知。
- 每任务末 typecheck + 变更文件 eslint 0/0；收官全量回归 0 败。
- **证据分级纪律**：每条结论标注证据级别（程序化探针 / 静态盘点 / 用户手测 / 推断）——合成事件证明处理器模式，不证明原生行为；不得越级声称。

## Review Focus

1. **结论越级**：探针/合成事件的结果被写成「原生行为已验证」——每条结论必须带证据级别标签，推断项明示「P2b 集成时手测确认」。
2. **探针泄漏**：spike 组件/dropzone 残留在生产 bundle 或 CI 全量里变成永久负担——探针文件命名 `spike-` 前缀 + 收官 grep 归零 + 全量回归仍绿。
3. **Q2 探针干扰**：dropzone 覆盖层在 dragenter 之外必须不可见不可点，用户手测后应用可正常使用——屏显通道（用户只能回报屏幕所见）必须自足。
4. **决策完整性**：Q1–Q5 每项有结论 + 证据；未决项写明解法与归属（P2b 哪片）。
5. **装机一致性**：收官装机版 = HEAD（探针已移除）——`Finished 2 bundles` + 时间戳核验。

---

### Task 1: Q5 静态盘点——reorder/cherry-pick 后端能力面

**Files:**
- Modify: `docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md`（新增「## 8. Spike 结论」节，先落 Q5）

**Interfaces:**
- Consumes: 无
- Produces: spec §8 的 Q5 小节 = 后端能力清单表（命令名 → 能力 → 前端服务层封装是否存在），P2b 切片建议的输入。

- [ ] **Step 1: 盘点命令面**

Run（grep 工具）：
- `src-tauri/src/commands` 下 `pub async fn \w*rebase\w*`（已知：rewrite.rs get_rebase_state:60 / get_rebase_todo:193 / update_rebase_todo:244 / skip_rebase_commit:290；merge/rebase.rs rebase:61 / continue_rebase:287 / abort_rebase:638 / get_rebase_commits:703 / execute_interactive_rebase:780；lib.rs:488 execute_interactive_rebase、:535 rewrite::reorder_commits）
- `utils/editor_command.rs`（GIT_SEQUENCE_EDITOR 工具，:1/:76）
- cherry-pick 族（cherry_pick / cherry_pick_range / cherry_pick_from_branch，cherry_pick_revert.rs:398/924/1007）
- `src/services/git-command-format.ts` 的 rebase/cherry_pick 映射（:289-301 等）
- 前端服务层是否已封装：grep `src/services` 的 `executeInteractiveRebase|updateRebaseTodo|getRebaseTodo|reorderCommits`

- [ ] **Step 2: 写 spec §8 Q5 小节**

用 edit 工具在 spec 追加「## 8. Spike 结论」节，Q5 小节 = 能力清单表 + 一行结论（预判：reorder 后端就绪——update_rebase_todo 可改写 todo 列表 + execute_interactive_rebase + reorder_commits 在位；reorder 若为 P2b 项则纯前端工程；证据级别：静态盘点）。

- [ ] **Step 3: 验证 + Commit**

Run: `git diff --stat`（仅 spec 一文件）。

```bash
git add docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md
git commit -m "docs(spike): Q5 backend capability inventory"
```

---

### Task 2: Q1/Q3/Q4 程序化探针

**Files:**
- Create: `src/__tests__/spike-drag-probe.test.ts`（一次性探针；`spike-` 前缀标明身份）
- Modify: `docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md`（§8 落 Q1/Q3/Q4 小节）

**Interfaces:**
- Consumes: 无（探针自带最小替身组件；不挂真实 gn-graph-canvas——其 hitTest 为 private 且需完整仓库态，替身证明机制、真实集成归 P2b）
- Produces: §8 的 Q1/Q3/Q4 小节（结论 + 证据级别）；P2b 的拖拽 handler 模式参考。

- [ ] **Step 1: 写探针测试**

`src/__tests__/spike-drag-probe.test.ts` 结构（机制证明，断言即观察仪器）：

```ts
/**
 * P2a drag spike — ONE-OFF probes for the five unknowns in
 * docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md §2.
 * Conclusions are distilled into the spec §8; P2b decides whether any
 * probe gets promoted to a permanent regression test.
 */
import { expect } from '@open-wc/testing';
import { LitElement, html } from 'lit';
import { customElement } from 'lit/decorators.js';
```

**Q1 探针（canvas 拖拽源机制）**：最小替身组件——shadow root 内 `<canvas draggable="true" @dragstart>`；handler 读 `e.clientX/clientY`，查一个小坐标→oid 映射，`e.dataTransfer?.setData('application/json', JSON.stringify({ type: 'commit', oid }))`。测试：
- `new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: 50, clientY: 50 })`（`dt = new DataTransfer()`）派发到 canvas；
- 断言 `dt.getData('application/json')` 含预期 oid（坐标→数据映射工作）；
- 断言 canvas 元素 `draggable === 'true'`（机制前提）。
- 结论措辞注意：合成 dragstart 证明「事件到达 + 处理器可解析坐标」；「原生鼠标拖拽从 canvas 发起」是 Chromium 对 draggable=true 元素的既定行为，标注为**推断**，P2b 首次集成时手测确认。

**Q3 探针（跨 shadow 落点）**：两个带 shadow root 的替身组件 A（内含 draggable item，dragstart 写 dt）与 B（内含 drop target：dragover `preventDefault()` + 记录，drop 读 `dt.getData`）；宿主容器同时挂 A、B。测试：派发 dragstart（A item）→ dragover（B target）→ drop（B target），共享同一 dt。断言：B 的 drop handler 收到数据；dragover 被 preventDefault（drop 得以触发）。结论措辞：合成事件跨 shadow 派发生效 = 处理器/wiring 模式可行；原生 retargeting 行为标注 Chromium 标准行为 + P2b 集成手测。

**Q4 探针（affordance）**：
- `typeof DataTransfer.prototype.setDragImage === 'function'`（API 存在性）；
- dragstart handler 内 `dt.setDragImage(一个 2×2 canvas, 0, 0)`——try/catch 记录抛/不抛（合成 drag 无活跃拖拽会话，预期 no-op 或 throw，**如实记录**）；
- dragover handler 内 `e.dataTransfer.dropEffect = 'none'`（禁止态）与 `'move'`，派发后断言可读回；
- 禁止态光标 = CSS `cursor: not-allowed` 类切换（静态事实，结论注明「CSS 层，无平台风险」）。

- [ ] **Step 2: 跑探针，如实记录**

Run: `npx.cmd web-test-runner src/__tests__/spike-drag-probe.test.ts 2>&1 | Select-String -Pattern 'passed|failed' | Select-Object -Last 2`

**探针的失败也是发现**：哪条断言炸了，就是该平台行为的真相，记入 §8 不硬改到绿（除非是探针自身笔误——笔误修探针，平台行为如实记录）。逐条把实际输出抄进观察记录。

- [ ] **Step 3: 蒸馏进 spec §8**

Q1/Q3/Q4 各一小节：结论一行 + 证据（探针测试名 + 实际输出摘录）+ 证据级别标签 + 对 P2b 的含义（如「Q1 可行 → cherry-pick 拖拽源 = canvas dragstart + hitTest；原生发起待集成手测」）。

- [ ] **Step 4: 验证 + Commit**

Run: `npx.cmd tsc --noEmit`（0 错）；`npx.cmd eslint src/__tests__/spike-drag-probe.test.ts`（0/0）。

```bash
git add src/__tests__/spike-drag-probe.test.ts docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md
git commit -m "test(spike): drag-mechanism probes for Q1/Q3/Q4"
```

---

### Task 3: Q2 手动探针——原生文件拖入 WebView2

**Files:**
- Create: `src/__tests__/spike-dropzone-probe.ts`（临时探针组件，不进任何 import 链除 app-shell 临时挂载）
- Modify: `src/app-shell.ts`（临时挂载 dropzone——**收官前移除**）
- Modify: `docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md`（§8 落 Q2 小节）

**Interfaces:**
- Consumes: 无
- Produces: §8 Q2 小节（用户手测记录）；P2b「文件拖入暂存」的入口裁决（HTML5 drop vs Tauri 窗口事件）。

- [ ] **Step 1: 写探针组件 + 临时挂载**

探针组件行为：window 级 `dragenter` 监听 → 显示全屏半透明覆盖层（仅此期间可见，`pointer-events: none` 除覆盖层本身）；覆盖层监听 `dragover`（preventDefault）与 `drop`：drop 时屏显英文结果——`File drop received: <names> (<N> files)`；若 Tauri 拦截则 HTML5 drop 不会来——另监听 window `dragleave`/超时 3s 无 drop 则屏显 `No file drop received within 3s`。组件仅记录与屏显，零 git 行为。

app-shell 临时挂载 `<spike-dropzone-probe>`（一处，带 `// SPIKE-PROBE: remove before P2b` 注释标记）。

- [ ] **Step 2: 构建 + 装机**

Run: `Get-Process gitcraft`（有进程先告知）；`npm.cmd run tauri:build`（判据 `Finished 2 bundles`）；`/S` 安装。

- [ ] **Step 3: 用户手测（唯一用户参与点）**

请用户：启动 GitCraft，从资源管理器拖 1-2 个文件进窗口，回报屏幕显示的文字（或什么都没显示）。

- [ ] **Step 4: 记录进 spec §8**

Q2 小节：用户回报 + 结论（HTML5 drop 可达 / Tauri 拦截 / 无投递）+ 证据级别 = 用户手测 + 对 P2b 的含义。手测未回则任务挂起等用户，不推进 Task 4。

- [ ] **Step 5: Commit（探针仍在位）**

```bash
git add src/__tests__/spike-dropzone-probe.ts src/app-shell.ts docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md
git commit -m "test(spike): temporary dropzone probe for native file drag-in"
```

---

### Task 4: 收官——探针移除 + 决策定稿 + 重建装机

**Files:**
- Modify: `src/app-shell.ts`（移除临时挂载）
- Delete: `src/__tests__/spike-dropzone-probe.ts`
- Modify: `docs/superpowers/specs/2026-12-12-p2a-drag-spike-design.md`（状态节 + P2b 切片建议节）
- Modify: `docs/DESIGN-P1.md`（收官行；非 ASCII，用 edit 工具）

- [ ] **Step 1: 移除 dropzone 探针**

app-shell 删临时挂载（连同 SPIKE-PROBE 注释）；删除 spike-dropzone-probe.ts。grep `spike-dropzone` 全 src 归零。保留 Task 2 的 spike-drag-probe.test.ts（它是通过的观察记录，全量回归的一部分；P2b 再决定蒸馏或删）。

- [ ] **Step 2: 决策定稿**

spec 状态节改「已实现（spike 完成）」；新增「## 9. P2b 切片建议」：基于 Q1–Q5 结论定实现路线（HTML5 DnD 扩展 vs pointer 自绘）与切片切分建议（cherry-pick 拖拽 / 文件入暂存 / stash 拖拽 / reorder 的先后与依赖）。DESIGN-P1.md 补一行收官记录。

- [ ] **Step 3: 全量门禁**

Run: `npx.cmd web-test-runner`（366+1 文件全绿——spike 探针测试计入）；`npx.cmd tsc --noEmit`（0）；`npx.cmd eslint src/app-shell.ts src/__tests__/spike-drag-probe.test.ts`（0/0）。

- [ ] **Step 4: 重建 + 装机 + Commit + Push**

装机前查进程（有则告知）；`npm.cmd run tauri:build`（`Finished 2 bundles`）；`/S` 安装；时间戳核验 = 探针已移除的 HEAD。

```bash
git add src/app-shell.ts docs
git rm src/__tests__/spike-dropzone-probe.ts   # 若 Step 1 未单独提交
git commit -m "docs(spike): finalize findings and P2b slice recommendation"
git push
```

ledger 收官行：五问结论一览、提交清单、装机时间戳。