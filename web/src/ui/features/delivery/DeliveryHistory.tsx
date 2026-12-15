import { STATUS } from '@attestkern/app-contracts';
import { DeliveryEnvironmentDetails } from './DeliveryEnvironmentDetails.tsx';
import * as React from 'react';
import Collapse from 'antd/es/collapse';
import Typography from 'antd/es/typography';
import type { DeliveryOrder } from '@attestkern/app-contracts/delivery/DeliveryOrder.ts';
import { t } from '../../i18n/I18n.ts';
import { DeliveryEvidenceList } from './DeliveryEvidenceList.tsx';
import { DeliveryAttemptDetails } from './DeliveryAttemptDetails.tsx';
import { DeliveryLabels } from './DeliveryLabels.ts';
import { DeliveryUsageView } from './DeliveryUsageView.tsx';
import type { TaskCenterController } from './TaskCenterController.ts';

interface Props { readonly order: DeliveryOrder; readonly controller: TaskCenterController; }

export function DeliveryHistory({ order, controller }: Props): React.ReactElement {
  return <Collapse items={[{ key: 'candidates', label: t('历次候选与验证记录') + ' · ' + (order.candidateHistory?.length ?? 0), children: <Collapse items={(order.candidateHistory ?? []).map((candidate, index) => ({ key: candidate.id ?? String(index), label: (index + 1) + ' · ' + t(DeliveryLabels.of(candidate.status ?? 'failed')) + ' · ' + (candidate.startedAt ?? ''), children: <><div className="delivery-meta">{candidate.branch}<br />{candidate.commit || candidate.observedHead}<br />{candidate.base}</div><DeliveryAcceptanceSnapshot acceptance={candidate.acceptance} /><DeliveryEnvironmentDetails environment={candidate.environment} title={t('候选环境')} /><DeliveryUsageView label="独立评审用量" usage={candidate.reviewUsage} model={candidate.reviewModel} /><DeliveryEvidenceList repo={order.repo} orderId={order.id} evidence={candidate.evidence} />{candidate.findings.map((finding) => <Typography.Paragraph key={finding.id}>{finding.severity} · {finding.path}:{finding.line} · {finding.message}<br />{finding.evidence}<br />{t(finding.status === STATUS.open ? '待处理' : finding.status === STATUS.accepted ? '已接受' : '已驳回')} · {finding.resolution}</Typography.Paragraph>)}<Typography.Paragraph>{candidate.error}</Typography.Paragraph></> }))} /> }, { key: 'plans', label: t('历史计划') + ' · ' + order.plans.length, children: <Collapse items={order.plans.map((plan) => ({ key: String(plan.version), label: t('计划版本') + ' ' + plan.version, children: <><div className="delivery-meta">{t('基准版本')}：{plan.base ?? '—'}</div><DeliveryAcceptanceSnapshot acceptance={plan.acceptance} /><Collapse items={plan.tasks.map((task) => ({ key: task.id, label: task.title, children: <><Typography.Paragraph>{task.prompt}</Typography.Paragraph>{task.attempts.map((attempt) => <DeliveryAttemptDetails key={attempt.id} repo={order.repo} orderId={order.id} taskId={task.id} attempt={attempt} controller={controller} readOnly running={false} />)}</> }))} /></> }))} /> }]} />;
}

export function DeliveryAcceptanceSnapshot({ acceptance }: { readonly acceptance?: readonly string[] }): React.ReactElement {
  return <div><Typography.Text type="secondary">{t('交付单验收要求')}</Typography.Text>{acceptance === undefined ? <Typography.Paragraph type="secondary">{t('旧记录未保存验收要求')}</Typography.Paragraph> : <ul>{acceptance.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>}</div>;
}
