# P2a 拖拽 spike 设计

状态：**已批准（用户，2026-12-12；因 Tower Focus 片插队延至 2026-12-13 执行）**
日期：2026-12-12
前置：P1 全部收官（P1-1～P1-6 落地，HEAD a2940fb）；P2 切片决策 = spike 先行（用户选定）

## 1. 背景与已知

DESIGN.md §7.2 把拖拽称为「Tower 的灵魂，优先级最高」；§9 风险项「Tauri 拖拽 API
能力未知」的对策是「P2 第一周做拖拽技术验证 spike」——本片即该 spike。

侦察已确认的现状（比 DESIGN 假设的多）：

- **webview 内同组件拖拽已验证**：gn-branch-list 分支→分支拖拽（merge / Alt+rebase、
  操作锁、冲突预测）在 WebView2 里工作正常。
- **通用基建在位**：`drag-drop.service.ts`（DragItem 服务、makeDraggable/makeDropZone）。
- **后端 hunk/行级暂存命令齐全**（stage_hunk 族 + stage_lines）——但那是 P2 暂存片的事，
  本片不碰。
- **图谱画布是 Canvas 2D 渲染**（gn-graph-canvas：CanvasRenderer + hitTest() 空间索引），
  不是 DOM 行——HTML5 `draggable` 属性对 canvas 内容天然无效。

## 2. 待验证的五个未知数

| # | 未知数 | 为什么要紧 |
|---|---|---|
| Q1 | **canvas 能否做拖拽源**：dragstart 从 canvas 元素触发，用 dragstart 时刻的坐标走 hitTest 解析出提交 | 拖提交→分支（cherry-pick）与拖提交→提交（reorder）都以此为源；若不行，备选 = 透明代理元素或纯 pointer 事件自绘拖拽 |
| Q2 | **原生文件拖入 WebView2**：从资源管理器拖文件进窗口，webview 是否收到带 Files 的 drop；Tauri 2 的窗口级拖拽事件是否与 HTML5 drop 冲突/被拦截 | WC 视图「拖文件入暂存组」的入口；Tauri 2 有窗口级 drag-drop 事件机制，与 HTML5 DnD 的交互是真实风险 |
| Q3 | **跨 shadow 边界落点**：从组件 A 的 shadow root 拖到组件 B（图谱→分支列表是真实场景），drop 是否触发、dataTransfer 是否可读 | 分支列表现有拖拽是**组件内**的；P2b 全是跨组件手势 |
| Q4 | **affordance 可行性**：落点高亮（dragover 加 CSS 类）、禁止态光标（dropEffect/effectAllowed）、自定义拖拽预览（setDragImage——canvas 可拿自身渲染做拖影） | Tower 式手感三件套（DESIGN §7.2 末行）；setDragImage 在 WebView2 的行为需实证 |
| Q5 | **reorder 后端能力盘点**：交互式 rebase 机制现状（rebase/squash_commits 等命令清单、有无 sequence/sequence editor 支持） | 拖提交排序依赖交互式 rebase；若后端缺口大，P2b 切片要把 reorder 后置或先补后端 |

## 3. spike 方法

- **程序化验证（Q1/Q3/Q4）**：web-test-runner 里写一次性探针测试——合成 DragEvent
  （`new DragEvent('dragstart', { dataTransfer: new DataTransfer() })`，Chromium 支持）
  + 真实组件挂载（gn-graph-canvas 或最小 canvas 替身 + gn-branch-list）。探针测试为
  **一次性证据**，不进 CI（验证平台行为，非产品行为）；结论蒸馏进决策文档。
- **手动验证（Q2）**：临时探针（app-shell 挂一个只记录 drop 的透明 dropzone，或独立
  最小页面）→ 构建装机 → 用户从资源管理器拖文件实测。合成 DataTransfer+File 可测
  处理器逻辑，但**测不了 WebView2 是否真的投递 OS 文件拖拽**——那只能手测。
- **静态盘点（Q5）**：grep 后端命令面 + git 子命令映射（git-command-format.ts），
  产出能力清单，不写码。

## 4. 产出

1. **决策文档**（并入本 spec 尾注或 DESIGN-P2 开篇）：Q1–Q5 逐项结论
   （可行 / 不可行+替代路线 / 需进一步手测），每项附证据（测试名/手测记录/命令清单）。
2. **P2b 切片建议**：基于结论定拖拽系统的实现路线（HTML5 DnD 扩展 vs pointer 事件
   自绘）与切片切分（cherry-pick 拖拽 / 文件入暂存 / stash 拖拽 / reorder 的先后）。
3. 探针代码：默认**丢弃**（一次性验证）；若某探针有长期价值（如跨 shadow 拖拽的
   回归防护），蒸馏成正式测试并入 P2b。

## 5. 非范围

- 不做任何生产拖拽功能（P2b 的事）。
- 不碰 hunk/行级暂存 UI（P2 暂存片）。
- 不动 gn-graph-canvas 渲染层（探针只读 hitTest/坐标，不改渲染）。

## 6. 验收标准

- Q1–Q5 每项有明确结论 + 证据；不确定的项写明「需手测」并给出方法。
- 程序化探针测试在本地跑过（结论以实跑输出为准）。
- Q2 手测有用户实测记录（拖入文件后 dropzone 收到/未收到 Files）。
- 决策文档经用户批准后，P2b 设计方可开工。

## 7. 用户参与点

仅 Q2：探针构建装机后，用户从资源管理器拖 1-2 个文件进窗口，回报结果。其余全部
程序化 + 静态。