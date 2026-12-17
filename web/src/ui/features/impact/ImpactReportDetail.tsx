import * as React from 'react';
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Input from 'antd/es/input';
import Space from 'antd/es/space';
import Tag from 'antd/es/tag';
import Typography from 'antd/es/typography';
import type { ImpactFinding, ImpactReportView } from '@attestkern/app-contracts';
import { t } from '../../i18n/I18n.ts';
import { ImpactLabels } from './ImpactLabels.ts';

interface Props {
  readonly view: ImpactReportView;
  readonly busy: boolean;
  readonly onDismiss: (findingId: string, reason: string) => void;
}

/** 报告详情：摘要、告警、stale 标记、变更文件分类、发现项（含豁免记录）与受影响对象。 */
export function ImpactReportDetail(props: Props): React.ReactElement {
  const { view, busy, onDismiss } = props;
  const { report } = view;
  const [reasons, setReasons] = React.useState<Record<string, string>>({});
  const dismissals = new Map(view.dismissals.map((item) => [item.findingId, item]));
  const categoryEntries = Object.entries(report.summary.filesByCategory);

  const renderFinding = (finding: ImpactFinding): React.ReactElement => {
    const dismissal = dismissals.get(finding.id);
    const isDismissed = dismissal !== undefined;
    const reason = reasons[finding.id] ?? '';
    return (
      <div key={finding.id} className="impact-finding">
        <Space wrap>
          <Tag color={finding.riskLevel === 'high' ? 'red' : finding.riskLevel === 'medium' ? 'orange' : 'default'}>
            {ImpactLabels.risk(finding.riskLevel)}
          </Tag>
          <strong>{ImpactLabels.finding(finding.code)}</strong>
          <span>{ImpactLabels.category(finding.category)}</span>
          {isDismissed ? <Tag>{t('已豁免')}</Tag> : null}
        </Space>
        {finding.paths.length > 0 ? (
          <pre className="impact-paths">{finding.paths.join('\n')}</pre>
        ) : null}
        {finding.taskIds !== undefined && finding.taskIds.length > 0 ? (
          <Typography.Text type="secondary">
            {t('受影响任务')}：{finding.taskIds.join('、')}
          </Typography.Text>
        ) : null}
        {finding.orderIds !== undefined && finding.orderIds.length > 0 ? (
          <Typography.Text type="secondary">
            {t('受影响交付单')}：{finding.orderIds.join('、')}
          </Typography.Text>
        ) : null}
        {dismissal !== undefined ? (
          <div className="impact-dismissal">
            <div>{t('豁免原因')}：{dismissal.reason}</div>
            <div>{t('豁免操作者')}：{dismissal.actorId}</div>
            <div>{t('豁免时间')}：{dismissal.createdAt}</div>
          </div>
        ) : (
          <Space direction="vertical" style={{ width: '100%' }}>
            <Input.TextArea
              aria-label={t('豁免原因')}
              placeholder={t('填写豁免原因（非空）')}
              value={reason}
              onChange={(event) => setReasons({ ...reasons, [finding.id]: event.target.value })}
            />
            <Button
              disabled={busy || reason.trim() === ''}
              onClick={() => onDismiss(finding.id, reason.trim())}
            >
              {t('记录豁免')}
            </Button>
          </Space>
        )}
      </div>
    );
  };

  return (
    <section className="impact-detail" aria-label={t('影响报告详情')}>
      <Space wrap>
        <Typography.Title level={5} style={{ margin: 0 }}>{report.id}</Typography.Title>
        <Tag>{ImpactLabels.risk(report.riskLevel)}</Tag>
        <Tag>{ImpactLabels.status(report.status)}</Tag>
        <span>{t('策略版本')} {report.policyVersion}</span>
      </Space>
      <div className="impact-meta">
        <div>{report.repo}</div>
        <div>{t('提交范围')}：{report.base.slice(0, 12)} .. {report.head.slice(0, 12)}</div>
        {report.orderId !== undefined ? <div>{t('绑定交付单')}：{report.orderId}</div> : null}
      </div>
      {view.stale ? (
        <Alert
          type="warning"
          showIcon
          message={t('报告已过期')}
          description={view.staleReason !== undefined ? t('原因：{reason}', { reason: ImpactLabels.staleReason(view.staleReason) }) : undefined}
        />
      ) : null}
      {report.warnings.map((warning, index) => (
        <Alert
          key={warning.code + String(index)}
          type="info"
          showIcon
          message={t('分析告警')}
          description={ImpactLabels.warning(warning.code) + (warning.value === undefined ? '' : '：' + warning.value)}
        />
      ))}
      <div className="impact-section">
        <Typography.Text strong>{t('变更文件')}（{report.summary.changedFiles}）</Typography.Text>
        <Space wrap>
          {categoryEntries.map(([category, count]) => (
            <Tag key={category}>{ImpactLabels.category(category)}：{count}</Tag>
          ))}
        </Space>
        <ul className="impact-files">
          {report.files.map((file) => (
            <li key={file.path}>
              <Tag>{ImpactLabels.change(file.change)}</Tag>
              <Tag>{ImpactLabels.category(file.category)}</Tag>
              <span>{file.path}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="impact-section">
        <Typography.Text strong>{t('发现项')}（{report.findings.length}）</Typography.Text>
        {report.findings.length === 0 ? <Typography.Text type="secondary">{t('无发现项')}</Typography.Text> : report.findings.map(renderFinding)}
      </div>
      <div className="impact-section">
        <Typography.Text strong>{t('受影响对象')}（{report.affected.length}）</Typography.Text>
        {report.affected.length === 0 ? (
          <Typography.Text type="secondary">{t('无受影响对象')}</Typography.Text>
        ) : (
          <ul className="impact-affected">
            {report.affected.map((item) => (
              <li key={item.source + ':' + item.orderId + ':' + item.taskId}>
                <Tag>{ImpactLabels.source(item.source)}</Tag>
                <span>{item.orderId} / {item.taskId}</span>
                {item.repositoryName !== undefined ? <span> · {item.repositoryName}</span> : null}
                <Tag>{ImpactLabels.match(item.match)}</Tag>
                {item.dependencyKind !== undefined ? <Tag>{ImpactLabels.dependencyKind(item.dependencyKind)}</Tag> : null}
                {item.commit !== undefined ? <span> · {t('提交')} {item.commit.slice(0, 12)}</span> : null}
                {item.paths !== undefined && item.paths.length > 0 ? <span> · {item.paths.join('、')}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
