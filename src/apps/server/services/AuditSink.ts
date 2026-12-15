/** 兼容既有导入路径；文件审计链实现已下沉到内核 receipts 域。 */
export { AuditLog as AuditSink } from '../../../host/kernel/util.ts';
export type { AuditChainReport } from '../../../host/kernel/util.ts';
export type { AuditEvent } from '../../../host/kernel/contracts.ts';
