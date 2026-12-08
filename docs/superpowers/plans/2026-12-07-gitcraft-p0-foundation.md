# GitCraft P0 底座落地实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 gitnado v1.1.5 落地为可构建、可启动、已完成品牌改名且砍掉内置本地 AI 的 gitcraft 仓库。

**Architecture:** 全量 fork（复制文件、不带历史）→ 基线构建验证 → 机械改名 + 品牌守卫测试 → 全栈砍除 local_inference/embedding 子系统 → 端到端冒烟。P1（布局 Tower 化）及之后阶段不在本计划内，P0 验收后单独规划。

**Tech Stack:** Tauri 2、Rust（git2/reqwest/tokio）、Lit/TypeScript、Vite、Playwright（e2e）、node --test（契约测试）。

**Spec:** `gitcraft/docs/DESIGN.md`（§3 底座、§4 UI 选型、§5 AI 路线、§6 改名清单、§9 风险）

## Global Constraints

- MIT 合规：LICENSE 原文保留，版权声明（Copyright (c) 2025 Ben Hegarty）不得删除；NOTICE/README 必须致谢上游 gitnado。
- 禁止引入任何 Tower 的图标/美术/文案原文（本计划不接触 Tower 资源）。
- 工具链门槛：Rust ≥ 1.95、Node ≥ 20、Windows 需 VS Build Tools（cl.exe/link.exe）。
- 平台：P0 只在 Windows 验证；代码不得引入 Windows-only 破坏（保持可移植）。
- 提交粒度：每个 Task 一个 commit，message 用 `feat:`/`chore:`/`refactor:` 前缀。
- 编码：所有文本文件保持 UTF-8（无 BOM）；批量替换一律用 node 脚本，禁用 PowerShell `Set-Content`（BOM 陷阱）。

## Review Focus

（规格暗示、但需任务测试钉住的最可能出问题的点）

1. 用户可见字符串残留 "Gitnado"（窗口标题/菜单/设置页）→ Task 3 的品牌守卫测试 + i18n 契约测试钉住。
2. 砍依赖后 Tauri 命令注册悬空，应用启动即崩 → Task 4 `cargo check`/`cargo test` + Task 5 启动冒烟钉住。
3. 设置页仍提供"下载本地模型"入口 → Task 4 前端清扫 + typecheck + Task 5 人工过一遍设置页。
4. 自动更新端点仍指向 gitnado.dev（用户会拉到上游更新或更新失败）→ Task 3 禁用 updater 配置钉住。
5. vendored-openssl 在 Windows 缺 nasm/perl 导致编译失败 → Task 1 前置检查钉住。
6. 复制污染（.git/node_modules/target 混入）→ Task 1 排除清单 + .gitignore 核查钉住。

---

### Task 1: 工具链预检 + 基线导入

**Files:**
- Create: `gitcraft/`（从 gitnado 复制的全部文件，排除清单见下）
- Test: 无（本任务产物是仓库快照）

**Interfaces:**
- Produces: `C:\Users\Edmond\Documents\默认项目\gitcraft` 内一个 `git init` 完成的仓库，含首个提交"import gitnado v1.1.5 snapshot"。

- [x] **Step 1: 检查工具链版本**

Run（PowerShell）:
```powershell
rustc --version; cargo --version; node --version; npm --version
```
Expected: rustc ≥ 1.95、node ≥ 20。若 rustc 过旧：`rustup update stable`。若缺失：报告用户，等待安装，不得跳过。

- [x] **Step 2: 检查 C 工具链与 openssl 前置**

Run:
```powershell
& "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
where.exe nasm; where.exe perl
```
Expected: vswhere 输出 VS 路径；nasm、perl 存在（git2 的 vendored-openssl 编译需要）。缺 nasm：`winget install nasm`；缺 perl：Git for Windows 自带（`C:\Program Files\Git\usr\bin`），加入 PATH 或用完整路径。**此步失败必须先解决，Task 2 的 cargo build 会因此失败。**

- [x] **Step 3: 复制 gitnado → gitcraft（排除清单）**

用 node 脚本（避免 PowerShell 编码/性能问题）复制，排除：
`.git`、`node_modules`、`dist`、`test-results`、`src-tauri\target`、`src-tauri\gen`、`.claude`。
**保留** `gitcraft\docs\DESIGN.md`（已存在，不得覆盖）；gitnado 的 `plan\`、`site\`、`.github\` 先复制进来，Task 3 删除。
Run 后验证：`gitcraft\package.json`、`gitcraft\src-tauri\Cargo.toml`、`gitcraft\src\app-shell.ts` 存在。

- [x] **Step 4: git init + 基线提交**

```powershell
cd C:\Users\Edmond\Documents\默认项目\gitcraft
git init
git add -A
git commit -m "chore: import gitnado v1.1.5 snapshot (MIT, Copyright (c) 2025 Ben Hegarty)"
```
Expected: 提交成功；`git status` 干净（.gitignore 已随复制带入，node_modules/target 不会入库——若入库说明 .gitignore 缺失，补上）。

---

### Task 2: 基线构建验证

**Files:**
- Modify: 无（只验证；若失败则修工具链环境，不改代码）

**Interfaces:**
- Consumes: Task 1 的仓库快照。
- Produces: 已验证"gitnado 原样能构建"的基线；`node_modules` 与 `src-tauri\target` 就位（后续任务的增量编译基础）。

- [x] **Step 1: 前端依赖安装 + 构建**

```powershell
cd C:\Users\Edmond\Documents\默认项目\gitcraft
npm install
npm run build
```
Expected: tsc + vite 构建零错误。失败则记录错误全文并修复（只允许环境性修复，如 node 版本）。

- [x] **Step 2: 后端基线编译（长耗时，后台跑）**

```powershell
cd C:\Users\Edmond\Documents\默认项目\gitcraft\src-tauri
cargo build 2>&1 | Tee-Object -FilePath ..\baseline-build.log
```
Expected: 编译成功（首次约 15–40 分钟）。若 vendored-openssl 报缺 nasm/perl → 回到 Task 1 Step 2。若报其他错误 → 记录全文报告用户。

- [x] **Step 3: 契约测试基线**

```powershell
cd C:\Users\Edmond\Documents\默认项目\gitcraft
npm run test:contract
```
Expected: 全部通过（记录通过数，作为 Task 3 改名后的对照基线）。

---

### Task 3: 品牌改名 + 品牌守卫测试

**Files:**
- Create: `scripts/branding.test.mjs`（品牌守卫测试）
- Create: `NOTICE`（上游致谢）
- Modify: `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`index.html`、`src/i18n/**`、`README.md`、`LICENSE`（追加衍生声明）
- Delete: `plan\`、`site\`、`.github\` 目录

**Interfaces:**
- Consumes: Task 2 基线（改名后所有契约测试必须仍绿）。
- Produces: 全库 `src\` 与 `src-tauri\src\` 内零 "gitnado" 残留（白名单除外）；`scripts/branding.test.mjs` 挂入 `npm run test:contract`，供 Task 5 终检复用。

- [x] **Step 1: 先写失败的品牌守卫测试**

Create `scripts/branding.test.mjs`（node:test 风格，对照同目录既有 `security-lock.test.mjs` 的写法）：
- 递归扫描 `src/` 与 `src-tauri/src/` 下所有 `.ts/.rs/.json/.html/.css` 文件；
- 断言不含正则 `/(?i)gitnado/`；
- 白名单：无（这两个目录不应有任何残留）；
- 另断言 `README.md` 与 `NOTICE` 含 "gitnado"（致谢必须存在）与 "gitcraft"。

- [x] **Step 2: 运行测试验证其失败**

Run: `node --test scripts/branding.test.mjs`
Expected: FAIL（当前大量文件含 gitnado）。

- [x] **Step 3: 全库机械改名（node 脚本）**

写一次性脚本 `scripts/rename-sweep.mjs`（跑完即删，不入库）：
- 遍历仓库文本文件（扩展名 `.ts .tsx .js .mjs .cjs .json .html .css .rs .toml .md .yml .yaml .plist`），跳过 `node_modules`、`target`、`dist`、`test-results`、`package-lock.json`、`Cargo.lock`、`docs/`；
- 按序替换：`Gitnado`→`GitCraft`、`GITNADO`→`GITCRAFT`、`gitnado`→`gitcraft`；
- 用 `fs.readFileSync(p,'utf8')` + `fs.writeFileSync(p,out,'utf8')`（无 BOM）；
- 输出每个被改文件清单备查。
- 特例人工处理（脚本跳过、手工改）：`LICENSE`（原文保留，仅在末尾追加一段 gitcraft 衍生声明与上游链接）；`README.md`（整体重写为 gitcraft 简介 + 上游致谢，不机械替换）。

- [x] **Step 4: 手工配置项**

- `src-tauri/Cargo.toml`：确认 `[package] name = "gitcraft"`、`[lib] name = "gitcraft_lib"`（sweep 后应已如此，核对即可）。
- `src-tauri/tauri.conf.json`：核对 productName/identifier/窗口标题；**禁用自动更新**（updater 端点置空或移除 `tauri-plugin-updater` 的端点配置；P4 再定 gitcraft 自己的更新通道）。
- `package.json`：确认 name/scripts 无 gitnado 残留；`homepage`/`repository` 字段删除或置空。
- 创建 `NOTICE`：一段文字注明本项目 derived from gitnado (Copyright (c) 2025 Ben Hegarty, MIT)，链接上游仓库。

- [x] **Step 5: 删除 gitnado 专属目录**

删除 `plan\`、`site\`、`.github\`（CI/营销/规划文档与 gitcraft 无关；上游同步策略见 DESIGN §2）。

- [x] **Step 6: 运行品牌守卫测试验证通过**

Run: `node --test scripts/branding.test.mjs`
Expected: PASS。若 FAIL，按报告文件清单逐个处理（多为生成物或漏网扩展名）。

- [x] **Step 7: 全量验证**

```powershell
npm run test:contract   # 含新 branding 测试 + i18n 覆盖等，须全绿且数量 ≥ Task 2 基线
npm run typecheck
npm run build
cd src-tauri; cargo check; cd ..
```
Expected: 全部零错误。`Cargo.lock`/`package-lock.json` 随构建自动更新。

> 执行注记：`cargo check` 被 llama-cpp-sys-2 的 libclang 缺失阻塞（该依赖 Task 4 移除），按裁决移至 Task 4 关卡执行；前端三项（contract/typecheck/build）已当场全绿。

- [x] **Step 8: Commit**

```bash
git add -A
git commit -m "feat: rebrand gitnado -> gitcraft, disable upstream updater, add branding guard test"
```

---

### Task 4: 砍除内置本地 AI（全栈）

**Files:**
- Delete（Rust）: `src-tauri/src/services/ai/local/`（gguf_engine/model_manager/model_registry/system_detect）、`src-tauri/src/services/ai/providers/local_inference.rs`、`src-tauri/src/services/embedding/`（onnx_engine/embedding_index/embedding_model/vector_store）、`src-tauri/src/commands/local_ai.rs`、`src-tauri/src/commands/embedding_index.rs`
- Delete（前端）: `src/services/local-ai.service.ts`、`src/services/embedding-index.service.ts`
- Modify（Rust）: `services/ai/mod.rs`、`services/ai/config.rs`、`services/ai/providers/mod.rs`、`services/mod.rs`、`commands/mod.rs`、`commands/ai.rs`、`commands/ai_explain.rs`、`services/security.rs`、`services/oauth.rs`、`services/ai/mcp/insight.rs`、`lib.rs`、`src-tauri/Cargo.toml`（删依赖：`llama-cpp-2`、`candle-core`、`candle-nn`、`candle-transformers`、`hf-hub`、`tokenizers`、`sqlite-vec`；`sysinfo` 仅当无其他使用方时删）
- Modify（前端）: `src/services/ai.service.ts`（AiProviderType 联合类型删 `'local_inference'`）、`src/services/tauri-api.ts`（删相关命令绑定）、设置页组件（删本地模型下载/管理 UI）、`src/__tests__/app-shell-multi-repo.test.ts`（删 embedding 断言）及 sweep 发现的其他引用
- Test: 既有 `cargo test` + `npm test`（契约 + web-test-runner）

**Interfaces:**
- Consumes: Task 3 改名后的仓库。
- Produces: `AiProviderType` 仅剩 `ollama | lm_studio | open_ai | anthropic | github_copilot | google_gemini`；无任何 `local_ai`/`embedding` Tauri 命令；后续 P4 的 CLI 代理 provider 在干净的 provider 枚举上扩展。

- [ ] **Step 1: 删 Rust 侧**

按 Files 清单删除文件/模块；从 `AiProviderType` 枚举删 `LocalInference` 变体；清掉 `match`/`invoke_handler` 注册/`mod` 声明中的引用。`cargo check` 驱动：每轮修到零错误为止（编译器会列出全部悬空引用，这是本步的"测试"）。

- [ ] **Step 2: 删 Cargo.toml 依赖并重新 check**

删上述依赖（含 `[target.'cfg(...)']` 里的 metal/cuda feature 行）；`cargo check` 零错误。若 `tokenizers`/`sysinfo` 被非 AI 代码使用，保留并记录。

- [ ] **Step 3: 删前端侧**

删两个 service 文件；`AiProviderType` 联合类型删 `'local_inference'`；删 `tauri-api.ts` 对应绑定；全 `src/` grep `local_inference|localInference|embedding|Embedding` 清扫（含设置页 UI、测试、mcp-snippets）；修复受影响的既有测试。

- [ ] **Step 4: 全量测试**

```powershell
cargo test --manifest-path src-tauri/Cargo.toml
npm run typecheck
npm test
```
Expected: 全部通过。`npm test` 数量 ≥ Task 2 基线减去被删测试数（记录差值）。

- [ ] **Step 5: Commit**

```bash
git add -A
git commit -m "refactor: remove bundled local AI inference and semantic search subsystem"
```

---

### Task 5: 端到端验证 + 冒烟

**Files:**
- Modify: 无（验证任务；发现问题回对应 Task 修）

**Interfaces:**
- Consumes: Task 1–4 全部产物。
- Produces: DESIGN §8 P0 验收达成："gitcraft 能启动、能开仓库、能提交"。

- [ ] **Step 1: 生产构建**

```powershell
npm run build
npm run tauri:build   # 或 tauri dev 快速验证
```
Expected: 构建成功，产出 `gitcraft.exe`（名称随 tauri.conf productName）。

- [ ] **Step 2: 启动冒烟（人工/半自动）**

启动应用，逐项核对：
1. 窗口标题为 GitCraft，无 Gitnado 字样；
2. 打开一个测试仓库（可用 `git init` 新建的临时仓库）；
3. 修改一个文件 → 在 UI 中暂存 → 提交成功；
4. 设置页：AI provider 列表无 "local inference/本地模型" 项，API provider（OpenAI/Anthropic 等）与 Ollama/LM Studio 仍在；
5. 设置页：无更新相关报错（updater 已禁用）。

- [ ] **Step 3: e2e 抽测（可选但推荐）**

```powershell
npm run test:e2e
```
Expected: 现有 e2e 通过（若 e2e 依赖 gitnado 特定选择器，sweep 已改名；失败项记录并修复或标记为 P1 债务）。

- [ ] **Step 4: 终检 + Commit**

```powershell
node --test scripts/branding.test.mjs   # 品牌守卫仍绿
git status   # 干净
```
如有修复则 `git commit -m "fix: ..."`；无则跳过。向用户报告 P0 验收结果，等待进入 P1 规划。

---

## 备注：后续阶段

P1（布局 Tower 化）、P2（拖拽+暂存）、P3（键盘流+专项 UI）、P4（CLI 代理 AI）各自单独出计划——P1 开工前需先做 gitnado 前端组件依赖测绘与 IPC 调用面审计（DESIGN §9 风险项）。