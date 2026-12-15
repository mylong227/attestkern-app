import * as React from 'react';
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Typography from 'antd/es/typography';
import { useApp } from '../../Context.ts';
import { useSessionResource } from '../../hooks/UseSessionResource.ts';
import { TraceView } from '../../components/TraceView.tsx';
import { EventFields } from '../../models/EventFields.ts';
import { t } from '../../i18n/I18n.ts';

interface Props { readonly repo: string; readonly orderId: string; readonly taskId: string; readonly attemptId: string; readonly running: boolean; }

/** Uses the existing guarded resource loader and tool timeline for an owned task session. */
export function DeliveryConversation(props: Props): React.ReactElement {
  const { api } = useApp();
  const load = React.useCallback(() => api.delivery.conversation(props.repo, props.orderId, props.taskId, props.attemptId), [api, props.repo, props.orderId, props.taskId, props.attemptId]);
  const { data, error, refresh } = useSessionResource({ enabled: true, load, followTick: false, resetKey: props.attemptId, ...(props.running ? { pollMs: 2000 } : {}) });
  return <div>
    <Button onClick={() => void refresh()}>{t('刷新执行记录')}</Button>
    <Typography.Paragraph type="secondary">{t('显示最近 500 条已记录事件；运行时每两秒刷新。')}</Typography.Paragraph>
    {error && <Alert type="error" message={error} />}
    {data?.events.filter((event) => event.type === 'user' || event.type === 'assistant' || event.type === 'reasoning').map((event) => <div key={event.id}>
      <Typography.Text type="secondary">{event.type === 'user' ? t('任务要求') : event.type === 'reasoning' ? t('执行思路') : t('执行回复')}</Typography.Text>
      <pre className="delivery-output">{EventFields.content(event)}</pre>
    </div>)}
    {data && <TraceView events={data.events} liveInputs={[]} toolResults={{}} />}
  </div>;
}
