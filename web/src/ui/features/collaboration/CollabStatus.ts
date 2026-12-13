// 交付状态 → 展示语气（色调）的唯一映射。
//
// 为什么单独成文件：状态值来自后端协议（CollaborationOrder / CollaborationTask /
// CollaborationPullRequest 的联合类型），而语气是视觉层概念。两处各自硬编码会在新增状态时
// 悄悄退回默认灰——集中在这里，新增状态只改一张表。

/** 状态语气：主行动/进行中、成功、告警、失败、中性。 */
export type CollabTone = 'run' | 'ok' | 'warn' | 'err' | 'idle';

/** 协议状态值 → 语气。未登记的值落回 idle（不伪装成功/失败）。 */
const TONES: Readonly<Record<string, CollabTone>> = {
  running: 'run',
  publishing: 'run',
  open: 'run',
  ready: 'ok',
  accepted: 'ok',
  passed: 'ok',
  approved: 'ok',
  merged: 'ok',
  settled: 'ok',
  awaiting_acceptance: 'warn',
  needs_attention: 'warn',
  paused: 'warn',
  changes_requested: 'warn',
  failed: 'err',
  interrupted: 'err',
  draft: 'idle',
  pending: 'idle',
  blocked: 'idle',
  preview: 'idle',
  unknown: 'idle',
  canceled: 'idle',
  closed: 'idle',
  reserved: 'idle',
  released: 'idle',
};

/**
 * 把协议状态值翻译成展示语气。
 * @param value 协议状态（可能来自未来版本）
 * @returns 语气；未知值返回 idle
 */
export function statusTone(value: string): CollabTone {
  return TONES[value] ?? 'idle';
}
