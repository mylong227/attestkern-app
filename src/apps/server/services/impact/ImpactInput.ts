import { AppText } from '../../../i18n/AppText.ts';
import { AppError } from '../../runtime/AppError.ts';

/**
 * 影响分析域的入参校验（RPC 边界之后的服务层复核）。
 * 只做格式与取值校验，不访问文件系统或 Git。
 */
export class ImpactInput {
  private static readonly HASH = /^[a-f0-9]{40,64}$/u;

  public static text(value: unknown, label: string, max = 4000): string {
    if (typeof value !== 'string' || value.trim() === '' || value.length > max || value.includes('\0')) {
      throw AppError.validation(
        AppText.t('{label} 必须是非空文本（上限 {max} 字符）', { label, max: String(max) }),
      );
    }
    return value.trim();
  }

  public static ref(value: unknown, label: string): string {
    const text = this.text(value, label, 64);
    if (text !== 'HEAD' && !this.HASH.test(text)) {
      throw AppError.validation(AppText.t('{label} 必须是 40–64 位提交哈希或 HEAD', { label }));
    }
    return text;
  }

  public static hash(value: unknown, label: string): string {
    const text = this.text(value, label, 64);
    if (!this.HASH.test(text)) {
      throw AppError.validation(AppText.t('{label} 必须是 40–64 位提交哈希', { label }));
    }
    return text;
  }

  public static integer(value: unknown, label: string, min: number, max: number): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
      throw AppError.validation(
        AppText.t('{label} 必须是 {min}–{max} 的整数', {
          label,
          min: String(min),
          max: String(max),
        }),
      );
    }
    return value;
  }
}
