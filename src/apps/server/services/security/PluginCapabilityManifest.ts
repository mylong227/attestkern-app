import { ALL_PERMISSIONS, Permission } from '../../../../host/kernel/plugin.ts';
import type { PluginPermission } from '../../../../host/kernel/plugin.ts';
import { AppError } from '../../runtime/AppError.ts';

/** 支持的资源上限字段。 */
export interface PluginResourceLimits {
  readonly memoryMb?: number | undefined;
  readonly cpuMs?: number | undefined;
  readonly wallMs?: number | undefined;
}

/**
 * 归一化后的插件权限声明（不可变、已去重、已排序）。
 * 任何非法项都会让 parse 抛出固定错误，绝不静默降级为“无权限”。
 */
/**
 * 解析插件清单中的安全声明（权限、网络域、文件范围、资源上限）。
 *
 * 设计约束（fail-closed）：
 * - manifest 来自磁盘，是不可信输入；未知字段、错误类型、非法权限名一律拒绝。
 * - 保留既有 `attestkern.plugin.json` 顶层 `permissions` 字段，新增可选
 *   `network` / `fileScopes` / `limits`，不破坏旧清单。
 * - 未声明权限 = 空能力集合；调用任何能力都会被 PluginCapabilityRegistry 拒绝。
 */
export class PluginCapabilityManifest {
  private constructor(
    private readonly declaredPermissions: readonly PluginPermission[],
    private readonly declaredNetworkDomains: readonly string[],
    private readonly declaredFileScopes: readonly string[],
    private readonly declaredLimits: PluginResourceLimits,
  ) {}

  /**
   * 从清单 JSON 对象解析安全声明。
   * @param raw manifest 解析后的对象（未知输入，边界校验）。
   * @returns 归一化声明。
   */
  public static parse(raw: unknown): PluginCapabilityManifest {
    if (!PluginCapabilityManifest.isRecord(raw)) {
      throw AppError.validation('Plugin capability manifest must be an object');
    }
    const permissions = Object.freeze(
      PluginCapabilityManifest.parsePermissions(raw['permissions']),
    );
    const networkDomains = Object.freeze(
      PluginCapabilityManifest.parseNetwork(raw['network'], permissions),
    );
    const fileScopes = Object.freeze(
      PluginCapabilityManifest.parseFileScopes(raw['fileScopes'], permissions),
    );
    const limits = Object.freeze(PluginCapabilityManifest.parseLimits(raw['limits']));
    return new PluginCapabilityManifest(permissions, networkDomains, fileScopes, limits);
  }

  /** 构造一个空能力声明（用于“未声明权限”的运行时拒绝）。 */
  public static empty(): PluginCapabilityManifest {
    return new PluginCapabilityManifest(
      Object.freeze([]),
      Object.freeze([]),
      Object.freeze([]),
      Object.freeze({}),
    );
  }

  /** 是否声明了指定权限。 */
  public has(permission: PluginPermission): boolean {
    return this.declaredPermissions.includes(permission);
  }

  /** 权限集合（只读副本）。 */
  public get permissions(): readonly PluginPermission[] {
    return this.declaredPermissions;
  }

  /** 网络域名白名单（只读副本）。 */
  public get networkDomains(): readonly string[] {
    return this.declaredNetworkDomains;
  }

  /** 文件范围白名单（只读副本）。 */
  public get fileScopes(): readonly string[] {
    return this.declaredFileScopes;
  }

  /** 资源上限（只读副本）。 */
  public get limits(): PluginResourceLimits {
    return this.declaredLimits;
  }

  /** 两个声明的权限集合是否等价（用于更新确认判断）。 */
  public sameAs(other: PluginCapabilityManifest): boolean {
    if (this.declaredPermissions.length !== other.declaredPermissions.length) return false;
    return this.declaredPermissions.every((permission, index) =>
      permission === other.declaredPermissions[index],
    );
  }

  /** 仅比较安全声明差异（用于安装前向用户展示授权差异）。 */
  public diff(other: PluginCapabilityManifest): {
    readonly added: readonly PluginPermission[];
    readonly removed: readonly PluginPermission[];
  } {
    return {
      added: other.declaredPermissions.filter((permission) => !this.has(permission)),
      removed: this.declaredPermissions.filter((permission) => !other.has(permission)),
    };
  }

  private static parsePermissions(raw: unknown): PluginPermission[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw AppError.validation('Plugin permissions must be an array');
    const seen = new Set<PluginPermission>();
    for (const item of raw) {
      if (typeof item !== 'string' || !Permission.isPluginPermission(item)) {
        throw AppError.validation('Plugin manifest declares an unknown permission');
      }
      // ALL_PERMISSIONS 是唯一权威集合；Permission.isPluginPermission 与之一致。
      if (!ALL_PERMISSIONS.includes(item)) {
        throw AppError.validation('Plugin manifest declares an unknown permission');
      }
      seen.add(item);
    }
    return [...seen].sort();
  }

  private static parseNetwork(
    raw: unknown,
    permissions: readonly PluginPermission[],
  ): string[] {
    const scopes = PluginCapabilityManifest.parseStringList(raw, 'network', (item) =>
      PluginCapabilityManifest.isValidDomain(item),
    );
    if (scopes.length > 0 && !permissions.includes('net.connect')) {
      throw AppError.validation('Plugin network allowlist requires net.connect permission');
    }
    return scopes;
  }

  private static parseFileScopes(
    raw: unknown,
    permissions: readonly PluginPermission[],
  ): string[] {
    const scopes = PluginCapabilityManifest.parseStringList(raw, 'fileScopes', (item) =>
      PluginCapabilityManifest.isValidFileScope(item),
    );
    if (
      scopes.length > 0 &&
      !permissions.includes('fs.read') &&
      !permissions.includes('fs.write') &&
      !permissions.includes('fs.delete')
    ) {
      throw AppError.validation('Plugin fileScopes require an fs.* permission');
    }
    return scopes;
  }

  private static parseStringList(
    raw: unknown,
    label: string,
    validate: (item: string) => boolean,
  ): string[] {
    if (raw === undefined) return [];
    if (!Array.isArray(raw)) throw AppError.validation(`Plugin ${label} must be an array`);
    const seen = new Set<string>();
    for (const item of raw) {
      if (typeof item !== 'string' || !validate(item)) {
        throw AppError.validation(`Plugin ${label} contains an invalid entry`);
      }
      seen.add(item);
    }
    return [...seen].sort();
  }

  private static parseLimits(raw: unknown): PluginResourceLimits {
    if (raw === undefined) return {};
    if (!PluginCapabilityManifest.isRecord(raw)) {
      throw AppError.validation('Plugin limits must be an object');
    }
    const allowed = new Set(['memoryMb', 'cpuMs', 'wallMs']);
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) throw AppError.validation('Plugin limits contain an unknown field');
    }
    const limits: { memoryMb?: number; cpuMs?: number; wallMs?: number } = {};
    const memoryMb = raw['memoryMb'];
    const cpuMs = raw['cpuMs'];
    const wallMs = raw['wallMs'];
    for (const value of [memoryMb, cpuMs, wallMs]) {
      if (value === undefined) continue;
      if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw AppError.validation('Plugin limits must be positive finite numbers');
      }
    }
    if (typeof memoryMb === 'number') limits.memoryMb = memoryMb;
    if (typeof cpuMs === 'number') limits.cpuMs = cpuMs;
    if (typeof wallMs === 'number') limits.wallMs = wallMs;
    return limits;
  }

  private static isValidDomain(value: string): boolean {
    if (value.length === 0 || value.length > 253) return false;
    // 仅允许普通主机名或单个前导通配符 *.example.com；拒绝 IP、路径、端口、协议。
    const host = value.startsWith('*.') ? value.slice(2) : value;
    if (host.length === 0) return false;
    const labels = host.split('.');
    if (labels.length < 2) return false;
    // 拒绝 IPv4 字面量与纯数字 TLD；只允许普通 DNS 主机名。
    if (/^\d+(?:\.\d+){3}$/u.test(host)) return false;
    if (!/[A-Za-z]/u.test(labels[labels.length - 1] ?? '')) return false;
    return labels.every(
      (label) =>
        label.length > 0 &&
        label.length <= 63 &&
        /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/u.test(label),
    );
  }

  private static isValidFileScope(value: string): boolean {
    if (value === '' || value.length > 256) return false;
    if (value.startsWith('/') || value.startsWith('\\') || /^[A-Za-z]:/u.test(value)) {
      return false;
    }
    if (value.includes('\0') || value.includes('\\')) return false;
    const segments = value.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return false;
    }
    return true;
  }

  private static isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  }
}
