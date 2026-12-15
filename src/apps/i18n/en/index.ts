import { DELIVERY } from './Delivery.ts';
// 应用层 en 词条索引：分片合并为一张表（重复键由 tests/appTextCoverage 机检拒绝）。
import { AUDIT } from './Audit.ts';
import { CLI } from './Cli.ts';
import { COMMON } from './Common.ts';
import { SERVER } from './Server.ts';

export const EN: Readonly<Record<string, string>> = { ...DELIVERY, ...COMMON, ...SERVER, ...CLI, ...AUDIT };

