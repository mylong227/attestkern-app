# ADR-0004：统一凭据句柄、插件运行时能力与发布供应链证据

- 状态：已接受（代码切片已落地；宿主接线项见“当前边界”）
- 日期：2026-12-18
- 关联计划：[长期架构定型计划](../ARCHITECTURE-FINALIZATION-PLAN.md)（W11）

## 背景

W11 要求解决三类长期风险：凭据分散在模型 Key、OIDC、webhook、Vault、GitHub 等消费点中且明文可能进入配置/日志/错误；插件权限只有安装期声明校验，缺少运行时授予、撤销与权限变更确认；发布物缺少可追溯的 SBOM/摘要/签名门禁证据。本仓已有 `VaultPort`/`CryptoVault`、`PermissionGate`、`PluginHostPermissions`、`SignatureInspector`、`SignatureVerdictPolicy` 与 `SigningConfig`，但彼此之间缺少统一的安全边界。

## 决策

1. 以 `SecretProvider` 作为领域获取凭据的唯一入口。其后端为 `SecretBackend` 窄端口：`OsCredentialBackend` 适配宿主提供的 `OsCredentialStore`，`VaultSecretBackend` 适配既有 `VaultPort`。`auto` 引用按 OS 凭据库 → Vault 顺序解析，`os:`/`vault:` 强制单一后端。
2. 领域与普通配置只保存非敏感 `SecretReference`，运行时只接收短期 `SecretHandle`。句柄明文存放于私有字段，元数据/`toJSON`/字符串/inspect 只暴露引用、后端与时间；TTL 到期或 `dispose()` 后立即拒绝 `use()`。后端错误统一吸收为固定文案，不透传可能携带凭据的底层消息。
3. 插件 manifest 的 `permissions` 仍是声明，但新增 `PluginCapabilityRegistry` 把声明升级为“声明 ∩ 授予 − 撤销”。未安装/未声明/已撤销的能力一律拒绝并审计；`revoke` 立即可见；升级若改变权限、网络域或文件范围，必须显式 `confirmCapabilityChange`，未确认保留旧授予。`network` 域与 `fileScopes` 作为额外白名单参与裁决，缺失即拒绝对应网络/文件访问。
4. `PluginHost` 在已安装插件加载后登记 manifest 声明，并对插件 RPC 分发路径执行每次调用的 `rpc.register` 判定：撤销后下一次调用返回 `forbidden` 且 `pluginRpcMethods()` 不再列出。文件/网络等其它能力的调用点由宿主在受控能力适配器处调用 `authorizeFile`/`authorizeNetwork`（见“当前边界”）。
5. 发布供应链新增 `SbomDocument`、`ArtifactDigestManifest` 与 `SupplyChainReleaseGate`。SBOM 从根 `package-lock.json` 生成 SPDX-2.3 形状的包与 `DEPENDS_ON` 关系；摘要清单逐文件 SHA-256；门禁固定 `requireSigned: true` 并调用既有 `SignatureVerdictPolicy.judge`，合并发布者、RFC3161 时间戳、路径一致性与来源信息要求。任何缺失/不通过都返回 `ok: false` 且不产生 evidence；`serializeEvidence` 对失败结果抛错。

## 当前边界（诚实登记）

- 业务后端目前没有内置的 Keychain/Credential Manager/Secret Service 绑定；`OsCredentialStore` 需由桌面主进程（如 `safeStorage` 桥接）或其它宿主注入后再接入 `SecretProvider`，未注入时 `auto` 只回退 Vault。
- 模型 Key、OIDC、webhook、GitHub 既有消费点仍按原路径工作，尚未全部迁移到 `SecretProvider`。本切片未改动这些消费者与组合根/契约文件；迁移需由组合根持有 `SecretProvider` 并在各消费点签发短期句柄。
- `PluginCapabilityRegistry` 是宿主侧能力裁决点，不是进程沙箱。内核 `PluginManager` 自身的 `PermissionGate` 仍在注册期校验 manifest；插件进程内直接 `import('node:fs')` 等绕过仍依赖内核 Worker/OS 沙箱与后续接线。`PluginHost.registerCapabilities` 仅覆盖启动加载与 Profile 激活路径；已在 Profile 中变化的能力声明未确认时保留旧授予且不阻断其它插件。
- SBOM 为 SPDX-like 最小清单（无文件级哈希、无源码扫描、许可证取自锁文件元数据），不是完整合规认证。发布证据门禁是纯库/helper，尚未插入 `PackArtifacts`/`ReleaseManifest`/`VerifySignature` 流水线或 `package.json` 脚本；`SignatureInspector.inspect` 产生的真实 `SignatureFacts` 须由流水线传入 `SupplyChainReleaseGate.evaluate`。桌面回滚到上一安装版本、更新通道与兼容版本执行仍由既有发布/更新流程负责。
- 仓库内未执行任何测试、类型检查或构建；行为判据已添加在 `tests/W11SecretProvider.test.ts`、`tests/W11PluginCapabilities.test.ts` 与 `tests/W11SupplyChainRelease.test.ts`，待获准后运行。

## 后果与验证

- 新增凭据消费点必须经 `SecretProvider` 获取句柄，不得把后端或明文放入可序列化对象；错误信息不得拼接 secret。
- 新增插件能力时需扩展 `PluginCapabilityManifest` 校验并确认宿主调用点执行了对应 `authorize*`。
- 发布签名门禁只能通过补齐真实签名事实与证书链来满足，不能通过配置关闭；证据包可用于审计制品、SBOM 摘要、来源信息与签名事实的对应关系。

## 验证（待执行）

- `tests/W11SecretProvider.test.ts`：凭据优先级/回退、引用校验、句柄脱敏与 TTL/释放、错误脱敏、删除双后端。
- `tests/W11PluginCapabilities.test.ts`：manifest fail-closed、未声明/撤销拒绝与审计、升级确认、网络/文件白名单边界。
- `tests/W11SupplyChainRelease.test.ts`：SBOM/摘要清单、缺签名/unsigned/untrusted/无时间戳/发布者或路径不符 fail-closed、通过时证据完整性。
