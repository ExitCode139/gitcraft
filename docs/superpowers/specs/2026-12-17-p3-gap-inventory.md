# P3 差距盘点:键盘流 + 专项 UI(2026-12-17)

> 依据 `docs/DESIGN.md` §7.4(键盘优先)、§7.6(专项 UI)、§8(P3 行)与 §11(P3 范围收缩裁决)。
> 盘点方式:两个只读探索代理分区侦察 + 人工核对;行号为盘点时实测。

## 0. 范围回顾

§8 P3:「快捷键体系、命令面板完善、交互式 rebase UI、blame/PR/冲突向导对齐」。
§11 已裁决:P3 从「新建专项 UI」收缩为「**键盘流体系 + 既有专项差距对齐**」,开工前先做本盘点。
§7.4 需求锚点:完整快捷键体系(对照 Tower:跳转面板、暂存/取消暂存、提交、推送、拉取、查找)、
Ctrl+K 类命令面板(模糊搜索命令/文件/分支/提交)、列表内键盘导航(上下选择、空格勾选、回车打开)。

## 1. 键盘流体系

### 1.1 已有(基础扎实)

- `src/services/keyboard.service.ts`:document 级单监听(:93)、combo 哈希派发(:491-593)、
  完整守卫链(overlay/input/contenteditable/组件局部让位/终端接管);vim 模式(:401-486);
  默认映射 `registerDefaultShortcuts`(:707-1018,由 ui-shell.ts:2379 注册)。
- **可定制 + 持久化**:`rebind/resetBinding/resetAllBindings`(:225-320)、localStorage
  `gitcraft-keyboard-settings`、冲突检测;编辑 UI `ui-keyboard-shortcuts-dialog.ts` 实时渲染
  `getAllBindings()`(零漂移);原生菜单加速器随 rebind 派生(`app-menu.service.ts:205`)。
- 组件局部键正确互补:commit-list(方向/jk/Ctrl+C SHA)、working-copy composer、diff-view
  hunk 导航(`[`/`]`、Alt+↑/↓)、sidebar `/` 过滤。
- e2e `keyboard.spec.ts` 已有约 12 类覆盖(palette、rebind 持久、vim、模态守卫等)。

### 1.2 差距(按感知度排序)

| # | 差距 | 现状 | 严重度 |
|---|------|------|--------|
| K1 | **no-op 绑定吞键**:Enter(`selectCommit`)与 Ctrl+Enter(`commit`)注册了空处理器却仍 `preventDefault()`(ui-shell.ts:2390,2393)——组合键被全局吞掉且无行为 | bug | 高(正确性) |
| K2 | **palette 快捷键提示硬编码**(`palette-commands.ts` 6 处 `Ctrl+R`/`Ctrl+⇧N` 等),不随用户 rebind——服务注释(:39-45)警告的漂移在 palette 复发 | drift | 高(一致性) |
| K3 | **无 per-file / per-hunk 暂存键**:`s`/`u` 是全列表 all-or-nothing;working-copy 行无 keydown;diff-view 有 hunk 导航无「stage hunk」键 | §7.4「暂存/取消暂存」未对齐 | 高(核心手感) |
| K4 | **无焦点循环键**:commit list / working copy / dock 之间无键盘焦点切换;Toggle Detail/Output Panel 仅 palette | Tower 键盘流缺一段 | 中 |
| K5 | **高频操作缺绑定**:amend、checkout 分支、create tag、stash apply/pop、discard、cherry-pick、undo/redo(注:Ctrl+Z 被 reflog 占用) | 逐个补默认绑定即可 | 中 |
| K6 | 自定义 action 的 `shortcut` 列是死字段(palette-commands.ts:730)——用户自定义动作无法接键线 | 死代码 | 低 |
| K7 | e2e 缺口:`s`/`u` 正向路径、Ctrl+Shift+F/P/U/N/S、Ctrl+B/`\`/Tab/1-9、Ctrl+Enter、vim `/`+`o` 未覆盖 | 补测 | 中 |
| K8 | 可达性:shortcuts 对话框无 `role="dialog"`/aria-modal/focus-trap,rebind 目标为纯鼠标 `<div>`,自定义态 `*` 无文本替代 | a11y | 中 |
| K9 | 帮助面不全:局部键(hunk 导航、Ctrl+C SHA、`/` 过滤)与 vim 完整键位(`/`、`o`、Ctrl+d/u)不在对话框 | 文档性 | 低 |

## 2. 专项 UI(§7.6 对齐)

### 2.1 交互式 rebase — 核心已达成

- 已有:`ui-interactive-rebase-dialog.ts`(DOM 拖拽排序 + pick/reword/edit/squash/fixup/drop 六动作 + reword 编辑 + autosquash + 预览/执行);后端命令面完整(`merge-rebase.ts:91-181`);e2e 13 用例。
- 差距:
  - **R1(中)**:进行中 rebase 的 todo 查看/编辑无 UI——`get_rebase_state/get_rebase_todo/update_rebase_todo` 三命令悬空,暂停态只有横幅 Continue/Skip/Abort,回不到 Tower 式 todo 界面。
  - R2(polish):对话框内排序仅鼠标,无键盘。
  - R3(polish):命令面板无入口。

### 2.2 Blame — 已达成

- 已有:`ui-blame-view.ts`(行级注释、按 commit 分组、`commit-click` → `revealCommitInGraph` 接线、commitOid 版本支持);e2e 在。
- 差距(均 polish):跳转即关闭 blame(非保留上下文);无列表键盘导航;无 palette 入口。

### 2.3 PR 面板 — **最大缺口(P3 主体工作量)**

- 已有:PR 列表 ×2(侧栏 `ui-pr-list.ts` + 中栏 pull-requests 模式);provider 对话框内评论抽屉(`ui-provider-dialog-base.ts:1429`,含 file:line 定位 + 发帖 + AI Review);GitHub 评论 API 已接。
- 差距:
  - **P1(blocker-ish)**:**无 PR 详情视图**——描述/变更文件/提交列表/checks/merge-close 全无;§7.6 白纸黑字要求「详情」,点击永远抛浏览器。
  - **P2(blocker-ish)**:评论无「线程」——`PrReviewComment`(providers.ts:319)无 parent/reply 字段;评论只能在 provider 集成对话框看,侧栏/中栏列表零评论入口。
  - P3(polish):`getPullRequestReviews`(providers.ts:329)零 UI 消费。
  - P4(polish):无 palette 入口。

### 2.4 冲突向导 — 达成度最高(甚至超出)

- 已有:`ui-merge-editor.ts`(Ours/Base/Theirs/Output 四 pane、segment 化防标记泄漏、逐块 Use Ours/Their/Both/Edit、whitespace 检测、AI 建议、外部合并工具)+ `ui-conflict-resolution-dialog.ts`(文件列表、导航、Mark Resolved、Complete/Abort/Skip、Alt+↑/↓)+ 双入口(横幅 + pull/push 冲突自动)。
- 差距(polish):C1 键盘仅 Alt+↑/↓(块级 accept/mark-resolved 无键);C2 无 picks undo/redo;C3 无 palette 入口(横幅已覆盖真实场景)。

### 2.5 命令面板

- 77 条静态命令(palette-commands.ts:82 + shell 追加 2)+ 动态 branch/file/commit/recent。
- **四个专项区域全部不可达**(rebase/blame/PR/冲突向导 grep 零命中)——补 4 条入口是低成本高感知收尾。

## 3. 建议的 P3 切片排序(待用户裁决)

| 序 | 切片 | 内容 | 依据 |
|---|------|------|------|
| 1 | **P3-a 键盘正确性批** | K1 修 no-op 吞键、K2 palette 提示随 rebind、K5 高频绑定(amend/checkout tag/stash-apply/discard/cherry-pick)、K7 补 e2e | 正确性 + 一致性优先;全部小改动 |
| 2 | **P3-b 暂存手感对齐** | K3 per-file/per-hunk 暂存键(working-copy 行选中模型 + diff-view stage-hunk 键)、K4 焦点循环 | §7.4 核心手感;依赖选中模型设计 |
| 3 | **P3-c PR 详情 + 评论线程** | P1 详情视图(描述/文件/提交/checks/merge-close)、P2 评论入口 + 线程模型、P3 reviews 消费 | §7.6 唯一 blocker;工作量最大,可再拆 |
| 4 | **P3-d 对齐收尾批** | R1 进行中 rebase todo UI、palette 四专项入口、C1 冲突向导键、K8 a11y、K9 帮助面 | polish 打包 |

## 4. 裁决记录(用户 2026-12-17/18 定稿)

| # | 裁决 | 内容 |
|---|------|------|
| Q-P3-1 | **切片顺序 = 建议顺序** | P3-a 键盘正确性批 → P3-b 暂存手感 → P3-c PR 详情+评论线程 → P3-d 对齐收尾 |
| Q-P3-2 | **单行选中 + 键作用选中行** | working-copy 上下键移动选中;「s/u」有选中时作用于选中文件,无选中时保持全量(向后兼容)。不引入多选 checkbox 模型 |
| Q-P3-3 | **中栏详情 + 复用 provider 评论抽屉** | pull-requests 模式内行点击从「开浏览器」改为开中栏详情(描述/文件/提交/checks/merge-close);评论复用 provider 抽屉(扁平列表)作入口,P3-c 不加回复串模型 |
| Q-P3-4 | **维持 Ctrl+Z=reflog** | undo/redo-last-action 用 Ctrl+Shift+Z / 备选系;reflog 绑定不动 |

## 5. 原开放问题存档

1. **Q-P3-1**:切片顺序是否按上表?(或 PR 详情优先——它是 §7.6 唯一白纸黑字缺口)
2. **Q-P3-2**:K3 per-file 暂存的选中模型——working-copy 列表是否引入多选(checkbox/空格勾选,对齐 §7.4「空格勾选」)?还是单行选中 + 键作用于选中行?
3. **Q-P3-3**:PR 详情的落点——中栏 pull-requests 模式内(行点击从「开浏览器」改为「开详情」)还是 dock/对话框?评论线程是 P3-c 内做,还是先做「侧栏评论入口」把 provider 抽屉复用过去(P2 降级版)?
4. **Q-P3-4**:Ctrl+Z=reflog 的既有裁决是否维持?(K5 的 undo/redo 键需要另择组合,如 Ctrl+Shift+Z)