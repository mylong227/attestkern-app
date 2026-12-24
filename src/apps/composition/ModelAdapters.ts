import { createModelAdapterRegistry } from '../../host/kernel/adapters-model.ts';

/**
 * 应用进程共享的默认模型适配器表（不可变实例，供 CLI / 服务端装配点统一读取）。
 * 内核 0.1.0-alpha.66 移除了进程级全局实例，改由各装配点显式持有工厂产物。
 */
export const appModelAdapters = createModelAdapterRegistry();
