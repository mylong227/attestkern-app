import { STATUS } from '@attestkern/app-contracts';
import type { DependencyPolicy } from '@attestkern/app-contracts';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import { AppText } from '../../../i18n/AppText.ts';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DeliveryExecutionEnvironment } from '../../../../types/delivery/DeliveryExecutionEnvironment.ts';
import { DeliveryProcess } from './DeliveryProcess.ts';
import { DeliveryInput } from './DeliveryInput.ts';
import { DeliveryEnvironmentInspector } from './DeliveryEnvironmentInspector.ts';
import { AppError } from '../../runtime/AppError.ts';

/** Owns attempt-local temporary files, dependency preparation and service port leases. */
export class DeliveryEnvironmentManager {
  private static readonly ports = new Set<number>();
  public constructor(private readonly directory: string, private readonly runner = new DeliveryProcess()) {}

  public async create(attemptId: string, policy: DependencyPolicy, signal: AbortSignal): Promise<DeliveryExecutionEnvironment> {
    signal.throwIfAborted();
    const temporaryDirectory = join(this.directory, 'tmp', attemptId); mkdirSync(temporaryDirectory, { recursive: true });
    const port = await this.allocatePort(signal);
    const cache = join(this.directory, 'downloads'); mkdirSync(cache, { recursive: true });
    return { temporaryDirectory, port, dependencyPolicy: policy, variables: { TEMP: temporaryDirectory, TMP: temporaryDirectory, TMPDIR: temporaryDirectory, PORT: String(port), ATTESTKERN_TASK_PORT: String(port), npm_config_cache: join(cache, 'npm'), YARN_CACHE_FOLDER: join(cache, 'yarn'), XDG_CACHE_HOME: join(cache, 'xdg') } };
  }

  public release(environment: DeliveryExecutionEnvironment): void { DeliveryEnvironmentManager.ports.delete(environment.port); }

  public async prepare(workspace: string, environment: DeliveryExecutionEnvironment, signal: AbortSignal): Promise<void> {
    if (environment.dependencyPolicy === 'manual' || !existsSync(join(workspace, 'package.json'))) return;
    const manifest = this.readManifest(join(workspace, 'package.json'));
    const configured = typeof manifest['packageManager'] === 'string' ? manifest['packageManager'].split('@')[0] : undefined;
    const locks = [['npm', 'package-lock.json'], ['pnpm', 'pnpm-lock.yaml'], ['yarn', 'yarn.lock']].filter((row) => existsSync(join(workspace, row[1]!)));
    const manager = configured ?? (locks.length === 1 ? locks[0]?.[0] : undefined);
    if (manager === undefined || !locks.some((row) => row[0] === manager)) {
      throw AppError.validation(AppText.t('无法确定唯一锁文件，请明确项目包管理器或选择手动准备环境'));
    }
    const yarn1 = manager === 'yarn' && (/^yarn@1\./.test(String(manifest['packageManager'])) || /# yarn lockfile v1/.test(readFileSync(join(workspace, 'yarn.lock'), 'utf8')));
    const command = manager === 'npm' ? 'npm ci' : manager === 'pnpm' ? 'pnpm install --frozen-lockfile' : yarn1 ? 'yarn install --frozen-lockfile' : 'yarn install --immutable';
    const observed = await new DeliveryEnvironmentInspector(this.runner).inspect(manager + ' --version', workspace, environment.temporaryDirectory, signal, environment.variables);
    const expected = typeof manifest['packageManager'] === 'string' ? manifest['packageManager'].split('@')[1]?.split('+')[0] : undefined;
    if (observed.packageManager.status !== STATUS.resolved || (expected !== undefined && /^\d+\.\d+\.\d+$/.test(expected) && observed.packageManager.version !== expected)) {
      throw AppError.conflict(AppText.t('包管理器与项目声明不一致，请先准备匹配环境：') + String(manifest['packageManager'] ?? manager) + ' / ' + String(observed.packageManager.version ?? 'unresolved'));
    }
    const result = await this.runner.run(command, workspace, environment.temporaryDirectory, 600000, signal, environment.variables);
    const output = SecretRedactor.redactText(result.output);
    environment.preparation = { command, exitCode: result.exitCode, reason: result.reason, output: output.slice(0, 16000) };
    if (result.exitCode !== 0 || result.reason !== 'completed') {
      throw new AppError({
        code: 'internal',
        message: AppText.t('依赖准备失败，请核对实际 Node、包管理器和锁文件：') + output.slice(-4000),
      });
    }
  }

  private async allocatePort(signal: AbortSignal): Promise<number> {
    for (let attempt = 0; attempt < 10; attempt++) {
      signal.throwIfAborted();
      const port = await new Promise<number>((resolve, reject) => {
        const server = createServer(); server.once('error', reject);
        server.listen(0, '127.0.0.1', () => { const address = server.address(); const port = typeof address === 'object' && address !== null ? address.port : 0; server.close((error) => error === undefined && port > 0 ? resolve(port) : reject(error ?? new Error('Port allocation failed'))); });
      });
      if (!DeliveryEnvironmentManager.ports.has(port)) { DeliveryEnvironmentManager.ports.add(port); return port; }
    }
    throw AppError.unavailable(AppText.t('暂时无法分配独立服务端口，请稍后重试'));
  }

  /** Decode project metadata without echoing untrusted manifest text in parser errors. */
  private readManifest(file: string): Record<string, unknown> {
    const raw = readFileSync(file, 'utf8');
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      throw AppError.validation(AppText.t('package.json 不是有效 JSON，请修正项目清单'));
    }
    return DeliveryInput.record(parsed);
  }
}
