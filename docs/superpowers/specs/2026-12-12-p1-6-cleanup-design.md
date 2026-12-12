# P1-6 清理片设计（IPC 审计遗留清理 + 审查 polish）

状态：**已实现**（2026-12-12，全量回归 7294/7294；提交 7de85a4 / 9d0e212 / 51c868d / c38db4d；整片审查修复 e3d1030）
日期：2026-12-12
前置：P1-S5 全片收官（whole-branch review 通过，HEAD 4c2ab8b）

## 1. 背景

IPC 审计（DESIGN-P1.md §6 附录 A）的最后一项遗留工作：**P1-6 清理项**，
审计原文「择机」——S5 全片收官即该时机。审计结论：LRU 基建完备但利用率低，
存在 **2 个死缓存 + 1 个死批处理器**；另有后端死命令 `pty_list`（前端零调用）。

同时并入 S5 whole-branch review 遗留的 Minor #3（WC 行菜单贴窗口底时向下
溢出视口），同一装机批次了结。

## 2. 范围（四项，全部为删除/小修，零新功能）

### 2.1 删死缓存：fileContentCache + diffCache

- `src/services/cache.service.ts:147-155`：两个 `LRUCache` 导出删除。
- 同文件 `invalidateRepositoryCache`（:196-197）与 `clearAllCaches`（:208-209）
  中各自的 2 行接线删除。
- 其余缓存（commitStatsCache / commitSignatureCache / searchResultCache /
  trackedFilesCache）有真实消费者，**不动**。
- `cache.service.test.ts` 不引用这两个缓存，无需改测试。

### 2.2 删死批处理器：invokeCommands

- `src/services/tauri-api.ts:158-167`：函数与注释整体删除（零调用点）。
- `scripts/ipc-contract.mjs`：
  - `INVOKE_IDENTIFIERS` 删 `'invokeCommands'` 条目（:36）及其注释（:31-33）。
  - `DYNAMIC_ALLOWLIST` 的 tauri-api.ts `'command'` 条目（:48-53）：删除
    invokeCommands 后若仍被 `invokeCommand` 内部 `invoke(command, args)`
    真实命中则保留并改 reason 措辞；若变为死条目则删除（测试对死条目报错，
    以测试裁决为准）。
- `scripts/ipc-contract.test.mjs`：fixture 中 `invokeCommands([...])` 一行
  （:105）随提取面调整（换用其他动态形态或删除），期望值同步。

### 2.3 删后端死命令：pty_list

- `src-tauri/src/commands/pty.rs:69-73`：`pty_list` 命令删除。
- `src-tauri/src/lib.rs:892`：注册行删除。
- **保留**：`PtySessionInfo` 类型（pty_spawn 返回类型 + services/pty.rs 内部
  使用）与 `PtyRegistry::list()` 方法（services/pty.rs 4 处单测使用）。
- 「零新增 Rust 命令」规则管的是新增；删死命令正是本片本意。
- ipc-contract 的 informational 段（backend-only commands）少一行，非失败项。

### 2.4 WC 行菜单视口钳制（review Minor #3）

- `src/components/panels/gn-working-copy-view.ts`：行菜单 `position: fixed`
  锚定 ⋮ 按钮 `rect.right/rect.bottom`（:670），贴窗口底时向下溢出。
- 配方复用 gn-branch-list 的 `clampContextMenuToViewport`（:991-998）：
  渲染后把菜单盒钳进窗口（8px 安全边距），**直接写 DOM** 避免更新循环。
- 本组件现无 `updated()` 钩子，新增一个，仅在 `rowMenu` 非空时钳制。
- 钳制而非翻转：与既有先例（分支列表上下文菜单）行为一致，实现更简单。

## 3. 非范围

- P2 staging 工作（dock 文件预留的「Staging actions arrive in P2」）不动。
- 审计判定健康的部分（提交选中零 IPC、diff 打开 1 IPC、watcher 管线、
  blocking_git 线程模型、命令注册面）不动。
- 其余 LRU 缓存不动。

## 4. 验收标准

- TDD：每项删除前先有红/或确认死代码性质（纯删除项以全量回归 + 契约测试
  钉住；2.4 为行为修复，先红后绿）。
- 全量回归 0 败；typecheck 0；eslint 变更文件 0 错 0 警。
- ipc-contract 测试通过（前端命令数不变；backend 少 pty_list）。
- `cargo test` 编译过 + pty 相关单测过；`cargo menu` 契约 13/13。
- `npm.cmd run tauri:build` 判据 `Finished 2 bundles` + NSIS `/S` 装机
  （装机前查进程并告知）。