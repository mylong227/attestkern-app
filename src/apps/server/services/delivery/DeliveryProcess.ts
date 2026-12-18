import { AppText } from '../../../i18n/AppText.ts';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SecretRedactor } from '../../../../host/kernel/util.ts';
import { StringDecoder } from 'node:string_decoder';
import type { DeliveryProcessResult } from '../../../../types/delivery/DeliveryProcessResult.ts';
import { PROCESS_REASON } from '@attestkern/app-contracts';
import { RequestContext } from '../../runtime/RequestContext.ts';

/**
 * 交付验证子进程的环境白名单。
 *
 * 为什么不能用 `{ ...process.env }`：交付 agent 会改工作树，验证阶段又执行 `npm ci`；
 * lockfile 里的恶意依赖可在 postinstall 读到宿主的 `ATTESTKERN_SERVE_TOKEN`、`*_API_KEY`、
 * 云凭据并外传——「代码执行」就升级成「宿主凭据泄露」。这里只传运行工具链所需的最小集合，
 * 其余（含全部 `ATTESTKERN_*`）一律不继承。
 */
const ENV_ALLOWLIST: readonly string[] = [
  'PATH',
  'PATHEXT',
  'SystemRoot',
  'SystemDrive',
  'windir',
  'ComSpec',
  'PSModulePath',
  'HOME',
  'USERPROFILE',
  'HOMEDRIVE',
  'HOMEPATH',
  'APPDATA',
  'LOCALAPPDATA',
  'PROGRAMDATA',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramW6432',
  'LANG',
  'LC_ALL',
  'TZ',
  'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE',
  'OS',
  'CI',
];

/** Executes explicitly configured checks and owns their process trees. */
export class DeliveryProcess {
  public async run(command: string, cwd: string, temp: string, timeoutMs: number, signal: AbortSignal, variables: Readonly<Record<string, string>> = {}): Promise<DeliveryProcessResult> {
    signal.throwIfAborted();
    mkdirSync(temp, { recursive: true });
    return new Promise((resolve) => {
      const windows = process.platform === 'win32';
      const child = spawn(windows ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : '/bin/sh',
        // 自带 runner 是应用内的可信脚本：仅对本子进程 Bypass，避免 RemoteSigned/zone 策略把每一道校验误判成验证失败。
        windows ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./WindowsTaskRunner.ps1', import.meta.url)), '-CommandBase64', Buffer.from(command, 'utf8').toString('base64')] : ['-c', command], {
          cwd, windowsHide: true, detached: !windows,
          env: DeliveryProcess.environmentOf(temp, variables), stdio: ['ignore', 'pipe', 'pipe'],
        });
      let output = '';
      let outputBytes = 0;
      let outputLimited = false;
      const stdoutDecoder = new StringDecoder('utf8'); const stderrDecoder = new StringDecoder('utf8');
      let settled = false;
      let canceled = false;
      let reason: DeliveryProcessResult['reason'] = 'completed';
      const stop = (): void => {
        clearTimeout(timer);
        if (child.pid === undefined) return;
        if (windows) {
          const killer = spawn(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'taskkill.exe'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.on('error', () => { child.kill(); });
        } else {
          try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
        }
      };
      const abort = (): void => { canceled = true; if (reason === 'completed') reason = 'canceled'; stop(); };
      const timer = setTimeout(() => { output += AppText.t('\n命令超时，已终止进程树'); canceled = true; reason = PROCESS_REASON.timedOut; stop(); }, timeoutMs);
      const finish = (exitCode: number | null): void => {
        if (settled) return;
        settled = true;
        output += stdoutDecoder.end() + stderrDecoder.end();
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        resolve({ exitCode, canceled: canceled || signal.aborted, reason: reason === 'completed' && signal.aborted ? 'canceled' : reason, output: SecretRedactor.redactText(output) });
      };
      const consume = (chunk: Buffer, decoder: StringDecoder): void => {
        if (settled || outputLimited) return;
        const remaining = Math.max(0, 2_000_000 - outputBytes); outputBytes += chunk.length;
        output += decoder.write(chunk.subarray(0, remaining));
        if (outputBytes > 2_000_000) { outputLimited = true; output += AppText.t('\n输出超过 2MB，已终止'); canceled = true; reason = 'output_limit'; stop(); }
      };
      child.stdout.on('data', (chunk: Buffer) => consume(chunk, stdoutDecoder));
      child.stderr.on('data', (chunk: Buffer) => consume(chunk, stderrDecoder));
      child.on('error', (error) => { reason = PROCESS_REASON.spawnFailed; output += '\n' + error.message; finish(null); });
      child.on('close', finish);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
    });
  }

  /**
   * 构造子进程环境：宿主白名单 + 显式 variables + Node/临时目录覆盖。
   * @param temp 本次执行专属临时目录
   * @param variables 环境管理方注入的变量（缓存目录 / PORT 等，非密钥）
   * @returns 可直接交给 spawn 的环境表
   */
  private static environmentOf(
    temp: string,
    variables: Readonly<Record<string, string>>,
  ): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const key of ENV_ALLOWLIST) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    return {
      ...env,
      ...variables,
      ...RequestContext.propagationEnv(),
      PATH: dirname(process.execPath) + delimiter + (env['PATH'] ?? ''),
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
    };
  }
}
