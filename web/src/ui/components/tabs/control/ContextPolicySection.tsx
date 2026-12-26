// 「内核上下文策略」分区：两列项目—生效值矩阵；降档行与低于下限的缓存守卫显式标出。
// 内容不变不重渲染（kernel / cache / onOpenSettings 引用稳定才跳过）。

import * as React from 'react';
import type { ReactElement } from 'react';
import { t } from '../../../i18n/I18n.ts';
import { icon } from '../../../kit/Icon.tsx';
import {
  contextPercentText,
  contextRatioPercentText,
  isCacheGuardBelowFloor,
} from '../../../models/ContextStudioPresentation.ts';
import type { ContextCacheStat, KernelContextViewLike } from '../../../../types/Models.ts';

/** 「内核上下文策略」分区的入参。 */
interface ContextPolicySectionProps {
  /** 内核上下文策略视图。 */
  readonly kernel: KernelContextViewLike;
  /** 会话缓存统计（缓存守卫行的命中率）。 */
  readonly cache: ContextCacheStat;
  /** 打开「设置 → 运行时」入口；缺省时设置链接不可用。 */
  readonly onOpenSettings?: (() => void) | undefined;
}

/**
 * 内核上下文是否至少有一项开着（决定徽标是「按配置启用」还是「全部关闭」）。
 * @param kernel 内核上下文视图
 * @returns 是否有任一开关生效
 */
function kernelEnabled(kernel: KernelContextViewLike): boolean {
  const retrieval = kernel.retrievalContext;
  const policy = kernel.contextPolicy;
  return (
    retrieval.mode !== 'off' ||
    retrieval.rewriter !== 'off' ||
    retrieval.rerank !== 'off' ||
    kernel.semanticRecall.requested ||
    policy.shapersAggressive ||
    policy.compactionForce ||
    policy.cacheGuardFloor !== undefined
  );
}

/**
 * 内核上下文徽标语义：语义召回降档或缓存低于下限 = 警告（不是正常），有开关 = 成功，全关 = 中性。
 * @param kernel 内核上下文视图
 * @param cache 会话缓存统计（判断缓存守卫是否低于下限）
 * @returns 语义档
 */
function kernelStatusKind(kernel: KernelContextViewLike, cache: ContextCacheStat): 'ok' | 'warn' | 'neutral' {
  if (kernel.semanticRecall.degraded) return 'warn';
  if (isCacheGuardBelowFloor(kernel.contextPolicy.cacheGuardFloor, cache.hitRate)) return 'warn';
  return kernelEnabled(kernel) ? 'ok' : 'neutral';
}

/**
 * 内核上下文徽标文案（与 {@link kernelStatusKind} 同源，避免色与字互相矛盾）。
 * @param kernel 内核上下文视图
 * @param cache 会话缓存统计
 * @returns 徽标文案
 */
function kernelStatusLabel(kernel: KernelContextViewLike, cache: ContextCacheStat): string {
  if (kernel.semanticRecall.degraded) return t('降档运行');
  if (isCacheGuardBelowFloor(kernel.contextPolicy.cacheGuardFloor, cache.hitRate)) return t('缓存低于下限');
  return kernelEnabled(kernel) ? t('按配置启用') : t('全部关闭');
}

/**
 * 内核徽标语义档 → 标签的样式类。
 * @param kind 语义档
 * @returns className
 */
function statusTagClassOf(kind: 'ok' | 'warn' | 'neutral'): string {
  if (kind === 'warn') return 'cl-tag cl-tag--warn';
  if (kind === 'ok') return 'cl-tag cl-tag--ok';
  return 'cl-tag cl-tag--neutral';
}

/**
 * 布尔开关 → 「已启用 / 未启用」。
 * @param value 开关值
 * @returns 文案
 */
function onOffText(value: boolean): string {
  return value ? t('已启用') : t('未启用');
}

/**
 * 模型开关 → 「未启用 / 模型」。
 * @param mode 开关值
 * @returns 文案
 */
function modeText(mode: 'off' | 'model'): string {
  return mode === 'off' ? t('未启用') : t('模型');
}

/**
 * 语义召回一行：降档必须显式说出（不能读成「未启用」）。
 * @param recall 语义召回视图
 * @returns 文案
 */
function semanticRecallText(recall: KernelContextViewLike['semanticRecall']): string {
  if (recall.degraded) return t('已请求，嵌入不可用（BM25 降档）');
  if (recall.active) return t('启用（嵌入在位）');
  return t('未启用');
}

/**
 * 缓存守卫一行：未设下限 = 未启用；设了则带当前命中率（未上报显示「未上报」）。
 * 下限在内核契约里是 0–1 的比例，展示统一乘 100 并加百分号。
 * @param floor 命中率下限（0–1）
 * @param cache 会话缓存统计
 * @returns 文案
 */
function cacheGuardText(floor: number | undefined, cache: ContextCacheStat): string {
  if (floor === undefined) return t('未启用');
  const rate = cache.hitRate === undefined ? t('未上报') : contextPercentText(cache.hitRate);
  return t('命中率下限 {floor} · 当前 {rate}', { floor: contextRatioPercentText(floor), rate });
}

/**
 * 「内核上下文策略」分区：两列项目—生效值矩阵；降档行与低于下限的缓存守卫显式标出。
 * @param props ContextPolicySectionProps
 * @returns 分区节点
 */
export const ContextPolicySection = React.memo(function ContextPolicySection(
  props: ContextPolicySectionProps,
): ReactElement {
  const { kernel, cache, onOpenSettings } = props;
  const retrieval = kernel.retrievalContext;
  const policy = kernel.contextPolicy;
  const semantic = kernel.semanticRecall;
  const snippets = retrieval.maxSnippets === undefined ? t('内核默认') : String(retrieval.maxSnippets);
  const tokens = retrieval.maxTokens === undefined ? t('内核默认') : String(retrieval.maxTokens);
  const belowFloor = isCacheGuardBelowFloor(policy.cacheGuardFloor, cache.hitRate);
  const kind = kernelStatusKind(kernel, cache);
  const label = kernelStatusLabel(kernel, cache);

  return (
    <section className="cl-card cl-policy" aria-labelledby="cl-policy-title">
      <header className="cl-card-head">
        <div className="cl-title-row">
          <h2 className="cl-card-title" id="cl-policy-title">{t('内核上下文策略')}</h2>
        </div>
        <span className={statusTagClassOf(kind)}>{label}</span>
      </header>
      <div className="cl-policy-list">
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('检索供给')}</span>
          <span className="cl-policy-value">
            {retrieval.mode === 'off' ? (
              <span className="cl-policy-value--off">{t('未启用')}</span>
            ) : (
              <>
                <strong>BM25</strong>
                <span className="cl-sep"> · </span>
                <span>{t('单步 ≤{n} 条 / ≤{k} token', { n: snippets, k: tokens })}</span>
              </>
            )}
          </span>
        </div>
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('查询改写 / 精排')}</span>
          <span className="cl-policy-value">
            <span className={retrieval.rewriter === 'off' ? 'cl-is-off' : undefined}>
              {t('改写 {mode}', { mode: modeText(retrieval.rewriter) })}
            </span>
            <span className="cl-sep"> · </span>
            <span className={retrieval.rerank === 'off' ? 'cl-is-off' : undefined}>
              {t('精排 {mode}', { mode: modeText(retrieval.rerank) })}
            </span>
          </span>
        </div>
        <div className={`cl-policy-row${semantic.degraded ? ' cl-policy-row--warn' : ''}`}>
          <span className="cl-policy-label">{t('语义召回')}</span>
          <span className={`cl-policy-value${semantic.degraded ? ' cl-policy-value--warn' : ''}`}>
            {semantic.degraded ? icon('alert', { size: 13 }) : null}
            <span>{semanticRecallText(semantic)}</span>
          </span>
        </div>
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('降档阶梯')}</span>
          <span className="cl-policy-value">
            <span className={policy.shapersAggressive ? undefined : 'cl-is-off'}>
              {t('激进裁剪 {mode}', { mode: onOffText(policy.shapersAggressive) })}
            </span>
            <span className="cl-sep"> · </span>
            <span className={policy.compactionForce ? undefined : 'cl-is-off'}>
              {t('强制压缩 {mode}', { mode: onOffText(policy.compactionForce) })}
            </span>
          </span>
        </div>
        <div className="cl-policy-row">
          <span className="cl-policy-label">{t('缓存守卫')}</span>
          <span className="cl-policy-value">
            <span>{cacheGuardText(policy.cacheGuardFloor, cache)}</span>
            {belowFloor ? <span className="cl-policy-flag">{t('低于下限')}</span> : null}
          </span>
        </div>
      </div>
      <footer className="cl-policy-foot">
        <span>{t('内核生效值')}</span>
        <button
          type="button"
          className="cl-link"
          disabled={onOpenSettings === undefined}
          onClick={onOpenSettings}
        >
          {t('设置 → 运行时 → 上下文与检索')}
          {icon('external-link', { size: 12 })}
        </button>
      </footer>
    </section>
  );
});
