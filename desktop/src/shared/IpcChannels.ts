/**
 * 主进程 ↔ preload 的 IPC 通道名**单一声明**（2026-12-15 硬编码收口）。
 *
 * 为什么集中：通道名两头各写一遍——`ipcMain.handle('attestkern:getInfo', …)` 在
 * `main/ipc.ts`，`ipcRenderer.invoke('attestkern:getInfo')` 在 `preload.ts`。拼错不报错：
 * 渲染层调用会一直 pending / 静默 reject，表现为「设置页点了没反应」。
 *
 * 为什么放在 desktop 内而不是 contracts：通道名只存在于 Electron 主/渲染两个上下文之间，
 * web 工作台的 `DesktopBridge` 只消费 preload 暴露的方法名（见 `web/src/core/desktop/`），
 * 不直接认通道名，放进共享包会让契约面背上壳层实现细节。
 *
 * 命名约定：`attestkern:<动词短语>`；窗口控制单独放 `attestkern:win:*` 子族。
 */
export const IPC = {
  // —— 请求/应答（ipcMain.handle ↔ ipcRenderer.invoke） ——
  /** 应用信息（版本/平台/工作区/偏好）。 */
  getInfo: 'attestkern:getInfo',
  /** 同步壳层语言。 */
  setLocale: 'attestkern:setLocale',
  /** 打开诊断目录视图。 */
  showDiagnostics: 'attestkern:showDiagnostics',
  /** 任务栏进度条（0–1，负数清除）。 */
  setProgress: 'attestkern:setProgress',
  /** 关闭时最小化到托盘。 */
  setCloseToTray: 'attestkern:setCloseToTray',
  /** 开机自动启动。 */
  setOpenAtLogin: 'attestkern:setOpenAtLogin',
  /** 打开日志目录。 */
  openLogs: 'attestkern:openLogs',
  /** 重启侧车（Harness）。 */
  restartHarness: 'attestkern:restartHarness',
  /** 在文件管理器中定位路径。 */
  revealPath: 'attestkern:revealPath',
  /** 系统通知。 */
  notify: 'attestkern:notify',
  /** 手动检查更新。 */
  checkForUpdates: 'attestkern:checkForUpdates',
  /** 下载已发现的更新。 */
  downloadUpdate: 'attestkern:downloadUpdate',
  /** 安装已下载的更新。 */
  installUpdate: 'attestkern:installUpdate',
  /** 读取当前更新状态。 */
  getUpdateStatus: 'attestkern:getUpdateStatus',
  /** 窗口最小化。 */
  winMinimize: 'attestkern:win:minimize',
  /** 窗口最大化切换。 */
  winToggleMaximize: 'attestkern:win:toggleMaximize',
  /** 窗口关闭。 */
  winClose: 'attestkern:win:close',

  // —— 推送（webContents.send ↔ ipcRenderer.on） ——
  /** 更新状态变化。 */
  updateStatus: 'attestkern:updateStatus',
  /** 通知被点击（带会话 id）。 */
  notificationClick: 'attestkern:notificationClick',
  /** 深链到达（协议唤起）。 */
  deepLink: 'attestkern:deepLink',
  /** 全局快捷键触发快速记录。 */
  quickCapture: 'attestkern:quickCapture',
} as const;

/** IPC 通道名联合。 */
export type IpcChannel = (typeof IPC)[keyof typeof IPC];

/** 请求/应答通道（主进程 `handle`，preload 用 `invoke`）。 */
export const IPC_INVOKE_CHANNELS: readonly IpcChannel[] = [
  IPC.getInfo,
  IPC.setLocale,
  IPC.showDiagnostics,
  IPC.setProgress,
  IPC.setCloseToTray,
  IPC.setOpenAtLogin,
  IPC.openLogs,
  IPC.restartHarness,
  IPC.revealPath,
  IPC.notify,
  IPC.checkForUpdates,
  IPC.downloadUpdate,
  IPC.installUpdate,
  IPC.getUpdateStatus,
  IPC.winMinimize,
  IPC.winToggleMaximize,
  IPC.winClose,
];

/** 推送通道（主进程 `send`，preload 用 `on` 订阅）。 */
export const IPC_PUSH_CHANNELS: readonly IpcChannel[] = [
  IPC.updateStatus,
  IPC.notificationClick,
  IPC.deepLink,
  IPC.quickCapture,
];
