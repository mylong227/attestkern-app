import { AppText } from '../i18n/AppText.ts';
/**
 * cliNativeCmds.ts —— ExecCli 命令簇（god-class 拆分 · 第 5/6 层）。
 *
 * 承载「原生内核 / LSP」类子命令：native info|ping|tools|approval|session-submit|context|tool-call|bench、
 * lsp definition|references|hover|status。方法体逐字节等价于原 exec.ts，`private`→`protected`。
 * 继承自 CliCompareCmds（间接继承 CliDataCmds 全部数据/存储/插件子命令）。
 */

import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { NativeKernel } from '../../host/kernel/platform.ts';
import { BuiltinDefaults } from '../../host/kernel/util.ts';
import { RuleApproval } from '../../host/kernel/adapters-approval.ts';
import type { LspPort } from '../../host/kernel/contracts.ts';
import { ConfigError } from '../../host/kernel/config.ts';
import { ArgParser, CliDefaults } from './ArgParser.ts';
import { CliCompareCmds } from './CliCompareCmds.ts';

/** 原生内核 / LSP 类子命令。 */
export class CliNativeCmds extends CliCompareCmds {
  /**
   * native：FFI 下沉（#65）——Node 进程内直调 Rust 内核（N-API / .node）。
   * 用法: attestkern native info|ping|tools|approval|session-submit|context|tool-call|bench
   * @param args 子命令参数（首 token 为子动作，其余按动作解析 --name/--args 等）。
   * @returns 进程退出码：操作失败为 1，用法错误为 2，成功为 0。
   */
  protected async runNative(args: readonly string[]): Promise<number> {
    const sub = args[0];
    try {
      const kernel = new NativeKernel();
      if (sub === 'info') {
        return this.runNativeInfo(kernel);
      }
      if (sub === 'ping') {
        const r = kernel.ping();
        process.stdout.write(`${JSON.stringify(r)}\n`);
        return 0;
      }
      if (sub === 'tools') {
        const tools = kernel.toolsList();
        for (const tool of tools as Array<{ name?: string; description?: string }>) {
          process.stdout.write(`${tool.name ?? '?'}\t${tool.description ?? ''}\n`);
        }
        return 0;
      }
      if (sub === 'approval') {
        const name = this.flagValue(args, '--name') ?? args[1];
        if (name === undefined) {
          throw new Error(AppText.t('native approval 需要 --name NAME [--args JSON]'));
        }
        const approvalArgs = this.parseJsonObject(this.flagValue(args, '--args') ?? '{}', false);
        const decision = kernel.approvalCheck(name, approvalArgs);
        process.stdout.write(`${JSON.stringify(decision)}\n`);
        return 0;
      }
      if (sub === 'session-submit') {
        const submission = this.parseNativeSubmission(
          this.flagValue(args, '--submission') ?? args[1] ?? '{}',
        );
        const ops = kernel.sessionSubmit(submission);
        process.stdout.write(`${JSON.stringify(ops)}\n`);
        return 0;
      }
      if (sub === 'context') {
        const r = kernel.contextRender();
        process.stdout.write(`${JSON.stringify(r)}\n`);
        return 0;
      }
      if (sub === 'tool-call') {
        const name = this.flagValue(args, '--name') ?? args[1];
        const callId = this.flagValue(args, '--call-id') ?? 't1';
        if (name === undefined) {
          throw new Error(AppText.t('native tool-call 需要 --name NAME [--args JSON] [--call-id ID]'));
        }
        const callArgs = this.parseJsonObject(this.flagValue(args, '--args') ?? '{}', false);
        const r = kernel.toolCall(name, callArgs, callId);
        process.stdout.write(
          `${JSON.stringify({ output: r.output, wrapped: r.wrapped, rejected: r.rejected })}\n`,
        );
        return 0;
      }
      if (sub === 'bench') {
        const kind = this.flagValue(args, '--kind') ?? 'approval';
        const iterations = Number(
          this.flagValue(args, '--iterations') ?? args[1] ?? (kind === 'shell' ? '20' : '5000'),
        );
        if (kind === 'shell') {
          return this.runNativeBenchShell(kernel, iterations);
        }
        return this.runNativeBench(kernel, iterations);
      }
    } catch (error) {
      console.error(`原生内核操作失败: ${ArgParser.messageOf(error)}`);
      return 1;
    }
    process.stdout.write(
      AppText.t('用法: attestkern native info|ping|tools|approval --name N [--args JSON] | session-submit --submission JSON | context | tool-call --name N [--args JSON] [--call-id ID] | bench [--iterations N]\n'),
    );
    return 2;
  }

  /**
   * 解码 session-submit 的原始 JSON 值；语法失败固定报错，成功后的结构限制交给内核。
   * @param raw --submission 的原始取值。
   * @returns 解析出的任意 JSON 值。
   */
  private parseNativeSubmission(raw: string): unknown {
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new ConfigError(AppText.t('native --submission 必须是合法 JSON'));
    }
  }

  /**
   * native info：插件加载状态（可用性 + 路径）。
   * @param kernel 已构造的原生内核实例。
   * @returns 进程退出码：内核可用为 0，不可用为 1。
   */
  protected runNativeInfo(kernel: NativeKernel): number {
    process.stdout.write(
      `${JSON.stringify({ available: kernel.available(), modulePath: kernel.modulePath() })}\n`,
    );
    return kernel.available() ? 0 : 1;
  }

  /**
   * native bench：approval.check 热路径 native vs JS 对比（FFI 下沉收益度量）。
   * @param kernel 已构造的原生内核实例（不可用时抛错）。
   * @param iterations 基准循环次数。
   * @returns 进程退出码（恒为 0）；结果 JSON 打到 stdout（含每操作纳秒与 speedup）。
   */
  protected runNativeBench(kernel: NativeKernel, iterations: number): number {
    if (!kernel.available()) {
      throw new Error(AppText.t('原生内核不可用，无法基准（原生内核随包预编译；本仓无 native:build 脚本）'));
    }
    const jsEngine = new RuleApproval({ rules: [] });
    const req = { sessionId: 'bench', toolName: 'shell.run', target: 'echo hi' };
    const args = { command: 'echo hi' } as Record<string, unknown>;

    const jsStart = process.hrtime.bigint();
    for (let i = 0; i < iterations; i += 1) {
      void jsEngine.decide(req);
    }
    const jsNs = Number(process.hrtime.bigint() - jsStart);

    const nativeStart = process.hrtime.bigint();
    for (let i = 0; i < iterations; i += 1) {
      kernel.approvalCheck('shell.run', args);
    }
    const nativeNs = Number(process.hrtime.bigint() - nativeStart);

    const jsPerOp = jsNs / iterations;
    const nativePerOp = nativeNs / iterations;
    process.stdout.write(
      `${JSON.stringify(
        {
          kind: 'approval',
          iterations,
          jsNsPerOp: Math.round(jsPerOp),
          nativeNsPerOp: Math.round(nativePerOp),
          speedup: Number((jsPerOp / nativePerOp).toFixed(2)),
          note: AppText.t('对琐碎纯逻辑裁决，JS V8 快于 N-API 边界往返——FFI 价值在系统 API 能力与重操作，勿对微调用使用'),
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  /**
   * native bench --kind shell：OS 沙箱命令执行 native in-process vs TS 子进程（旧方式）。
   * @param kernel 已构造的原生内核实例（不可用时抛错）。
   * @param iterations 基准循环次数。
   * @returns 进程退出码（恒为 0）；结果 JSON 打到 stdout；找不到 attestkern-cli 二进制时抛错。
   */
  protected runNativeBenchShell(kernel: NativeKernel, iterations: number): number {
    if (!kernel.available()) {
      throw new Error(AppText.t('原生内核不可用，无法基准（原生内核随包预编译；本仓无 native:build 脚本）'));
    }
    const command = 'echo bench-ffi';
    const attestkernCli = this.findOmniCli();

    // native in-process（N-API 直调，Rust 内核内 spawn 受限进程）
    const nativeStart = process.hrtime.bigint();
    for (let i = 0; i < iterations; i += 1) {
      kernel.toolCall('shell.run', { command }, `b${i}`);
    }
    const nativeNs = Number(process.hrtime.bigint() - nativeStart);

    // 旧方式：TS 直接 spawn attestkern-cli sandbox run（每调用一个子进程）
    const subStart = process.hrtime.bigint();
    for (let i = 0; i < iterations; i += 1) {
      execFileSync(attestkernCli, ['sandbox', 'run', '--command', command], { stdio: 'ignore' });
    }
    const subNs = Number(process.hrtime.bigint() - subStart);

    const nativePerOp = nativeNs / iterations;
    const subPerOp = subNs / iterations;
    process.stdout.write(
      `${JSON.stringify(
        {
          kind: 'shell',
          iterations,
          subprocessMsPerOp: Number((subPerOp / 1e6).toFixed(3)),
          nativeMsPerOp: Number((nativePerOp / 1e6).toFixed(3)),
          speedup: Number((subPerOp / nativePerOp).toFixed(2)),
          attestkernCli,
        },
        null,
        2,
      )}\n`,
    );
    return 0;
  }

  /**
   * lsp：代码导航（#S32，LSP stdio 桥接）。
   * 用法: attestkern lsp <definition|references|hover|status> --file PATH --line N --col N [--lsp "server cmd"]
   * 语言服务器由用户自备（无第三方依赖铁律下不内嵌），用 --lsp "cmd args" 指定（如 --lsp "typescript-language-server --stdio"）。
   * @param args 子命令参数（首 token 为子动作，--file/--line/--col 定位，--lsp 指定服务器启动命令）。
   * @returns 进程退出码：用法错误为 2，LSP 未配置或调用失败为 1，成功为 0。
   */
  protected async runLsp(args: readonly string[]): Promise<number> {
    const sub = args[0];
    if (sub !== 'definition' && sub !== 'references' && sub !== 'hover' && sub !== 'status') {
      process.stdout.write(
        AppText.t('用法: attestkern lsp <definition|references|hover|status> --file PATH --line N --col N [--lsp "server cmd"]\n'),
      );
      return 2;
    }
    const cliArgs = ArgParser.parseArgs(['--prompt', 'lsp-placeholder', ...args]) ?? CliDefaults;
    const config = await this.buildConfig(cliArgs);
    if (config.lsp === undefined) {
      process.stdout.write(
        AppText.t('LSP 未配置：用 --lsp "server cmd" 指定语言服务器（如 --lsp "typescript-language-server --stdio"）\n'),
      );
      return 1;
    }
    const lsp: LspPort = config.lsp;
    if (sub === 'status') {
      process.stdout.write(`${JSON.stringify({ ok: true, name: lsp.name })}\n`);
      return 0;
    }
    const file = this.flagValue(args, '--file');
    const line = this.flagNumber(args, '--line');
    const col = this.flagNumber(args, '--col');
    if (file === undefined || line === undefined || col === undefined) {
      process.stdout.write(
        AppText.t('用法: attestkern lsp <definition|references|hover> --file PATH --line N --col N [--lsp "server cmd"]\n'),
      );
      return 2;
    }
    try {
      if (sub === 'definition') {
        const locations = await lsp.definition(file, line, col);
        process.stdout.write(`${JSON.stringify({ ok: true, locations })}\n`);
      } else if (sub === 'references') {
        const locations = await lsp.references(file, line, col);
        process.stdout.write(`${JSON.stringify({ ok: true, locations })}\n`);
      } else {
        const doc = await lsp.hover(file, line, col);
        process.stdout.write(`${JSON.stringify({ ok: true, doc: doc ?? null })}\n`);
      }
      return 0;
    } catch (error) {
      console.error(`LSP 调用失败: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    } finally {
      await lsp.shutdown();
    }
  }

  /**
   * 定位 attestkern-cli 可执行文件（release 优先，其次 debug）。
   *
   * 2026-11-02 分层后不再用「向上 N 级」：`src/apps/cli` 与 `dist/src/apps/cli` 深度不同，
   * 写死级数必然只对其中一种布局成立。改为以包根锚点（`package.json` + `defaults/`）定位，
   * 两种布局同一条路径。
   * @returns attestkern-cli.exe 的绝对路径；两种构建均不存在时抛错。
   */
  protected findOmniCli(): string {
    const here = dirname(fileURLToPath(import.meta.url));
    const packageRoot = BuiltinDefaults.locatePackageRoot(here);
    for (const sub of ['release', 'debug']) {
      const candidate = join(packageRoot, 'target', sub, 'attestkern-cli.exe');
      if (existsSync(candidate)) {
        return candidate;
      }
    }
    throw new Error(
      AppText.t('未找到 attestkern-cli 二进制（target/release|debug/attestkern-cli.exe），无法做子进程基准'),
    );
  }
}
