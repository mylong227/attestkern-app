import { AppText } from '../i18n/AppText.ts';
/**
 * `serve` 启动收尾的实例记录/就绪文件/UI 地址输出（从 `CliServerCmds` 外移）。
 *
 * 为什么单独成文件：`cliServerCmds.ts` 已是历史上帝类（>500 行），再把这段塞回去会
 * 触发编码标准增量门禁；外移后 `runHttpServe` 保持可读，也让“桌面就绪契约”有单点实现。
 */
import type { AppServer } from '../server/core/AppServer.ts';
import { API_VERSION } from '../../Version.ts';
import { ServeInstance } from '../../host/kernel/maintenance.ts';
import { ServeReadyFile } from './ServeReadyFile.ts';
import { ServerAuthGuard } from '../server/transport/ServerAuthGuard.ts';
import { ENV } from '@attestkern/app-contracts';

/** 启动收尾结果。 */
export interface AnnounceServeResult {
  /** 实例记录路径（`ATTESTKERN_NO_SERVE_INSTANCE=1` 时 undefined）。 */
  readonly instancePath: string | undefined;
  /** 就绪文件路径（未配置 `ATTESTKERN_READY_FILE` 时为空串）。 */
  readonly readyPath: string;
}

/** serve 启动收尾（实例记录/就绪文件/UI 地址）。 */
export class ServeAnnounce {
  private constructor() {}

  /**
   * 写入实例记录/桌面就绪文件并打印 UI 地址。
   *
   * @param app 已构造的服务端（取当前工作区）。
   * @param host 实际绑定地址。
   * @param port 实际监听端口。
   * @param token 实际生效的 Token（可能未启用）。
   * @param configuredToken 显式配置的 Token（空串表示临时 Token）。
   * @param bootstrapTicket 一次性浏览器交换码（只写入 fragment，不发送给服务端日志）。
   * @param manageInstance 是否写 `~/.attestkern/serve-*.pid`。
   * @returns 实例记录路径与就绪文件路径。
   */
  public static announce(
    app: AppServer,
    host: string,
    port: number,
    token: string | undefined,
    configuredToken: string,
    bootstrapTicket: string | undefined,
    manageInstance: boolean,
  ): AnnounceServeResult {
    // 绑定成功后才写记录（先写会留下"说要跑但没跑起来"的假记录）。
    const instancePath = manageInstance
      ? ServeInstance.announce({
          pid: process.pid,
          host,
          port,
          startedAt: new Date().toISOString(),
          workspace: app.effectiveWorkspace(),
          version: API_VERSION,
        })
      : undefined;
    // 桌面端就绪文件：只含端口/pid/工作区/版本，**不含 Token**。
    const readyPath = (process.env[ENV.readyFile] ?? '').trim();
    if (readyPath !== '') {
      ServeReadyFile.write(readyPath, {
        protocol: 1,
        pid: process.pid,
        host,
        port,
        workspace: app.effectiveWorkspace(),
        apiVersion: API_VERSION,
        harnessVersion: API_VERSION,
        startedAt: new Date().toISOString(),
      });
    }
    const loopback = ServerAuthGuard.isLoopback(host);
    const authNote =
      token === undefined
        ? AppText.t('（未启用鉴权；仅回环可访问）')
        : !loopback
          ? AppText.t('（已启用 Bearer 鉴权；令牌不回显，请经 Authorization 头或 TLS 反代登录获取）')
          : configuredToken !== ''
            ? AppText.t('（已启用 Bearer 鉴权）')
            : AppText.t('（已启用本机会话交换码；请用下面的带一次性码 URL 打开）');
    // 非回环部署必须位于 TLS 反代之后（`assertBindSafe` 已强制显式声明），对外 scheme 记为 https。
    const scheme =
      loopback || process.env[ENV.noUiUrl] === '1' ? 'http' : 'https';
    // 非回环绝不把令牌回显到 stdout（CI 日志/终端录屏会把它变成长期凭据）；调用方从
    // `ATTESTKERN_SERVE_TOKEN` 或桌面就绪文件之外的安全通道获取。
    const baseUrl = `${scheme}://${host}:${port}`;
    const uiUrl =
      token === undefined || !loopback || bootstrapTicket === undefined || bootstrapTicket === ''
        ? baseUrl
        : `${baseUrl}/#bootstrap=${encodeURIComponent(bootstrapTicket)}`;
    if (process.env[ENV.noUiUrl] === '1') {
      // 桌面端自己拼带 Token 的 URL；绝不把 Token 打进侧车 stdout/日志。
      process.stdout.write(`AttestKernel UI: ${scheme}://${host}:${port}（Token 已抑制）\n`);
    } else {
      process.stdout.write(`AttestKernel UI: ${uiUrl} ${authNote}\n`);
    }
    return { instancePath, readyPath };
  }
}
