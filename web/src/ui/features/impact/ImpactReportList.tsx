import * as React from 'react';
import Button from 'antd/es/button';
import Tag from 'antd/es/tag';
import Typography from 'antd/es/typography';
import type { ImpactReportSummary } from '@attestkern/app-contracts';
import { t } from '../../i18n/I18n.ts';
import { ImpactLabels } from './ImpactLabels.ts';

interface Props {
  readonly reports: readonly ImpactReportSummary[];
  readonly selectedId: string | null;
  readonly onSelect: (id: string) => void;
}

/** 报告列表：按时间倒序列出并标出风险/过期。 */
export function ImpactReportList(props: Props): React.ReactElement {
  const { reports, selectedId, onSelect } = props;
  if (reports.length === 0) {
    return <Typography.Text type="secondary">{t('尚无影响报告')}</Typography.Text>;
  }
  return (
    <nav className="impact-list" aria-label={t('影响报告列表')}>
      {reports.map((item) => (
        <Button
          key={item.id}
          block
          type={item.id === selectedId ? 'primary' : 'default'}
          onClick={() => onSelect(item.id)}
          className="impact-list-item"
        >
          <span className="impact-list-head">
            <strong>{item.base.slice(0, 8)}..{item.head.slice(0, 8)}</strong>
            <Tag>{ImpactLabels.risk(item.riskLevel)}</Tag>
            {item.stale === true ? <Tag color="orange">{t('已过期')}</Tag> : null}
          </span>
          <small>{t('变更 {files} 文件 · 影响 {orders} 单 / {tasks} 任务', { files: String(item.changedFiles), orders: String(item.affectedOrders), tasks: String(item.affectedTasks) })}</small>
        </Button>
      ))}
    </nav>
  );
}
