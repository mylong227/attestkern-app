/** 自动更新（electron-updater；签名/发布配置见 electron-builder.yml）。 */
import { app, type BrowserWindow } from 'electron';
import { autoUpdater } from 'electron-updater';
import { UPDATE_STATE } from '@attestkern/app-contracts';
import type { DesktopUpdateStatus } from '@attestkern/app-contracts';
import type { DesktopUpdateConfig } from './config.ts';
import { IPC } from '../shared/IpcChannels.ts';

/**
 * 更新状态（同时经 IPC 推给渲染层）。
 *
 * 词表与载荷形状**单一声明**在 contracts `Statuses.ts` 的 `DesktopUpdateStatus`——主进程、
 * preload、渲染层三处此前各抄一份长联合（`state` 字面量重复 21 次），渲染层少认一个态
 * 就表现为「更新横幅永久停在旧态」。
 */
export type UpdateStatus = DesktopUpdateStatus;

/** 更新服务。 */
export class UpdateService {
  private status: UpdateStatus = { state: UPDATE_STATE.idle };

  /**
   * @param getWindow 主窗口（推送状态）。
   * @param beforeInstall 安装前收尾（停 Harness）。
   * @param config 更新策略（自动下载/预发布等）。
   */
  public constructor(
    private readonly getWindow: () => BrowserWindow | null,
    private readonly beforeInstall: () => Promise<void>,
    private readonly config: DesktopUpdateConfig,
  ) {}

  /**
   * 初始化事件监听；开发态/未打包时禁用（避免 electron-updater 在 dev 下报错）。
   * @returns 无返回值。
   */
  public initialize(): void {
    if (!app.isPackaged) {
      this.set({ state: UPDATE_STATE.disabled, reason: 'development' });
      return;
    }
    autoUpdater.autoDownload = this.config.autoDownload;
    autoUpdater.autoInstallOnAppQuit = this.config.autoInstallOnAppQuit;
    // alpha 版本（0.x.y-alpha.N）必须允许预发布，否则 `allowPrerelease=false` + `latest`
    // 会让更新器永远看不到新版本——发布看起来很勤，用户却一直停在首装版。
    autoUpdater.allowPrerelease = this.config.allowPrerelease || app.getVersion().includes('-');
    autoUpdater.channel = this.config.channel;
    autoUpdater.allowDowngrade = this.config.allowDowngrade;
    autoUpdater.on('checking-for-update', () => this.set({ state: UPDATE_STATE.checking }));
    autoUpdater.on('update-available', (info) =>
      this.set({ state: UPDATE_STATE.available, version: info.version }),
    );
    autoUpdater.on('update-not-available', () => this.set({ state: UPDATE_STATE.idle }));
    autoUpdater.on('download-progress', (progress) =>
      this.set({ state: UPDATE_STATE.downloading, percent: Math.round(progress.percent) }),
    );
    autoUpdater.on('update-downloaded', (info) =>
      this.set({ state: UPDATE_STATE.downloaded, version: info.version }),
    );
    autoUpdater.on('error', (error) => this.set({ state: UPDATE_STATE.error, message: error.message }));
  }

  /**
   * 当前状态。
   * @returns 状态。
   */
  public current(): UpdateStatus {
    return this.status;
  }

  /**
   * 检查更新。
   * @returns 无返回值；错误写入状态。
   */
  public async check(): Promise<void> {
    if (!app.isPackaged) {
      this.set({ state: UPDATE_STATE.disabled, reason: 'development' });
      return;
    }
    try {
      this.set({ state: UPDATE_STATE.checking });
      await autoUpdater.checkForUpdates();
    } catch (error) {
      this.set({
        state: UPDATE_STATE.error,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 下载已发现的更新。
   * @returns 无返回值。
   */
  public async download(): Promise<void> {
    if (!app.isPackaged) return;
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      this.set({
        state: UPDATE_STATE.error,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * 安装已下载的更新：先停 Harness，再退出安装。
   * @returns 无返回值。
   */
  public async install(): Promise<void> {
    if (!app.isPackaged) return;
    if (this.status.state !== UPDATE_STATE.downloaded) return;
    await this.beforeInstall();
    autoUpdater.quitAndInstall(false, true);
  }

  /**
   * 更新状态并推送。
   * @param status 新状态。
   * @returns 无返回值。
   */
  private set(status: UpdateStatus): void {
    this.status = status;
    const window = this.getWindow();
    if (window !== null && !window.isDestroyed()) {
      window.webContents.send(IPC.updateStatus, status);
    }
  }
}
