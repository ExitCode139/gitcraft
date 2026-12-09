# P1-S3a 图谱视觉三项 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 图谱三项视觉升级：① 泳道颜色系统化（16 色核心色板 + 黄金角生成扩展 + HEAD 泳道强化 + 悬停泳道聚焦）② 合并关系显式化（父线层级 + merge 双环 + 行内徽章）③ 行信息密度三档（紧凑/标准/富信息，工具栏切换 + 持久化）。

**Architecture:** 新共享色模块 `src/graph/branch-colors.ts`（渲染器/minimap/SVG 导出三处收敛）；`CanvasRenderer` 增加 `setHeadColorIndex` / `setFocusColorIndex` 两个绘制期调制 setter 与 `RenderConfig.density` 列推导；新模块 `src/graph/graph-density.ts`（档位常量 + 持久化）；`gn-graph-canvas` 工具栏加密度切换菜单，`setDensity` 完全复刻 `setZoom`（L973-1023）的重配置路径。零 Rust 改动，不动 `lane-assignment.ts`（colorIndex/isMerge 数据已有）。

**Tech Stack:** Lit 3 + TypeScript + web-test-runner（Chromium，真实 Canvas 2D）；i18n 走 `@lit/localize` runtime 模式。

**Spec:** `docs/superpowers/specs/2026-12-08-p1-s3-graph-optimization-design.md` v1.1（已批准；S3b 性能片不在本计划内，profile 后单独出计划）

## Global Constraints

- Windows PowerShell：一律 `npm.cmd` / `npx.cmd`（执行策略禁 .ps1）。
- TDD：每任务先红后绿；每任务独立提交；提交身份已配置（GitCraft Dev <dev@gitcraft.local>）；提交信息英文约定式前缀。
- **零 Rust 改动**；不动 `src/graph/lane-assignment.ts`（`LayoutNode.colorIndex`、`LayoutEdge.isMerge` 已提供全部所需数据）。
- 泳道色一律经 `branch-colors.ts` 共享函数或 `RenderTheme.laneColors`，**禁止**再出现 `laneColors[i % laneColors.length]` 散落写法；不硬编码颜色值。
- **新增 UI 文案全部走 `msg()`**（设计定稿裁决：档位名等密度 UI 文案入 i18n 三方集合）：改 `gn-graph-canvas.ts` 须加 `@localized()` 装饰器，跑 `localize:extract` + 补 `src/i18n/xliff/fr.xlf` 法语 + `localize:build`，并**同一提交**更新 `docs/localisation.md` 文件清单（`scripts/i18n-coverage.test.mjs` 契约会挂）。其余非密度新文案（若有）按图谱工具栏惯例用英文纯字面量。
- 渲染改动必须同步 hitbox：空间索引、selection、键盘导航、右键菜单（`e2e/tests/graph.spec.ts` 全量回归护栏）。
- 悬停聚焦只淡化**泳道列内图形**（边/节点/续史 stub），不动行文字（消息/统计/时间/引用 pill）；与搜索高亮（整行文字淡化 0.25）正交，不得叠加。
- 密度切换必须走 `setZoom` 同款重配置路径（virtualScroll.setConfig → renderer.setConfig → buildSpatialIndex → updateScrollContentSize → 锚定滚动 → markDirty/scheduleRender/requestUpdate）。
- graph-column 有界滚动（S1 遗留回归点）随密度/列变化复验：消息列最小宽度 160px 护栏（`MIN_MESSAGE_WIDTH`）不得被密度档破坏。

## Review Focus

- 配色方案切换（`data-graph-scheme`，5 套预设内联覆盖 `--color-branch-1..8`）→ 生成色随活动色板重算，不与核心色撞色相。（Task 1）
- 损坏/未知 `gitcraft-graph-density` localStorage 值 → 回落 `standard`，不白屏不抛错。（Task 5/6）
- 紧凑档 + 窄窗口 → 消息列不被挤没（`getMaxGraphColumnWidth` 在 stats/time 隐藏时的回退）。（Task 5）
- 悬停聚焦与搜索高亮同时生效 → 两个 alpha 调制互不污染。（Task 3）
- HEAD 泳道上的 merge 节点 → 外环不双绘（merge 环优先）。（Task 4）
- 滚动中切密度 → 视口锚定在原行附近，不跳顶。（Task 6）
- minimap / PNG / SVG 导出与屏幕泳道色一致（同一函数）。（Task 1）
- 富信息档作者列强制是**临时覆盖**：切回标准档恢复用户显隐开关原状，不永久改写设置。（Task 6）

---

### Task 1: 共享色模块 branch-colors + 三处调用点收敛

**Files:**
- Create: `src/graph/branch-colors.ts`
- Test: `src/graph/__tests__/branch-colors.test.ts`
- Modify: `src/graph/canvas-renderer.ts`（`getBranchColor` L2279-2281）
- Modify: `src/components/graph/gn-graph-canvas.ts`（minimap 点 L2249；SVG 导出 L3608、L3622）

**Interfaces:**
- Produces（后续任务沿用）:
  - `resolveBranchColor(colorIndex: number, laneColors: string[]): string`
    - `colorIndex < laneColors.length` → `laneColors[colorIndex]` 原样返回（现行为不变）。
    - 超出 → 生成 `hsl(h, s%, l%)` 字符串：s/l 取核心色板可解析色的**中位数**（零个可解析时回落 s=65、l=60）；色相 `h = (colorIndex × 137.508) % 360`，若与任一核心色相距 < 24° 则以黄金角逐步推进直到满足（上限 64 次，兜底取距核心色相最远的候选）。仅对**核心色板**做色相距约束（生成色之间不互查——黄金角色相间隔天然远离，且函数须保持 O(色板) 纯函数）。
    - 确定性：同 (colorIndex, 色板内容) 恒同色；色板数组引用变化（主题/方案切换后 `getThemeFromCSS()` 新建数组）但内容相同 → 同色。
    - 颜色解析：支持 `#rgb` / `#rrggbb`；解析失败的色板项跳过统计。内部 `WeakMap<string[]数组引用, Map<number, string>>` 缓存生成色（帧内逐节点调用命中缓存）。
- Consumes: 无（纯函数模块，不 import DOM）。

- [ ] **Step 1: 写失败测试** — 新建 `src/graph/__tests__/branch-colors.test.ts`：
  - `colorIndex < len` → 返回色板原值（16 色典型色板逐个验证）。
  - `colorIndex ≥ len` → 返回 `hsl(` 开头字符串；同输入两次调用相等；**内容相同的新数组**调用相等（确定性）。
  - 生成色色相与全部核心色相距 ≥ 24°（测试内自行解析 hsl 验证）。
  - 前 8 个生成色（index 16..23）两两色相不同。
  - 生成色 s/l 与色板中位数差 ≤ 5。
  - 色板含不可解析项（`'not-a-color'`）→ 不抛错、仍返回合法色。
  - `laneColors = []` → 不抛错（用回落 s/l 生成）。
  - `canvas-renderer.test.ts` 追加：`setTheme` 传入 2 色 laneColors，渲染 `colorIndex: 2` 节点 → strokeStyle 为 `hsl(` 开头而非 `undefined`（spy `ctx.stroke` 时读取 strokeStyle，模式参照现有 merge-edge-dashing 用例 L398-457 的 ctx spy 手法）。

- [ ] **Step 2: 跑测试确认失败** — `npx.cmd web-test-runner "src/graph/__tests__/branch-colors.test.ts" "src/graph/__tests__/canvas-renderer.test.ts"` → FAIL（模块不存在）

- [ ] **Step 3: 实现** — 写 `branch-colors.ts`（hex→HSL 解析、中位数、黄金角生成、WeakMap 缓存）；`canvas-renderer.ts` `getBranchColor` 改为 `return resolveBranchColor(colorIndex, this.theme.laneColors)`；`gn-graph-canvas.ts` L2249 改 `resolveBranchColor(node.colorIndex, theme.laneColors)`，L3608/L3622 同改（`edge.colorIndex` / 节点色）。

- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令 → PASS；回归 `npx.cmd web-test-runner "src/graph/__tests__/*.test.ts" "src/components/graph/__tests__/*.test.ts"` → 全绿（index<16 行为不变，现有用例不受扰）。

- [ ] **Step 5: 提交** — `git commit -m "feat(graph): shared branch color resolver with golden-angle extension"`

---

### Task 2: HEAD 泳道强化（边加粗 + 节点细环）

**Files:**
- Modify: `src/graph/canvas-renderer.ts`（新 setter + `renderEdges` L1176+ 线宽 + `renderNodes` L1257+ 外环）
- Modify: `src/components/graph/gn-graph-canvas.ts`（`applyLayout` L1920-1955 末尾接线）
- Test: `src/graph/__tests__/canvas-renderer.test.ts`（追加）
- Test: `src/components/graph/__tests__/gn-graph-canvas.test.ts`（追加）

**Interfaces:**
- Produces:
  - `CanvasRenderer.setHeadColorIndex(index: number | null): void` — 值变化时 `markDirty()`（仿 `setSelection` L524-537 的脏标记语义）。
  - 绘制规则（钉死）：`edge.colorIndex === headColorIndex` → `ctx.lineWidth = config.lineWidth + 1`；`node.colorIndex === headColorIndex` → 节点画完后追加细外环：`arc(x, y, radius + 2)`，strokeStyle=泳道色，lineWidth=1，globalAlpha=0.5，画完复位 alpha=1。`headColorIndex === null`（detached HEAD / head 不在已加载窗口）→ 无任何强化。
- Consumes: `gn-graph-canvas.getHeadOid()`（L1901，扫 `refsByCommit` 找 `isHead`）；`applyLayout()` 在 `this.layout` 就绪后计算：
  ```ts
  const headOid = this.getHeadOid();
  const headColorIndex = headOid !== undefined
    ? (this.layout.nodes.get(headOid)?.colorIndex ?? null)
    : null;
  this.renderer?.setHeadColorIndex(headColorIndex);
  ```
  放在 `applyLayout()` 内（全量重算与增量 append 共用此路径）。

- [ ] **Step 1: 写失败测试**
  - `canvas-renderer.test.ts` 追加 describe：造 3 节点 2 边布局（fixture 仿 L410-447），`setHeadColorIndex(0)` 后 render → 色 index 0 的边 `lineWidth` 比 `config.lineWidth` 大 1（spy 手法：`Object.defineProperty(ctx, 'lineWidth', …)` 记录赋值，或包一层 setter；其余边不变）；head 节点多出一次 `arc` 调用且半径 = radius+2（spy `ctx.arc` 收集参数）；`setHeadColorIndex(null)` → 无线宽提升、无额外 arc。
  - `gn-graph-canvas.test.ts` 追加：fixture 加载带 isHead 引用提交 → `CanvasRenderer.prototype.setHeadColorIndex` 被以 head 节点的 colorIndex 调用（before 钩子里 spy prototype，fixture 模式参照该文件现有 Tauri mock + 轮询等行渲染写法）；无 isHead 引用（detached）→ 以 `null` 调用。

- [ ] **Step 2: 跑测试确认失败** — `npx.cmd web-test-runner "src/graph/__tests__/canvas-renderer.test.ts" "src/components/graph/__tests__/gn-graph-canvas.test.ts"` → FAIL（setter 不存在）

- [ ] **Step 3: 实现** — 渲染器加字段 + setter + 两处绘制调制；组件 `applyLayout()` 末尾接线（上面代码块原样）。

- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令 → PASS；回归 `npx.cmd web-test-runner "src/components/graph/__tests__/*.test.ts"` → 全绿（选中/右键/键盘导航用例不受扰）。

- [ ] **Step 5: 提交** — `git commit -m "feat(graph): emphasize HEAD lane with thicker edges and node ring"`

---

### Task 3: 悬停泳道聚焦（其余泳道列淡化）

**Files:**
- Modify: `src/graph/canvas-renderer.ts`（新 setter + `renderEdges`/`renderNodes` 内按 colorIndex 调制 globalAlpha）
- Modify: `src/components/graph/gn-graph-canvas.ts`（`handleMouseMove` L2542+ 计算聚焦；`handleMouseLeave` L2711-2718 清除）
- Test: `src/graph/__tests__/canvas-renderer.test.ts`（追加）
- Test: `src/components/graph/__tests__/gn-graph-canvas-hover-focus.test.ts`（新建）

**Interfaces:**
- Produces:
  - `CanvasRenderer.setFocusColorIndex(index: number | null): void` — 同 Task 2 setter 语义。
  - 绘制规则（钉死）：`focusColorIndex !== null && 元素.colorIndex !== focusColorIndex` → 该**泳道列内图形**（边、节点含头像圆填充、`hasMissingParents` 续史 stub）以 `globalAlpha = 0.25` 绘制，逐元素绘制前设值、绘制后复位 1.0（与搜索高亮的行文字淡化互不干涉——搜索淡化作用于 L1276-1278/L1500-1502 的行绘制路径，聚焦只碰 `renderEdges`/`renderNodes`/stub 路径）。行文字（消息/作者/日期/统计/时间/引用 pill/头像 tooltip hitbox）**不受聚焦影响**。
- Consumes: 组件侧聚焦判定（钉死，复用现有 `hitTest` 结果，不新增逐节点遍历）：
  ```ts
  // handleMouseMove 内，hitTest(e) 之后：
  const column = this.getGraphColumn();               // L2379 现成
  const screenX = e.clientX - rect.left;
  const insideColumn = column !== null && isInsideGraphColumn(column, screenX);  // L24 已 import
  const focus = insideColumn && result.type === 'node' && result.node
    ? result.node.colorIndex
    : null;
  if (focus !== this.focusColorIndex) {
    this.focusColorIndex = focus;                     // 普通字段（非响应式，仿 zoomLevel）
    this.renderer?.setFocusColorIndex(focus);
    this.renderer?.markDirty();
    this.scheduleRender();
  }
  ```
  `handleMouseLeave` 追加 `this.focusColorIndex = null; this.renderer?.setFocusColorIndex(null);`（在现有 `setMultiSelection` 之前）。

- [ ] **Step 1: 写失败测试**
  - `canvas-renderer.test.ts` 追加：造 colorIndex 0/1 混合布局，`setFocusColorIndex(1)` render → colorIndex 0 的边/节点在 `ctx.stroke`/`ctx.fill` 调用瞬间 `globalAlpha === 0.25`（spy：包 `ctx.stroke`/`ctx.fill` 记录当时 alpha），colorIndex 1 的 alpha === 1；`setFocusColorIndex(null)` → 全部 1.0。stub（`hasMissingParents: true` 节点）同样受调制。
  - `gn-graph-canvas-hover-focus.test.ts` 新建（fixture 模式参照 `gn-graph-canvas.test.ts`：mock `__TAURI_INTERNALS__.invoke` 返回造提交 + 轮询等行渲染）：
    - mousemove 派发到泳道列内某节点坐标（坐标由布局推算：graph 列右缘向左数 lane）→ `setFocusColorIndex` 以该节点 colorIndex 被调（spy prototype）。
    - mousemove 派发到消息文字区（列外）→ 以 `null` 调用。
    - mouseleave → 以 `null` 调用。
    - 键盘导航/点击选中不受聚焦影响（选中后 context-menu 仍弹出——复用现有 context-menu 用例的最小路径）。

- [ ] **Step 2: 跑测试确认失败** — `npx.cmd web-test-runner "src/graph/__tests__/canvas-renderer.test.ts" "src/components/graph/__tests__/gn-graph-canvas-hover-focus.test.ts"` → FAIL（setter 不存在）

- [ ] **Step 3: 实现** — 渲染器 setter + 两处 alpha 调制；组件 mousemove/mouseleave 接线（上面代码块原样）。注意 `rect` 在 handleMouseMove 后段才计算——把 `getBoundingClientRect` 上提到 hitTest 之前复用，避免重复调用。

- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 命令 → PASS；回归 `npx.cmd web-test-runner "src/components/graph/__tests__/*.test.ts" "src/__tests__/app-shell-graph-multiselect.test.ts"` → 全绿。

- [ ] **Step 5: 提交** — `git commit -m "feat(graph): hover lane focus dims non-focused lanes in graph column"`

---

### Task 4: 合并关系显式化（父线收窄 + merge 双环 + 行内徽章）

**Files:**
- Modify: `src/graph/canvas-renderer.ts`（`renderEdges` 线宽公式；`renderNodes` merge 外环 + 与 Task 2 head 环的优先级；行渲染消息区徽章 L1560-1569）
- Test: `src/graph/__tests__/canvas-renderer.test.ts`（追加/扩展现有 merge-edge-dashing describe）

**Interfaces:**
- 绘制规则（钉死）：
  - **边线宽合成公式**（替换 Task 2 的线宽行）：`ctx.lineWidth = Math.max(1, config.lineWidth - (edge.isMerge ? 1 : 0)) + (isHeadEdge ? 1 : 0)`。虚线规则不变（`isMerge` 已虚线）。
  - **merge 双环**：`isMergeCommit`（`node.commit.parentIds.length > 1`，L1318 现成）→ 现有空心圆+粗描边之外追加外环 `arc(x, y, radius + 2)`、1px、泳道色、alpha 0.9。**与 head 环冲突裁决：merge 环优先，head 环节点若 isMerge 则不另绘 head 环**（Task 2 的外环代码加此守卫）。
  - **行内徽章**：merge 行消息前画 12×12 自绘合并符号（分支汇合：主干竖线 + 右侧曲线汇入，两段 `ctx` path，strokeStyle=泳道色，lineWidth 1.5，lineCap round），占据 `[messageColumnX, messageColumnX + 12]`；消息文字起点右移 16px（`messageColumnX + 16`），且 `availableMessageWidth -= 16` 后再走现有 `truncateToWidth`。非 merge 行行为不变。
- Consumes: `LayoutEdge.isMerge`（lane-assignment L63 已有）；`node.commit.parentIds`。**不动 lane-assignment**。

- [ ] **Step 1: 写失败测试** — `canvas-renderer.test.ts`：
  - 扩展 merge-edge-dashing describe：`config.lineWidth = 2` 时 merge 边 lineWidth === 1、第一父边 === 2；`setHeadColorIndex` 命中 head 边时 +1（与 merge 收窄叠加验证：head 边若是第一父边 → 3）。
  - merge 节点（parentIds 2 项）→ `ctx.arc` 收集到半径 radius+2 的调用；非 merge 节点无；merge 且 head 泳道 → 只有一圈 radius+2 外环（不双绘）。
  - 徽章：merge 行 `ctx.fillText` 消息的 x === messageColumnX + 16（spy 记录 fillText 参数；messageColumnX 由 fixture 布局推算，参照现有列布局用例的内部访问手法 `renderer as unknown as ColumnInternals`）；非 merge 行 x === messageColumnX；merge 行多出 ≥ 2 次 `ctx.stroke`（徽章两段 path）。

- [ ] **Step 2: 跑测试确认失败** — `npx.cmd web-test-runner "src/graph/__tests__/canvas-renderer.test.ts"` → FAIL

- [ ] **Step 3: 实现** — 按上面三条规则改 `renderEdges`/`renderNodes`/消息区；徽章绘制抽私有方法 `drawMergeBadge(x: number, y: number, size: number): void`（几何参数实现者自定，测试只钉 stroke 次数与 fillText 位移）。

- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 → PASS；回归 `npx.cmd web-test-runner "src/graph/__tests__/*.test.ts"` → 全绿。

- [ ] **Step 5: 提交** — `git commit -m "feat(graph): merge double ring, narrowed parent edges, inline merge badge"`

---

### Task 5: 密度模型 + 渲染器列推导

**Files:**
- Create: `src/graph/graph-density.ts`
- Test: `src/graph/__tests__/graph-density.test.ts`
- Modify: `src/graph/canvas-renderer.ts`（`RenderConfig` L22+ 加 `density` 字段；`DEFAULT_CONFIG` L137+ 加 `density: 'standard'`；`getRightColumnLayout` L750-796；消息列原点链 L1090-1105；header L1120-1158；行渲染 stats L1798-1828 / time L1830-1838 / 头像 L1290-1315）
- Test: `src/graph/__tests__/canvas-renderer.test.ts`（追加 density describe）

**Interfaces:**
- Produces:
  - `graph-density.ts`:
    ```ts
    export type GraphDensity = 'compact' | 'standard' | 'rich';
    export const DENSITY_ROW_HEIGHT: Record<GraphDensity, number> =
      { compact: 18, standard: 22, rich: 32 };
    export const GRAPH_DENSITY_STORAGE_KEY = 'gitcraft-graph-density';
    export function loadGraphDensity(): GraphDensity;   // try/catch；缺失/坏 JSON/未知值 → 'standard'
    export function saveGraphDensity(d: GraphDensity): void;  // try/catch 包裹
    ```
  - `RenderConfig.density: GraphDensity`（默认 `'standard'`；导出渲染器不传 → standard，现行为不变）。
  - 渲染器列推导（钉死）：
    - **compact**：无头像列空间、无 stats、无 time。`getRightColumnLayout` 返回 `timeColumnX: number | null`、`statsColumnX: number | null`（compact 时均 null），`messageRightEdge = canvasWidth - 24`；消息原点链去掉头像块：`graphRight + GRAPH_TO_AVATAR_GAP + refsColumnWidth + REFS_TO_MESSAGE_GAP`；header 跳过 `CHANGES`/`TIME`；行渲染跳过 stats/time/头像（compact 下即使 `showAvatars: true` 也不画头像圆填充）；`getMaxGraphColumnWidth` 在 stats 为 null 时以 `canvasWidth - rightPadding` 为右界回退。
    - **rich**：标准全列 + SHA 列 + 作者列强制。新增常量 `SHA_COLUMN_WIDTH = 62`、`SHA_TO_AVATAR_GAP = 8`；SHA 列位于 graph 列与头像列之间，消息原点链插入 `SHA_COLUMN_WIDTH + SHA_TO_AVATAR_GAP`；SHA 文本 = `node.oid.slice(0, 7)`，字体 `'11px ui-monospace, Consolas, monospace'`，fillStyle `theme.textColor`、globalAlpha 0.6、左对齐；header 加 `SHA`；`getRightColumnLayout` 中作者列生效条件改为 `this.config.density === 'rich' || this.config.showAuthorColumn`（**只影响渲染推导，不改用户开关值**）。
    - **standard**：现行为逐像素不变（现有全部测试即护栏）。
- Consumes: 无新数据——`LayoutNode.oid` 已有。

- [ ] **Step 1: 写失败测试**
  - `graph-density.test.ts` 新建：save/load 往返；键缺失 → 'standard'；坏 JSON（`'{'`）→ 'standard'；未知值（`'huge'`）→ 'standard'；`localStorage.setItem` 抛错时 save 不抛。
  - `canvas-renderer.test.ts` 追加 describe（fixture 仿 L410-447，spy `ctx.fillText` 记录文本+x）：
    - compact：header 无 `CHANGES`/`TIME`/`AUTHOR`；`COMMIT` 的 x 比 standard 配置小（头像块移除）；`showAvatars: true` 也不画头像（无对应 `drawImage`/arc 头像路径——以 fillText 集合断言即可）；stats/time 文本不出现。
    - rich：header 有 `SHA`；某节点行出现 `oid.slice(0,7)` 文本；`showAuthorColumn: false` 时作者名仍绘制（内部 `getRightColumnLayout` 直测：`authorColumnX !== null`）。
    - standard：`getRightColumnLayout` 返回值与改动前一致（time/stats 非 null）。

- [ ] **Step 2: 跑测试确认失败** — `npx.cmd web-test-runner "src/graph/__tests__/graph-density.test.ts" "src/graph/__tests__/canvas-renderer.test.ts"` → FAIL

- [ ] **Step 3: 实现** — 新模块 + `RenderConfig.density` + 渲染器三档推导（`getRightColumnLayout` 返回类型放宽为可 null，全部调用点加守卫：header、行渲染、`getMaxGraphColumnWidth`、组件 resize-handle 定位读取处）。

- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 → PASS；回归 `npx.cmd web-test-runner "src/graph/__tests__/*.test.ts"` → 全绿（standard 默认值保证既有渲染用例不动）。

- [ ] **Step 5: 提交** — `git commit -m "feat(graph): density tiers with column derivation in renderer"`

---

### Task 6: 组件接线 + 工具栏密度切换 + i18n 三方同步

**Files:**
- Modify: `src/components/graph/gn-graph-canvas.ts`（density 状态、`BASE_ROW_HEIGHT` L837、`setDensity`、工具栏 L4064+、Columns 菜单 L3861-3885、stats resize handle L3984、导出临时配置 `exportAsImage` L3560+、全部 setConfig 调用点 L988/L1139/L1154/L1162）
- Test: `src/components/graph/__tests__/gn-graph-canvas-density.test.ts`（新建）
- Modify: `src/i18n/xliff/fr.xlf`（extract 后补法语）
- Modify: `docs/localisation.md`（文件清单加 `gn-graph-canvas.ts` 条目）

**Interfaces:**
- Consumes: Task 5 的 `graph-density.ts` 全部导出；`setZoom`（L973-1023）作为重配置路径模板；`menuRightOffset` 菜单定位模式；`renderExportMenu`（L3845-3858）菜单标记模式。
- Produces（钉死）:
  - `private density: GraphDensity = loadGraphDensity()`（普通字段，仿 `zoomLevel` 非响应式；变更手动 `requestUpdate()`）。
  - `BASE_ROW_HEIGHT` 由静态 22 改为实例 getter `DENSITY_ROW_HEIGHT[this.density]`；`ROW_HEIGHT` 公式不变（`Math.round(BASE × zoomLevel)`）。
  - `public setDensity(d: GraphDensity): void`：同值早退；捕获 `previousScroll`/`previousRowHeight`；`saveGraphDensity`；`virtualScroll.setConfig({ rowHeight })`；`renderer.setConfig({ rowHeight, density })`；`buildSpatialIndex()`；`updateScrollContentSize()`；锚定滚动（`ratioY = ROW_HEIGHT / previousRowHeight`，逐行复刻 setZoom L1004-1015，含 `reconcileHorizontalScroll`）；`markDirty` + `scheduleRender` + `requestUpdate`。
  - 渲染器创建（L1159）与所有 `setConfig`/导出临时配置调用点补 `density: this.density`（PNG 导出继承当前档视觉）。
  - 工具栏：Export 按钮后追加 Density 按钮（图标自绘 SVG，title 走 msg）；点击开菜单 `showDensityMenu`（与 Columns/Branches/Export 菜单互斥，沿用现有互斥写法）；菜单 3 项（Compact/Standard/Rich），活动项带 ✓ 标记，点击 → `setDensity` + 关菜单；菜单容器用 `densityMenuRight = this.menuRightOffset(e)` 定位（视口钳制模式同现有菜单）。
  - Columns 菜单 Author 复选框：`.checked=${this.density === 'rich' || this.showAuthorColumn}`、`?disabled=${this.density === 'rich'}`、disabled 时 `title` 提示强制来源；Date 复选框不变。切档**不改写** `showAuthorColumn` 存储值。
  - stats resize handle：`density === 'compact'` 时隐藏（graph/refs handle 保留）。
  - i18n：`import { localized, msg } from '@lit/localize'` + 类加 `@localized()`；新文案 5 条全部 `msg()`：按钮 title `Row density`、菜单三项 `Compact`/`Standard`/`Rich`、Author 强制提示 `Forced by Rich density`。跑 `npm.cmd run localize:extract` → `src/i18n/xliff/fr.xlf` 补法语（建议：Densité des lignes / Compact / Standard / Rich / Imposé par la densité Rich）→ `npm.cmd run localize:build` → `docs/localisation.md` 清单加条目。

- [ ] **Step 1: 写失败测试** — 新建 `gn-graph-canvas-density.test.ts`（fixture 模式参照 `gn-graph-canvas.test.ts`：mock invoke + 轮询等行渲染）：
  - 初始：localStorage 无键 → ROW_HEIGHT 22×zoom；键为 `'rich'` → 32×zoom；坏值 `'huge'` → 22×zoom（组件正常渲染不抛）。
  - `setDensity('compact')` → `gitcraft-graph-density` 写入 `'compact'`；virtualScroll 与 renderer 收到新 rowHeight/density（spy `virtualScroll.setConfig`/`renderer.setConfig`，或经渲染行为断言：行距变窄）；`buildSpatialIndex` 后点击命中仍正确（点某行 → 选中该提交）。
  - 滚动锚定：置 scrollTop 到中部 → setDensity('rich') → scrollTop 变化比例符合 ratioY（或至少不离原行太远：±1 行容差断言）。
  - 工具栏：Density 按钮存在；点击 → 菜单 3 项渲染、活动项有标记；点 'Compact' → 菜单关闭 + 持久化 + ROW_HEIGHT 18×zoom。
  - Columns 菜单：density='rich' 时 Author 复选框 checked 且 disabled；切回 'standard' → 恢复用户开关原状（`showAuthorColumn` 存储值未被改写）。
  - i18n：`npm.cmd run test:contract` 通过（i18n-coverage 清单同步后）。

- [ ] **Step 2: 跑测试确认失败** — `npx.cmd web-test-runner "src/components/graph/__tests__/gn-graph-canvas-density.test.ts"` → FAIL

- [ ] **Step 3: 实现** — 按 Produces 清单逐项接线；i18n 三步命令按顺序跑完并核对 fr.xlf 条目与 bundle 产物。

- [ ] **Step 4: 跑测试确认通过** — 同 Step 2 → PASS；回归 `npx.cmd web-test-runner "src/components/graph/__tests__/*.test.ts"` + `npm.cmd run test:contract` → 全绿。

- [ ] **Step 5: 提交** — `git add -A; git commit -m "feat(graph): density switcher in toolbar with i18n and column menu override"`（localisation.md 与 fr.xlf 必须同提交）

---

### Task 7: 全量回归 + 文档状态 + 切片打包

**Files:**
- Modify: `docs/DESIGN-P1.md`（§7 加 S3a 实施状态节，格式参照 S2 节）

- [ ] **Step 1: 全量验证**（依序，任一红先修复再继续）：
  - `npm.cmd test` — 单测全量（基线 7090+，只增不减）
  - `npm.cmd run typecheck` — 0 错
  - `npm.cmd run test:contract` — 含 i18n-coverage
  - `npm.cmd run test:e2e` — 落盘日志后 `Select-String` 计数（基线 1688 passed / 3 skipped；exit code 可能因 webserver 收尾为 1，以日志计数为准）
  - 图谱专项复核：`npx.cmd playwright test e2e/tests/graph.spec.ts --config e2e/playwright.config.ts`

- [ ] **Step 2: 文档** — `docs/DESIGN-P1.md` §7 增补 S3a 实施状态（交付项、偏差记录——如有）；提交 `git commit -m "docs: P1-S3a graph visual slice status"`

- [ ] **Step 3: 切片打包**（交付用户验收）：
  - `Get-Process gitcraft` 确认无占用（有则先告知用户再关）
  - `$env:PATH = "$env:USERPROFILE\.cargo\bin;$env:LOCALAPPDATA\bin\NASM;" + $env:PATH; npm.cmd run tauri:build`（约 8 分钟；PowerShell 把 npm stderr 当 NativeCommandError 属无害假警报，以 `Finished 2 bundles` 判定成功）
  - 产物：`src-tauri\target\release\bundle\msi\GitCraft_0.1.0_x64_en-US.msi` + `nsis\GitCraft_0.1.0_x64-setup.exe`

- [ ] **Step 4: 冒烟清单交用户**（打包后随交付消息发出）：
  1. 多分支仓库（≥17 条分支线）：第 17 条起颜色不撞核心色板；切主题/配色方案颜色整体重算
  2. HEAD 泳道：边更粗 + 节点细环；detached HEAD 无强化
  3. 悬停泳道列：该 colorIndex 全亮、其余泳道淡化；移到消息区/移出恢复；与搜索高亮互不干扰
  4. merge 提交：双环 + 消息前合并徽章 + 被并枝边收窄虚线
  5. 密度切换：紧凑 18px（无头像/统计/时间）/ 标准 22px / 富信息 32px（+SHA+作者强制）；刷新后记忆；Columns 菜单 Author 在富信息档勾选且禁用、切回恢复
  6. minimap / PNG / SVG 导出颜色与屏幕一致
  7. 回归：选中/多选/右键菜单/键盘导航/缩放/minimap 拖拽/横向滚动条「N more」提示

---

## 偏差记录（执行时填写）

- （无）