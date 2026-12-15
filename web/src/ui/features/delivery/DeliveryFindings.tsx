import { FINDING_SEVERITY, STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Input from 'antd/es/input';
import Space from 'antd/es/space';
import Typography from 'antd/es/typography';
import type { DeliveryFinding } from '@attestkern/app-contracts/delivery/DeliveryFinding.ts';
import type { TaskCenterController } from './TaskCenterController.ts';
import { t } from '../../i18n/i18n.ts';

interface Props {
  readonly finding: DeliveryFinding;
  readonly taskId: string;
  readonly controller: TaskCenterController;
  readonly disabled: boolean;
}

export function DeliveryFindings({ finding, taskId, controller, disabled }: Props): React.ReactElement {
  const [reason, setReason] = React.useState('');
  return <Alert type={finding.status === STATUS.open ? 'warning' : 'info'} message={finding.severity + ' ' + finding.path + ':' + finding.line + ' · ' + finding.status}
    description={<Space direction="vertical" style={{ width: '100%' }}>
      <span>{finding.message}</span><Typography.Text type="secondary">{finding.evidence}</Typography.Text>
      {finding.status === STATUS.open ? <>
        <Input.TextArea aria-label={t('处理依据')} placeholder={t('驳回或接受问题时，请说明依据')} value={reason} onChange={(event) => setReason(event.target.value)} />
        <Space wrap>
          <Button disabled={disabled || reason.trim() === ''} onClick={() => void controller.resolve(taskId, finding.id, 'dismissed', reason)}>{t('有依据地驳回')}</Button>
          {finding.severity === FINDING_SEVERITY.p3 && <Button disabled={disabled || reason.trim() === ''} onClick={() => void controller.resolve(taskId, finding.id, 'accepted', reason)}>{t('接受此项')}</Button>}
        </Space>
      </> : <span>{finding.resolution}</span>}
    </Space>} />;
}
