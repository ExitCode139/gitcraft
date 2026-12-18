# P3-c PR 详情中栏实施计划(list→detail 下钻 + provider 无关评论门面)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 落地 §7.6(Q-P3-3 裁决)「PR detail in center pane reusing provider comment drawer」:pull-requests 中栏从「只有列表、点击开浏览器」升级为「列表 → 详情下钻」;详情展示标题/编号/作者/分支/状态/描述正文,并带**扁平评论列表 + 发帖表单**(复用抽屉的 UX 语义,无回复线程模型);评论走新的 provider 无关门面。

**Architecture(侦察结论 `ses_d77efe04`):**
- 评论抽屉**不是独立元素** — 是 `UiProviderDialogBase.renderPrCommentDrawer`(:1421-1576)的 protected 渲染方法,与四个 provider 对话框深度耦合(abstract host 成员 8 个、账号 token、AI 状态)。整体提取风险大,本片**不动四个对话框**。
- 后端命令齐全但按 provider 分裂:`get_github_pr_comments`/`get_gitlab_mr_comment(s)`/`get_bitbucket_pr_comment(s)`/`get_ado_pr_comment` + 各 `add_*`;`pull-request.service.ts` 尚无 provider 无关的评论门面(list/detail/create/update 已有先例)。
- 详情数据:GitHub `get_pull_request` 富;其余三家 get 单条命令薄(列表形 + description)。`getPullRequestBody`(:475)已把四家 description 归一。
- 中栏模式 `'pull-requests'` 已存在(`CENTER_MODES` L264);详情按 graph 的 `openCommitOid` 先例做**模式内下钻**(列表隐藏、详情挂载、返回按钮),不加第五个 mode。

**Spec:** `docs/superpowers/specs/2026-12-17-p3-gap-inventory.md` §7.6 + Q-P3-3 裁决。

## Global Constraints

- 四个 provider 对话框与 `renderPrCommentDrawer` **零改动**(去重留作后续片;本片只新增门面与中栏组件)。
- `PrReviewComment` 形状(id/body/author/avatarUrl?/createdAt/filePath?/line?)以 base 文件导出为准;门面归一时**不发明字段**(缺失即 null/undefined,与 SidebarPullRequest.status 的「不发明」原则一致)。
- 行点击行为变更是**有意的**(浏览器 → 详情),`pull-request-sidebar.spec.ts` 里钉旧行为的断言随之更新;详情里保留 "View on <provider>" 开浏览器入口。
- 零 Rust 变更;英文 UI 文案;约定式提交;`GitCraft Dev <dev@gitcraft.local>`;显式 `git add`;followup-cleanup spec 永不入提交。
- 门禁:每 Task 相关单测文件绿 + 全量 `npm.cmd test` 0 failed(基线 6720)+ typecheck 0 + eslint 变更文件 0/0;push 前全量 e2e sweep(基线 1506);三步分离构建 + NSIS `/S` 静装。

## Review Focus

1. **门面 token 语义**:评论命令要账号 token。门面与 `listOpenPullRequests` 的 token 处理路径保持一致(实现时先读该函数怎么拿 token — 大概率经 account/provider 服务按 target.provider 解析),不引入第二套 token 逻辑。pin:门面单测断言透传 token 给对应命令。
2. **ADO 参数差异**:`add_ado_pr_comment` 用 `content` 且无 commitId;GitHub 用 body + 可选 commitId。门面参数取并集 `{ body, filePath?, line? }`,per-provider 映射各自消化差异。pin:四家 post 参数形状各一条单测。
3. **下钻与模式切换**:详情态(`openPrNumber`/选中 PR)必须在 `handleModeChange` 清空(与 openCommitOid 同规则);返回按钮只回列表不清数据。pin:shell 单测两条。
4. **详情组件的自足性**:`ui-pr-detail` 自己经 `detectPullRequestProvider`(有缓存)解析 target,不要求 shell 传;无 provider(理论不可达,列表本身有 provider 才有行)→ 显示错误态而非崩溃。pin:组件单测。
5. **评论刷新与竞态**:发帖成功后重新拉取;加载中禁二次提交(参照抽屉的 postingCommentForPr 语义);仓库切换重置(列表会随模式切换卸载,天然满足)。pin:组件单测。
6. **e2e 存量更新面**:先跑 `pull-request-sidebar.spec.ts` 找出行点击开浏览器的断言,行为变更后同步改,不留隐性红。

## File Structure

- **Modify** `src/services/pull-request.service.ts` — `getPrCommentsFor` / `postPrCommentFor` 门面(四 provider 分支,归一 PrReviewComment)。
- **Create** `src/ui/center/ui-pr-detail.ts` — 详情组件(header 元信息 + 正文 + 扁平评论列表 + 发帖表单 + loading/error/retry;"View on <provider>")。
- **Modify** `src/ui/sidebar/ui-pr-list.ts` — 行点击/Enter/Space 改发 `pr-detail-request`(bubbles, detail `{pr}`);保留锚点语义给 assistive tech。
- **Modify** `src/ui/chrome/ui-shell.ts` — pull-requests 面板内列表↔详情切换(`openPr` 状态)、返回按钮、mode-change 清空。
- **Create** `src/services/__tests__/pull-request-comments.test.ts` — 门面单测。
- **Create** `src/ui/center/__tests__/ui-pr-detail.test.ts` — 组件单测。
- **Modify** `src/ui/sidebar/__tests__/ui-pr-list.test.ts` — 行点击事件断言。
- **Modify** `src/__tests__/app-shell-center-mode.test.ts` 或 shell PR 相关测试 — 下钻/返回/清空。
- **Modify** `e2e/tests/pull-request-sidebar.spec.ts` + **Create** `e2e/tests/pr-detail.spec.ts`。

## 裁决记录(本计划,builder 级)

| # | 裁决 | 依据 |
|---|------|------|
| S5C-R1 | 「复用评论抽屉」= 复用其 **UX 语义**(扁平列表 + 单发帖表单、无回复线程),实现为新组件 + 新门面;**不**把 renderPrCommentDrawer 从 base 类抽出、四对话框零改动 | 侦察:抽屉与 abstract host/token/AI 状态深度耦合,提取是大重构且回归面覆盖四个对话框;Q-P3-3 的核心是用户在详情里能读/发评论,不是代码同一性 |
| S5C-R2 | 详情字段 = 四 provider **公共集**:标题/#编号/作者/源→目标分支/draft/status(列表已带)+ 正文(getPullRequestBody 归一);GitHub 富字段(mergeable 细节/labels/reviewers)不进本片 | 三家 get 命令薄;富字段是 per-provider UI 增量,做了就是四套渲染 — P3-c 不背 |
| S5C-R3 | 评论面板**不含** AI Review/Generate Fix(ui-ai-review-panel、AI Review Branch 按钮) | 裁决只锚定「comment drawer」的评论语义;AI 部分是抽屉的扩展功能,P3-c 范围外,留 P3-d 对齐片评估 |
| S5C-R4 | 行点击开详情(取代直接开浏览器);详情内 "View on <provider>" 按钮保留浏览器路径;`pull-request-sidebar.spec.ts` 旧断言同步更新 | Q-P3-3「PR detail in center pane」的直接读法;浏览器入口不丢失 |
| S5C-R5 | 发帖表单只含 body(扁平列表的 filePath/line 输入是**行内回复**场景的产物,详情发帖不需要);门面参数保留 filePath?/line? 以备后续 | 无回复线程模型 ⇒ 无行内定位输入;门面不锁死后续 |
| S5C-R6 | `ui-pr-detail` 自足:detectPullRequestProvider(repoPath)(缓存命中零成本)+ 列表传入的 `SidebarPullRequest` 做初始渲染数据,详情/评论异步加载 | 列表已有 target 但组件化传参会把 shell 变成中转;检测有缓存,自足路径更短 |

## 测试矩阵

**单元 — pull-request-comments.test.ts(新建):**

| # | 场景 | 期望 |
|---|------|------|
| 1 | github get → `get_github_pr_comments` | 命令名与参数(owner/repo/number/token) |
| 2 | gitlab/bitbucket/ado get | 各自命令名与参数(iid/workspace+slug/org+project+repo) |
| 3 | 归一 | 各家响应 → 统一 PrReviewComment[](id/body/author/createdAt;filePath/line 缺失即缺) |
| 4 | github post | `add_github_pr_comment` 收到 body(+token) |
| 5 | ado post | `add_ado_pr_comment` 收到 **content**(参数名映射) |
| 6 | 失败透传 | 命令 error → CommandResult error |

**单元 — ui-pr-detail.test.ts(新建):**

| # | 场景 | 期望 |
|---|------|------|
| 7 | 挂载 | 渲染标题/#编号/作者/分支/status(用传入 pr);正文异步出现(getPullRequestBody mock) |
| 8 | 评论列表 | 门面 mock 的评论渲染(作者、body、file:line 有则显示) |
| 9 | 发帖 | 填 body 提交 → postPrCommentFor 一次;成功后评论重新拉取 |
| 10 | 发帖失败 | 错误 toast、表单保留 |
| 11 | "View on <provider>" | openExternalUrl(pr.url) |
| 12 | 加载/错误态 | 正文加载失败 → 错误提示 + Retry |

**单元 — ui-pr-list.test.ts(追加):** 行点击/Enter → `pr-detail-request` 事件(detail.pr);不再直接 openExternalUrl。

**单元 — shell(追加):** 详情下钻(点行 → ui-pr-detail 挂载、列表隐藏)、返回按钮回列表、mode-change 清空详情态。

**e2e — pr-detail.spec.ts(新建)+ pull-request-sidebar.spec.ts(更新):** 行点击 → 详情在中心出现 → 正文/评论可见 → 发帖命令 → 返回列表 → View on provider 开浏览器。

## Tasks

### Task 1:provider 无关评论门面

- [ ] RED:pull-request-comments.test.ts(矩阵 1-6);跑确认失败。
- [ ] GREEN:pull-request.service.ts 加 `getPrCommentsFor`/`postPrCommentFor`(token 路径与 listOpenPullRequests 一致,先读它)。
- [ ] 门禁:文件绿 → 全量单测 → typecheck → eslint。
- [ ] 提交:`feat: provider-agnostic PR comment facade`。

### Task 2:ui-pr-detail 组件

- [ ] RED:ui-pr-detail.test.ts(矩阵 7-12);跑确认失败。
- [ ] GREEN:新组件(自足检测、公共集元信息、正文、扁平评论 + 发帖表单、View on provider)。
- [ ] 门禁:同上。
- [ ] 提交:`feat: PR detail view component with body and flat comments`。

### Task 3:列表行点击 → 中栏下钻接线

- [ ] RED:ui-pr-list 事件断言 + shell 下钻/返回/清空断言;跑确认失败。
- [ ] GREEN:ui-pr-list 发 `pr-detail-request`;shell pull-requests 面板列表↔详情切换 + 返回 + mode-change 清空。
- [ ] 门禁:同上。
- [ ] 提交:`feat: open PR details in the center pane from the PR list`。

### Task 4:e2e

- [ ] 新建 pr-detail.spec.ts;更新 pull-request-sidebar.spec.ts 行点击断言(先跑旧 spec 找出断言点)。
- [ ] 两 spec 全绿;typecheck + eslint。
- [ ] 提交:`test: e2e for the PR detail center view`。

### Task 5:全量门禁 + 构建 + 推送

- [ ] 全量单测 + typecheck + eslint;全量 e2e sweep(基线 1506 + 新增)。
- [ ] 三步构建(vite → cargo detached → `tauri bundle`)+ NSIS 哈希/静装。
- [ ] `git push origin master`;ledger 收尾。

## 验收标准(本片)

- pull-requests 中栏:行点击进详情(标题/作者/分支/status/正文/评论),可发评论,可返回,可开浏览器;mode 切换清空。
- 四对话框与抽屉零回归;门面四 provider 全通;全部门禁绿;每 Task 独立提交。