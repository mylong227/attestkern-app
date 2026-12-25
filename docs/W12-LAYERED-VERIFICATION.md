# W12 分层验证与发布元数据（实现中；2026-12-18 定向验证已记录，整包未完成）

> 2026-12-25 实际验收增量（真实桌面/浏览器 GUI、安装包与升级尝试、W8 其余恢复、W10/W11 补验及仍需外部条件的缺口）见 [ACCEPTANCE-2026-12-25-W4-W12.md](ACCEPTANCE-2026-12-25-W4-W12.md)。下方正文为历史记录，不覆盖该文。

实现阶段的历史记录保留如下；2026-12-18 后续已运行全量类型检查、真实构建、定向测试、真实 serve 冒烟和 SQLite 升级/恢复。**没有运行安装或桌面安装包发布**。`docs/ARCHITECTURE-FINALIZATION-PLAN.md` 顶部为最新验证收据。
`npm run release:check:strict` 现通过（根单锁，0 个 deferred 项）；实际签名安装包、远端 CI 与真实桌面 GUI 验收仍独立记录，不能由严格元数据检查代替。

## 发布事实源

- 应用版本唯一协商源是 `config/release/release-metadata.json`；字段约束在相邻 JSON Schema。
- 当前版本为 `0.6.0-alpha.5`，根、web、desktop、contracts 与桌面更新通道共同指向这个版本。内核版本和核验的
  vendored tarball 路径在 metadata 中另列；内核仍是外部制品，不冒充应用业务代码。
- `.node-version`、工作流 Node 版本、根 `engines.node`、npm `packageManager` 由元数据校验。根、desktop 和 web
  的依赖声明不变；`desktop` 已加入根 workspaces，由根 `package-lock.json` 统一锁定。
- `scripts/UpdatePackageVersions.ts set <semver>` 只改发布版本字段；不再建议手工改 lock。检查在
  `scripts/CheckReleaseMetadata.ts`，把 SQL 迁移连续编号、最新版本、桌面 channel 与单向升级策略一起核验。
- `config/release/release-metadata.schema.json` 是随仓的结构合同；依赖无需为了校验器额外装 ajv。

## 单锁迁移（2026-12-23 已落地）

根 `workspaces` 含 `packages/contracts`、`web`、`desktop`；根 `package-lock.json` 的 desktop workspace 条目、electron/
electron-builder 等 hoist 依赖与三个本地 workspace link 已生成并核对，旧的 `desktop/package-lock.json` 已删除。
`release:check:strict` 通过（0 deferred）；knip 添加 desktop workspace 入口与工具依赖说明。`StagePackageLock.mts` 从单锁生成
生产 stage 清单/锁，移除 workspaces、devDependencies、脚本和前端 workspace link，已在临时 stage 以真实 npm ci 安装验证。
桌面工具脚本（build/smoke/pack/installer/bridge）优先查单锁根依赖并保留旧布局回退；单锁根安装后 `npm --prefix desktop run build/test`
可执行（桌面逻辑判据 58 条全部通过）。

原迁移步骤保留作审计记录：

1. 在根 `package.json` 的 `workspaces` 加入 `desktop`（同时保留 `packages/contracts` 和 `web`）。
2. 在仓库根运行 `npm install --package-lock-only --ignore-scripts` 生成单根锁，人工检查 desktop workspace、本地
   contracts 链接与所有 hoisted desktop 依赖及根现有版本冲突解决。
3. 在干净副本确认 `npm ci` 安装根依赖后无需第二次 desktop 安装；确认桌面脚本仍通过 `npm --prefix desktop`
   找到 Electron，不依赖 `desktop/node_modules` 独立安装。
4. 在同一验证放行后让桌面 `StageHarness.mts` 从单锁生成不带 `workspaces` 的最小 stage 清单/锁。**不能只删
   `workspaces` 字段**：`npm ci` 仍会核对锁中 desktop workspace 和其链接。需要删掉 staged manifest 的
   workspace 声明、裁剪锁顶层 workspace/hoist 链接并按 staged root 重新解析，或由 stage 流程重新生成最小锁；
   对生成的 `.desktop-stage/harness` 真跑安装、构建和打包校验。
5. 运行 `npm run release:check:strict`、`npm run arch:modules`、新 W12 判据、完整 `npm run verify` 和可选
   `W12_DESKTOP_PACKAGE=1 npm run verify:desktop-official`。这些是发布验收项，不能用单锁完成或本地临时安装代替；
   本文件不宣称整个 W12 发布验收完成。

## 分层命令

一份步骤目录是 `config/verification-layers.json`；`scripts/RunVerificationLayer.ts` 定位实际配置和脚本，拒绝未知
层、重复 step id、无超时步骤、不存在的配置或脚本。每次子步骤有独立 timeout；依赖构建按需进行并检查每步退出码。
不将普通步骤执行成功等同于正式发行或夜间长烤完成。
runner 自身导入带 TypeScript 参数属性的脚本，npm 脚本与 CI 调用统一带 `node --experimental-transform-types scripts/RunVerificationLayer.ts …`
（Node 默认 strip-only 模式会拒绝该语法；`npm run verify:*` 已封装该参数，直接调用请照此写法）。

| 层 | 命令 | 内容 |
| --- | --- | --- |
| static | `npm run verify:static` | AST 模块边界、内核边界、发布元数据、文档、六份类型检查、未使用导出 |
| fast | `npm run verify:fast` | 后端静态/协议/新 W12 判据、零浏览器 web 模型判据、已生成契约一致性 |
| integration | `npm run verify:integration` | 真 SQLite 迁移与备份恢复、嵌入 HTTP、错误/隔离、真实交付/迁移夹具 |
| process | `npm run verify:process` | 真多进程工作区/会话租约、错误生命周期、工作台交付/进程测试、serve 冒烟、桌面逻辑测试 |
| upgrade | `npm run verify:upgrade` | 最长置信的真实向前 SQLite 升级链、dry-run 只读、备份恢复、拒绝未来 schema |
| soak | `npm run verify:soak` | 真实逐周期打开/关闭 SQLite、重启恢复不重放、有界指标；`W12_SOAK=1` 才额外入列 24h 步骤 |
| web | `npm run verify:web` | 已有完整 web 项目套件，显式要求浏览器和原生内核；迁移未完成前暂不列进本地全层 |
| desktop-official | `W12_DESKTOP_PACKAGE=1 npm run verify:desktop-official` | Windows 桌面逻辑与真实安装包；正式包发布需签名证据 |

还有 `npm run verify:layers`（正式顺序，遵守 pending 迁移跳过标记）以及现有的 `npm run verify`（兼容保留）。
`test:contract`、`test:integration`、`test:process`、`test:upgrade`、`test:soak` 都映射真实步骤。

上游完整 web suite 仍由现有 `web:test` 与 `verify` 覆盖。分层 runner 在单锁迁移前省略 web 全层，不放行或伪造
全层结果。新脚本使用 TypeScript 7 的实际公共接口 `typescript/unstable/sync` 与 `typescript/unstable/ast`，不是
旧版 `createSourceFile`。

## 真正执行了什么

- 固化 `scripts/release/SoakRunner.ts`：真实存储、操作恢复及指标，bounded 默认 100 周期；定向单测已用 3 周期验证重开库、降级恢复不重放与有界指标；**未执行默认 100 周期或 24h**。
- `scripts/release/UpgradeVerifier.ts`：从真实最早 SQL 迁移构造库，演练升级、备份、恢复与未来 schema 拒绝；**已运行并通过**（schema 1→3，2 条迁移、dry-run 未改库、备份校验及未来 schema 拒绝）。不代表真实历史 N-2 安装包升级已验证。
- `tests/ReleaseMetadata.test.ts`、`tests/CheckModuleGraph.test.ts`、`tests/UpgradeSoak.test.ts`：源码级判据已写，
  已在 2026-12-18 定向运行并通过；真实构建/包预算另见计划顶部收据。
- CI 分层见 `.github/workflows/verify.yml`、`nightly.yml` 与可选非正式 `verify-unix.yml`；Windows 官方验证聚合闸真
  跑 `RunVerificationLayer.ts verify` 并保持桌面 GUI/打包手动，夜间长烤用显式 `W12_SOAK` 和专用 runner，不用普通
  GitHub runner 的几小时限制假称 24h 通过。所有 YAML 都只完成静态编写，**未由 GitHub 执行，不能声称 CI 已绿**。

升级说明：契约版本从 `0.0.0` 对齐为 `0.6.0-alpha.5`（包私有，不改依赖链接和包名）。回滚只需恢复发布文件和
版本字段；在锁生成前不要合并单锁 workspace 变更。数据迁移回滚使用迁移前备份，不用旧程序写新库。
