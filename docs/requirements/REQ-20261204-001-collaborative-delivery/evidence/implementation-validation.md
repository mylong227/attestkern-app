# v1.2 实施验证收据

日期：2026-12-04，Asia/Shanghai。此页记录实际运行，不以需求设计用例数代替通过数。

## 环境

- Windows；Git `2.29.1.windows.1`。
- 实际调用Node `24.22.1`及同一安装目录的npm `11.19.1`。PATH默认Node为`22.17.0`，低于项目引擎要求，未使用它运行本轮安装/验证。
- 根工程与desktop分别按已有锁文件执行`npm ci`，均退出0。未修改锁文件、依赖版本、registry、下载URL和构建脚本。
- 原始日志与每条命令的cwd、可执行文件、参数和退出码保存在工程外`project-temp-cache/omniharness-app/implementation-20261204/`。后续最终复跑记录追加在本页，不覆盖首轮失败。

## 已获得的阶段证据

| 原生命令 | 实际结果 | 证据含义 |
|---|---|---|
| `npm run typecheck` | 退出0，5段整链通过；后续变更仍需最终复跑 | 后端、Web、desktop、脚本、测试类型 |
| `npm run check:exports` | 退出0 | 新业务文件已被真实入口引用，没有用忽略配置隐藏新死代码 |
| 定向`web:test -- --project delivery tests/CollaborativeDelivery.test.ts` | 早期7项通过；增加子额度/损坏账本后8项通过；增加联合检查后曾失败，最终复跑另记 | 真Git与工作区、跨仓库合同、分仓库候选、验收、重启、旧接口共存；不能将早期结果套给后加用例 |
| 定向fast：PR/控制器/parity/i18n | 13项通过；后加返修分类链及旧清理复跑12项通过 | 响应丢失幂等、人工正文、过期head/target、合并核对、编辑版本、卸载及切换保护 |
| `npm run web:test -- --project fast`首轮 | 退出1；217文件通过、1文件失败，1081项通过、1项失败 | 旧`sessionPinned`清理临时目录出现EPERM；同环境定向复跑3项均通过。未改旧断言 |
| `npm run web:test -- --project delivery`首轮 | 退出1；35项通过、1项超时 | 旧环境准备/归档条件用例在180秒超时；未增加其时限，待与fast按原有组顺序复跑 |
| `npm run build` | 退出0 | 原构建脚本完成；Windows占用导致脚本采用已有逐文件同步回退，未关闭校验 |
| `npm run build:web` | 退出0 | Vite产出真实工作台和成员入口；不是静态草图替代实现 |

## 修复过的本地执行问题

1. 实际Git在217字符新worktree路径报`$GIT_DIR too big`，同仓库194字符路径通过。`core.longpaths`没有解决，试验性通用Git修改已撤回；仅新增命名空间缩短为`c/<24位hash>/`，旧路径不迁移。
2. 联合检查使用过长的双UUID临时目录时，Windows PowerShell `Add-Type`创建临时编译文件失败。保留原检查，缩短新增`j/`目录与尝试标识后复验；失败时交付保持需处理，未错误验收。
3. 根工程安装不包含独立desktop依赖，首次`typecheck`因此失败；核对Node/npm和安装记录，补跑原`npm --prefix desktop ci`退出0后，原类型检查整链通过。没有因此修改依赖或tsconfig。
4. 归档设计PNG/HTML后，原`docs:check`把非Markdown文件当目录扫描，实际报`ENOTDIR`。扫描器只调整为按目录项类型递归，保留全部Markdown链接及计数检查；修复后原命令退出0。

## 未执行的外部验收

- 真实付费模型及供应商账单对账。
- 通过新增产品PR功能对真实GitHub仓库执行推送、PR创建、评论或合并；PR验收使用受控HTTP适配器。本轮源码功能分支的Git推送属于代码交付，另行读回远端SHA确认。
- 跨机器TLS服务、成员浏览器人工操作、App视觉人工验收。
- Chrome组及独立深测工作流；本轮未启用，不将分段验证称为完整`npm run verify`通过。
- Windows签名安装包发行；当前Alpha未数字签名，非本期必需。

最终冻结检查结果如下；阶段失败保留在前文，未执行的外部验收仍保持未执行。

## 最终冻结本地检查

Node 24.22.1/npm 11.19.1，原工程目录，10项原生命令顺序执行，源码差异摘要在运行前后保持一致。整条本地检查链退出码为**0**。

| 实际命令 | 退出码 | 耗时（秒） |
|---|---:|---:|
| `npm run kernel:check` | 0 | 3.72 |
| `npm run docs:check` | 0 | 1.45 |
| `npm run typecheck` | 0 | 11.06 |
| `npm run check:exports` | 0 | 4.25 |
| `npm run web:test -- --project fast --project delivery` | 0 | 476.3 |
| `npm run build` | 0 | 5.06 |
| `npm run build:web` | 0 | 3.27 |
| `npm run smoke` | 0 | 6.31 |
| `npm run desktop:build` | 0 | 2.56 |
| `npm run desktop:test` | 0 | 4.92 |

**1123项测试全部通过**，覆盖fast与delivery两个项目，按仓库已有组顺序执行。此前旧临时目录清理错误和旧180秒超时在顺序复跑中均未复现，未更改原用例或时限。

回归期间新增两项保护用例的变动批次为1121通过/2失败，保留原始失败日志；权限拦截与失败SQLite租约释放修复后，两项独立通过，再由本次冻结整链全部通过。

机器可读的命令、退出码、日志摘要和源码摘要见[本地验证JSON](validation-local-v1.2.json)。完整日志仍在前述工程外缓存。**Chrome未运行，因此这不是完整`npm run verify`通过的声明。**
