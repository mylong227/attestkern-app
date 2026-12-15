#!/usr/bin/env node
/**
 * 签名计划（不发包，只看当前环境会怎么签）：发布前第一眼该看的结论。
 *
 * 回答三个问题：
 *   1. 这次出包会签吗？走 PFX 还是 Azure Trusted Signing？
 *   2. 发布者是否已声明（更新包校验与 SmartScreen 认人的比对目标）？
 *   3. 发布要求签名（`ATTESTKERN_SIGNING_REQUIRED=1`）却拿不到证书时，**在构建前**就判红。
 *
 * 用法：
 *   node scripts/signPlan.mts
 *
 * 退出码：0 = 可以出包；1 = 配置非法或「要求签名但未配置证书」。
 */
import { SigningConfig } from './lib/SigningConfig.mts';

/**
 * 主流程：打印计划与覆盖参数，配置非法按失败退出。
 * @returns 退出码。
 */
function main(): number {
  let config: SigningConfig;
  try {
    config = SigningConfig.fromEnv(process.env);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`⛔ ${message}\n`);
    return 1;
  }
  process.stdout.write(`${config.summary()}\n`);
  process.stdout.write(
    `  模式=${config.mode} · 要求签名=${config.required ? '是' : '否'} · ` +
      `发布者=${config.publisherName ?? '(未声明)'}\n`,
  );
  const overrides = config.electronBuilderOverrides();
  if (overrides.length > 0) {
    process.stdout.write(`  electron-builder 覆盖参数：${overrides.join(' ')}\n`);
  }
  return config.blockedReason() === null ? 0 : 1;
}

process.exitCode = main();
