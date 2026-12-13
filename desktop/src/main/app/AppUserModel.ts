/**
 * Windows AppUserModelID（AUMID）解析：产品态与开发态**必须不同**。
 *
 * ## 为什么（2026-11-29 用户截图「任务栏图标不是 logo icon」）
 *
 * Windows 的任务栏按钮按 AUMID 分组，并优先用「同一 AUMID 的起始菜单快捷方式」的图标。
 * 开发态用 `electron.exe` 跑，如果它和已安装产品共用 `com.mylong227.attestkern`，
 * 那么仓里为开发测试建的 `Electron.lnk`（指向 electron.exe、图标是 Electron 的）就会
 * 把产品窗口的图标顶成 Electron 图标——与产品 exe 里嵌的 Ω 无关，重装也修不好。
 *
 * 产品态保持 `appId` 不变（快捷方式、通知、更新通道都依赖它）；开发态加 `.dev` 后缀，
 * 让两套快捷方式/窗口永远不会互相认领。
 */

/** 开发态 AUMID 后缀（产品态不加）。 */
export const DEV_AUMID_SUFFIX = '.dev';

/**
 * 解析当前进程应使用的 AppUserModelID。
 * @param appId 产品 AUMID（来自 `desktop.config.json` 的 `app.appId`）
 * @param isPackaged 是否打包运行（Electron `app.isPackaged`）
 * @returns 打包态 = appId；开发态 = `${appId}.dev`
 */
export function resolveAppUserModelId(appId: string, isPackaged: boolean): string {
  const base = appId.trim();
  return isPackaged ? base : `${base}${DEV_AUMID_SUFFIX}`;
}
