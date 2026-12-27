// 递归删除的共享收尾（2026-12-27 CR）：Windows 上「子进程 cwd 在目标树内 / 杀进程后
// 句柄释放滞后 / 沙箱 shim」三类场景都会让 rmdir 撞上 EBUSY / ENOTEMPTY。
//
// 为什么不用 rmSync 的 maxRetries：本机沙箱 shim（node-safe-delete-shim.cjs）拦截 fs.rm
// 时**不实现重试语义**——maxRetries / retryDelay 形同虚设，瞬时锁定单发即抛（W11 实测）。
// 因此这里自旋重试，把 Node 原生该有的语义自己补回来。
//
// 容忍范围与 W11PluginWorkerIsolation 一致：只吞「暂时被锁」类错误；其余（权限真错 /
// 路径不存在之外的 IO 错误）立即上抛，不掩盖真实问题。force: true 已吞 ENOENT。

import { rmSync } from 'node:fs';

/** 清理死线：超过即视为真故障上抛，不让测试无限挂住。 */
const DEADLINE_MS = 15_000;
/** 单次重试间隔：实测句柄释放通常在几百毫秒内，200ms 足够平滑。 */
const RETRY_MS = 200;

/** 「暂时被锁、稍后重试可过」的错误码（与 W11 修复同一清单）。 */
function transient(code: string | undefined): boolean {
  return code === 'EBUSY' || code === 'ENOTEMPTY' || code === 'EPERM' || code === 'EMFILE' || code === 'ENFILE';
}

/**
 * 递归删除文件 / 目录：瞬时锁定自旋重试，其余错误立即上抛。
 * @param target 待删除的文件或目录（可为不存在的路径，force 语义）
 * @returns 无
 */
export function rmRfSync(target: string): void {
  const deadline = Date.now() + DEADLINE_MS;
  for (;;) {
    try {
      rmSync(target, { recursive: true, force: true });
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!transient(code) || Date.now() > deadline) throw error;
      // 同步上下文里的休眠：Atomics.wait 阻塞当前线程 200ms，不烧 CPU。
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RETRY_MS);
    }
  }
}
