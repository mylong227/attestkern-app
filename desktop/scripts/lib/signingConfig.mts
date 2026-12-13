/**
 * 代码签名配置解析（构建期单一真源，2026-11-29）。
 *
 * ## 为什么需要
 *
 * 2026-11-29 的出包日志里出现四行
 * `no code signing certificate configured, signing is skipped`——应用 exe、侧车 `node.exe`、
 * 内核 `attestkern-cli.exe`、安装包全部**静默未签名**。后果不是「要不要签名」的审美问题：
 *
 *   · Windows 首次运行会弹 SmartScreen「Windows 保护了你的电脑 → 更多信息 → 仍要运行」；
 *   · `app-update.yml` 没有 `publisherName`，electron-updater 不校验新安装包的发布者，
 *     更新通道可被同权限程序替换（未签名安装包的已知代价）。
 *
 * electron-builder 对「没配证书」只打一行 info 日志、继续出包，所以「有没有签」必须由
 * 本仓自己裁决：配置在这里解析一次、校验一次，向构建脚本输出**类型化事实**与
 * electron-builder CLI 覆盖参数；其余脚本不直读 env。
 *
 * ## 四条路线（详见 docs/RELEASE-SIGNING.md）
 *
 *   · `pfx`：CA 交付的 PFX 文件，走 electron-builder 原生
 *     `WIN_CSC_LINK`（或 `CSC_LINK`）+ `CSC_KEY_PASSWORD`，本类只做存在性检测；
 *   · `store`：证书装在本机 Windows 证书存储里（USB token / 云 HSM 虚拟卡——2023-06 起
 *     CA/B 要求私钥必须落在硬件模块，新签发的 OV/EV 证书基本只走这条路），按
 *     「Issued to」主题名匹配，翻成 `--config.win.signtoolOptions.certificateSubjectName`；
 *   · `azure`：Microsoft Artifact Signing（原名 Trusted Signing），凭据走 Azure Identity 的
 *     `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET`（EnvironmentCredential），
 *     账户三件套由本类翻成 `--config.win.azureSignOptions.*`；
 *   · `none`：显式不签（alpha 期现状）。
 *
 * `ATTESTKERN_SIGNING_REQUIRED=1` 把「不签」从默认放行改成**构建前阻断**——发布流程要求签名时，
 * 未签名产物直接产不出来，而不是产出来后在日志里留四行 skip。
 *
 * 安全口径：证书内容与口令**只经环境变量**流转，不进仓库、不进日志、不进错误信息；
 * 本类只记录「来源变量名」与「是否已设置」。
 */

/** 签名模式：不签 / PFX 文件 / 本机证书存储（token·云 HSM）/ Azure Artifact Signing。 */
export type SigningMode = 'none' | 'pfx' | 'store' | 'azure';

/** 只读环境变量视图（构造注入，便于判据注入假环境）。 */
export type EnvironmentSource = Readonly<Record<string, string | undefined>>;

/** Azure Trusted Signing 账户三件套（electron-builder `win.azureSignOptions` 的必填项）。 */
export interface AzureSigningAccount {
  /** 账户端点 URI（须与账户/证书配置文件同一区域）。 */
  readonly endpoint: string;
  /** 代码签名账户名。 */
  readonly accountName: string;
  /** 证书配置文件（Certificate Profile）名。 */
  readonly profileName: string;
}

/** 解析出的事实（不可变；业务只读，不重新解析 env）。 */
export interface SigningFacts {
  /** 解析后的模式。 */
  readonly mode: SigningMode;
  /** 发布是否要求签名（`ATTESTKERN_SIGNING_REQUIRED`）。 */
  readonly required: boolean;
  /** 证书发布者（证书 Subject 里的一段，也写进 `app-update.yml` 供更新校验）。 */
  readonly publisherName: string | null;
  /** Azure 账户三件套（非 azure 模式为 null）。 */
  readonly azure: AzureSigningAccount | null;
  /** PFX 凭据来源变量名（只记名字，不记内容；非 pfx 模式为 null）。 */
  readonly pfxLinkSource: string | null;
  /** PFX 口令是否已设置（布尔，不记内容）。 */
  readonly pfxPasswordConfigured: boolean;
  /** 证书存储里的匹配主题名（`signtool /n`，非 store 模式为 null）。 */
  readonly certificateSubject: string | null;
  /** Azure Identity 环境凭据是否齐备（三个 `AZURE_*` 都在）。 */
  readonly azureIdentityConfigured: boolean;
}

/** 凭据检测结果（`auto` 模式据此推断，显式模式据此校验）。 */
interface SigningSignals {
  /** 是否检测到 PFX 凭据（`WIN_CSC_LINK` / `CSC_LINK`）。 */
  readonly hasPfx: boolean;
  /** 证书存储里的匹配主题名（`ATTESTKERN_SIGNING_CERT_SUBJECT`）。 */
  readonly certificateSubject: string | null;
  /** Azure 账户字段齐备情况。 */
  readonly azureFields: {
    readonly account: AzureSigningAccount | null;
    readonly missing: readonly string[];
  };
}

/** 配置非法的统一前缀（判据与排障按这一句检索）。 */
const INVALID_PREFIX = '签名配置无效';

/**
 * 读一个环境变量并裁掉空白；空串等同于未设置。
 * @param env 只读环境视图。
 * @param name 变量名。
 * @returns 去空白后的值；未设置/空白为 null。
 */
function readEnv(env: EnvironmentSource, name: string): string | null {
  const raw = env[name];
  if (raw === undefined) return null;
  const value = raw.trim();
  return value === '' ? null : value;
}

/**
 * 取第一个非空环境变量。
 * @param env 只读环境视图。
 * @param names 变量名候选（按优先级）。
 * @returns `{ name, value }`；全部未设置为 null。
 */
function firstSet(
  env: EnvironmentSource,
  names: readonly string[],
): { readonly name: string; readonly value: string } | null {
  for (const name of names) {
    const value = readEnv(env, name);
    if (value !== null) return { name, value };
  }
  return null;
}

/**
 * 解析布尔开关（发布流水线用 0/1 与 true/false 两种写法都认）。
 * @param raw 原始值（已裁空白）；null 表示未设置。
 * @param name 变量名（错误信息用）。
 * @returns 布尔值。
 */
function parseFlag(raw: string | null, name: string): boolean {
  if (raw === null) return false;
  const normalized = raw.toLowerCase();
  if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  throw new Error(`${INVALID_PREFIX}：${name} 只接受 0/1（或 true/false），收到「${raw}」`);
}

/**
 * 代码签名配置：从环境变量解析一次、校验一次，向构建脚本输出事实与 CLI 覆盖参数。
 *
 * 不可变值对象：解析完成后只读，调用方不再触碰 env。
 */
export class SigningConfig {
  /** 环境变量名的单一来源（文档与错误信息都引用这里，禁止各处重复字面量）。 */
  public static readonly ENV = Object.freeze({
    /** 模式：`auto`（默认）/ `none` / `pfx` / `azure`。 */
    mode: 'ATTESTKERN_SIGNING_MODE',
    /** 发布是否要求签名：`1` 时未配置证书直接阻断构建。 */
    required: 'ATTESTKERN_SIGNING_REQUIRED',
    /** 证书发布者（写进 `app-update.yml`，更新包校验用）。 */
    publisher: 'ATTESTKERN_SIGNING_PUBLISHER',
    /** PFX 凭据（electron-builder 原生读取；桌面版优先 WIN_ 前缀）。 */
    pfxLink: 'WIN_CSC_LINK',
    /** PFX 凭据的通用名（electron-builder 原生读取）。 */
    pfxLinkFallback: 'CSC_LINK',
    /** PFX 口令（electron-builder 原生读取）。 */
    pfxPassword: 'WIN_CSC_KEY_PASSWORD',
    /** PFX 口令的通用名（electron-builder 原生读取）。 */
    pfxPasswordFallback: 'CSC_KEY_PASSWORD',
    /** 证书存储里的匹配主题名（USB token / 云 HSM 虚拟卡：证书已装进本机存储）。 */
    certSubject: 'ATTESTKERN_SIGNING_CERT_SUBJECT',
    /** Azure Trusted Signing 端点。 */
    azureEndpoint: 'ATTESTKERN_SIGNING_AZURE_ENDPOINT',
    /** Azure Trusted Signing 代码签名账户名。 */
    azureAccount: 'ATTESTKERN_SIGNING_AZURE_ACCOUNT',
    /** Azure Trusted Signing 证书配置文件。 */
    azureProfile: 'ATTESTKERN_SIGNING_AZURE_PROFILE',
    /** Azure Identity EnvironmentCredential 三件（electron-builder 侧读取，本类只做齐备性提示）。 */
    azureTenant: 'AZURE_TENANT_ID',
    /** 同上：客户端 id。 */
    azureClientId: 'AZURE_CLIENT_ID',
    /** 同上：客户端密钥。 */
    azureClientSecret: 'AZURE_CLIENT_SECRET',
  } as const);

  /** `auto` 的字面值（显式模式之外的默认）。 */
  private static readonly MODE_AUTO = 'auto';

  /** 允许的显式模式字面值。 */
  private static readonly EXPLICIT_MODES: readonly SigningMode[] = Object.freeze([
    'none',
    'pfx',
    'store',
    'azure',
  ]);

  private readonly facts: SigningFacts;

  private constructor(facts: SigningFacts) {
    this.facts = facts;
  }

  /**
   * 从环境变量解析并校验签名配置（非法即抛，不带病构建）。
   * @param env 只读环境视图（CI/本地均为 `process.env`）。
   * @returns 不可变配置。
   */
  public static fromEnv(env: EnvironmentSource): SigningConfig {
    const names = SigningConfig.ENV;
    const modeSetting = (readEnv(env, names.mode) ?? SigningConfig.MODE_AUTO).toLowerCase();
    const required = parseFlag(readEnv(env, names.required), names.required);
    const pfxLink = firstSet(env, [names.pfxLink, names.pfxLinkFallback]);
    const pfxPassword = firstSet(env, [names.pfxPassword, names.pfxPasswordFallback]);
    const certificateSubject = readEnv(env, names.certSubject);
    const azureFields = SigningConfig.readAzureFields(env);
    const signals: SigningSignals = {
      hasPfx: pfxLink !== null,
      certificateSubject,
      azureFields,
    };
    const mode = SigningConfig.resolveMode(modeSetting, signals);
    const publisherName = readEnv(env, names.publisher);
    SigningConfig.assertPublisher(mode, publisherName);
    return new SigningConfig(
      Object.freeze({
        mode,
        required,
        publisherName,
        azure: mode === 'azure' ? azureFields.account : null,
        pfxLinkSource: mode === 'pfx' && pfxLink !== null ? pfxLink.name : null,
        pfxPasswordConfigured: mode === 'pfx' && pfxPassword !== null,
        certificateSubject: mode === 'store' ? certificateSubject : null,
        azureIdentityConfigured: SigningConfig.hasAll(env, [
          names.azureTenant,
          names.azureClientId,
          names.azureClientSecret,
        ]),
      }),
    );
  }

  /** Azure 账户三件套字段数（`missing` 的互补计数）。 */
  private static readonly AZURE_FIELD_COUNT = 3;

  /**
   * 读 Azure 账户三件套，并给出缺失项（用于定点报错）。
   * @param env 只读环境视图。
   * @returns 账户对象（齐备时）+ 缺失变量名列表。
   */
  private static readAzureFields(env: EnvironmentSource): {
    readonly account: AzureSigningAccount | null;
    readonly missing: readonly string[];
  } {
    const names = SigningConfig.ENV;
    const endpoint = readEnv(env, names.azureEndpoint);
    const accountName = readEnv(env, names.azureAccount);
    const profileName = readEnv(env, names.azureProfile);
    const missing: string[] = [];
    if (endpoint === null) missing.push(names.azureEndpoint);
    if (accountName === null) missing.push(names.azureAccount);
    if (profileName === null) missing.push(names.azureProfile);
    const complete = endpoint !== null && accountName !== null && profileName !== null;
    return {
      account: complete ? Object.freeze({ endpoint, accountName, profileName }) : null,
      missing: Object.freeze(missing),
    };
  }

  /**
   * 判定 `hasAll` 全部变量齐备。
   * @param env 只读环境视图。
   * @param names 变量名。
   * @returns 是否都非空。
   */
  private static hasAll(env: EnvironmentSource, names: readonly string[]): boolean {
    return names.every((name) => readEnv(env, name) !== null);
  }

  /**
   * 解析最终模式：`auto` 按凭据推断，显式模式按声明校验。
   * @param setting 规范化后的模式字面值。
   * @param signals 三类凭据的检测结果。
   * @returns 解析后的模式。
   */
  private static resolveMode(setting: string, signals: SigningSignals): SigningMode {
    const names = SigningConfig.ENV;
    const azureDetected = signals.azureFields.missing.length < SigningConfig.AZURE_FIELD_COUNT;
    const detected = [
      signals.hasPfx ? `${names.pfxLink}` : null,
      signals.certificateSubject !== null ? `${names.certSubject}` : null,
      azureDetected ? `${names.azureEndpoint}` : null,
    ].filter((item): item is string => item !== null);
    if (setting === SigningConfig.MODE_AUTO) {
      if (detected.length > 1) {
        throw new Error(
          `${INVALID_PREFIX}：同时检测到多套签名凭据（${detected.join(' / ')}），无法自动判断；` +
            `请显式设置 ${names.mode}=${SigningConfig.EXPLICIT_MODES.join('|')}`,
        );
      }
      if (signals.hasPfx) return 'pfx';
      if (signals.certificateSubject !== null) return 'store';
      if (azureDetected) return SigningConfig.requireCompleteAzure(signals.azureFields);
      return 'none';
    }
    const explicit = SigningConfig.EXPLICIT_MODES.find((item) => item === setting);
    if (explicit === undefined) {
      throw new Error(
        `${INVALID_PREFIX}：${names.mode} 只接受 ${SigningConfig.MODE_AUTO} / ` +
          `${SigningConfig.EXPLICIT_MODES.join(' / ')}，收到「${setting}」`,
      );
    }
    if (explicit === 'pfx' && !signals.hasPfx) {
      throw new Error(
        `${INVALID_PREFIX}：${names.mode}=pfx 但 ${names.pfxLink} / ${names.pfxLinkFallback} 未设置`,
      );
    }
    if (explicit === 'store' && signals.certificateSubject === null) {
      throw new Error(
        `${INVALID_PREFIX}：${names.mode}=store 但 ${names.certSubject} 未设置（填证书「Issued to」）`,
      );
    }
    if (explicit === 'azure') return SigningConfig.requireCompleteAzure(signals.azureFields);
    return explicit;
  }

  /**
   * Azure 账户字段齐备性断言（缺哪个报哪个）。
   * @param azureFields Azure 字段解析结果。
   * @returns `azure`。
   */
  private static requireCompleteAzure(azureFields: {
    readonly account: AzureSigningAccount | null;
    readonly missing: readonly string[];
  }): SigningMode {
    if (azureFields.account === null) {
      throw new Error(
        `${INVALID_PREFIX}：Azure Artifact Signing 还缺 ${azureFields.missing.join(' / ')}`,
      );
    }
    return 'azure';
  }

  /**
   * 发布者断言：签名产物必须声明发布者，否则更新包无法校验发布者一致性。
   * @param mode 解析后的模式。
   * @param publisherName 发布者（可能缺省）。
   */
  private static assertPublisher(mode: SigningMode, publisherName: string | null): void {
    if (mode === 'none' || publisherName !== null) return;
    throw new Error(
      `${INVALID_PREFIX}：模式 ${mode} 需要 ${SigningConfig.ENV.publisher}（证书 Subject 里的一段，` +
        `例如「AttestKernel」或「CN=Your Name, O=Your Org」）；它是更新包发布者校验的比对目标`,
    );
  }

  /** 解析后的签名模式。 */
  public get mode(): SigningMode {
    return this.facts.mode;
  }

  /** 发布是否要求签名。 */
  public get required(): boolean {
    return this.facts.required;
  }

  /** 证书发布者（未签名模式为 null）。 */
  public get publisherName(): string | null {
    return this.facts.publisherName;
  }

  /** Azure 账户三件套（非 azure 模式为 null）。 */
  public get azure(): AzureSigningAccount | null {
    return this.facts.azure;
  }

  /** 证书存储匹配主题名（`signtool /n`；非 store 模式为 null）。 */
  public get certificateSubject(): string | null {
    return this.facts.certificateSubject;
  }

  /** 是否已配置签名（mode !== none）。 */
  public isSigned(): boolean {
    return this.facts.mode !== 'none';
  }

  /**
   * 构建阻断原因：发布要求签名但没有配置证书时给出可执行提示。
   * @returns 阻断文案；可继续构建为 null。
   */
  public blockedReason(): string | null {
    if (!this.facts.required || this.facts.mode !== 'none') return null;
    const names = SigningConfig.ENV;
    return (
      `${names.required}=1 要求签名，但未检测到证书：产物会静默未签名，` +
      `Windows 首次运行将弹 SmartScreen「更多信息 → 仍要运行」。` +
      `配置 ${names.certSubject}（本机证书存储 / USB token / 云 HSM，推荐）、` +
      `${names.pfxLink}（PFX 路线）或 ${names.azureEndpoint} 三件套（Azure Artifact Signing），` +
      `或显式 ${names.required}=0；路线与采购要求见 docs/RELEASE-SIGNING.md`
    );
  }

  /**
   * electron-builder CLI 覆盖参数（点号语法；与 `--config electron-builder.yml` 可同时给）。
   *
   * 键名以 26.x schema 为准：发布者与证书主题在 `win.signtoolOptions.*` 下（顶层 `win.publisherName`
   * 已被移走，写了会 schema 校验失败）；Azure 走 `win.azureSignOptions.*`，且不与
   * `signtoolOptions` 混用（electron-builder 见到 azureSignOptions 就选 Azure 签名管理器）。
   *
   * PFX 路线不传证书内容：electron-builder 自己读 `WIN_CSC_LINK` / `CSC_KEY_PASSWORD`。
   * @returns 参数列表（未签名模式为空）。
   */
  public electronBuilderOverrides(): readonly string[] {
    const publisher = this.facts.publisherName;
    if (this.facts.mode === 'none' || publisher === null) return Object.freeze([]);
    const azure = this.facts.azure;
    if (azure !== null) {
      return Object.freeze([
        `--config.win.azureSignOptions.publisherName=${publisher}`,
        `--config.win.azureSignOptions.endpoint=${azure.endpoint}`,
        `--config.win.azureSignOptions.codeSigningAccountName=${azure.accountName}`,
        `--config.win.azureSignOptions.certificateProfileName=${azure.profileName}`,
      ]);
    }
    const args: string[] = [`--config.win.signtoolOptions.publisherName=${publisher}`];
    const certificateSubject = this.facts.certificateSubject;
    if (certificateSubject !== null) {
      args.push(`--config.win.signtoolOptions.certificateSubjectName=${certificateSubject}`);
    }
    return Object.freeze(args);
  }

  /**
   * 一行摘要（写进构建日志；不泄露凭据内容）。
   * @returns 摘要文本。
   */
  public summary(): string {
    const blocked = this.blockedReason();
    if (blocked !== null) return `⛔ ${blocked}`;
    if (this.facts.mode === 'none') {
      return (
        '签名：未配置证书（none）——产物保持未签名；Windows 首次运行会提示 SmartScreen ' +
        '「更多信息 → 仍要运行」，自动更新也不校验发布者。配置方式见 docs/RELEASE-SIGNING.md'
      );
    }
    if (this.facts.mode === 'pfx') {
      const password = this.facts.pfxPasswordConfigured ? '已设置' : '未设置（有口令的证书会失败）';
      return `签名：PFX（来源=${this.facts.pfxLinkSource ?? '-'}，口令=${password}）· 发布者=${this.facts.publisherName ?? '-'}`;
    }
    if (this.facts.mode === 'store') {
      return (
        `签名：Windows 证书存储（Issued to=${this.facts.certificateSubject ?? '-'}；` +
        `USB token / 云 HSM 虚拟卡）· 发布者=${this.facts.publisherName ?? '-'}`
      );
    }
    const identity = this.facts.azureIdentityConfigured
      ? '环境凭据齐备'
      : `环境凭据缺 ${SigningConfig.ENV.azureTenant} / ${SigningConfig.ENV.azureClientId} / ${SigningConfig.ENV.azureClientSecret}`;
    return `签名：Azure Artifact Signing（${this.facts.azure?.accountName ?? '-'} / ${this.facts.azure?.profileName ?? '-'}，${identity}）· 发布者=${this.facts.publisherName ?? '-'}`;
  }
}
