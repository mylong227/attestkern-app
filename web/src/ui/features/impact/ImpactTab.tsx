import * as React from 'react';
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Input from 'antd/es/input';
import Space from 'antd/es/space';
import Typography from 'antd/es/typography';
import { useApp } from '../../Context.ts';
import { t } from '../../i18n/I18n.ts';
import { ImpactController } from './ImpactController.ts';
import { ImpactLabels } from './ImpactLabels.ts';
import { ImpactReportDetail } from './ImpactReportDetail.tsx';
import { ImpactReportList } from './ImpactReportList.tsx';
import './impact.css';

/** 影响分析面板：发起分析、查看报告列表/详情、豁免记录。 */
export function ImpactTab(): React.ReactElement {
  const { api, workspaceEpoch } = useApp();
  const controller = React.useMemo(() => new ImpactController(api.impact), [api, workspaceEpoch]);
  const state = React.useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  React.useEffect(() => controller.mount(), [controller]);
  const [base, setBase] = React.useState('');
  const [head, setHead] = React.useState('HEAD');
  const [orderId, setOrderId] = React.useState('');

  const analyze = (): void => {
    void controller.analyze({ base, head, orderId });
  };

  return (
    <section className="impact-center" aria-label={t('交付影响分析')}>
      <div className="impact-toolbar">
        <Typography.Title level={4} style={{ margin: 0 }}>{t('交付影响分析')}</Typography.Title>
        <Button onClick={() => void controller.refresh()} loading={state.loading}>{t('刷新')}</Button>
      </div>
      <Typography.Paragraph type="secondary">
        {t('只读分析提交范围的变更文件、契约/RPC/敏感路径风险、同仓库交付任务与跨仓库依赖影响。')}
      </Typography.Paragraph>
      {state.error !== null ? <Alert type="error" showIcon message={state.error} /> : null}
      {state.warnings.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message={t('报告列表告警')}
          description={state.warnings.map((warning) => ImpactLabels.warning(warning.code) + (warning.count === undefined ? '' : ' × ' + String(warning.count))).join('；')}
        />
      ) : null}
      <div className="impact-analyze">
        <Space wrap>
          <Input aria-label={t('基准提交')} placeholder={t('基准提交（40–64 位哈希或 HEAD）')} value={base} onChange={(event) => setBase(event.target.value)} />
          <Input aria-label={t('目标提交')} placeholder={t('目标提交（缺省 HEAD）')} value={head} onChange={(event) => setHead(event.target.value)} />
          <Input aria-label={t('绑定交付单 id')} placeholder={t('可选：绑定交付单 id')} value={orderId} onChange={(event) => setOrderId(event.target.value)} />
          <Button type="primary" loading={state.busy} disabled={state.busy || base.trim() === ''} onClick={analyze}>
            {t('开始分析')}
          </Button>
        </Space>
      </div>
      <div className="impact-layout">
        <ImpactReportList reports={state.reports} selectedId={state.selectedId} onSelect={(id) => void controller.select(id)} />
        {state.view === null ? (
          <Typography.Text type="secondary">{state.loading ? t('读取影响报告…') : state.error !== null ? t('影响报告详情加载失败') : t('选择一份影响报告查看详情')}</Typography.Text>
        ) : (
          <ImpactReportDetail
            key={state.view.report.id}
            view={state.view}
            busy={state.busy}
            onDismiss={(findingId, reason) => void controller.dismiss(findingId, reason)}
          />
        )}
      </div>
    </section>
  );
}
