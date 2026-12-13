/** 沙箱 preload：只暴露 window.attestkern 最小桥，不暴露 ipcRenderer/Node。 */
import { contextBridge, ipcRenderer, webUtils } from 'electron';

/** 桥 API 版本（与 UI/壳握手；变更即 bump）。 */
const API_VERSION = 3;

/** 通知输入（与主进程 NotifyInput 对齐）。 */
interface NotifyInput {
  readonly title: string;
  readonly body: string;
  readonly sessionId?: string;
}

/** 更新状态（与主进程 UpdateStatus 对齐）。 */
type UpdateStatus =
  | { readonly state: 'idle' }
  | { readonly state: 'checking' }
  | { readonly state: 'available'; readonly version: string }
  | { readonly state: 'downloading'; readonly percent: number }
  | { readonly state: 'downloaded'; readonly version: string }
  | { readonly state: 'error'; readonly message: string }
  | { readonly state: 'disabled'; readonly reason: string };

/**
 * 订阅主进程事件。
 * @param channel 通道。
 * @param listener 回调。
 * @returns 取消订阅函数。
 */
function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_event: unknown, value: T): void => listener(value);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

const api = Object.freeze({
  apiVersion: API_VERSION,
  getInfo: () => ipcRenderer.invoke('attestkern:getInfo'),
  setCloseToTray: (enabled: boolean) => ipcRenderer.invoke('attestkern:setCloseToTray', enabled),
  // B3 语言收敛（纯增量能力，旧 UI 不调用无害）：跟随 web 设置切换壳层语言。
  setDesktopLocale: (locale: 'zh-CN' | 'en-US') => ipcRenderer.invoke('attestkern:setLocale', locale),
  setOpenAtLogin: (enabled: boolean) => ipcRenderer.invoke('attestkern:setOpenAtLogin', enabled),
  openLogs: () => ipcRenderer.invoke('attestkern:openLogs'),
  showDiagnostics: () => ipcRenderer.invoke('attestkern:showDiagnostics'),
  setProgress: (value: number) => ipcRenderer.invoke('attestkern:setProgress', value),
  restartHarness: () => ipcRenderer.invoke('attestkern:restartHarness'),
  revealPath: (path: string) => ipcRenderer.invoke('attestkern:revealPath', path),
  notify: (input: NotifyInput) => ipcRenderer.invoke('attestkern:notify', input),
  checkForUpdates: () => ipcRenderer.invoke('attestkern:checkForUpdates'),
  downloadUpdate: () => ipcRenderer.invoke('attestkern:downloadUpdate'),
  installUpdate: () => ipcRenderer.invoke('attestkern:installUpdate'),
  getUpdateStatus: () => ipcRenderer.invoke('attestkern:getUpdateStatus'),
  /** 拖入文件的真实系统路径（Electron ≥32 移除 File.path 后，跨 contextBridge 的唯一正道）。 */
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  /**
   * 壳层标题栏形态：win32 **无边框窗口**（系统标题栏与边线全去，UI 自绘标题条 + 窗口
   * 控制），其余平台原生。与 minimizeWindow / toggleMaximizeWindow / closeWindow 一样是
   * **纯增量**能力：旧版 UI 读不到就按 native 处理，故 API_VERSION 不为此 bump。
   */
  windowFrame: process.platform === 'win32' ? ('hidden' as const) : ('native' as const),
  minimizeWindow: () => ipcRenderer.invoke('attestkern:win:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('attestkern:win:toggleMaximize'),
  closeWindow: () => ipcRenderer.invoke('attestkern:win:close'),
  onUpdateStatus: (listener: (status: UpdateStatus) => void) =>
    subscribe<UpdateStatus>('attestkern:updateStatus', listener),
  onNotificationClick: (listener: (sessionId: string | undefined) => void) =>
    subscribe<string | undefined>('attestkern:notificationClick', listener),
  onDeepLink: (listener: (url: string) => void) => subscribe<string>('attestkern:deepLink', listener),
  /**
   * 全局「快速提问」：主进程唤起窗口后发一次空事件，UI 收到即把焦点送进输入框。
   * 纯增量能力（旧 UI 不订阅也无害），API_VERSION 不为此 bump。
   */
  onQuickCapture: (listener: () => void) => subscribe<void>('attestkern:quickCapture', listener),
  // 2026-11-06 审计 P2：删除四个**零 UI 消费**的桥能力（pickWorkspace / openWorkspace /
  // openExternal / quit）——「只暴露最小桥」的自我声明必须属实；openWorkspace 尤其不该让
  // 渲染进程（即一次 XSS）把侧车指到任意目录。主进程托盘/菜单仍直接调用同一批实现，不经 IPC。
});

contextBridge.exposeInMainWorld('attestkern', api);
