# Tower Focus 布局片设计

状态：**已实现（待用户验收）**
日期：2026-12-12
前置：P1 全部收官（P1-1～P1-6，HEAD a2940fb）；P2a 拖拽 spike 挂起（设计/计划已就位，本片插入其后）

## 1. 背景与动机（用户原话转述）

对照 Tower 界面截图，用户指出 gitcraft 的核心体验差距：

> 「整体上可以说非常清晰，也非常专注，不像 gitcraft 一直展示硕大的图谱。
> 当我关注文件的修改内容时，tower 能用最大的篇幅展示出来，而 gitcraft 则始终缩在一个角落。」

已核实的现状（2026-12-12 侦察）：

- 默认落点 = **graph**（`app-shell.ts:994` `loadString('gitcraft-center-mode', 'graph')`），
  首次启动即面对图谱统治感；之后持久化记住上次模式。
- 详情 dock 在图谱**下方**（`.center-panel` 纵向 flex：graph-area + gn-detail-dock，
  高度持久化 `gn-detail-dock-height`，纵向 resize handle）。Tower 的详情列在**右侧**、
  全高、跟随选择。
- 左列导航树中 Remotes 是 History 的可展开子节点（`gn-left-panel.ts:408-422`），
  视觉上不独立；Tower 左列是「上 local / 下 remote」分区。
- WC 模式内部其实已有大篇幅 diff（文件表 40% + diff 60%，图谱隐藏）——组件齐全，
  缺的是组合方式、默认值与 dock 方位。**这是布局优先级问题，不是地基问题。**

## 2. 目标 / 非目标 / 反目标

**目标：**
1. 首次启动默认落点 = working-copy（首印象 =「我改了什么」）。
2. 详情 dock 从图谱下方搬到右侧全高列，详情跟随所选提交（Tower 式横向分屏）。
3. 左列 Remotes 独立分区（上 local / 下 remote 的视觉结构）。

**非目标：**
- 不碰 WC 视图内部（文件表/diff 列配比不动）。
- 不碰图谱渲染层（CanvasRenderer/hitTest 不动）。
- 不做 Tower 式 tab 侧栏重构（Working Copy/Commits/Branches tab 化是更大的片，
  未来若需要另立）。
- 不在左列新增「工作副本状态」展示（WC 已是中列默认，左列重复展示无收益）。
- stashes / pull-requests 模式行为不变（dock 在其下保持隐藏，与现状一致）。

**反目标：**
- 不删图谱、不缩小图谱——要历史时一键可达。
- 不引入「图谱永远折叠」之类的强制隐藏——dock 硬规则（挂载常在、display 切换、
  永不卸载）必须守住。

## 3. 方案（Approaches）

### 方案 A（选定）：dock = 中列的右侧全高兄弟节点

`.main-content`（flex row）从 `[left | center(纵向: 图谱+ dock)]` 改为
`[left | center | dock(右列)]`。dock 在 graph 模式可见，其余模式 display:none
（不卸载）。resize handle 从横向改纵向（水平拖动改宽度）。

- 优点：最贴近 Tower 的右列形态（全高、独立、跟随选择）；dock 生命周期简单
  （兄弟节点，与模式切换解耦）；WC/stashes/PR 模式下中列独占全宽。
- 代价：resize 语义翻转（高度→宽度），持久化键与测试要跟着改。

### 方案 B（否决）：dock 留在 center-panel 内部作右侧子列

graph 模式下 center-panel 改 flex row：`[graph-area | dock]`。
- 否决理由：右列高度被图谱区限制、不是 Tower 形态；center-panel 承载模式切换
  逻辑，dock 塞进去让四模式 CSS 分支更绕。

### 方案 C（否决，留作未来片）：Tower 式 tab 侧栏全量重构

左列改 tab 化导航（Working Copy/Commits/Branches），中列随 tab 切换。
- 否决理由：工程量大、动导航树信息架构；本片用户诉求（专注感）用 A + 默认落点
  调整即可达成。C 与本片不冲突，未来可叠加。

## 4. 三处改动的具体设计

### 4.1 默认落点 = working-copy

- `loadString('gitcraft-center-mode', 'graph')` → 回退值改 `'working-copy'`。
- 持久化行为不变：存量用户已存过模式值的，仍跟随其存储值（不强制迁移）；
  仅首次启动（无存储值）落点改变。
- 白名单钳制逻辑（CENTER_MODE_SET）不动。

### 4.2 dock 右移

- 模板：`gn-detail-dock` 从 `.center-panel` 内部移出，成为 `.main-content` 中
  center-panel 的右侧兄弟节点。
- 可见性：graph 模式显示；working-copy / stashes / pull-requests 模式
  `display: none`（沿用现有 `.center-hidden-graph` 语义的等价物——该规则现作用
  于 center-panel 内的 dock，移出后改为作用于右列容器）。**永不卸载**（dock 硬规则：
  监听器与状态存活）。
- resize：`resizing === 'dock'` 分支从「deltaY 改高度」改「deltaX 改宽度」；
  `resize-handle-v`（dock 处）改为纵向分隔条；`resizing-v`/`resizing-h` 类相应调整。
- 尺寸持久化：新键 `gn-detail-dock-width`（默认值建议 360px，min 240 / max 640，
  数值由实现者按现有视觉比例定）；旧键 `gn-detail-dock-height` 成为死键——
  按「接触即卫生」政策在收尾清理（读/写两侧同删）。
- dock 内部行为（选择跟随、详情渲染、dockFile 子列宽 `gn-dock-file-width`）不动。

### 4.3 左列 Remotes 独立分区

- 把 Remotes 的 `tree-child` 块（gn-left-panel.ts:408-422）从 History 可展开组内
  提出，作为导航树底部独立分区（与上方 local 区以分隔样式区分）。
- 折叠/展开状态、gn-remote-list 组件与事件不变——只动信息架构位置与视觉分组。
- 分区标题样式与现有 tree-node-header 一致（不新造视觉语言）。

## 5. 实现者自决项（无需再问用户）

- dock 默认宽度/min/max 的具体数值（按视觉比例）。
- 右列容器的类名与 CSS 组织（沿用现有 BEM 式命名风格）。
- 旧键 `gn-detail-dock-height` 的清理时机（本片收尾，读/写两侧同删）。
- 受影响的既有测试（app-shell-center-mode.test.ts 等）按新默认值/新方位更新断言，
  测试意图不变。

## 6. 约束（沿用全局）

- 零新增后端 Rust 命令（纯前端外壳手术）。
- dock 硬规则：永不派发 window 事件、挂载常在、条件 display 不卸载。
- 单模板位置规则：布局切换不拆模板。
- UI 文案英文；非 ASCII 文件只用 edit/write 工具。
- TDD：先红后绿；每任务末 typecheck + 变更文件 eslint 0/0。
- 收官：全量回归 0 败 + `Finished 2 bundles` + NSIS `/S` 装机 + 用户对照验收。
- 提交身份 GitCraft Dev <dev@gitcraft.local>，英文约定式提交。

## 7. 风险与缓解

| 风险 | 缓解 |
|---|---|
| 既有测试假定 graph 为默认/ dock 在下方 | 红绿流程会当场暴露；更新断言不改意图 |
| dock 移出后 dockFile 子列宽/内部 resize 联动异常 | dock 内部结构不动，只动外层方位；回归覆盖 |
| 存量用户存储值与新默认冲突 | 不迁移——存储值优先，只有无存储值者受默认变更影响 |
| 右列挤压中列最小宽（center-panel min-width 400px） | resize 边界沿用现有钳制模式，窄窗口时右列可拖至 min |

## 8. 验收标准

1. 全新安装（无存储值）启动 → 首屏为 working-copy 模式。
2. graph 模式 → 详情 dock 在右侧全高，选择提交 → 详情跟随；可水平拖动调宽并持久化。
3. WC/stashes/PR 模式 → 右列隐藏（不卸载），中列全宽。
4. 左列 → Remotes 为底部独立分区，local 在上。
5. 全量回归 0 败；装机版 = HEAD；用户对照 Tower 截图验收「专注感」。