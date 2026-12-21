import { STATUS } from '@attestkern/app-contracts';
import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';
import type { DeliveryCheck } from '../../../../types/delivery/DeliveryCheck.ts';
import type { DeliveryTask } from '../../../../types/delivery/DeliveryTask.ts';

/** Validate API/model boundaries; model plans may only supply task specifications. */
export class DeliveryInput {
  public static text(value: unknown, name: string, limit = 16000): string {
    if (typeof value !== 'string' || value.trim() === '' || value.length > limit) throw AppError.validation(name + AppText.t(' 必须是非空文本（上限 ') + limit + AppText.t(' 字符）'));
    return value.trim();
  }

  public static record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw AppError.validation(AppText.t('需要对象'));
    return value as Record<string, unknown>;
  }

  public static strings(value: unknown, name: string, max = 20): string[] {
    if (!Array.isArray(value) || value.length > max) throw AppError.validation(name + AppText.t(' 必须是数组（最多 ') + max + AppText.t(' 项）'));
    return value.map((item: unknown) => this.text(item, name, 4000));
  }

  public static concurrency(value: unknown): number {
    if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 3) throw AppError.validation(AppText.t('并发数必须为 1—3'));
    return Number(value);
  }

  public static checks(value: unknown): DeliveryCheck[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 10) throw AppError.validation(AppText.t('请明确配置至少一项验证命令（最多 10 项）'));
    const checks = value.map((item: unknown) => {
      const row = this.record(item);
      const timeoutMs = row['timeoutMs'] ?? 120000;
      if (!Number.isInteger(timeoutMs) || Number(timeoutMs) < 1000 || Number(timeoutMs) > 900000) throw AppError.validation(AppText.t('命令超时范围为 1—900 秒'));
      return { name: this.text(row['name'], AppText.t('验证名称'), 120), command: this.text(row['command'], AppText.t('验证命令'), 4000), timeoutMs: Number(timeoutMs) };
    });
    if (new Set(checks.map((check) => check.name)).size !== checks.length) throw AppError.validation(AppText.t('验证名称不可重复'));
    return checks;
  }

  public static tasks(value: unknown): DeliveryTask[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > 5) throw AppError.validation(AppText.t('计划需要 1—5 项任务'));
    const tasks: DeliveryTask[] = value.map((item: unknown) => {
      const row = this.record(item);
      const id = this.text(row['id'], AppText.t('任务 id'), 48);
      if (id === 'candidate' || !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) throw AppError.validation(AppText.t('任务 id 只能包含字母、数字、横线和下划线'));
      return { id, title: this.text(row['title'], AppText.t('任务标题'), 120), prompt: this.text(row['prompt'], AppText.t('任务要求')), acceptance: this.strings(row['acceptance'], AppText.t('验收项')), outputs: this.strings(row['outputs'] ?? [], AppText.t('预期产出')), dependsOn: this.strings(row['dependsOn'] ?? [], AppText.t('依赖'), 5), checkNames: this.strings(row['checkNames'] ?? [], AppText.t('验证项'), 10), status: STATUS.pending, attempts: [] };
    });
    if (tasks.some((task) => task.acceptance.length === 0)) throw AppError.validation(AppText.t('每项任务至少需要一项验收要求'));
    const byId = new Map(tasks.map((task) => [task.id, task]));
    if (byId.size !== tasks.length) throw AppError.validation(AppText.t('任务 id 不可重复'));
    const visited = new Set<string>();
    const visiting = new Set<string>();
    const visit = (id: string): void => {
      if (visiting.has(id)) throw AppError.validation(AppText.t('任务依赖存在环'));
      if (visited.has(id)) return;
      const task = byId.get(id);
      if (task === undefined) throw AppError.notFound(AppText.t('依赖任务不存在：') + id);
      visiting.add(id);
      for (const dependency of task.dependsOn) visit(dependency);
      visiting.delete(id);
      visited.add(id);
    };
    for (const task of tasks) visit(task.id);
    return tasks;
  }

  public static modelJson(text: string): unknown {
    const trimmed = text.trim().replace(/^~~~json\s*|~~~$/g, '').replace(/^'''json\s*|'''$/g, '');
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end < start) throw AppError.internal(AppText.t('模型未返回有效 JSON'), 'none');
    try {
      return JSON.parse(trimmed.slice(start, end + 1)) as unknown;
    } catch {
      // SyntaxError embeds raw model output; report only a fixed, effect-free boundary error.
      throw AppError.internal(AppText.t('模型未返回有效 JSON'), 'none');
    }
  }
}
