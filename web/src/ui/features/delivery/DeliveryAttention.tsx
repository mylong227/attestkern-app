import * as React from 'react';
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Card from 'antd/es/card';
import Space from 'antd/es/space';
import Typography from 'antd/es/typography';
import { useApp } from '../../context.ts';
import { useSessionResource } from '../../hooks/useSessionResource.ts';
import { QuestionCard } from '../../components/QuestionCard.tsx';
import { t } from '../../i18n/i18n.ts';
import type { DeliverySnapshot } from '@attestkern/app-contracts/delivery/DeliverySnapshot.ts';
import { DeliveryAttentionService } from './DeliveryAttentionService.ts';
import type { ApprovalDecision } from '@attestkern/app-contracts';

interface Props { readonly snapshot: DeliverySnapshot; readonly select: (orderId: string) => void; }

export function DeliveryAttention({ snapshot, select }: Props): React.ReactElement {
  const { api } = useApp();
  const service = React.useMemo(() => new DeliveryAttentionService(api.delivery, api.control), [api]);
  const load = React.useCallback(() => service.load(snapshot.repo), [service, snapshot.repo]);
  const { data, error, refresh } = useSessionResource({ enabled: api.control !== undefined, load, followTick: false, resetKey: snapshot.repo, pollMs: 2000 });
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState<string | null>(null);
  const scope = React.useRef(snapshot.repo); scope.current = snapshot.repo;
  const approve = async (requestId: string, decision: ApprovalDecision): Promise<void> => {
    const repo = snapshot.repo; setPending(requestId); setActionError(null);
    try { await service.approve(repo, requestId, decision); if (scope.current === repo) await refresh(); }
    catch (failure) { if (scope.current === repo) setActionError(failure instanceof Error ? failure.message : String(failure)); }
    finally { if (scope.current === repo) setPending(null); }
  };
  return <Card size="small" title={t('统一待处理')}>
    <Space direction="vertical" style={{ width: '100%' }}>
      {(error || actionError) && <Alert type="error" message={actionError ?? String(error)} />}
      {(snapshot.attention ?? []).map((item, index) => <Alert key={item.orderId + ':' + (item.taskId ?? '') + ':' + index} type="warning" message={item.title} description={<><pre className="delivery-output">{item.message}</pre><Button onClick={() => select(item.orderId)}>{t('打开对应交付单')}</Button></>} />)}
      {data?.approvals.map((request) => <Card size="small" key={request.requestId} title={data.bindings.find((binding) => binding.sessionId === request.threadId)?.title ?? t('任务审批')}>
        <Typography.Paragraph>{request.toolName} · {request.target}</Typography.Paragraph>
        <Space><Button type="primary" loading={pending === request.requestId} disabled={pending !== null} onClick={() => void approve(request.requestId, 'allow')}>{t('允许')}</Button><Button danger disabled={pending !== null} onClick={() => void approve(request.requestId, 'deny')}>{t('拒绝')}</Button></Space>
      </Card>)}
      {data?.questions.map((request) => <div key={request.requestId}><Typography.Text>{data.bindings.find((binding) => binding.sessionId === (request.threadId ?? request.sessionId))?.title}</Typography.Text><QuestionCard request={request} onSubmit={async (answers) => { await service.answer(snapshot.repo, request.requestId, answers); await refresh(); }} onExpire={() => void refresh()} /></div>)}
      {(snapshot.attention?.length ?? 0) === 0 && (data?.approvals.length ?? 0) === 0 && (data?.questions.length ?? 0) === 0 && <Typography.Text type="secondary">{t('当前没有待处理事项')}</Typography.Text>}
    </Space>
  </Card>;
}
