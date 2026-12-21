import { RPC } from '@attestkern/app-contracts';
import { AppText } from '../../i18n/AppText.ts';
import type { ServerModule, ServerModuleContext } from '../core/ServerModule.ts';
import type { VaultModuleDependencies } from '../core/ModuleDependencies.ts';
import { unresolvedModuleDependencies } from '../core/ModuleDependencies.ts';

/** `vault.list` 的返回体（只含名字，绝不含值）。 */
export type VaultListResponse =
  | { ok: true; names: readonly string[] }
  | { ok: false; reason: string };

/** `vault.set` / `vault.delete` 的返回体（`removed` 仅 delete 有）。 */
export type VaultWriteResponse =
  | { ok: true; name: string; removed?: boolean }
  | { ok: false; reason: string };

/**
 * 凭据保险库模块（Web 交付项，2026-10-11）：`vault.list` / `vault.set` / `vault.delete`。
 *
 * 三条安全纪律（都写成判据）：
 * 1. **不回读**：本模块**故意不提供** `vault.get` 一类的读值方法。面板的用途是"管理 agent 用的凭据"
 *    （列出名字、写入、删除），把密文读回浏览器页面没有任何必要用途，只会多一条泄露面。
 * 2. **列名不带值**：`vault.list` 只回**名字数组**（`VaultPort.listSecrets` 的契约就是"不泄露值"）。
 * 3. **未接线如实报错**：三条都回 `{ok:false, reason}`，不装作"保险库是空的"
 *    （与 `doctor.report` / `audit.query` 同批处置同源）。
 */
export class VaultModule implements ServerModule {
  public readonly name = 'vault';
  public constructor(private readonly s: VaultModuleDependencies) {}

  public register(ctx: ServerModuleContext): void {
    ctx.rpc(RPC.vault.list, async (): Promise<VaultListResponse> => {
      const vault = this.s.options.vault;
      if (vault === undefined) {
        return { ok: false, reason: AppText.t('vault 未接线（serve 组合根未注入 vault）') };
      }
      return { ok: true, names: await vault.listSecrets() };
    });
    ctx.rpc(RPC.vault.set, async (params): Promise<VaultWriteResponse> => {
      const vault = this.s.options.vault;
      if (vault === undefined) {
        return { ok: false, reason: AppText.t('vault 未接线（serve 组合根未注入 vault）') };
      }
      const name = typeof params['name'] === 'string' ? params['name'].trim() : '';
      const secret = typeof params['secret'] === 'string' ? params['secret'] : '';
      // fail-closed：名字或值缺失一律拒绝（空名字会写出一个无法按名取用的孤儿条目）。
      if (name === '') {
        return { ok: false, reason: AppText.t('vault.set 需要非空 name') };
      }
      if (secret === '') {
        return { ok: false, reason: AppText.t('vault.set 需要非空 secret（要删除请用 vault.delete）') };
      }
      await vault.setSecret(name, secret);
      return { ok: true, name };
    });
    ctx.rpc(RPC.vault.delete, async (params): Promise<VaultWriteResponse> => {
      const vault = this.s.options.vault;
      if (vault === undefined) {
        return { ok: false, reason: AppText.t('vault 未接线（serve 组合根未注入 vault）') };
      }
      const name = typeof params['name'] === 'string' ? params['name'].trim() : '';
      if (name === '') {
        return { ok: false, reason: AppText.t('vault.delete 需要非空 name') };
      }
      const removed = await vault.deleteSecret(name);
      return { ok: true, name, removed };
    });
  }
}

/** 便捷注册入口（与 `new VaultModule()` 等价）。 */
export function vaultModule(): ServerModule {
  return vaultModuleFor(unresolvedModuleDependencies<'vault'>());
}

/** W7 explicit-dependency factory used by the composition root. */
export function vaultModuleFor(deps: VaultModuleDependencies): ServerModule {
  return new VaultModule(deps);
}
