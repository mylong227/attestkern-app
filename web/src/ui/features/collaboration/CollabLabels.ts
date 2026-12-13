// 交付协议状态 → 中文标签（界面文案的唯一来源）。
//
// 与 CollabStatus.ts 分工：那边决定**语气**（颜色），这边决定**字**。两者都只依赖协议值，
// 新增状态时两处各补一行即可；未登记的值原样透出，便于发现后端新增状态。

import { t } from '../../i18n/i18n.ts';

/** 协议状态值 → 中文原文标签（渲染时再过 t()，保证切换语言即时生效）。 */
const LABELS: Readonly<Record<string, string>> = {
  draft: '草稿',
  running: '执行中',
  paused: '已暂停',
  needs_attention: '需要处理',
  awaiting_acceptance: '待人工验收',
  accepted: '已验收',
  archived: '已归档',
  pending: '等待执行',
  ready: '检查通过',
  failed: '失败',
  blocked: '等待上游',
  canceled: '已取消',
  interrupted: '已中断',
  unknown: '待确认',
  preview: '待授权发布',
  publishing: '发布中',
  open: '等待评审',
  closed: '已关闭',
  merged: '已合并',
  passed: '通过',
  approved: '已批准',
  changes_requested: '需要修改',
  reserved: '已预留',
  settled: '已结算',
  released: '已释放',
};

/**
 * 取状态标签。
 * @param value 协议状态值
 * @returns 本地化标签；未知值原样返回
 */
export function statusLabelOf(value: string): string {
  return t(LABELS[value] ?? value);
}
