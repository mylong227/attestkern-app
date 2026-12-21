import { AppText } from '../../../i18n/AppText.ts';
import { relative, isAbsolute, resolve, sep } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import type { TaskContract } from '@attestkern/app-contracts/task';
import { GIT } from '../GitCommand.ts';
import { AppError } from '../../runtime/AppError.ts';

/**
 * TaskContract 执行层强制器：把「创建时校验过」的契约变成执行/集成期真实生效的约束。
 *
 * 消费点（与交付状态机对齐）：
 *  1. 路径约束（allowedPaths / forbiddenPaths）：对验证前工作区内的实际改动文件逐个裁决，
 *     越界即抛错（验证证据仍会产生，但任务以失败收口，工作树按 keepOnFailure 决定去留）；
 *  2. 预算约束（budget）：执行结果回报的 steps / 用量与墙钟超出上限即抛错；
 *  3. keepOnFailure：失败收口时决定是否保留工作树（false = 清理；缺省 true = 保留，现状不变）。
 *
 * 约束只在「确有声明」时收紧：allowedPaths 缺省/空数组 = 未限制（契约注释即此语义）。
 */
export class TaskContractEnforcer {
  /**
   * 按契约裁决一批实际改动路径（相对工作区的 posix 风格路径）。
   * @param contract 任务契约（可为 undefined = 无契约，直接放行）
   * @param changedPaths 实际改动的工作区相对路径
   * @throws Error 越界时（消息逐条列出违规路径，便于 UI 与评审引用）
   */
  public assertPathsAllowed(contract: TaskContract | undefined, changedPaths: readonly string[]): void {
    if (contract === undefined || changedPaths.length === 0) return;
    const allowed = contract.allowedPaths ?? [];
    const forbidden = contract.forbiddenPaths ?? [];
    const offenders = changedPaths.filter((path) => !this.isAllowed(path, allowed, forbidden));
    if (offenders.length > 0) {
      throw new AppError({
        code: 'conflict',
        effect: 'possible',
        message:
        AppText.t('任务契约路径约束违规：') + offenders.slice(0, 20).join(', ') +
        (offenders.length > 20 ? AppText.t('（等共 ') + String(offenders.length) + AppText.t(' 项）') : ''),
      });
    }
  }

  /**
   * 按契约裁决执行用量（步数 / 工具调用 / 输出 token / 墙钟）。
   * 未上报或未设上限的维度跳过；对设有上限的上报值要求有限且非负，否则不能证明未超预算而按契约违例拒绝。
   * @param contract 任务契约（可为 undefined）
   * @param usage 实际用量（字段缺省 = 未上报，不裁决该维）
   * @throws Error 超预算或上报值非法时（逐维列出 上限/实际 或非法标志）
   */
  public assertWithinBudget(
    contract: TaskContract | undefined,
    usage: { readonly steps?: number; readonly toolCalls?: number; readonly outputTokens?: number; readonly elapsedMs?: number },
  ): void {
    const budget = contract?.budget;
    if (budget === undefined) return;
    const breaches: string[] = [];
    const dimensions: readonly (readonly [string, number | undefined, number | undefined])[] = [
      ['步数', usage.steps, budget.maxSteps],
      ['工具调用', usage.toolCalls, budget.maxToolCalls],
      ['输出 token', usage.outputTokens, budget.maxOutputTokens],
      ['墙钟毫秒', usage.elapsedMs, budget.timeoutMs],
    ];
    for (const [label, value, limit] of dimensions) {
      if (value === undefined) continue;
      if (limit === undefined) continue;
      if (!TaskContractEnforcer.isMeasuredAmount(value)) {
        // A non-finite or negative report cannot certify that a dimension stayed within its cap.
        breaches.push(AppText.t('非法上报值：') + AppText.t(label));
        continue;
      }
      if (value > limit) {
        breaches.push(AppText.t(label) + ' ' + String(limit) + '/' + String(value));
      }
    }
    if (breaches.length > 0) throw new AppError({ code: 'conflict', effect: 'possible', message: AppText.t('任务契约预算超限：') + breaches.join(', ') });
  }

  /** Runtime measurements are compared only as finite, non-negative numbers. */
  private static isMeasuredAmount(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0;
  }

  /**
   * 失败收口时是否保留工作树（契约 keepOnFailure 显式 false = 不保留；缺省 true 维持现状）。
   * @param contract 任务契约（可为 undefined）
   * @returns 保留为 true
   */
  public shouldKeepOnFailure(contract: TaskContract | undefined): boolean {
    return contract?.keepOnFailure !== false;
  }

  /**
   * 收集工作区相对 base 的实际改动文件（工作区未创建 / git 失败时回空表 = 不收紧）。
   * 使用 NUL 分隔的原始输出保留 Unicode、前后空白及换行文件名；关闭重命名检测，删除侧路径也受约束。
   * @param gitRun git 执行器（DeliveryGit.run 同形，第四参请求保留 stdout 首尾空白）
   * @param workspace 任务工作区
   * @param base 交付单基线提交
   * @param signal 取消信号
   * @param to 终点提交（缺省 HEAD；集成期传待合并产物的提交，用于**合并前**预检）
   * @returns 工作区相对路径列表（posix 风格）
   */
  public async changedPaths(
    gitRun: (
      cwd: string,
      args: readonly string[],
      signal?: AbortSignal,
      preserveWhitespace?: boolean,
    ) => Promise<string>,
    workspace: string,
    base: string,
    signal?: AbortSignal,
    to = 'HEAD',
  ): Promise<string[]> {
    if (!existsSync(workspace) || !statSync(workspace).isDirectory() || !/^[a-f0-9]{40,64}$/u.test(base)) return [];
    if (!/^(?:HEAD|[a-f0-9]{40,64})$/u.test(to)) return [];
    // Intentional raw names: disabling external diff/textconv prevents changed-file labels from forged tools.
    const output = await gitRun(
      workspace,
      [GIT.diff, '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '-z', base + '..' + to],
      signal,
      true,
    ).catch(() => '');
    if (output === '') return [];
    return output.split('\0').filter((path) => path !== '');
  }

  /**
   * 单条路径裁决：先禁后允（forbidden 显式禁止优先于 allowed 白名单）。
   * allowed 为空 = 未限制（只受 forbidden 约束）。
   */
  private isAllowed(path: string, allowed: readonly string[], forbidden: readonly string[]): boolean {
    const normalized = path.replaceAll('\\', '/').replace(/^\.\//u, '');
    if (forbidden.some((entry) => this.matches(normalized, entry))) return false;
    if (allowed.length === 0) return true;
    return allowed.some((entry) => this.matches(normalized, entry));
  }

  /**
   * 前缀匹配裁决：允许「目录前缀」与「精确文件」两种写法；契约校验层已保证条目
   * 是工作区相对路径，这里对越界尝试（绝对化 / `..` 穿越）fail-closed 拒绝。
   */
  private matches(path: string, entry: string): boolean {
    if (isAbsolute(path) || isAbsolute(entry)) return false;
    const target = resolve(path).replaceAll(sep, '/');
    const prefix = resolve(entry).replaceAll(sep, '/');
    if (prefix.split('/').includes('..')) return false;
    const offset = relative(prefix, target);
    return offset === '' || (!offset.startsWith('..') && !isAbsolute(offset));
  }
}
