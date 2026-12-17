/** Harness 侧车进程管理：spawn / 就绪 / 健康 / 优雅停 / 强杀兜底。 */
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { DesktopLogger } from './Logger.ts';
import type { DesktopHarnessConfig } from './Config.ts';
import { HARNESS_STATE } from '@attestkern/app-contracts';
import type { HarnessState as HarnessStateContract } from '@attestkern/app-contracts';
import { HarnessStartFailure } from './app/HarnessStartFailure.ts';
import type { ReadyInfo } from './lib/Ready.ts';
import { assertReadyz, waitForExit, waitForReadyFile } from './lib/Ready.ts';

/** 侧车状态（值表单一声明在 contracts `HARNESS_STATE`）。 */
export type HarnessState = HarnessStateContract;

/** 启动参数。 */
export interface HarnessOptions {
  /** 工作区绝对路径。 */
  readonly workspace: string;
  /** CLI 入口。 */
  readonly entry: string;
  /** node 可执行文件/命令。 */
  readonly node: string;
  /** 就绪文件目录。 */
  readonly runDir: string;
  /** 模型缓存目录（侧车可写，不能落在 Program Files）。 */
  readonly modelDir: string;
  /** 向量缓存目录。 */
  readonly vectorDir: string;
  /** 日志器。 */
  readonly logger: DesktopLogger;
  /** 侧车超时/主机/token 等配置。 */
  readonly config: DesktopHarnessConfig;
}

/** 就绪句柄。 */
export interface HarnessHandle {
  /** 实际主机。 */
  readonly host: string;
  /** 实际端口。 */
  readonly port: number;
  /** 本次 Token（仅内存）。 */
  readonly token: string;
  /** 工作区。 */
  readonly workspace: string;
}

/**
 * 构造 Harness 子进程环境。
 *
 * 关键：侧车是独立 `node.exe`，会读 `NODE_OPTIONS` 等；即使 Electron 关了 fuse 也管不到它。
 * 因此这里显式清洗危险变量，并只注入受控的 `ATTESTKERN_*`。
 * @param base 父进程环境。
 * @param extra 受控变量。
 * @returns 清洗后的环境。
 */
export function buildHarnessEnv(
  base: NodeJS.ProcessEnv,
  extra: Readonly<Record<string, string>>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of [
    'NODE_OPTIONS',
    'NODE_PATH',
    'NODE_EXTRA_CA_CERTS',
    'ELECTRON_RUN_AS_NODE',
    'ELECTRON_NO_ASAR',
  ]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(extra)) env[key] = value;
  return env;
}

/** Harness 侧车管理器。 */
export class HarnessSupervisor extends EventEmitter {
  /** 侧车输出保留行数（启动失败时随异常带出去）。 */
  private static readonly OUTPUT_HISTORY = 200;
  private child: ChildProcessWithoutNullStreams | undefined;
  private state: HarnessState = 'idle';
  private handle: HarnessHandle | undefined;
  private readyPath: string | undefined;
  private startPromise: Promise<HarnessHandle> | undefined;
  private stopPromise: Promise<void> | undefined;
  /** 本次启动以来的侧车输出（有界，够排障即可，不无限涨内存）。 */
  private readonly output: string[] = [];

  /**
   * @param options 启动参数。
   */
  public constructor(private readonly options: HarnessOptions) {
    super();
  }

  /**
   * 当前状态。
   * @returns 状态。
   */
  public getState(): HarnessState {
    return this.state;
  }

  /**
   * 当前就绪句柄。
   * @returns 句柄；未就绪为 undefined。
   */
  public current(): HarnessHandle | undefined {
    return this.handle;
  }

  /**
   * 启动并等待就绪。
   * @returns 就绪句柄。
   */
  public start(): Promise<HarnessHandle> {
    if (this.startPromise !== undefined) return this.startPromise;
    const operation = this.startOnce();
    this.startPromise = operation;
    const clear = (): void => {
      if (this.startPromise === operation) this.startPromise = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  private async startOnce(): Promise<HarnessHandle> {
    if (this.state === HARNESS_STATE.ready && this.handle !== undefined) return this.handle;
    if (this.child !== undefined) await this.stop();
    if (!existsSync(this.options.entry)) {
      throw new Error(`Harness 入口不存在：${this.options.entry}（先运行 npm run build）`);
    }

    this.state = HARNESS_STATE.starting;
    this.output.length = 0;
    const token = randomBytes(this.options.config.tokenBytes).toString('hex');
    mkdirSync(this.options.runDir, { recursive: true });
    const readyPath = join(
      this.options.runDir,
      `${this.options.config.readyFilePrefix}-${String(process.pid)}-${String(Date.now())}.json`,
    );
    this.readyPath = readyPath;
    const env = buildHarnessEnv(process.env, {
      ATTESTKERN_SERVE_TOKEN: token,
      ATTESTKERN_READY_FILE: readyPath,
      ATTESTKERN_CONTROL_STDIO: '1',
      ATTESTKERN_NO_SERVE_INSTANCE: '1',
      ATTESTKERN_NO_UI_URL: '1',
      ATTESTKERN_EMBEDDING_CACHE_DIR: this.options.modelDir,
      ATTESTKERN_VEC_CACHE: this.options.vectorDir,
      NO_COLOR: '1',
    });

    this.options.logger.write(
      'main',
      `spawn harness: ${this.options.node} ${this.options.entry} (workspace=${this.options.workspace})`,
    );
    const startedAt = Date.now();
    const child = spawn(
      this.options.node,
      [this.options.entry, 'serve', '--port', '0', '--workspace', this.options.workspace],
      {
        cwd: this.options.workspace,
        env,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    this.child = child;
    this.pipe(child);

    child.once('error', (error) => {
      if (this.child !== child) return;
      this.options.logger.write('main', `harness spawn error: ${error.message}`);
      if (this.state === HARNESS_STATE.starting) {
        this.state = HARNESS_STATE.crashed;
        this.emit('crashed', error);
      }
    });
    child.once('exit', (code, signal) => {
      if (this.child !== child) return;
      const phase = this.state;
      const unexpected = phase === HARNESS_STATE.ready;
      this.options.logger.write(
        'main',
        `harness exit code=${String(code)} signal=${String(signal)} phase=${phase}`,
      );
      this.child = undefined;
      this.handle = undefined;
      if (phase === HARNESS_STATE.starting) {
        // 启动失败由 start() 的 waitForReadyFile 抛错统一处理，避免和 crash 面板重复弹窗。
        this.state = HARNESS_STATE.crashed;
        return;
      }
      if (unexpected) {
        this.state = HARNESS_STATE.crashed;
        this.emit('crashed', new Error(`Harness 意外退出（code=${String(code)}）`));
      } else if (phase === HARNESS_STATE.stopping) {
        this.state = HARNESS_STATE.idle;
      }
    });

    try {
      const config = this.options.config;
      const ready: ReadyInfo = await waitForReadyFile(
        readyPath,
        child,
        config.readyTimeoutMs,
        config.readyPollIntervalMs,
      );
      await assertReadyz(ready.port, token, {
        host: config.host,
        timeoutMs: config.readyzTimeoutMs,
        probeTimeoutMs: config.readyzProbeTimeoutMs,
        retryIntervalMs: config.readyzRetryIntervalMs,
      });
      if (this.child !== child || child.exitCode !== null || this.state !== HARNESS_STATE.starting) {
        throw new Error('Harness 启动已取消');
      }
      this.handle = { host: ready.host, port: ready.port, token, workspace: ready.workspace };
      this.state = HARNESS_STATE.ready;
      this.options.logger.write(
        'main',
        `harness ready on ${ready.host}:${String(ready.port)} (${String(Date.now() - startedAt)}ms)`,
      );
      return this.handle;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      // 失败原因 + 最近输出一起写日志（harness 日志里也有逐行原文，这里给主日志一个锚点）。
      this.options.logger.write(
        'main',
        `harness start failed after ${String(Date.now() - startedAt)}ms: ${reason}`,
      );
      this.state = HARNESS_STATE.crashed;
      await this.stop().catch(() => undefined);
      // 对话框只显示「超时/退出码」时用户无法自查；带上侧车最后几行输出（已脱敏的是日志，
      // 这里保留原文，仅供本机排障，不写回日志以免重复）。
      throw new HarnessStartFailure(reason, this.recentOutput(20));
    }
  }

  /**
   * 优雅停止；按配置等待后强杀，再按配置等待后树杀（Windows）。
   * @returns 无返回值。
   */
  public stop(): Promise<void> {
    if (this.stopPromise !== undefined) return this.stopPromise;
    const operation = this.stopOnce();
    this.stopPromise = operation;
    const clear = (): void => {
      if (this.stopPromise === operation) this.stopPromise = undefined;
    };
    void operation.then(clear, clear);
    return operation;
  }

  private async stopOnce(): Promise<void> {
    const child = this.child;
    if (child === undefined) {
      this.state = HARNESS_STATE.idle;
      this.cleanupReady();
      return;
    }
    this.state = HARNESS_STATE.stopping;
    this.options.logger.write('main', 'stopping harness (stdin shutdown)');
    try {
      child.stdin.write('{"type":"shutdown"}\n');
      child.stdin.end();
    } catch {
      // 管道可能已断；走强杀兜底。
    }
    const config = this.options.config;
    if (!(await waitForExit(child, config.stopGraceMs))) {
      this.options.logger.write(
        'main',
        `harness did not exit in ${String(config.stopGraceMs)}ms; killing`,
      );
      if (process.platform === 'win32') {
        // **先树杀**：直接 `child.kill()` 会让 node 根进程先退出，PID 随即失效，
        // `taskkill /T` 就枚举不到它拉起的 MCP 网关/worker（孙进程继续占端口/工作区锁）。
        HarnessSupervisor.killTree(child.pid);
        if (!(await waitForExit(child, config.killGraceMs))) child.kill();
      } else {
        // POSIX spawn 未 detached，没有独立进程组；killTree 只 SIGKILL 根进程。
        HarnessSupervisor.killTree(child.pid);
        if (!(await waitForExit(child, config.killGraceMs))) child.kill();
      }
    }
    this.child = undefined;
    this.handle = undefined;
    this.state = HARNESS_STATE.idle;
    this.cleanupReady();
  }

  /**
   * 转发 stdout/stderr 到日志（逐行）。
   * @param child 子进程。
   * @returns 无返回值。
   */
  private pipe(child: ChildProcessWithoutNullStreams): void {
    const stdout = createInterface({ input: child.stdout, crlfDelay: Infinity });
    stdout.on('line', (line) => {
      this.record(line);
      this.options.logger.write('harness', line);
    });
    const stderr = createInterface({ input: child.stderr, crlfDelay: Infinity });
    stderr.on('line', (line) => {
      this.record(line);
      this.options.logger.write('harness', line);
    });
  }

  /**
   * 记录一行侧车输出（有界：只留最近 `OUTPUT_HISTORY` 行）。
   * @param line 输出行。
   * @returns 无返回值。
   */
  private record(line: string): void {
    this.output.push(line);
    if (this.output.length > HarnessSupervisor.OUTPUT_HISTORY) this.output.shift();
  }

  /**
   * 取最近若干行侧车输出（按发生顺序）。
   * @param limit 行数上限。
   * @returns 只读行数组；limit 非正时为空。
   */
  private recentOutput(limit: number): readonly string[] {
    const count = Math.max(0, Math.floor(limit));
    return count === 0 ? [] : this.output.slice(-count);
  }

  /**
   * 删除本次就绪文件。
   * @returns 无返回值。
   */
  private cleanupReady(): void {
    if (this.readyPath !== undefined) {
      rmSync(this.readyPath, { force: true });
      this.readyPath = undefined;
    }
  }

  /**
   * Windows 进程树强杀；非 Windows 只杀本进程。
   * @param pid 进程 id。
   * @returns 无返回值。
   */
  private static killTree(pid: number | undefined): void {
    if (pid === undefined) return;
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      return;
    }
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // 已退出。
    }
  }
}
