import { DeliveryEnvironmentDetails } from './DeliveryEnvironmentDetails.tsx';
import * as React from 'react';
import Alert from 'antd/es/alert';
import Collapse from 'antd/es/collapse';
import Space from 'antd/es/space';
import Typography from 'antd/es/typography';
import type { DeliveryAttempt } from '@attestkern/app-contracts/delivery/DeliveryAttempt.ts';
import { t } from '../../i18n/I18n.ts';
import { DeliveryEvidenceList } from './DeliveryEvidenceList.tsx';
import { DeliveryFindings } from './DeliveryFindings.tsx';
import { DeliveryConversation } from './DeliveryConversation.tsx';
import type { TaskCenterController } from './TaskCenterController.ts';
import { DeliveryUsageView } from './DeliveryUsageView.tsx';

interface Props { readonly repo: string; readonly orderId: string; readonly taskId: string; readonly attempt: DeliveryAttempt; readonly controller: TaskCenterController; readonly readOnly: boolean; readonly running: boolean; }

export function DeliveryAttemptDetails(props: Props): React.ReactElement {
  const { attempt } = props;
  return <Space direction="vertical" style={{ width: '100%' }}>
    <Typography.Text>{attempt.startedAt} → {attempt.endedAt ?? t('执行中')} · {attempt.model}</Typography.Text>
    <Typography.Paragraph>{attempt.summary}</Typography.Paragraph>
    <DeliveryUsageView label="实施阶段模型用量" usage={attempt.usage} model={attempt.model} />
    <DeliveryUsageView label="独立评审用量" usage={attempt.reviewUsage} model={attempt.reviewModel} />
    <DeliveryEnvironmentDetails environment={attempt.environment} />
    <DeliveryEvidenceList repo={props.repo} orderId={props.orderId} evidence={attempt.evidence} />
    {attempt.findings.map((finding) => <DeliveryFindings key={finding.id} finding={finding} taskId={props.taskId} controller={props.controller} disabled={props.readOnly} />)}
    {attempt.error && <Alert type="error" message={attempt.error} />}
    <Collapse items={[{ key: 'conversation', label: t('对话与工具轨迹'), children: <DeliveryConversation repo={props.repo} orderId={props.orderId} taskId={props.taskId} attemptId={attempt.id} running={props.running} /> }, { key: 'diagnostic', label: t('诊断详情'), children: <pre className="delivery-output">{JSON.stringify({ id: attempt.id, sessionId: attempt.sessionId, inputs: attempt.inputs, revision: attempt.revision, artifact: attempt.artifact }, null, 2)}</pre> }]} />
  </Space>;
}
