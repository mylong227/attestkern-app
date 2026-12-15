import { CHECK_ENV_STATUS } from '@attestkern/app-contracts';
import { existsSync } from 'node:fs';
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path';
import type { DeliveryCheckEnvironment } from '../../../../types/delivery/DeliveryCheckEnvironment.ts';
import { DeliveryProcess } from './DeliveryProcess.ts';

/** Records resolved executables without changing the user's command or package manager. */
export class DeliveryEnvironmentInspector {
  public constructor(private readonly runner = new DeliveryProcess()) {}

  public async inspect(command: string, cwd: string, temp: string, signal: AbortSignal, variables: Readonly<Record<string, string>>): Promise<DeliveryCheckEnvironment> {
    const token = command.trim().match(/^(?:"([^"]+)"|'([^']+)'|([^\s]+))/);
    const first = token?.[1] ?? token?.[2] ?? token?.[3] ?? '';
    const compound = /[&|;<>\r\n]/.test(command);
    let runtime: DeliveryCheckEnvironment['runtime'] = { executable: process.execPath, version: process.version, source: 'host' };
    if (!compound && /^node(?:\.(?:exe|cmd|bat|com))?$/i.test(basename(first))) {
      const executable = this.resolve(first, cwd);
      if (executable !== undefined) {
        const sameHost = process.platform === 'win32' ? executable.toLowerCase() === process.execPath.toLowerCase() : executable === process.execPath;
        const result = sameHost ? undefined : await this.runner.run(this.quote(executable) + ' --version', cwd, temp, 10000, signal, variables);
        const version = result?.exitCode === 0 ? this.version(result.output, true) : undefined;
        runtime = { executable, version: sameHost ? process.version : version ?? 'unknown', source: 'command' };
      }
    }
    const firstName = basename(first).replace(/\.(cmd|exe|bat|com)$/i, '').toLowerCase();
    const name = ['npm', 'pnpm', 'yarn'].includes(firstName) ? firstName : command.match(/(?:^|[\s;&|])(npm|pnpm|yarn)(?:\.(?:cmd|bat|exe|com))?(?=\s|$)/)?.[1];
    if (name === undefined) return { runtime, packageManager: { name: CHECK_ENV_STATUS.notUsed, status: CHECK_ENV_STATUS.notUsed } };
    if (compound || firstName !== name) return { runtime, packageManager: { name, status: CHECK_ENV_STATUS.unresolved } };
    const executable = this.resolve(firstName === name ? first : name, cwd);
    if (executable === undefined) return { runtime, packageManager: { name, status: CHECK_ENV_STATUS.unresolved } };
    const result = await this.runner.run(this.quote(executable) + ' --version', cwd, temp, 15000, signal, variables);
    const version = this.version(result.output, false);
    return { runtime, packageManager: { name, executable, ...(result.exitCode === 0 && version !== undefined ? { version, status: CHECK_ENV_STATUS.resolved } : { status: CHECK_ENV_STATUS.unresolved }) } };
  }

  private resolve(name: string, cwd: string): string | undefined {
    const directories = name.includes('/') || name.includes('\\') ? [''] : [...(process.platform === 'win32' ? [cwd] : []), dirname(process.execPath), ...(process.env['PATH'] ?? '').split(delimiter)];
    const extensions = process.platform === 'win32' && extname(name) === '' ? ['', ...(process.env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)] : [''];
    for (const directory of directories) for (const extension of extensions) { const path = isAbsolute(name) ? name + extension : directory === '' ? resolve(cwd, name + extension) : join(directory, name + extension); if (existsSync(path)) return path; }
    return undefined;
  }

  private quote(value: string): string { return process.platform === 'win32' ? '"' + value + '"' : "'" + value.replaceAll("'", "'\"'\"'") + "'"; }
  private version(output: string, node: boolean): string | undefined { return output.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length <= 300 && (node ? /^v?\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/ : /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/).test(line)); }
}
