# v1.3 真实环境验收收据

日期：2026-12-05（Asia/Shanghai）。本收据只记录实际执行结果；受控适配器或 mock 结果不计入真实环境通过。

## 1. GitHub 真实链路

账号：`mylong227`。仓库：`mylong227/omniharness-app`（公开）。只读权限检查：`admin=true`、`push=true`、`pull=true`。`main` 分支保护接口返回 `404`，表示当前仓库未配置分支保护。

通过产品 `DeliveryService` / `CollaborationService` 执行真实闭环：

- 在短路径隔离工作树中运行受控任务、真实验证和候选集成。
- 连接真实 GitHub API，读取仓库权限。
- 推送真实 `omni-delivery/*` 分支并创建草稿 PR。
- 远端读取确认：PR `draft=true`、`state=open`、远端 head 与实际候选 SHA 一致。
- 执行 `pr.sync` 成功。
- 合并被正确拒绝：`Current commit, checks, independent approval and accepted candidate are required`。
- 随后关闭 PR、删除远端测试分支，并确认分支返回 `404`。

验收 PR：[#4](https://github.com/mylong227/omniharness-app/pull/4)。最终状态 `closed`、`merged=false`；head `d45c010d3b6a238fa4c44d06c972df6635474465`；`main` 仍为 `f180ef18fc7447dbc276deff2241f26910ceb1cc`。

本次还发现并修复 Git 2.29 不读取 `GIT_CONFIG_COUNT` 的认证兼容问题。修复使用临时 `GIT_ASKPASS` 从进程环境读取令牌，令牌不进入 argv 或帮助脚本文件，测试后删除临时目录。

## 2. TLS 成员入口

使用 Caddy 2.11.4 内部 CA 和独立成员网关做本机 TLS 反向代理验收：

- 无成员令牌：`401`。
- 跨站 Origin：`403`。
- 正确令牌与同源 Origin：`200`。
- 返回 snapshot 包含已认证成员身份。

测试结束后停止 Caddy/网关进程，并执行 `caddy untrust --cert ...root.crt` 移除内部根证书，输出确认已从 Windows 信任库卸载。此项证明 TLS 代理、成员鉴权和 Origin 保护链路；没有公网域名、真实局域网第二台机器或企业证书，因此不等价于完整跨机房部署。

## 3. Windows 安装与升级

1. 将安装包静默安装到独立短路径 `C:\oa\omni-installed-v13`，退出码 `0`。
2. 启动安装后的 `OmniHarness.exe` 真实 GUI 冒烟：退出码 `0`，`smoke-result.json` 8/8 通过（窗口、可见性、侧车 ready、UI origin、DOM 挂载、托盘、通知、深链协议）。
3. 用更新后的安装包覆盖安装同一目录，退出码 `0`，主程序时间戳从 `12:06:10` 更新为 `13:35:16`。
4. 升级后再次启动打包版 GUI 冒烟：退出码 `0`，结果文件更新时间变化，8/8 通过。
5. 运行安装目录自带卸载器，退出码 `0`，安装目录已删除。

安装/升级冒烟使用的功能等价候选为`74f0d5d5...`；提交后最终重建包带`4538ddfe`构建身份，SHA-256为`d7a2ebff2bbfeb7c1615ad6e2a01953deb1c02f56b4f405940e1a9156f8e72ca`。应用主程序、内核 CLI 和安装包仍未签名；侧车 Node 运行时有效且带时间戳。未签名是已声明的 Alpha 限制，不把关闭 SmartScreen/安全保护作为安装前提。

## 4. 真实模型付费验收

未执行。本机没有 `~/.attestkern/attestkern.json`，也没有 OpenAI/Anthropic/DeepSeek 等供应商 API 环境变量或可确认的付费模型凭据。没有使用 mock、Codex 登录或第三方代付冒充真实供应商账单。

因此供应商实际账单、延迟回执、价格误差和额外重试费用仍待具备对应账号后验收。

## 5. 结论

本轮已完成真实 GitHub、TLS 成员入口和 Windows 安装/升级/运行/卸载验收。剩余外部阻塞只有真实付费模型与供应商账单；公网多机器 TLS 需实际部署域名和证书环境。
