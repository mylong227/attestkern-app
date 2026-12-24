import { join } from 'node:path';
import { AppText } from '../../../i18n/AppText.ts';
import type { AuthState } from '../../../../host/contracts/ports/enterprise/AuthState.ts';
import { AppError } from '../../runtime/AppError.ts';
import { SecretProvider } from './SecretProvider.ts';
import { OsCredentialBackend } from './OsCredentialBackend.ts';
import { OsDpapiCredentialStore } from './OsDpapiCredentialStore.ts';

/**
 * One active CLI OIDC login is kept as a single authenticated DPAPI secret.
 * The plaintext verifier, nonce and optional client secret never enter the
 * ordinary login-state file; the OS store encrypts the complete payload.
 */
export class OidcLoginStateStore {
  private static readonly ENTRY_NAME = 'oidc.login.state';
  private static readonly TTL_MS = 10 * 60 * 1000;
  private static readonly MAX_FUTURE_SKEW_MS = 5_000;
  private static readonly MAX_PAYLOAD_LENGTH = 131_072;
  private readonly clock: () => number;

  public constructor(
    private readonly secrets: SecretProvider,
    clock: () => number = Date.now,
  ) {
    this.clock = clock;
  }

  /** Open the real user-scoped DPAPI store for the CLI's runtime root. */
  public static openOsDpapi(runtimeRoot: string): OidcLoginStateStore | undefined {
    if (!OsDpapiCredentialStore.isAvailable()) return undefined;
    return new OidcLoginStateStore(
      new SecretProvider({
        os: new OsCredentialBackend(
          new OsDpapiCredentialStore(join(runtimeRoot, 'credentials', 'oidc-login-state.json')),
        ),
      }),
    );
  }

  /** Validate and persist the complete intermediate login state as one secret. */
  public async save(state: AuthState): Promise<void> {
    const normalized = OidcLoginStateStore.validate(state, this.clock());
    const payload = JSON.stringify(normalized);
    if (payload.length > OidcLoginStateStore.MAX_PAYLOAD_LENGTH) {
      throw AppError.validation(AppText.t('OIDC 登录中间态格式非法，请重新执行 auth login'));
    }
    try {
      await this.secrets.store(OidcLoginStateStore.ENTRY_NAME, payload);
    } catch {
      throw AppError.unavailable(AppText.t('无法安全保存 OIDC 登录中间态'));
    }
  }

  /** Load, authenticate and validate the intermediate state; the handle is released immediately. */
  public async load(): Promise<AuthState> {
    let handle: Awaited<ReturnType<SecretProvider['issueHandle']>>;
    try {
      handle = await this.secrets.issueHandle(OidcLoginStateStore.ENTRY_NAME);
    } catch (error) {
      if (error instanceof AppError && error.appCode === 'not_found') {
        throw AppError.notFound(AppText.t('OIDC 登录中间态不存在，请先执行 auth login'));
      }
      throw AppError.unavailable(AppText.t('无法安全读取 OIDC 登录中间态'));
    }
    try {
      const payload = handle.use((value) => value);
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload) as unknown;
      } catch {
        throw AppError.unavailable(AppText.t('OIDC 登录中间态格式非法，请重新执行 auth login'));
      }
      return OidcLoginStateStore.validate(parsed, this.clock());
    } finally {
      handle.dispose();
    }
  }

  /** Remove the single protected login entry after a successful callback. */
  public async remove(): Promise<boolean> {
    try {
      return await this.secrets.remove(OidcLoginStateStore.ENTRY_NAME);
    } catch {
      throw AppError.unavailable(AppText.t('未能清除 OIDC 登录中间态，请重新执行 auth login'));
    }
  }

  /** Release any provider resources; backend failures never expose credential material. */
  public async close(): Promise<void> {
    try {
      await this.secrets.close();
    } catch {
      throw AppError.unavailable(AppText.t('OIDC 登录中间态暂时不可用，请重新执行 auth login'));
    }
  }

  private static validate(value: unknown, now: number): AuthState {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      throw AppError.unavailable(AppText.t('OIDC 登录中间态格式非法，请重新执行 auth login'));
    }
    const raw = value as Record<string, unknown>;
    const required = ['issuer', 'clientId', 'state', 'codeVerifier', 'createdAt'] as const;
    if (required.some((key) => typeof raw[key] !== 'string' || raw[key].length === 0)) {
      throw AppError.unavailable(AppText.t('OIDC 登录中间态格式非法，请重新执行 auth login'));
    }
    const optional = ['clientSecret', 'redirectUri', 'scope', 'nonce'] as const;
    if (optional.some((key) => raw[key] !== undefined && typeof raw[key] !== 'string')) {
      throw AppError.unavailable(AppText.t('OIDC 登录中间态格式非法，请重新执行 auth login'));
    }
    const createdAt = Date.parse(raw['createdAt'] as string);
    const age = now - createdAt;
    if (
      !Number.isFinite(createdAt) ||
      age > OidcLoginStateStore.TTL_MS ||
      age < -OidcLoginStateStore.MAX_FUTURE_SKEW_MS
    ) {
      throw AppError.unavailable(AppText.t('OIDC 登录中间态已过期或时间无效，请重新执行 auth login'));
    }
    return {
      issuer: raw['issuer'] as string,
      clientId: raw['clientId'] as string,
      ...(raw['clientSecret'] === undefined ? {} : { clientSecret: raw['clientSecret'] as string }),
      ...(raw['redirectUri'] === undefined ? {} : { redirectUri: raw['redirectUri'] as string }),
      ...(raw['scope'] === undefined ? {} : { scope: raw['scope'] as string }),
      state: raw['state'] as string,
      ...(raw['nonce'] === undefined ? {} : { nonce: raw['nonce'] as string }),
      codeVerifier: raw['codeVerifier'] as string,
      createdAt: raw['createdAt'] as string,
    };
  }
}
