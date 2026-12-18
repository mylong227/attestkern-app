/** 主窗口创建/加载/窗口状态。 */
import { BrowserWindow, screen, type Rectangle } from 'electron';
import type { DesktopStateStore, WindowBounds } from './DesktopState.ts';
import type { DesktopWindowConfig } from './Config.ts';
import type { HarnessHandle } from './HarnessSupervisor.ts';
import { resolveAppIconPath } from './app/AppIcon.ts';
// 启动页兜底文案引用消息表单一真源：不再复写字面量（改文案只动 messages.ts 一处，
// 此前这里散落一份中文副本会静默漂移，2026-11-18 硬编码清理批次）。
import { DESKTOP_MESSAGES } from './i18n/Messages.ts';
import { DESKTOP_LOCALE } from '@attestkern/app-contracts';
import { installHarnessRequestAuth } from './Security.ts';

/** 启动页（内联 data URL：不依赖 asar 内文件路径，规避 packaged `ERR_FILE_NOT_FOUND`）。 */
const loadingHtml = (hint: string, lang: string): string =>
  `<!doctype html><html lang="${lang}"><head><meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" /><title>AttestKernel</title>
<style>
:root{color-scheme:dark;--ink:#fdfcf9;--muted:#a9a39a;--bg:#16181d;--accent:#6f7bd8}
*{box-sizing:border-box}html,body{height:100%;margin:0}
body{display:grid;place-items:center;background:radial-gradient(1200px 600px at 50% 20%,#252a36 0%,var(--bg) 60%);
color:var(--ink);font-family:"Segoe UI","Microsoft YaHei",system-ui,sans-serif;user-select:none}
.wrap{display:grid;gap:18px;justify-items:center}
.mark{width:56px;height:56px;border-radius:14px;display:grid;place-items:center;background:#ffffff;
border:1px solid #c9d0ea;color:#3d4a86;
font:32px/1 Georgia,serif;box-shadow:0 12px 40px rgba(61,74,134,.35)}
.spinner{width:22px;height:22px;border-radius:50%;border:2px solid rgba(255,255,255,.18);
border-top-color:var(--accent);animation:spin .8s linear infinite}
.title{font-size:15px;letter-spacing:.08em}.hint{font-size:12px;color:var(--muted)}
@keyframes spin{to{transform:rotate(360deg)}}
</style></head><body><div class="wrap"><div class="mark">Ω</div><div class="spinner"></div>
<div class="title">ATTESTKERN</div><div class="hint">${hint}</div></div></body></html>`;
export interface MainWindowOptions {
  /** preload 绝对路径。 */
  readonly preload: string;
  /** 桌面偏好（窗口 bounds）。 */
  readonly state: DesktopStateStore;
  /** 窗口尺寸/外观配置。 */
  readonly config: DesktopWindowConfig;
  /** 是否在 ready-to-show 时自动显示（`--hidden`/开机启动时为 false）。 */
  readonly autoShow?: boolean;
  /** 启动页提示文案（跟随桌面语言）。 */
  readonly loadingHint?: string;
  /** 启动页 `<html lang>`。 */
  readonly loadingLang?: string;
}

/**
 * 让保存的 bounds 至少有一角落在当前显示器内。
 * @param bounds 保存的 bounds。
 * @param config 窗口尺寸配置（默认宽高/最小宽高）。
 * @returns 可用的 bounds。
 */
export function ensureVisibleBounds(
  bounds: WindowBounds | undefined,
  config: DesktopWindowConfig,
): Rectangle {
  const primary = screen.getPrimaryDisplay().workArea;
  const fallbackWidth = Math.min(config.width, primary.width);
  const fallbackHeight = Math.min(config.height, primary.height);
  const fallback: Rectangle = {
    x: primary.x + Math.max(0, Math.round((primary.width - fallbackWidth) / 2)),
    y: primary.y + Math.max(0, Math.round((primary.height - fallbackHeight) / 2)),
    width: fallbackWidth,
    height: fallbackHeight,
  };
  if (bounds === undefined) return fallback;
  // 只要求「有交集」不够：保存的窗口可能比当前屏幕高，底部（页脚/设置）会掉到屏幕外。
  // 这里按目标显示器的 workArea 同时夹取宽高与 x/y，窗口必须完整落在工作区内。
  const area = screen.getDisplayMatching({
    x: bounds.x ?? fallback.x,
    y: bounds.y ?? fallback.y,
    width: Math.max(config.minWidth, Math.round(bounds.width)),
    height: Math.max(config.minHeight, Math.round(bounds.height)),
  }).workArea;
  const width = Math.min(Math.max(config.minWidth, Math.round(bounds.width)), area.width);
  const height = Math.min(Math.max(config.minHeight, Math.round(bounds.height)), area.height);
  const x = Math.min(Math.max(bounds.x ?? fallback.x, area.x), area.x + area.width - width);
  const y = Math.min(Math.max(bounds.y ?? fallback.y, area.y), area.y + area.height - height);
  return { x, y, width, height };
}

/**
 * 创建主窗口并先显示加载页。
 * @param options 选项。
 * @returns 主窗口。
 */
export function createMainWindow(options: MainWindowOptions): BrowserWindow {
  const config = options.config;
  const bounds = ensureVisibleBounds(options.state.get().window, config);
  const window = new BrowserWindow({
    ...bounds,
    minWidth: config.minWidth,
    minHeight: config.minHeight,
    show: false,
    title: 'AttestKernel',
    // 任务栏/窗口图标 = 项目标识（Ω 芯片）。Windows 传多尺寸 ICO：任务栏按 DPI
    // 直接取 16/20/24/32/48 帧，不会把 512 PNG 缩放成糊块；其它平台用 512 PNG。
    icon: resolveAppIconPath(__dirname, process.platform),
    backgroundColor: config.backgroundColor,
    autoHideMenuBar: config.autoHideMenuBar,
    // win32 **无边框窗口**（2026-10-31 用户口径：桌面 APP 无边框 + 极简/iOS 风）：
    // 整个系统框（标题栏 + 1px 窗口边线）全部交给 UI 自绘（TitlebarStrip 拖拽区 +
    // preload 的 minimizeWindow/toggleMaximizeWindow/closeWindow 三枚 IPC）。
    // frame:false 的可缩放窗口在 Windows 上仍保留 WS_THICKFRAME ⇒ 边缘缩放不受影响；
    // Win11 由 DWM 统一画圆角。其它平台维持原生标题栏（UI 读 windowFrame==='native'
    // 不渲染标题条）。preload 的 windowFrame 仍报 'hidden'——对 UI 是同一份契约。
    ...(process.platform === 'win32' ? { frame: false as const } : {}),
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      spellcheck: false,
      backgroundThrottling: config.backgroundThrottling,
      preload: options.preload,
    },
  });

  // 最大化恢复（2026-11-06 实用性打磨）：getNormalBounds 只存普通 bounds，最大化状态
  // 单独记 —— 不恢复的话，最大化关掉的窗口每次都以普通尺寸重开，用户每天都要重新最大化。
  if (options.state.get().window?.isMaximized === true) {
    window.maximize();
  }
  // 页面缩放（Ctrl+滚轮 / 菜单 ±）：恢复上次级别并随改随存（clamp ±3 档，约 50%–200%）。
  const savedZoom = options.state.get().zoom;
  if (typeof savedZoom === 'number' && Number.isFinite(savedZoom)) {
    window.webContents.setZoomLevel(savedZoom);
  }
  window.webContents.on('zoom-changed', (_event, direction) => {
    const wc = window.webContents;
    if (window.isDestroyed()) return;
    const next = Math.min(3, Math.max(-3, wc.getZoomLevel() + (direction === 'in' ? 0.5 : -0.5)));
    wc.setZoomLevel(next);
    options.state.rememberZoom(next);
  });
  window.once('ready-to-show', () => {
    if (options.autoShow !== false) window.show();
  });
  window.on('close', () => {
    if (!window.isDestroyed()) {
      const current = window.getNormalBounds();
      options.state.rememberWindow({
        x: current.x,
        y: current.y,
        width: current.width,
        height: current.height,
        isMaximized: window.isMaximized(),
      });
    }
  });
  void window.loadURL(
    `data:text/html;charset=utf-8,${encodeURIComponent(
      loadingHtml(
        options.loadingHint ?? DESKTOP_MESSAGES[DESKTOP_LOCALE.zh]['window.starting'],
        options.loadingLang ?? DESKTOP_LOCALE.zh,
      ),
    )}`,
  );
  return window;
}

/**
 * 加载 Harness UI（URL 不含认证信息；主进程按 origin 注入 Bearer，renderer 不可见）。
 * @param window 主窗口。
 * @param handle Harness 句柄。
 * @returns 无返回值。
 */
export function loadHarness(window: BrowserWindow, handle: HarnessHandle): void {
  const authority = handle.host.includes(':') ? `[${handle.host}]` : handle.host;
  installHarnessRequestAuth(
    window.webContents.session,
    handle.port,
    handle.token,
    handle.host,
  );
  const url = `http://${authority}:${String(handle.port)}/`;
  void window.loadURL(url);
}
