import * as React from 'react';
import Button from 'antd/es/button';
import Card from 'antd/es/card';
import Input from 'antd/es/input';
import Select from 'antd/es/select';
import Space from 'antd/es/space';
import Typography from 'antd/es/typography';
import type { TaskCenterController } from './TaskCenterController.ts';
import { t } from '../../i18n/I18n.ts';

interface Props {
  readonly controller: TaskCenterController;
  readonly disabled: boolean;
}

export function DeliveryPlanEditor({ controller, disabled }: Props): React.ReactElement {
  const tasks = controller.plannedTasks();
  return <Space direction="vertical" style={{ width: '100%' }}>
    <Typography.Text>{t('交付单验收要求')}</Typography.Text>
    <Input.TextArea aria-label={t('交付单验收要求')} value={controller.snapshot().criteriaDraft} disabled={disabled} rows={3} onChange={(event) => controller.criteriaDraft(event.target.value)} />
    {tasks.map((task, index) => <Card size="small" key={task.id} title={(index + 1) + '. ' + (task.title || t('新任务'))}
      extra={<Button size="small" disabled={disabled} onClick={() => controller.removeTask(task.id)}>{t('删除')}</Button>}>
      <Space direction="vertical" style={{ width: '100%' }}>
        <Input aria-label={t('任务名称')} value={task.title} disabled={disabled} placeholder={t('任务名称')} onChange={(event) => controller.editTask(task.id, { title: event.target.value })} />
        <Input.TextArea aria-label={t('任务要求')} value={task.prompt} disabled={disabled} rows={3} placeholder={t('具体要完成什么')} onChange={(event) => controller.editTask(task.id, { prompt: event.target.value })} />
        <Input.TextArea aria-label={t('任务验收项')} value={task.acceptance.join('\n')} disabled={disabled} rows={2} placeholder={t('每行一项可验证的验收要求')} onChange={(event) => controller.editTask(task.id, { acceptance: event.target.value.split('\n').filter(Boolean) })} />
        <Input.TextArea aria-label={t('预期产出')} value={(task.outputs ?? []).join('\n')} disabled={disabled} rows={2} placeholder={t('预期产出，每行一项')} onChange={(event) => controller.editTask(task.id, { outputs: event.target.value.split('\n').filter(Boolean) })} />
        <Typography.Text type="secondary">{t('验证项（留空表示全部）')}</Typography.Text>
        <Select mode="multiple" aria-label={t('验证项')} value={task.checkNames} disabled={disabled} style={{ width: '100%' }} options={(controller.snapshot().order?.checks ?? []).map((check) => ({ label: check.name + ' · ' + check.command, value: check.name }))} onChange={(checkNames: string[]) => controller.editTask(task.id, { checkNames })} />
        <Typography.Text type="secondary">{t('前置任务')}</Typography.Text>
        <Select mode="multiple" aria-label={t('前置任务')} value={task.dependsOn} disabled={disabled} style={{ width: '100%' }}
          options={tasks.filter((row) => row.id !== task.id).map((row) => ({ label: row.title || row.id, value: row.id }))}
          onChange={(dependsOn: string[]) => controller.editTask(task.id, { dependsOn })} />
      </Space>
    </Card>)}
    <Button disabled={disabled || tasks.length >= 5} onClick={() => controller.addTask()}>{t('添加任务')}</Button>
  </Space>;
}
