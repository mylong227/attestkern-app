import { AppError } from '../../runtime/AppError.ts';
import type { PluginPermission } from '../../../../host/kernel/plugin.ts';
import type { PluginCapabilityManifest } from './PluginCapabilityManifest.ts';

/** 可授予的文件权限子集。 */
export type PluginFilePermission = 'fs.read' | 'fs.write' | 'fs.delete';

/** 某插件当前授权状态（不可变快照，不含文件内容或凭据）。 */
export interface PluginCapabilityStatus {
  readonly pluginId: string;
  readonly installed: boolean;
  readonly disabled: boolean;
  readonly declared: readonly PluginPermission[];
  readonly granted: readonly PluginPermission[];
  readonly revoked: readonly PluginPermission[];
  readonly networkDomains: readonly string[];
  readonly fileScopes: readonly string[];
}

/** 插件能力审计记录（只含插件标识、能力名与结果）。 */
export interface PluginCapabilityAuditRecord {
  readonly at: string;
  readonly pluginId: string;
  readonly action: 'install' | 'update' | 'revoke' | 'deny' | 'uninstall';
  readonly permission: string | null;
  readonly allowed: boolean;
}

/** 安装/更新时的授权差异（用于宿主向用户展示并请求确认）。 */
export interface PluginCapabilityChange {
  readonly addedPermissions: readonly PluginPermission[];
  readonly removedPermissions: readonly PluginPermission[];
  readonly addedNetworkDomains: readonly string[];
  readonly removedNetworkDomains: readonly string[];
  readonly addedFileScopes: readonly string[];
  readonly removedFileScopes: readonly string[];
}

/** 构造依赖。 */
export interface PluginCapabilityRegistryDeps {
  /** 审计事件接收器（可选）；不得把 secret 写入记录。 */
  readonly onAudit?: ((record: PluginCapabilityAuditRecord) => void) | undefined;
  /** 时钟（ISO 字符串生成用），默认 `() => new Date().toISOString()`。 */
  readonly now?: (() => string) | undefined;
}

interface PluginCapabilityGrant {
  manifest: PluginCapabilityManifest;
  revoked: Set<PluginPermission>;
  disabled: boolean;
}

/**
 * 插件运行时能力授予与强制检查（W11）。
 *
 * 该注册表把 manifest 的“声明”升级为“声明 ∩ 授权 − 撤销”：
 * - 未安装、未声明、未授予（或已撤销）的能力一律拒绝并记录审计；
 * - `revoke` 之后同一插件下一次 `authorize*` 立即失败，无需重启；
 * - manifest 权限、网络域或文件范围发生变化时，更新必须显式
 *   `confirmCapabilityChange: true`，否则 fail-closed 拒绝，供宿主弹出重新授权；
 * - 网络域与文件范围是额外白名单：声明了 `net.connect` 却未声明域，或声明了
 *   `fs.*` 却未声明范围时，对应操作一律拒绝，不默认放开。
 *
 * 接入边界（如实告知）：内核 PluginManager 目前只在注册期用 PermissionGate 校验
 * 声明；本注册表提供宿主在每次能力调用点执行的强制检查（文件/网络/RPC 等），
 * 需要由 PluginHost/组合根与插件消费者接入，不能单独阻止进程内 `import('node:fs')`。
 * 真正的执行隔离由内核 Worker/沙箱负责，不在本类内伪造。
 */
export class PluginCapabilityRegistry {
  /** 与内核 PluginRegistry.sanitizeName / RemotePlugin 标识口径对齐。 */
  private static readonly pluginIdPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
  private static readonly historyCapacity = 500;
  private readonly grants = new Map<string, PluginCapabilityGrant>();
  private readonly auditHistory: PluginCapabilityAuditRecord[] = [];
  private readonly onAudit: ((record: PluginCapabilityAuditRecord) => void) | undefined;
  private readonly now: () => string;

  public constructor(deps: PluginCapabilityRegistryDeps = {}) {
    this.onAudit = deps.onAudit;
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  /**
   * 安装或更新一个插件的能力声明与授予。
   * @param pluginId 插件唯一标识（小写字母数字与 `._-`）。
   * @param manifest 已解析并校验的 manifest 能力声明。
   * @param options.confirmCapabilityChange 声明发生变化时必须显式为 true 才接受更新。
   * @returns 当前状态快照。
   */
  public install(
    pluginId: string,
    manifest: PluginCapabilityManifest,
    options: { readonly confirmCapabilityChange?: boolean } = {},
  ): PluginCapabilityStatus {
    this.assertPluginId(pluginId);
    const existing = this.grants.get(pluginId);
    if (existing !== undefined) {
      const change = PluginCapabilityRegistry.diff(existing.manifest, manifest);
      if (PluginCapabilityRegistry.hasChange(change)) {
        if (options.confirmCapabilityChange !== true) {
          this.record({
            pluginId,
            action: 'update',
            permission: null,
            allowed: false,
          });
          throw AppError.conflict(
            `Plugin capability change requires confirmation: ${pluginId}`,
          );
        }
        // 确认后的更新重新授权，之前的撤销标记随旧声明一并失效。
        this.grants.set(pluginId, {
          manifest,
          revoked: new Set(),
          disabled: false,
        });
        this.record({ pluginId, action: 'update', permission: null, allowed: true });
        return this.status(pluginId);
      }
      // 声明未变：保留已有撤销标记，防止通过重装“洗白”被撤销的权限。
      existing.manifest = manifest;
      this.record({ pluginId, action: 'update', permission: null, allowed: true });
      return this.status(pluginId);
    }
    this.grants.set(pluginId, { manifest, revoked: new Set(), disabled: false });
    this.record({ pluginId, action: 'install', permission: null, allowed: true });
    return this.status(pluginId);
  }

  /**
   * 撤销插件的全部能力，或仅撤销单项能力；立即生效。
   * @param pluginId 插件标识。
   * @param permission 省略 = 停用该插件的全部能力；给定时仅撤销该项。
   * @returns 更新后的状态。
   */
  public revoke(pluginId: string, permission?: PluginPermission): PluginCapabilityStatus {
    const grant = this.requireGrant(pluginId);
    if (permission === undefined) {
      grant.disabled = true;
      this.record({ pluginId, action: 'revoke', permission: null, allowed: false });
    } else {
      grant.revoked.add(permission);
      this.record({ pluginId, action: 'revoke', permission, allowed: false });
    }
    return this.status(pluginId);
  }

  /**
   * 卸载插件：清除声明与授权，之后所有能力调用被拒绝。
   * @param pluginId 插件标识。
   * @returns 无返回值。
   */
  public uninstall(pluginId: string): void {
    this.grants.delete(pluginId);
    this.record({ pluginId, action: 'uninstall', permission: null, allowed: false });
  }

  /** 当前持有授予记录的插件标识快照（供宿主对账已卸载者为未安装）。 */
  public installedIds(): readonly string[] {
    return [...this.grants.keys()].sort();
  }

  /**
   * 校验某插件是否可调用指定权限；拒绝时抛出 forbidden 并记审计。
   * @param pluginId 插件标识。
   * @param permission 权限名。
   * @returns 无返回值；通过时仅表示该能力被授予。
   */
  public authorize(pluginId: string, permission: PluginPermission): void {
    const decision = this.check(pluginId, permission);
    if (!decision.allowed) {
      this.record({ pluginId, action: 'deny', permission, allowed: false });
      throw AppError.forbidden(
        `Plugin capability denied: ${pluginId} -> ${permission} (${decision.reason})`,
      );
    }
  }

  /**
   * 不抛错的权限查询（供 UI 预览或路由早退；写操作仍应使用 authorize）。
   * @param pluginId 插件标识。
   * @param permission 权限名。
   * @returns 判定与原因码。
   */
  public check(
    pluginId: string,
    permission: PluginPermission,
  ): { readonly allowed: boolean; readonly reason: string } {
    const grant = this.grants.get(pluginId);
    if (grant === undefined) return { allowed: false, reason: 'not_installed' };
    if (grant.disabled) return { allowed: false, reason: 'disabled' };
    if (grant.revoked.has(permission)) return { allowed: false, reason: 'revoked' };
    if (!grant.manifest.has(permission)) return { allowed: false, reason: 'not_declared' };
    return { allowed: true, reason: 'allowed' };
  }

  /**
   * 校验插件的网络访问：必须持有 net.connect 且目标主机命中声明的域白名单。
   * @param pluginId 插件标识。
   * @param hostname 目标主机名（不含端口/协议）；支持精确域或 `*.` 通配子域。
   * @returns 无返回值；拒绝时抛 forbidden。
   */
  public authorizeNetwork(pluginId: string, hostname: string): void {
    this.authorize(pluginId, 'net.connect');
    const grant = this.requireGrant(pluginId);
    const host = PluginCapabilityRegistry.normalizeHost(hostname);
    const matched =
      host !== null &&
      grant.manifest.networkDomains.some((pattern) =>
        PluginCapabilityRegistry.domainMatches(host, pattern),
      );
    if (!matched) {
      this.record({
        pluginId,
        action: 'deny',
        permission: 'net.connect',
        allowed: false,
      });
      throw AppError.forbidden(
        `Plugin network destination denied: ${pluginId} -> ${host ?? 'invalid-hostname'}`,
      );
    }
  }

  /**
   * 校验插件的文件访问：必须持有对应 fs.* 权限且相对路径落在声明范围内。
   * @param pluginId 插件标识。
   * @param permission 'fs.read' | 'fs.write' | 'fs.delete'
   * @param relativePath 工作区相对 POSIX 路径。
   * @returns 无返回值；拒绝时抛 forbidden。
   */
  public authorizeFile(
    pluginId: string,
    permission: PluginFilePermission,
    relativePath: string,
  ): void {
    this.authorize(pluginId, permission);
    const grant = this.requireGrant(pluginId);
    const normalized = PluginCapabilityRegistry.normalizeRelativePath(relativePath);
    const matched =
      normalized !== null &&
      grant.manifest.fileScopes.some((scope) =>
        PluginCapabilityRegistry.scopeMatches(normalized, scope),
      );
    if (!matched) {
      this.record({ pluginId, action: 'deny', permission, allowed: false });
      throw AppError.forbidden(
        `Plugin file access denied: ${pluginId} -> ${normalized ?? 'invalid-path'}`,
      );
    }
  }

  /**
   * 返回可安全展示的状态快照；未知插件返回 installed=false。
   * @param pluginId 插件标识。
   * @returns 状态。
   */
  public status(pluginId: string): PluginCapabilityStatus {
    const grant = this.grants.get(pluginId);
    if (grant === undefined) {
      return {
        pluginId,
        installed: false,
        disabled: false,
        declared: [],
        granted: [],
        revoked: [],
        networkDomains: [],
        fileScopes: [],
      };
    }
    const declared = grant.manifest.permissions;
    return {
      pluginId,
      installed: true,
      disabled: grant.disabled,
      declared,
      granted: grant.disabled
        ? []
        : declared.filter((permission) => !grant.revoked.has(permission)),
      revoked: [...grant.revoked].sort(),
      networkDomains: grant.manifest.networkDomains,
      fileScopes: grant.manifest.fileScopes,
    };
  }

  /**
   * 计算当前已安装插件升级到新声明的授权差异（不修改状态）。
   * @param pluginId 已安装插件标识。
   * @param manifest 候选新声明。
   * @returns 差异；未安装时全部视为新增。
   */
  public previewChange(
    pluginId: string,
    manifest: PluginCapabilityManifest,
  ): PluginCapabilityChange {
    const existing = this.grants.get(pluginId);
    if (existing === undefined) {
      return {
        addedPermissions: manifest.permissions,
        removedPermissions: [],
        addedNetworkDomains: manifest.networkDomains,
        removedNetworkDomains: [],
        addedFileScopes: manifest.fileScopes,
        removedFileScopes: [],
      };
    }
    return PluginCapabilityRegistry.diff(existing.manifest, manifest);
  }

  /** 审计历史只读快照（最新在后）。 */
  public auditTrail(): readonly PluginCapabilityAuditRecord[] {
    return [...this.auditHistory];
  }

  private requireGrant(pluginId: string): PluginCapabilityGrant {
    const grant = this.grants.get(pluginId);
    if (grant === undefined) {
      this.record({ pluginId, action: 'deny', permission: null, allowed: false });
      throw AppError.forbidden(`Plugin is not installed: ${pluginId}`);
    }
    return grant;
  }

  private assertPluginId(pluginId: string): void {
    if (!PluginCapabilityRegistry.pluginIdPattern.test(pluginId)) {
      throw AppError.validation('Invalid plugin identifier');
    }
  }

  private record(entry: Omit<PluginCapabilityAuditRecord, 'at'>): void {
    const record: PluginCapabilityAuditRecord = { at: this.now(), ...entry };
    this.auditHistory.push(record);
    if (this.auditHistory.length > PluginCapabilityRegistry.historyCapacity) {
      this.auditHistory.shift();
    }
    if (this.onAudit !== undefined) {
      try {
        this.onAudit(record);
      } catch {
        // 审计接收器故障不能改变安全判定，也不能破坏调用方。
      }
    }
  }

  private static diff(
    previous: PluginCapabilityManifest,
    next: PluginCapabilityManifest,
  ): PluginCapabilityChange {
    const permissionDiff = previous.diff(next);
    const domains = PluginCapabilityRegistry.stringDiff(
      previous.networkDomains,
      next.networkDomains,
    );
    const scopes = PluginCapabilityRegistry.stringDiff(
      previous.fileScopes,
      next.fileScopes,
    );
    return {
      addedPermissions: permissionDiff.added,
      removedPermissions: permissionDiff.removed,
      addedNetworkDomains: domains.added,
      removedNetworkDomains: domains.removed,
      addedFileScopes: scopes.added,
      removedFileScopes: scopes.removed,
    };
  }

  private static hasChange(change: PluginCapabilityChange): boolean {
    return (
      change.addedPermissions.length > 0 ||
      change.removedPermissions.length > 0 ||
      change.addedNetworkDomains.length > 0 ||
      change.removedNetworkDomains.length > 0 ||
      change.addedFileScopes.length > 0 ||
      change.removedFileScopes.length > 0
    );
  }

  private static stringDiff(
    previous: readonly string[],
    next: readonly string[],
  ): { readonly added: readonly string[]; readonly removed: readonly string[] } {
    const oldSet = new Set(previous);
    const newSet = new Set(next);
    return {
      added: next.filter((item) => !oldSet.has(item)),
      removed: previous.filter((item) => !newSet.has(item)),
    };
  }

  private static normalizeHost(hostname: string): string | null {
    if (typeof hostname !== 'string') return null;
    const host = hostname.trim().toLowerCase().replace(/\.$/u, '');
    if (
      host.length === 0 ||
      host.length > 253 ||
      host.includes('/') ||
      host.includes(':') ||
      host.includes('@') ||
      host.includes('*') ||
      /\s/u.test(host)
    ) {
      return null;
    }
    const labels = host.split('.');
    if (labels.length < 2) return null;
    for (const label of labels) {
      if (
        label.length === 0 ||
        label.length > 63 ||
        !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label)
      ) {
        return null;
      }
    }
    return host;
  }

  private static domainMatches(host: string, pattern: string): boolean {
    const normalized = pattern.toLowerCase();
    if (normalized.startsWith('*.')) {
      const suffix = normalized.slice(1); // ".example.com"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return host === normalized;
  }

  private static normalizeRelativePath(value: string): string | null {
    if (typeof value !== 'string' || value.length === 0 || value.length > 1024) return null;
    if (value.includes('\0') || value.includes('\\') || value.startsWith('/')) return null;
    if (/^[A-Za-z]:/u.test(value)) return null;
    const segments = value.split('/');
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      return null;
    }
    return segments.join('/');
  }

  private static scopeMatches(relativePath: string, scope: string): boolean {
    return relativePath === scope || relativePath.startsWith(`${scope}/`);
  }
}
