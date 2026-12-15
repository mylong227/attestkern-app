/**
 * 判据「强制开关」读取器（与 `web/test/browserSwitch.ts` 同口径）。
 *
 * 背景：能力缺失时静默 `skip` 会让判据变成假绿。约定每个可跳过的能力都有一个
 * `ATTESTKERN_REQUIRE_<CAPABILITY>=1` 开关：未设置时允许显式跳过；设置后**一律不跳过**，
 * 由用例自身的断言把「能力缺失」变成红灯。
 *
 * 本文件曾被 `web/test/browserSwitch.ts` 的注释引用但实际不存在（P2-30），
 * 恢复后 `tests/unit/requireSwitches.test.ts` 才有可扫描的真源。
 */

/**
 * 读取一个强制开关。
 * @param name 环境变量名（如 `ATTESTKERN_REQUIRE_NATIVE`）
 * @returns 值为 `1` 时为 true
 */
export function requireEnv(name: string): boolean {
  return (process.env[name] ?? '').trim() === '1';
}

/**
 * 组合「可跳过条件」：能力可用，或未要求强制时跳过。
 * @param available 能力是否可用
 * @param switchName 对应的 `ATTESTKERN_REQUIRE_*` 开关名
 * @returns vitest `skipIf` 的入参（true = 跳过）
 */
export function skipUnlessRequired(available: boolean, switchName: string): boolean {
  return !available && !requireEnv(switchName);
}