/**
 * 服务端插件宿主的**权限白名单裁决**（2026-10-27 审计收口）。
 *
 * 此前宿主把白名单设成 `ALL_PERMISSIONS` 全集——`meta.permissions` 形同虚设：市场安装的
 * 插件天然拿到 `proc.exec` / `env.write` 等危险能力。现在默认只授 `fs.read` / `store.read`
 * 这类本地只读权限；`net.connect`（出网）与 `env.read`（可读 API Key）也必须显式授予——
 * 它们与 `proc.exec` 组合起来足以把工作区数据外传。额外授权经
 * `ATTESTKERN_PLUGIN_PERMISSIONS` 环境变量（逗号分隔权限名，或 `all` 全开）。
 *
 * **边界（必须如实告知）**：PermissionGate 只约束宿主暴露的 API。插件入口由 kernel 以
 * `import()` 在**本进程**执行，插件可以直接 `import('node:fs')` / `fetch` 绕过门禁。
 * 因此「插件 = 完全信任代码」，权限白名单只降低误用与供应链默认面，不能当作执行沙箱；
 * 不可信插件必须跑在独立 worker/子进程 + 网络代理里（本仓尚未提供）。
 */
import { ALL_PERMISSIONS, DANGEROUS_PERMISSIONS, Permission } from '../../../host/kernel/plugin.ts';
import type { PluginPermission as AppPluginPermission } from '../../../host/kernel/plugin.ts';
import { PermissionGate } from '../../../host/kernel/plugin.ts';
import { log } from '../../../host/kernel/util.ts';
import { ENV } from '@attestkern/app-contracts';

/** 宿主权限白名单的环境变量名（逗号分隔的额外授权，或 `all`）。 */
const PLUGIN_PERMISSIONS_ENV = ENV.pluginPermissions;

/**
 * 插件宿主权限白名单解析器（构造 `PermissionGate` 的唯一入口）。
 */
export class PluginHostPermissions {
  /**
   * 解析宿主权限门禁（环境覆盖只在调用期生效一次）。
   * @param env 环境变量源（测试可注入桩；缺省 `process.env`）。
   * @returns 权限门禁（默认 = 非危险全集 + 显式授予项）。
   */
  public static resolve(env: NodeJS.ProcessEnv = process.env): PermissionGate {
    const raw = (env[PLUGIN_PERMISSIONS_ENV] ?? '').trim();
    if (raw.toLowerCase() === 'all') {
      log.warn('plugin.host.permissions.all', { reason: `${PLUGIN_PERMISSIONS_ENV}=all 显式全开` });
      return PermissionGate.allowAll();
    }
    const granted: AppPluginPermission[] = [];
    for (const item of raw.split(',')) {
      const name = item.trim();
      if (name === '') continue;
      if (!Permission.isPluginPermission(name)) {
        log.warn('plugin.host.permissions.unknown', { name });
        continue;
      }
      granted.push(name);
    }
    if (granted.length > 0) {
      log.warn('plugin.host.permissions.granted', { granted });
    }
    return PermissionGate.fromList([...PluginHostPermissions.safe(), ...granted]);
  }

  /**
   * 非危险权限（默认白名单）。
   * @returns 权限名列表。
   */
  private static safe(): readonly AppPluginPermission[] {
    // 出网 + 读环境变量默认不给：两者叠加足以把工作区内容/凭据直接外传。
    const optIn = new Set<AppPluginPermission>(['net.connect', 'env.read']);
    return ALL_PERMISSIONS.filter(
      (name) => !DANGEROUS_PERMISSIONS.has(name) && !optIn.has(name),
    );
  }
}
