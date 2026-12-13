import { AppText } from '../../../i18n/AppText.ts';
import { mkdirSync, unlinkSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AsyncChildProcess, SecretRedactor } from '../../../../host/kernel/util.ts';

/** Git operations use explicit directories and temporary indices. */
export class DeliveryGit {
  private readonly excludes = ['.attestkern', '.attestkern-storage', 'node_modules'].flatMap((name) => [':(exclude,glob)**/' + name, ':(exclude,glob)**/' + name + '/**']).concat([':(exclude,glob)**/.env', ':(exclude,glob)**/.env.local']);
  private queue: Promise<unknown> = Promise.resolve();

  public constructor(private readonly temp: string) { mkdirSync(temp, { recursive: true }); }

  public async run(cwd: string, args: readonly string[], signal?: AbortSignal, overrides?: NodeJS.ProcessEnv, preserveWhitespace = false): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_NAMESPACE']) delete env[name];
    Object.assign(env, overrides);
    const result = await AsyncChildProcess.spawnSyncAsync('git', [...args], { cwd, env, encoding: 'utf8', timeout: 120000, ...(signal === undefined ? {} : { signal }) });
    if (result.status !== 0 || result.error !== undefined) throw new Error(SecretRedactor.redactText(result.stderr || result.error?.message || AppText.t('Git 操作失败')));
    return preserveWhitespace ? result.stdout : result.stdout.trim();
  }

  public async root(cwd: string): Promise<string> {
    return realpathSync(await this.run(cwd, ['rev-parse', '--show-toplevel']));
  }

  public async serialized<T>(action: () => Promise<T>): Promise<T> {
    const operation = this.queue.then(action, action);
    this.queue = operation.catch(() => {});
    return operation;
  }

  public async revision(cwd: string, signal?: AbortSignal): Promise<string> {
    const index = join(this.temp, randomUUID() + '.index');
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.run(cwd, ['read-tree', 'HEAD'], signal, env);
      await this.run(cwd, ['add', '--update'], signal, env);
      await this.run(cwd, ['add', '--all', '--', '.', ...this.excludes], signal, env);
      return await this.run(cwd, ['write-tree'], signal, env);
    } finally {
      for (const path of [index, index + '.lock']) {
        try { unlinkSync(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      }
    }
  }

  public async diff(cwd: string, base: string, signal?: AbortSignal): Promise<string> {
    const revision = await this.revision(cwd, signal);
    return this.run(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--stat', base, revision], signal);
  }

  public async patch(cwd: string, base: string, signal?: AbortSignal): Promise<string> {
    const revision = await this.revision(cwd, signal);
    return this.run(cwd, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', base, revision], signal);
  }

  public async seal(cwd: string, revision: string, message: string, branch: string, signal?: AbortSignal): Promise<string> {
    const ref = 'refs/heads/' + branch;
    if (!branch.startsWith('attestkern-delivery/') || await this.run(cwd, ['symbolic-ref', 'HEAD'], signal) !== ref) throw new Error(AppText.t('工作树分支归属已变化'));
    const parent = await this.run(cwd, ['rev-parse', ref], signal);
    if (await this.revision(cwd, signal) !== revision) throw new Error(AppText.t('代码已变化，请重新验证和评审'));
    const parentTree = await this.run(cwd, ['rev-parse', parent + '^{tree}'], signal);
    const commit = parentTree === revision ? parent : await this.run(cwd, ['-c', 'user.name=AttestKernel', '-c', 'user.email=attestkern@localhost', 'commit-tree', revision, '-p', parent, '-m', message], signal);
    await this.run(cwd, ['update-ref', ref, commit, parent], signal);
    if (await this.run(cwd, ['symbolic-ref', 'HEAD'], signal) !== ref) throw new Error(AppText.t('保存过程中工作树分支被切换，已保留改动'));
    await this.run(cwd, ['read-tree', revision], signal);
    if (await this.revision(cwd, signal) !== revision) throw new Error(AppText.t('保存结果时检测到新改动，请重新验证'));
    return commit;
  }
}
