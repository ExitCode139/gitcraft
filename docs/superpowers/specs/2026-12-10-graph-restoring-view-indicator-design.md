# Graph "Restoring view" 指示器 — 设计文档

> 状态：待用户批准 · 2026-12-10 · 小改动（短设计）
> 关联：`2026-12-10-graph-per-repo-view-state-design.md`（方案 A + ca0d14f 边界修复）

## 意图与为什么

切回已访问的仓库 tab 时，若记忆滚动深度整体超出缓存已加载行（切走发生在 catch-up 中途），
画布会经历一段**空白窗口**：缓存同步渲染后视口落在无行区域，后台再验证
（`loadCommits({ background: true })` 的 IPC 往返）期间没有任何视觉反馈——大仓库冷走时
持续数秒，用户感知为"加载线程被挂起/死机"（2026-12-10 用户实测报告，经调查确认非死锁，
是设计语义 + 零反馈）。本设计给这段窗口加一个轻量指示，消除死机感。

## 目标 / 非目标 / 反目标

- **目标**：空白窗口期间底部显示 "Restoring view..."；链重启后无缝切换为既有
  "(X of Y)" 计数；clamp 回落或视口落回行上时指示消失。
- **非目标**：不改再验证/孤儿化/版本守卫架构；不改前台整图加载的全屏 overlay；
  不动分隔条拖拽的 chaseDeferred 机制（指示器在其挂起期间保持显示即为正确语义）。
- **反目标**：不引入新的 overlay 样式；不复制 Tower 任何文案/美术（Tower 无此指示器，
  文案为自拟英文）。

## 约束

- Lit 单 canvas 实例；响应式属性遵循现有 isLoading/isLoadingMore/isLoadingStats 模式。
- 测试基线：graph 套件 136、全量 7200、typecheck 零错误。
- UI 文案英文；法律红线（gitnado MIT 保留，Tower 素材零复制）。

## 方案取舍

- **A. 底部栏轻量指示（已选）**：复用现有 `.loading-indicator` 底部 spinner 条，
  文案 "Restoring view..."。用户已证明底部计数条是其观察加载状态的落点；
  Restoring → (X of Y) 连续体验自然；改动最小、无新样式。
- **B. 中央轻量 overlay**：更显眼，但与全屏 "Loading commits..." overlay 语义重叠
  （后者保留给前台整图加载），且需新增样式。未选。
- **C. 架构改动（再验证期间并行跑链）**：版本 bump 是孤儿化旧链的机制（ca0d14f 核心），
  改动回归风险大于收益。排除。

## 设计（builder 已定的实现决策）

### 状态

新增私有响应式属性 `isRestoringView = false`。

- **置位**：`willUpdate` 缓存分支——`applyCachedGraph` 之后，当
  `isViewportEntirelyBeyondLoaded()` 为 true（即现有 L1314 检查的 else 侧，
  保留记忆深度、不 clamp 的那一支）置 true。
- **复位**：仓库切换时（与 `isLoadingMore = false` 同区，L1222 附近）复位 false，
  防止跨仓库泄漏。
- 其余清除**不设显式钩子**：模板显示条件带实时守卫（见下），视口一旦落回行上
  指示自动隐藏；链重启后由 `!isLoadingMore` 守卫让位给 "(X of Y)"。

### 模板

底部 `.loading-indicator` 区域新增一个分支，显示条件：

```
isRestoringView && isViewportEntirelyBeyondLoaded() && !isLoadingMore && !isLoading
```

- 文案：`Restoring view...`（无计数——再验证期间尚未开始为缺口拉行）。
- 优先级：全屏 overlay（isLoading）> 底部 "(X of Y)"（isLoadingMore）> 本指示。
- 无障碍：与现有 `.loading-indicator` 保持一致（不加 role/aria；全屏 overlay 已有
  aria 注释说明画布 aria-label 承担播报）。

### 边角场景（均已由上述条件覆盖）

- **再验证失败/异常**：`clampScrollOntoLoadedRows` 使视口落回行上 → 实时守卫隐藏。
- **历史变更走全量重载**：`recoverViewportAfterReload`（L1828）接链或 clamp → 同上。
- **历史耗尽/有过滤器**：recover 走 clamp → 视口落回 → 隐藏。
- **分隔条拖拽挂起（chaseDeferred）**：`isLoadingMore` 未置位 → 指示保持显示，
  语义正确（仍在恢复、被挂起），拖拽结束链重启后让位。
- **窗口期内用户上滚至缓存行上**：`isViewportEntirelyBeyondLoaded()` 变 false →
  下一次滚动渲染即隐藏（无需滚动钩子）。

## 测试计划（TDD，先红后绿）

在 `gn-graph-canvas.test.ts` 现有缓存/切 tab 测试区扩展（复用 setupMultiRepoMocks、
renderSizedCanvas、scrollToRow、catchUpPageCalls、waitUntil）：

1. 深记忆位置（超出缓存行）切回 → 后台再验证挂起期间渲染 "Restoring view..."。
2. 再验证 unchanged → 链重启 → restoring 消失、"(X of Y)" 出现。
3. 再验证后 clamp 路径（历史耗尽/过滤器）→ restoring 消失、视口落回行上。
4. 历史变更 → 全量重载 → restoring 消失（接链或 clamp 接管）。
5. 仓库切换复位 → 标志不跨仓库泄漏。
6. 窗口期内滚动回缓存行上 → 指示隐藏。

验证链：graph 套件（136 + 新增）→ 全量（7200 + 新增）→ typecheck → 构建 + NSIS
覆盖安装（先告知用户关闭 gitcraft.exe）→ 用户真机验收。

## 交付

独立小切片：实现 + 测试 + 提交（fix/feat 前缀，GitCraft Dev 身份）+ 构建安装 +
用户验收；之后进入 S5b（P1-3 命令面板缓存 + P1-4 stage 去重，语义需重评）。