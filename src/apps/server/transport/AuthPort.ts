/** Authentication port required by transport; implemented by enterprise OIDC outside server. */
export interface Authenticator {
  authenticate(header: string | undefined): Promise<{ readonly sub: string; readonly claims: Record<string, unknown> } | null>;
}
