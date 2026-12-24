import type { AttestRuntime } from '../../host/kernel/contracts.ts';
import { ConfigFactory } from '../../host/kernel/config.ts';
import { MockModel } from '../../host/kernel/adapters-model.ts';
import { MemoryStorage } from '../../host/kernel/adapters-misc.ts';
import { PassthroughSandbox } from '../../host/kernel/adapters-sandbox.ts';
import { Runtime } from './Runtime.ts';

/** 内核宿主能力门面：构造协议服务时由内核组合根校验后返回。 */
export type KernelHost = NonNullable<AttestRuntime['host']>;

/** 仅用于取得宿主门面的最小运行时步骤上限（不执行任何回合）。 */
const HOST_BOOTSTRAP_MAX_STEPS = 1;

let kernelHostPromise: Promise<KernelHost> | undefined;

/**
 * 取得 CLI 协议子命令共用的宿主能力门面。
 *
 * 内核 0.1.0-alpha.66 起协议构造器要求注入 HostFacade，但独立子命令（mcp auth/list/call 等）
 * 不装配完整 Agent 运行时。这里经内核公开组合根创建一个最小运行时并取出其 `host`，随后立即
 * 释放临时资源；门面自身只持有进程级服务与启动期环境快照，供本次 CLI 进程内复用。
 * @returns 可注入 McpGateway / McpAuthFlow / McpHttpServer / AcpServer 等协议构造器的宿主门面。
 */
export function kernelHost(): Promise<KernelHost> {
  kernelHostPromise ??= createKernelHost();
  return kernelHostPromise;
}

async function createKernelHost(): Promise<KernelHost> {
  const config = ConfigFactory.build({
    workspaceRoot: process.cwd(),
    maxSteps: HOST_BOOTSTRAP_MAX_STEPS,
    model: new MockModel(),
    storage: new MemoryStorage(),
    // 仅为取得协议宿主门面；不复用真实执行的租户策略，且避免无 OS 沙箱时默认探测报错。
    sandbox: new PassthroughSandbox(),
  });
  const runtime = await Runtime.createRuntime(config);
  try {
    if (runtime.host === undefined) {
      throw new Error('内核运行时未装配宿主能力门面（HostFacade）');
    }
    return runtime.host;
  } finally {
    await runtime.dispose?.();
  }
}
