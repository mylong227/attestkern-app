# 模板化接入配置功能线深度 review 报告

- 日期：2026-12-17（23:12–23:27）
- 范围：并行开发后已提交的「标准模板 + 配置实例」重设计（提交 `7e52806`）
- 覆盖文件：
  - 服务端：`ProviderConfigService.ts`（273 行）、`ServerConfigStore.ts` 接入补丁与 `get()`、`ModelCatalogService.ts`（catalog / probe / configList / activePreset）、`ProviderPresets.ts`、`ConfigPersistKeys.ts`、`UserLevelConfigStore.ts`
  - 内核（只读核对）：`providerPresets.js`（resolve / byId / normalize）、`workspaceTrust.js`（filter）、`configValidation.js`（mergeConfigs / mergeLayer）
  - Web：`UseProviderConfigs.ts`（247 行）、`UseProviderCatalog.ts`、`ProviderConfigList.tsx`、`ProviderConfigModal.tsx`
  - 契约：`Statuses.ts`（PROVIDER_CONFIG_STATUS）、`ui/Models.ts`（ProviderTemplate / ProviderConfig）
  - 判据：`ProviderConfigRoundtrip.test.ts`、`ProviderTiles.test.tsx`、`ProviderTilesShots.test.ts`、`StatusParity.test.ts`、`IconPolicy.test.ts`、`I18nCoverage.test.ts`
- 方法：逐行精读 + 链路取证（add / delete / probe / setDefault / catalog 五条）+ 临时判据复现后转正式回归。

## 结论

发现 **1 个 P1（已修复）**、**1 个 P2（加固建议，未改）**、若干信息级观察。链路整体自洽，信任闸、fail-closed、打码口径均正确。

## P1（已修复）：删除配置实例后凭据从 get 视图复活

### 现象

`config.update({ deleteProviderConfig: 'pc-x-1' })` 后，落盘文件里 Key 已删（persistSecrets 整段写），但 `config.get()` 的 `providerKeys` 仍回传该实例（打码形态 `'****'`），运行时 `probe` / `enableProvider` 仍可能用已删凭据。

### 根因（三段链路）

1. `ProviderConfigService.remove()` 返回 `nextKeys`（删除了目标 id）作为整段 patch。
2. `ServerConfigStore.update()` 用 `ConfigError.mergeConfigs(this.overrides, patch)` 构造 `next`。内核 `mergeLayer()` 对**普通对象递归合并**（`configValidation.js:580`）：`providerKeys` 是对象 ⇒ patch 里删掉的键不会删除旧 overrides 里的值，凭据"复活"。
3. `replaceSections()` 只处理 `SECTION_REPLACE_KEYS`，该表不含 `providerKeys`/`providerPresets`。所以数组段 `providerPresets` 侥幸整体替换生效（删除可见），对象段 `providerKeys` 删除失效——表现为"列表里没了，但 Key 还在"。

原 `ProviderConfigRoundtrip` 的删除判据只断言**落盘文件**的 `providerKeys`，未断言 `config.get()` 运行时视图，故漏检。

### 修复

`src/apps/server/services/ServerConfigStore.ts`：

- 新增 `SERVICE_KEY_SEGMENTS = ['providerKeys', 'providerPresets']`，注明这两个段由特殊动作整段构造，按段替换而非深合并。
- `update()` 在 `replaceSections(next, patch)` 之后，对 `patch` 中出现的这两个键做整段赋值覆盖。

落盘侧无需改：`persist()` 把 `providerKeys` 排除出 settings，交给 `persistSecrets()` 整段写，本就正确。

### 判据

`tests/ProviderConfigRoundtrip.test.ts` 新增「删除带 Key 的实例：config.get 视图不得回传已删凭据（深合并复活回归）」，并在原删除判据补 `live.providerKeys` 断言。修复前临时判据复现失败（get 回传 `'****'`），修复后 6/6 通过。

## P2（加固建议，未改）：删除当前生效实例后顶层 apiKey/baseUrl/model 残留

### 现象

临时判据证实：`add → enableProvider(id) → deleteProviderConfig(id)` 之后，`config.get()` 的顶层 `apiKey`（`'****'`）、`baseUrl`、`modelAdapter`、`model` 仍保留已删实例的值。

### 根因

`applyEnableProvider()` 把实例凭据提升到顶层（`patch.apiKey = key`、`baseUrl`/`modelAdapter`/`model`），以便运行时 `resolveOverride()` 直接取顶层生效；但 delete 分支只清 `providerPresets`/`providerKeys` 两段，不清顶层。设计稿要求「删除后聊天菜单同步移除」——`catalog()` 的模型下拉已从 configList 派生，删除后确实同步移除；但运行时 `resolveOverride()` 仍可能用已删实例的端点/Key 发请求，形成幽灵配置。

### 未改理由

清理顶层需判断"顶层值是否来自被删实例"（`enableProvider` 未记录来源 id；用户也可能手配顶层 apiKey 恰好同值）。误清会改变运行时模型装配，需运行时取证，超出低风险修复边界。建议后续在 `enableProvider` 记录来源 id，删除时对账清除。

## 信息级观察（均非缺陷）

- `ProviderConfigService.add()` 的 `label` 未做长度/控制字符校验，内核 `requireText` 只要求非空；属展示层约束，不危害安全。
- `nextId()` 用 `Date.now().toString(36)`，同毫秒添加两条理论上撞 id，但 `useActionRunner` 的单飞 `busyId` 阻止了并发写，实际不触发。
- `add()` 把全部 presets（含手工预设）整段写回；与 `applyProviderKeyPatch` 的信任闸注释一致——`fileConfig()` 经 `WorkspaceTrust.filter({grant:false})`，`providerPresets`/`providerKeys` 均在 `AUTHORITY_SUMMARIES`，未信任工作区注入会被过滤，不构成跨工作区污染。
- `probe(id)` → `effectivePresets().filter(id)` 覆盖用户实例（内核 `resolve()` 追加新 id），`rememberProbe()` 写缓存 → `useProviderConfigs.probe()` 内 `refresh()` 重拉目录，链路自洽。
- 状态常量 `PROVIDER_CONFIG_STATUS` 已入 `StatusParity` 的 `FamilyValue`，裸字符串门禁通过；`ProviderConfigList` 的 `✕` 已换 `icon('x')`，`IconPolicy` 通过；新增文案的 `t()` 键在 en 分片齐备，`I18nCoverage` 通过。

## 验证

- `npm run typecheck` 五段：通过
- `npm run contracts:check`：143 方法 / 12 枚举一致
- `git diff --check`：无空白错误
- 相关判据 9 文件 / 29 测试全通过（含 ProviderConfigRoundtrip 6、ExportHostWiring 1、ToastSequence 3、GraphResumeController 8 等）
- 修复前 P1 用临时判据复现失败、修复后转正式判据通过

## 变更文件

- `src/apps/server/services/ServerConfigStore.ts`（+10：常量与整段覆盖）
- `tests/ProviderConfigRoundtrip.test.ts`（+22：P1 回归判据）
