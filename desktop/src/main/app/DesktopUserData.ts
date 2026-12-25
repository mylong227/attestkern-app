/**
 * 桌面用户数据目录选择。
 *
 * 默认不改变 Electron 对 `userData` 的选择；只有显式提供
 * `ATTESTKERN_DESKTOP_USER_DATA` 时，主进程才在首次读取 userData 前指定目录。
 * 用于隔离验收、便携运行与同一台机器上的独立配置档案，不要求改动系统账户或
 * AppData 环境变量。
 */
import { resolve } from 'node:path';

/** `userData` 显式覆盖入口。 */
export class DesktopUserDataDirectory {
  /**
   * 解析需要显式设置的 userData 路径。
   * @param configured 环境变量原文；空白视为未设置。
   * @returns 绝对路径；未设置返回 null（沿用 Electron 默认）。
   */
  public static requested(configured: string | undefined): string | null {
    const value = (configured ?? '').trim();
    return value === '' ? null : resolve(value);
  }
}
