import { DEPENDENCY_POLICY, STATUS } from '@attestkern/app-contracts';
import type { DependencyPolicy } from '@attestkern/app-contracts';
import { DeliveryEnvironmentDetails } from './DeliveryEnvironmentDetails.tsx';
import * as React from 'react';
import Alert from 'antd/es/alert';
import Button from 'antd/es/button';
import Card from 'antd/es/card';
import Collapse from 'antd/es/collapse';
import Input from 'antd/es/input';
import Select from 'antd/es/select';
import Space from 'antd/es/space';
import Tag from 'antd/es/tag';
import Typography from 'antd/es/typography';
import Popconfirm from 'antd/es/popconfirm';
import { useApp } from '../../Context.ts';
import { t } from '../../i18n/I18n.ts';
import { TaskCenterController } from './TaskCenterController.ts';
import { DeliveryPlanEditor } from './DeliveryPlanEditor.tsx';
import { DeliveryEvidenceList } from './DeliveryEvidenceList.tsx';
import { DeliveryFindings } from './DeliveryFindings.tsx';
import { DeliveryLabels } from './DeliveryLabels.ts';
import { DeliveryTaskBoard } from './DeliveryTaskBoard.tsx';
import { DeliveryAttention } from './DeliveryAttention.tsx';
import { DeliveryHistory, DeliveryAcceptanceSnapshot } from './DeliveryHistory.tsx';
import { DeliveryUsageView } from './DeliveryUsageView.tsx';
import './delivery.css';

export function LegacyDeliveryTab(): React.ReactElement {
  const { api, workspaceEpoch } = useApp();
  const controller = React.useMemo(() => new TaskCenterController(api.delivery), [api, workspaceEpoch]);
  const state = React.useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  React.useEffect(() => controller.mount(), [controller]);
  const order = state.order;
  const busy = state.operation !== null;
  const running = order?.status === STATUS.running || order?.status === STATUS.paused;
  return <section className="delivery-center" aria-label={t('任务交付中心')}>
    <div className="delivery-toolbar"><Typography.Title level={4} style={{ margin: 0 }}>{t('任务交付中心')}</Typography.Title><Button onClick={() => void controller.refresh()} loading={state.loading}>{t('刷新')}</Button></div>
    <Typography.Paragraph type="secondary">{t('规划工作，在独立工作区执行，用验证和评审结果验收交付。')}</Typography.Paragraph>
    {state.error && <Alert type="error" showIcon message={state.error} />}
    {state.operation && <Alert type="info" showIcon message={t(state.operation) + '…'} action={<Button onClick={() => void controller.stop()}>{t('停止当前执行')}</Button>} />}
    {state.snapshot && <><div className="delivery-toolbar">{state.snapshot.resources && <Typography.Text>{t('全局执行名额')}：{state.snapshot.resources.executions.active}/{state.snapshot.resources.executions.limit} · {t('重型验证')}：{state.snapshot.resources.checks.active}/{state.snapshot.resources.checks.limit}</Typography.Text>}</div><DeliveryAttention snapshot={state.snapshot} select={(id) => void controller.select(id)} /></>}
    <Collapse items={[{ key: 'create', label: t('新建交付单'), children: <Space direction="vertical" style={{ width: '100%' }}>
      <Input.TextArea aria-label={t('交付目标')} placeholder={t('例如：增加 CSV 导出，补齐测试和使用说明')} rows={3} value={state.goal} onChange={(event) => controller.draft({ goal: event.target.value })} />
      <Input.TextArea aria-label={t('验收要求')} placeholder={t('验收要求，每行一项；留空时以目标为准')} rows={2} value={state.acceptance} onChange={(event) => controller.draft({ acceptance: event.target.value })} />
      <Input.TextArea aria-label={t('验证命令')} placeholder={t('填写本项目实际使用的验证命令，每行一条')} rows={3} value={state.commands} onChange={(event) => controller.draft({ commands: event.target.value })} />
      <Space wrap><span>{t('任务并发')}</span><Select aria-label={t('任务并发')} value={state.concurrency} options={[1, 2, 3].map((value) => ({ value, label: String(value) }))} onChange={(concurrency: number) => controller.draft({ concurrency })} />
        <Select aria-label={t('依赖准备策略')} value={state.dependencyPolicy} options={[{ value: DEPENDENCY_POLICY.manual, label: t('手动准备环境') }, { value: DEPENDENCY_POLICY.lockfile, label: t('按锁文件安装依赖') }]} onChange={(dependencyPolicy: DependencyPolicy) => controller.draft({ dependencyPolicy })} />
        <Button type="primary" disabled={busy || state.snapshot === null} onClick={() => void controller.create()}>{t('创建交付单')}</Button></Space>
      <Typography.Text type="secondary">{t('从当前已提交版本开始；原项目未提交的改动保留。验证命令由你配置，AI 计划不能修改这些命令。')}</Typography.Text>
    </Space> }]} defaultActiveKey={['create']} />
    <div className="delivery-layout">
      <nav aria-label={t('交付单列表')} className="delivery-orders">
        {state.snapshot?.orders.map((item) => <Button key={item.id} block type={item.id === order?.id ? 'primary' : 'default'} onClick={() => void controller.select(item.id)} className="delivery-order-button">{item.title}<small>{t(DeliveryLabels.of(item.status))}</small></Button>)}
        {state.snapshot?.orders.length === 0 && <Typography.Text type="secondary">{t('创建第一张交付单开始')}</Typography.Text>}
      </nav>
      {order && <div className="delivery-detail">
        <Space wrap><Typography.Title level={5} style={{ margin: 0 }}>{order.title}</Typography.Title><Tag>{t(DeliveryLabels.of(order.status))}</Tag><span>{t('计划版本')} {order.planVersion}</span></Space>
        <Typography.Paragraph>{order.goal}</Typography.Paragraph>
        <div className="delivery-meta">{order.repo}<br />{t('目标分支')}：{order.target?.ref.replace(/^refs\/heads\//, '') ?? t('旧记录，更新基准时使用当前分支')}<br />{t('基准版本')}：{order.base}</div>
        {order.error && <Alert type="warning" message={order.error} />}
        <Space wrap className="delivery-actions">
          <Button disabled={busy || running || order.status === STATUS.accepted || order.status === STATUS.archived} onClick={() => void controller.propose()}>{t('AI 拆分计划')}</Button>
          <Button disabled={busy || !state.planDirty || order.status === STATUS.accepted || order.status === STATUS.archived} onClick={() => void controller.savePlan()}>{running ? t('保存下一版草稿') : t('保存计划')}</Button>
          <Button disabled={busy || running || order.status === STATUS.accepted || order.status === STATUS.archived} onClick={() => void controller.proposeAcceptance()}>{t('AI 完善交付验收要求')}</Button>
          <Button disabled={busy || running || state.planDirty || order.status === STATUS.accepted || order.status === STATUS.archived} onClick={() => void controller.updateBase()}>{t('更新目标基准并重新规划')}</Button>
          <Button type="primary" disabled={busy || state.planDirty || order.tasks.length === 0 || order.status === STATUS.accepted || order.status === STATUS.archived} onClick={() => void controller.start()}>{order.status === STATUS.paused ? t('继续调度') : t('确认计划并开始')}</Button>
          <Button disabled={busy || order.status !== STATUS.running} onClick={() => void controller.pause()}>{t('暂停调度')}</Button>
          <Button danger disabled={!running && !busy} onClick={() => void controller.stop()}>{t('停止当前执行')}</Button>
          <Button disabled={busy || running || order.status === STATUS.accepted || order.status === STATUS.archived || !order.tasks.every((task) => task.status === STATUS.ready || task.status === STATUS.integrated) || order.tasks.length === 0} onClick={() => void controller.integrate()}>{t('集成并验证')}</Button>
          <Button disabled={busy} onClick={() => void controller.report()}>{t('导出记录')}</Button>
        </Space>
        <Collapse items={[{ key: 'plan', label: t('任务计划与依赖'), children: <DeliveryPlanEditor controller={controller} disabled={busy || order.status === STATUS.accepted || order.status === STATUS.archived} /> },
          { key: 'checks', label: t('已授权的验证命令'), children: <pre className="delivery-output">{order.checks.map((check) => check.command).join('\n')}</pre> }]} />
        {running && <Alert type="info" message={t('编辑并保存的是下一版草稿；当前执行仍使用已确认计划。停止当前执行后才能应用下一版。')} />}
        {order.pendingPlan && <Alert type="info" message={t('下一版计划') + ' ' + order.pendingPlan.version} description={<>{t('受影响任务')}：{order.pendingPlan.affectedTaskIds.map((id) => order.pendingPlan?.tasks.find((task) => task.id === id)?.title ?? order.tasks.find((task) => task.id === id)?.title ?? id).join('、')}<br /><Button disabled={busy || running || state.planDirty || order.status === STATUS.accepted || order.status === STATUS.archived} onClick={() => void controller.applyDraft()}>{t('应用下一版计划')}</Button></>} />}
        <DeliveryTaskBoard order={order} controller={controller} busy={busy} running={running} />
        {order.candidate && <Card title={t('交付候选')}>
          <Space direction="vertical" style={{ width: '100%' }}>
            <div className="delivery-meta">{order.candidate.branch}<br />{t(order.candidate.commit ? '候选提交' : '读回提交')}：{order.candidate.commit || order.candidate.observedHead || '—'}<br />{order.candidate.workspace}</div>
            <DeliveryAcceptanceSnapshot acceptance={order.candidate.acceptance} /><DeliveryEnvironmentDetails environment={order.candidate.environment} title={t('候选环境')} /><DeliveryUsageView label="独立评审用量" usage={order.candidate.reviewUsage} model={order.candidate.reviewModel} />
            <DeliveryEvidenceList repo={order.repo} orderId={order.id} evidence={order.candidate.evidence} />
            {order.candidate.findings.map((finding) => <DeliveryFindings key={finding.id} finding={finding} taskId="candidate" controller={controller} disabled={busy || running || order.status === STATUS.accepted || order.status === STATUS.archived} />)}
            <Space wrap><Button disabled={busy || order.workspacesDiscarded === true} onClick={() => void controller.inspect('candidate')}>{t('查看集成改动')}</Button>
              <Button type="primary" disabled={busy || order.status !== STATUS.awaitingAcceptance} onClick={() => void controller.accept()}>{t('验收此版本')}</Button></Space>
          </Space>
        </Card>}
        <DeliveryHistory order={order} controller={controller} />
        <Space wrap>
          <Button disabled={busy || running} onClick={() => void controller.archive(false)}>{t('归档并保留工作区')}</Button>
          <Popconfirm title={t('清理本交付单的工作区？执行记录仍会保留。')} onConfirm={() => controller.archive(true)}>
            <Button danger disabled={busy || running}>{t('归档并清理工作区')}</Button>
          </Popconfirm>
        </Space>
      </div>}
    </div>
    {state.inspection && <Card title={t('改动预览')}><div className="delivery-meta">{state.inspection.workspace} · {state.inspection.revision}</div><pre className="delivery-output">{state.inspection.patch || t('没有代码改动')}</pre></Card>}
    {state.report && <Card title={t('交付记录')}><Typography.Text copyable={{ text: state.report }}>{t('复制已脱敏的交付记录')}</Typography.Text><pre className="delivery-output">{state.report}</pre></Card>}
  </section>;
}
