import { CHECK_ENV_STATUS, STATUS } from '@attestkern/app-contracts';
import { t } from '../../i18n/I18n.ts';
import { DeliveryLog } from './DeliveryLog.tsx';
import { DeliveryLabels } from './DeliveryLabels.ts';
import * as React from 'react';
import Collapse from 'antd/es/collapse';
import Tag from 'antd/es/tag';
import Space from 'antd/es/space';
import type { DeliveryEvidence } from '@attestkern/app-contracts/delivery/DeliveryEvidence.ts';

interface Props { readonly repo: string; readonly orderId: string; readonly evidence: readonly DeliveryEvidence[]; }
export function DeliveryEvidenceList({ evidence, repo, orderId }: Props): React.ReactElement {
  return <Collapse size="small" items={evidence.map((item) => ({
    key: item.id,
    label: <Space wrap><Tag color={item.status === STATUS.passed ? 'success' : 'warning'}>{t(DeliveryLabels.of(item.status))}</Tag><span>{item.command}</span><span>exit={item.exitCode ?? '—'}</span></Space>,
    children: <><div className="delivery-meta">{item.cwd}<br />{t('宿主 Node')}：{item.executable} · {item.node}<br />{item.environment && <>{t('命令运行环境')}：{item.environment.runtime.executable} · {item.environment.runtime.version} ({t(item.environment.runtime.source === 'command' ? '命令运行时' : '宿主运行时')})<br />{t('包管理器')}：{item.environment.packageManager.name === CHECK_ENV_STATUS.notUsed ? t('未使用') : item.environment.packageManager.name} · {item.environment.packageManager.executable ?? '—'} · {item.environment.packageManager.version ?? t(item.environment.packageManager.status === STATUS.notUsed ? '未使用' : '未确认')}<br /></>}{item.startedAt} → {item.endedAt}<br />{item.revision}<br />{item.reason}</div><pre className="delivery-output">{item.output}</pre>{item.outputTruncated && <Collapse items={[{ key: item.id, label: t('查看完整日志'), children: <DeliveryLog repo={repo} orderId={orderId} evidenceId={item.id} /> }]} />}</>,
  }))} />;
}
