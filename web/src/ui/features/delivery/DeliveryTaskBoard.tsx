import { STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import Button from 'antd/es/button';
import Card from 'antd/es/card';
import Collapse from 'antd/es/collapse';
import Space from 'antd/es/space';
import Tag from 'antd/es/tag';
import Typography from 'antd/es/typography';
import Alert from 'antd/es/alert';
import type { DeliveryOrder } from '@attestkern/app-contracts/delivery/DeliveryOrder.ts';
import { t } from '../../i18n/i18n.ts';
import { DeliveryLabels } from './DeliveryLabels.ts';
import { DeliveryAttemptDetails } from './DeliveryAttemptDetails.tsx';
import type { TaskCenterController } from './TaskCenterController.ts';

interface Props { readonly order: DeliveryOrder; readonly controller: TaskCenterController; readonly busy: boolean; readonly running: boolean; }

export function DeliveryTaskBoard({ order, controller, busy, running }: Props): React.ReactElement {
  const terminal = order.status === STATUS.accepted || order.status === STATUS.archived;
  const groups = [{ label: '待启动', statuses: ['pending', 'queued'] }, { label: '进行中', statuses: ['running'] }, { label: '需处理', statuses: ['failed', 'canceled', 'interrupted', 'blocked'] }, { label: '待集成', statuses: ['ready'] }, { label: '已集成', statuses: ['integrated'] }];
  return <div className="delivery-board" aria-label={t('任务看板')}>{groups.map((group) => {
    const tasks = order.tasks.filter((task) => group.statuses.includes(task.status));
    return <section className="delivery-column" key={group.label}><Typography.Title level={5}>{t(group.label)} · {tasks.length}</Typography.Title>{tasks.map((task) => {
      const attempt = task.attempts.at(-1);
      return <Card key={task.id} size="small" title={task.title} extra={<Tag>{t(DeliveryLabels.of(task.status))}</Tag>}>
        <Space direction="vertical" style={{ width: '100%' }}>
          {task.status === STATUS.running && attempt && <Typography.Text type="secondary">{t(DeliveryLabels.of(attempt.phase))}</Typography.Text>}
          {task.reason && <Alert type="warning" message={task.reason} />}
          <Typography.Paragraph>{task.prompt}</Typography.Paragraph>
          {task.dependsOn.length > 0 && <span>{t('前置任务')}：{task.dependsOn.map((id) => order.tasks.find((row) => row.id === id)?.title ?? id).join('、')}</span>}
          {(task.outputs?.length ?? 0) > 0 && <div>{t('预期产出')}<ul>{task.outputs!.map((output, index) => <li key={index}>{output}</li>)}</ul></div>}
          <ul>{task.acceptance.map((criterion, index) => <li key={index}>{criterion}</li>)}</ul>
          <Space wrap><Button disabled={busy || order.workspacesDiscarded === true || task.workspace === undefined} onClick={() => void controller.inspect(task.id)}>{t('查看改动')}</Button><Button danger disabled={busy || terminal || !([STATUS.pending, STATUS.queued, STATUS.running, STATUS.blocked] as readonly string[]).includes(task.status)} onClick={() => void controller.cancel(task.id)}>{t('取消任务')}</Button></Space>
          {order.workspacesDiscarded && <Typography.Text type="secondary">{t('工作区已清理，历史记录仍保留')}</Typography.Text>}
          {attempt && <><span>{t('执行次数')}：{task.attempts.length}</span><DeliveryAttemptDetails repo={order.repo} orderId={order.id} taskId={task.id} attempt={attempt} controller={controller} readOnly={busy || running || terminal} running={task.status === STATUS.running} /></>}
          {task.attempts.length > 1 && <Collapse items={[{ key: 'history', label: t('历史执行记录'), children: <Collapse items={task.attempts.slice(0, -1).map((previous, index) => ({ key: previous.id, label: t('执行次数') + ' ' + (index + 1) + ' · ' + t(DeliveryLabels.of(previous.status)), children: <DeliveryAttemptDetails repo={order.repo} orderId={order.id} taskId={task.id} attempt={previous} controller={controller} readOnly running={false} /> }))} /> }]} />}
          <Collapse items={[{ key: 'workspace', label: t('工作区详情'), children: <div className="delivery-meta">{task.workspace}<br />{task.branch}</div> }]} />
        </Space>
      </Card>;
    })}{tasks.length === 0 && <Typography.Text type="secondary">—</Typography.Text>}</section>;
  })}</div>;
}
