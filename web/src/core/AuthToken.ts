/**
 * 显式凭据覆盖（嵌入方 / CLI 测试 / 非浏览器宿主注入）。
 *
 * 浏览器正常路径**不使用本类**：服务端通过 `/auth/session` 设置 HttpOnly Cookie，
 * JavaScript 不读取、不持久化长期令牌。这里只保留显式 `set()`，供嵌入式宿主在内存中
 * 传入 Bearer；它不读 URL、不读写 localStorage/sessionStorage。
 */
class AuthToken {
  private override: string | null = null;

  /** 显式设置内存凭据；空串清除覆盖。 */
  public set(token: string): void {
    const value = token.trim();
    this.override = value === '' ? null : value;
  }

  /** 当前显式内存凭据；未设置时返回空串。 */
  public resolve(): string {
    return this.override ?? '';
  }
}

/** 组合根单例：只承载显式内存覆盖，不承载浏览器持久化。 */
export const authToken = new AuthToken();
