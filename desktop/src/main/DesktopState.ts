/** 桌面偏好（最近工作区/窗口/开关），原子写。 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DESKTOP_LOCALE } from '@attestkern/app-contracts';
import type { DesktopLocale } from '@attestkern/app-contracts';

/** 窗口位置与大小。 */
export interface WindowBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  /** 关闭时是否处于最大化（2026-11-06 实用性打磨：最大化状态随窗口一起恢复）。 */
  readonly isMaximized?: boolean;
}

/** 桌面偏好。 */
export interface DesktopState {
  /** 上次使用的工作区。 */
  workspace?: string;
  /** 最近工作区（新→旧）。 */
  recentWorkspaces: string[];
  /** 窗口位置/大小。 */
  window?: WindowBounds;
  /** 页面缩放级别（Ctrl+滚轮 / 菜单缩放；Electron zoomLevel，缺省 0）。 */
  zoom?: number;
  /** 关闭窗口时最小化到托盘（默认 true，长任务不中断；read() 对旧存档永远回填默认 ⇒ 内存态必设）。 */
  closeToTray: boolean;
  /** 开机启动（默认 false；read() 对旧存档永远回填默认 ⇒ 内存态必设）。 */
  openAtLogin: boolean;
  /** 壳层语言（2026-11-21 B3：web 设置经 IPC 跟随写入；undefined = 未跟随过，用配置缺省）。 */
  locale?: DesktopLocale | undefined;
}

const DEFAULT_STATE: DesktopState = {
  recentWorkspaces: [],
  closeToTray: true,
  openAtLogin: false,
};
const MAX_RECENT = 8;

/** 偏好存储的可调参数（由桌面配置传入；缺省值保持历史行为）。 */
export interface DesktopStateOptions {
  /** 最近工作区保留条数。 */
  readonly maxRecent?: number;
  /** 窗口最小宽（保存值夹取）。 */
  readonly minWidth?: number;
  /** 窗口最小高（保存值夹取）。 */
  readonly minHeight?: number;
  /** 首次运行的「关闭到托盘」默认值。 */
  readonly closeToTray?: boolean;
  /** 首次运行的「开机启动」默认值。 */
  readonly openAtLogin?: boolean;
  /** 壳层语言跟随（B3）。 */
  readonly locale?: DesktopLocale | undefined;
}

/** 桌面偏好存储。 */
export class DesktopStateStore {
  private readonly file: string;
  private state: DesktopState;
  private readonly maxRecent: number;
  private readonly minWidth: number;
  private readonly minHeight: number;

  /**
   * @param userDataDir Electron userData 目录。
   * @param options 可调参数（缺省保持历史默认值）。
   */
  public constructor(userDataDir: string, options: DesktopStateOptions = {}) {
    this.file = join(userDataDir, 'desktop.json');
    this.maxRecent = Math.max(1, Math.floor(options.maxRecent ?? MAX_RECENT));
    this.minWidth = Math.max(1, Math.floor(options.minWidth ?? 900));
    this.minHeight = Math.max(1, Math.floor(options.minHeight ?? 600));
    this.state = DesktopStateStore.read(
      this.file,
      {
        ...DEFAULT_STATE,
        closeToTray: options.closeToTray ?? DEFAULT_STATE.closeToTray,
        openAtLogin: options.openAtLogin ?? DEFAULT_STATE.openAtLogin,
      },
      this.minWidth,
      this.minHeight,
      this.maxRecent,
    );
  }

  /**
   * 当前状态快照。
   * @returns 状态。
   */
  public get(): DesktopState {
    return this.state;
  }

  /**
   * 记录工作区（去重、置顶、截断）。
   * @param workspace 工作区绝对路径。
   * @returns 无返回值。
   */
  public rememberWorkspace(workspace: string): void {
    const recent = [workspace, ...this.state.recentWorkspaces.filter((item) => item !== workspace)];
    this.state = {
      ...this.state,
      workspace,
      recentWorkspaces: recent.slice(0, this.maxRecent),
    };
    this.save();
  }

  /**
   * 记录窗口位置/大小。
   * @param bounds 窗口 bounds。
   * @returns 无返回值。
   */
  public rememberWindow(bounds: WindowBounds): void {
    this.state = { ...this.state, window: bounds };
    this.save();
  }

  /**
   * 记录页面缩放级别（Ctrl+滚轮 / 菜单缩放后持久化，重启恢复）。
   * @param zoom Electron zoomLevel。
   */
  public rememberZoom(zoom: number): void {
    this.state = { ...this.state, zoom };
    this.save();
  }

  /**
   * 壳层语言（B3 跟随 web 设置）。
   * @returns 当前语言或 undefined（未跟随过）。
   */
  public getLocale(): DesktopLocale | undefined {
    return this.state.locale;
  }

  /**
   * 持久化壳层语言跟随。
   * @param locale 新语言。
   * @returns 无返回值。
   */
  public setLocale(locale: DesktopLocale): void {
    this.state = { ...this.state, locale };
    this.save();
  }

  /**
   * 设置“关闭到托盘”。
   * @param enabled 是否启用。
   * @returns 无返回值。
   */
  public setCloseToTray(enabled: boolean): void {
    this.state = { ...this.state, closeToTray: enabled };
    this.save();
  }

  /**
   * 设置“开机启动”。
   * @param enabled 是否启用。
   * @returns 无返回值。
   */
  public setOpenAtLogin(enabled: boolean): void {
    this.state = { ...this.state, openAtLogin: enabled };
    this.save();
  }

  /**
   * 原子写入。
   * @returns 无返回值。
   */
  public save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${String(process.pid)}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
    renameSync(tmp, this.file);
  }

  /**
   * 读取（脏数据/缺文件一律回落默认，不拿半条记录误导）。
   * @param file 文件路径。
   * @param defaults 首次运行默认值（来自配置）。
   * @param minWidth 窗口最小宽。
   * @param minHeight 窗口最小高。
   * @param maxRecent 最近工作区条数。
   * @returns 状态。
   */
  private static read(
    file: string,
    defaults: DesktopState,
    minWidth: number,
    minHeight: number,
    maxRecent: number,
  ): DesktopState {
    if (!existsSync(file)) return { ...defaults, recentWorkspaces: [] };
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (parsed === null || typeof parsed !== 'object') {
        return { ...defaults, recentWorkspaces: [] };
      }
      const raw = parsed as Record<string, unknown>;
      const recent = Array.isArray(raw['recentWorkspaces'])
        ? raw['recentWorkspaces'].filter((item): item is string => typeof item === 'string')
        : [];
      const workspace = typeof raw['workspace'] === 'string' ? raw['workspace'] : undefined;
      const windowRaw = raw['window'];
      let window: WindowBounds | undefined;
      if (windowRaw !== null && typeof windowRaw === 'object') {
        const bounds = windowRaw as Record<string, unknown>;
        if (typeof bounds['width'] === 'number' && typeof bounds['height'] === 'number') {
          window = {
            width: Math.max(minWidth, Math.round(bounds['width'])),
            height: Math.max(minHeight, Math.round(bounds['height'])),
            ...(typeof bounds['x'] === 'number' ? { x: Math.round(bounds['x']) } : {}),
            ...(typeof bounds['y'] === 'number' ? { y: Math.round(bounds['y']) } : {}),
            ...(bounds['isMaximized'] === true ? { isMaximized: true } : {}),
          };
        }
      }
      return {
        recentWorkspaces: recent.slice(0, maxRecent),
        closeToTray:
          typeof raw['closeToTray'] === 'boolean' ? raw['closeToTray'] : defaults.closeToTray,
        openAtLogin:
          typeof raw['openAtLogin'] === 'boolean' ? raw['openAtLogin'] : defaults.openAtLogin,
        locale: raw['locale'] === DESKTOP_LOCALE.zh || raw['locale'] === DESKTOP_LOCALE.en ? raw['locale'] : defaults.locale,
        ...(typeof raw['zoom'] === 'number' && Number.isFinite(raw['zoom'])
          ? { zoom: Math.min(3, Math.max(-3, raw['zoom'])) }
          : {}),
        ...(workspace !== undefined ? { workspace } : {}),
        ...(window !== undefined ? { window } : {}),
      };
    } catch {
      return { ...defaults, recentWorkspaces: [] };
    }
  }
}
