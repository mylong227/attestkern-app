import { STATUS } from '@attestkern/app-contracts';
import * as React from 'react';
import Typography from 'antd/es/typography';
import type { DeliveryUsage } from '@attestkern/app-contracts/delivery/DeliveryUsage.ts';
import { t } from '../../i18n/i18n.ts';

interface Props { readonly label: string; readonly usage?: DeliveryUsage | undefined; readonly model?: string | undefined; }

export function DeliveryUsageView({ label, usage, model }: Props): React.ReactElement {
  return <div><Typography.Text>{t(label)}{model ? ' · ' + model : ''}：{usage === undefined ? t('未记录') : usage.status === STATUS.reported ? t('实际上报') + ' · ' + t('输入') + ' ' + (usage.inputTokens ?? '—') + ' / ' + t('输出') + ' ' + (usage.outputTokens ?? '—') : t('未上报')}</Typography.Text>
    {(usage?.estimatedInputTokens !== undefined || usage?.estimatedOutputTokens !== undefined) && <div><Typography.Text type="secondary">{t('估算')}：{t('输入')} {usage.estimatedInputTokens ?? '—'} / {t('输出')} {usage.estimatedOutputTokens ?? '—'}</Typography.Text></div>}
  </div>;
}
