import * as React from 'react';
import Collapse from 'antd/es/collapse';
import Typography from 'antd/es/typography';
import type { DeliveryExecutionEnvironment } from '@attestkern/app-contracts/delivery/DeliveryExecutionEnvironment.ts';
import { t } from '../../i18n/i18n.ts';
import { DeliveryLabels } from './DeliveryLabels.ts';
import { DEPENDENCY_POLICY } from '@attestkern/app-contracts';

interface Props { readonly environment?: DeliveryExecutionEnvironment; readonly title?: string; }

export function DeliveryEnvironmentDetails({ environment, title }: Props): React.ReactElement | null {
  if (environment === undefined) return null;
  const preparation = environment.preparation;
  return <Collapse items={[{ key: 'environment', label: title ?? t('任务环境'), children: <>
    <div className="delivery-meta">{t('临时目录')}：{environment.temporaryDirectory}<br />{t('服务端口')}：{environment.port}<br />{t('依赖准备')}：{environment.dependencyPolicy === DEPENDENCY_POLICY.lockfile ? t('按锁文件安装') : t('手动准备')}</div>
    {preparation && <><Typography.Text type="secondary">{t(DeliveryLabels.of(preparation.reason ?? 'not_recorded'))}</Typography.Text><pre className="delivery-output">{preparation.command} · exit={preparation.exitCode ?? '—'}<br />{preparation.output}</pre></>}
  </> }]} />;
}
