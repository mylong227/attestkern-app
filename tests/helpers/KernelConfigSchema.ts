import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 内核 configFieldSpecs 的公开字段分类（标量白名单由 legacy 字段表维护）。 */
export interface KernelConfigFieldSpecs {
  readonly ENUM_VALUES: Readonly<Record<string, readonly string[]>>;
  readonly STRING_FIELDS: ReadonlySet<string>;
  readonly NUMBER_FIELDS: ReadonlySet<string>;
  readonly BOOLEAN_FIELDS: ReadonlySet<string>;
}

const KERNEL_DIST = join(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  'node_modules',
  '@attestkern',
  'kernel',
  'dist',
);
const requireKernel = createRequire(import.meta.url);

/**
 * 内核的配置字段规格未通过包 exports 暴露；判据按 vendored dist 文件路径读取。
 * @returns 内核 legacy 字段规格表。
 */
export function loadKernelConfigFieldSpecs(): KernelConfigFieldSpecs {
  return requireKernel(
    join(KERNEL_DIST, 'kernel', 'config', 'configFieldSpecs.js'),
  ) as KernelConfigFieldSpecs;
}

/**
 * 收集内核配置切片声明的文件键。
 *
 * 内核 alpha.66 起成本预算、模型访问等标量键由 slice schema 独占校验，不再列入
 * configFieldSpecs 的 legacy 字段表；判据仍需把这些公开文件键视为已知配置键。
 * @returns 所有 kernel config slice 的公开 fileKeys 并集。
 */
export function loadKernelConfigSliceFileKeys(): ReadonlySet<string> {
  const keys = new Set<string>();
  const slicesDir = join(KERNEL_DIST, 'kernel', 'config', 'slices');
  for (const file of readdirSync(slicesDir)) {
    if (!file.endsWith('Slice.js')) continue;
    const loaded: unknown = requireKernel(join(slicesDir, file));
    if (loaded === null || typeof loaded !== 'object') continue;
    for (const value of Object.values(loaded)) {
      if (value === null || typeof value !== 'object') continue;
      const fileKeys = (value as { readonly fileKeys?: unknown }).fileKeys;
      if (!Array.isArray(fileKeys)) continue;
      for (const key of fileKeys) {
        if (typeof key === 'string') keys.add(key);
      }
    }
  }
  return keys;
}
