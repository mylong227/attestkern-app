import { AppText } from '../i18n/AppText.ts';
/**
 * 企业 SSO（OIDC）CLI 命令族：`auth login` / `auth callback`。
 *
 * 从 `cliServerCmds.ts` 抽出（2026-10-27：该文件被推过上帝类阈值，按纪律抽职责而非放宽）。
 * 登录中间态只存为 OS DPAPI 保护的单个 SecretProvider 条目，不新建明文
 * `auth-state.json`；旧的同目录明文中间态在成功发起新登录前被清理。
 *
 * 安全契约（2026-10-27 审计收口）：
 *  - `auth callback` 的 `--state` **必带**：此前缺省时整段 CSRF 校验被跳过（攻击者诱导
 *    受害者省略 --state 即可注入授权码）；持久化 state 就在中间态文件里，没有理由不带。
 *  - 中间态由 `OidcLoginStateStore` 校验 10 分钟 TTL 和字段形状；本类把
 *    缺失、损坏和过期转成可行动提示。
 */
import { AttestHome } from '../../host/kernel/util.ts';
import crypto from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import type { AuthState, OidcProviderConfig } from '../enterprise/OidcClient.ts';
import { OpenIdClientFlow } from '../enterprise/OpenIdClientFlow.ts';
import { AppError } from '../server/runtime/AppError.ts';
import { OidcLoginStateStore } from '../server/services/security/OidcLoginStateStore.ts';
import type { OidcFlowPort } from './../../host/contracts/ports/enterprise/OidcFlow.ts';

/** 旗标读取器签名（与 CLI 链基的 `flagValue` 一致）。 */
export type FlagValueReader = (args: readonly string[], flag: string) => string | undefined;

/** auth 命令族依赖（测试可注入替身）。 */
export interface CliAuthCmdsDeps {
  /** 旗标读取器（宿主链基的 `flagValue`）。 */
  readonly flagValue: FlagValueReader;
  /** OIDC 协议流程工厂；缺省为生产 `openid-client` 实现（测试可注入 loopback 实例）。 */
  readonly createOidcFlow?: () => OidcFlowPort;
}

/** 企业 SSO auth 命令族。 */
export class CliAuthCmds {
  /** 旗标读取器。 */
  private readonly flagValue: FlagValueReader;
  /** 每次登录/回调独立构造流程实现，不共享上个命令的 discovery 缓存。 */
  private readonly createOidcFlow: () => OidcFlowPort;

  /**
   * @param deps 依赖（旗标读取器）。
   */
  public constructor(deps: CliAuthCmdsDeps) {
    this.flagValue = deps.flagValue;
    this.createOidcFlow = deps.createOidcFlow ?? (() => new OpenIdClientFlow());
  }

  /**
   * `auth` 命令入口：分发 login / callback。
   * @param args 子命令参数（首 token 为子动作）。
   * @returns 进程退出码：子动作未知为 2，其余由子动作决定。
   */
  public async run(args: readonly string[]): Promise<number> {
    const sub = args[0];
    if (sub === 'login') return await this.runAuthLogin(args.slice(1));
    if (sub === 'callback') return await this.runAuthCallback(args.slice(1));
    process.stdout.write(
      AppText.t('用法: attestkern auth login --issuer URL --client-id ID [--client-secret S] [--redirect-uri URI] [--scope S]\n') +
        '      attestkern auth callback --code C --state S\n',
    );
    return 2;
  }

  /**
   * auth login 子动作：拉取 IdP discovery、生成 PKCE 与 state、构造授权 URL，
   * 并把完整中间态写入 Windows DPAPI 保护的凭据库，供后续独立 CLI 回调读取。
   * @param rest login 之后的参数（--issuer / --client-id 必填，--client-secret / --redirect-uri / --scope 可选）。
   * @returns 进程退出码：参数缺失为 2，discovery 拉取失败抛错，成功为 0。
   */
  private async runAuthLogin(rest: readonly string[]): Promise<number> {
    const issuer = this.flagValue(rest, '--issuer');
    const clientId = this.flagValue(rest, '--client-id');
    if (issuer === undefined || clientId === undefined) {
      process.stderr.write(AppText.t('auth login 需 --issuer 与 --client-id\n'));
      return 2;
    }
    const stateStore = OidcLoginStateStore.openOsDpapi(AttestHome.dir());
    if (stateStore === undefined) {
      process.stderr.write(
        AppText.t('OIDC 登录需要 Windows DPAPI（当前环境无法安全保存中间态）\n'),
      );
      return 1;
    }
    try {
      const config: OidcProviderConfig = {
        issuer,
        clientId,
        clientSecret: this.flagValue(rest, '--client-secret'),
        redirectUri: this.flagValue(rest, '--redirect-uri'),
        scope: this.flagValue(rest, '--scope'),
      };
      // 真实拉取 discovery（需可达 IdP；本机仅做编译/单测，真实接入需目标 IdP，见 D2 说明）。
      // A.5 第四项：生产默认走第三方实现（openid-client，issuer 严格校验 + https 强制）；
      // 自研 LegacyOidcFlow 同端口保留为回退资产（差分判据见 上游判据 oidcFlowContract.test.ts（本仓未随迁））。
      const oidcFlow = this.createOidcFlow();
      const discovery = await oidcFlow.discovery(config);
      const pkce = await oidcFlow.generatePkcePair();
      const state = crypto.randomBytes(16).toString('hex');
      const nonce = crypto.randomBytes(16).toString('hex');
      const authUrl = oidcFlow.authorizationUrl(discovery, config, {
        state,
        codeChallenge: pkce.challenge,
        nonce,
      });
      const authState: AuthState = {
        issuer,
        clientId,
        clientSecret: config.clientSecret,
        redirectUri: config.redirectUri,
        scope: config.scope,
        state,
        nonce,
        codeVerifier: pkce.verifier,
        createdAt: new Date().toISOString(),
      };
      // Retire any intermediate state created by an older plaintext-file version.
      // Failing to remove it is fail-closed before a fresh login is promised.
      try {
        rmSync(join(AttestHome.dir(), 'auth-state.json'), { force: true });
      } catch {
        throw AppError.unavailable(AppText.t('无法清除旧的明文 OIDC 登录中间态'));
      }
      // 完整中间态含 client_secret/nonce/PKCE verifier，只能作为 DPAPI 保护的单个凭据落盘。
      await stateStore.save(authState);
      process.stdout.write(
        `请在浏览器打开以下地址完成登录（登录后回调将携带 ?code=...&state=${state}）：\n\n${authUrl}\n\n` +
          '中间态已使用 Windows DPAPI 保护；拿到 code 后执行：\n' +
          `  attestkern auth callback --code <CODE> --state ${state}\n`,
      );
      return 0;
    } finally {
      await stateStore.close();
    }
  }

  /**
   * auth callback 子动作：校验 state（防 CSRF）后用授权码 + PKCE verifier 换取令牌集。
   *
   * **state 必带（2026-10-27 审计收口）**：此前 `--state` 缺省时整段校验被跳过——攻击者诱导
   * 受害者执行 `auth callback --code <攻击者code>`（省略 --state）即可注入授权码。现在
   * 缺省即拒（持久化 state 就在受保护中间态里，没有理由不带）。中间态另带 **10 分钟 TTL**
   * （`OidcLoginStateStore`）：超龄/形状非法/无法解密即拒并要求重登。
   * @param rest callback 之后的参数（--code 与 --state 均必填）。
   * @returns 进程退出码：缺 --code/--state 为 2，中间态缺失/过期/state 不匹配为 1，成功为 0。
   */
  private async runAuthCallback(rest: readonly string[]): Promise<number> {
    const code = this.flagValue(rest, '--code');
    if (code === undefined) {
      process.stderr.write(AppText.t('auth callback 需 --code\n'));
      return 2;
    }
    const stateArg = this.flagValue(rest, '--state');
    if (stateArg === undefined) {
      process.stderr.write(AppText.t('auth callback 需 --state（auth login 输出里已给出；防 CSRF 必带）\n'));
      return 2;
    }
    const stateStore = OidcLoginStateStore.openOsDpapi(AttestHome.dir());
    if (stateStore === undefined) {
      process.stderr.write(
        AppText.t('OIDC 登录需要 Windows DPAPI（当前环境无法安全保存中间态）\n'),
      );
      return 1;
    }
    try {
      let st: AuthState;
      try {
        st = await stateStore.load();
      } catch (error) {
        const detail =
          error instanceof AppError
            ? error.message
            : AppText.t('无法安全读取 OIDC 登录中间态');
        process.stderr.write(`${detail}\n`);
        return 1;
      }
      if (stateArg !== st.state) {
        process.stderr.write(AppText.t('state 不匹配，拒绝处理（防 CSRF）\n'));
        return 1;
      }
      const config: OidcProviderConfig = {
        issuer: st.issuer,
        clientId: st.clientId,
        clientSecret: st.clientSecret,
        redirectUri: st.redirectUri,
        scope: st.scope,
      };
      // A.5 第四项：与 auth login 同一默认实现（第三方 openid-client）；state 一并传入，
      // 由实现再做一次回调一致性校验（CLI 侧的比对是第一道，这里是第二道）。
      const oidcFlow = this.createOidcFlow();
      const discovery = await oidcFlow.discovery(config);
      const tokens = await oidcFlow.exchangeCode(discovery, config, {
        code,
        codeVerifier: st.codeVerifier,
        redirectUri: st.redirectUri,
        state: st.state,
        expectedNonce: st.nonce,
      });
      const response = tokens.access_token;
      const visible = `${response.slice(0, 6)}…${response.slice(-4)}`;
      const tokenType = tokens.token_type;
      const expires = tokens.expires_in === undefined ? '' : `，有效期 ${tokens.expires_in}s`;
      const hasId = tokens.id_token !== undefined;
      // 换码成功后中间态（client_secret + PKCE verifier）不再需要：立即删除，不留到 TTL。
      try {
        await stateStore.remove();
      } catch {
        process.stderr.write(
          AppText.t('警告：登录成功但未能清除受保护的 OIDC 登录中间态；请重新执行 auth login\n'),
        );
      }
      process.stdout.write(
        `登录成功（access_token ${visible}，token_type ${tokenType}${expires}）\n` +
          `id_token ${hasId ? AppText.t('已获取') : AppText.t('未返回')}\n`,
      );
      return 0;
    } finally {
      await stateStore.close();
    }
  }
}
