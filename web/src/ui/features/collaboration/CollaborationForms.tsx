// 交付功能的所有弹窗：仓库、新建/调整计划、预算、成员、GitHub、Webhook、组织、返修、
// 对账、合并、发布、归档。
//
// 结构约定：每个弹窗只声明「有哪些字段、提交什么」，外壳（标题/底栏/层级/焦点）统一由
// CollabModal 提供；字段统一走 FormField + TextInput/TextArea/SelectInput/CheckRow。
// 这样字段边界、可选标记与帮助文案不会在 18 个弹窗里各长一套。

import { COLLAB_ROLE, STATUS } from '@attestkern/app-contracts';
import type { CollaborationRole } from '@attestkern/app-contracts';
import * as React from 'react';
import Button from 'antd/es/button';
import { t } from '../../i18n/I18n.ts';
import type { CollaborationController } from './CollaborationController.ts';
import type { CollaborationViewState } from './CollaborationViewState.ts';
import {
  CheckRow,
  CollabModal,
  FormField,
  FormSection,
  SelectInput,
  Span,
  TextArea,
  TextInput,
} from './CollabFormKit.tsx';

/**
 * 邀请下拉的角色顺序（owner 不在其中：所有者只能由转移产生）。
 *
 * 顺序刻意把 `admin` 放最后——邀请管理员是治理动作，不该是下拉第一项（误点即授权）。
 * 词表本身在 contracts `COLLAB_ROLE`，这里只定**展示顺序**。
 */
const INVITABLE_ROLE_OPTIONS: readonly CollaborationRole[] = [
  COLLAB_ROLE.developer,
  COLLAB_ROLE.reviewer,
  COLLAB_ROLE.observer,
  COLLAB_ROLE.budget,
  COLLAB_ROLE.admin,
];

interface Props {
  controller: CollaborationController;
  state: CollaborationViewState;
}

/** 弹窗标题与宽度（标题随「新建 / 编辑」与命令类型变化）。 */
interface ModalCopy {
  readonly title: string;
  readonly subtitle: string;
  readonly width: number;
}

/**
 * 解析弹窗的标题、说明与宽度。
 * @param modal 弹窗 key
 * @param editing 是否编辑既有对象
 * @returns 文案与宽度
 */
function modalCopy(modal: string, editing: boolean): ModalCopy {
  switch (modal) {
    case 'repository':
      return {
        title: editing ? t('编辑仓库设置') : t('添加本地仓库'),
        subtitle: t('注册执行工作站上的 Git 仓库；检查命令按顺序执行，任一失败即阻断交付。'),
        width: 760,
      };
    case 'create':
      return {
        title: t('新建交付'),
        subtitle: t('写清目标与验收，再拆分任务；确认计划后才会开始执行。'),
        width: 980,
      };
    case 'plan':
      return {
        title: t('调整任务计划'),
        subtitle: t('保存为下一版计划；当前执行仍使用已确认版本。'),
        width: 980,
      };
    case 'budget':
      return {
        title: t('预算与模型价格'),
        subtitle: t('额度按货币金额填写；缺少价格时禁止新增付费请求。'),
        width: 760,
      };
    case 'invite':
      return {
        title: t('邀请成员'),
        subtitle: t('凭证只显示一次；成员使用独立入口，不共享工作站管理令牌。'),
        width: 760,
      };
    case 'invite-result':
      return {
        title: t('成员访问凭证'),
        subtitle: t('关闭后不再显示明文，请立即交给对应成员。'),
        width: 640,
      };
    case 'github':
      return {
        title: t('连接 GitHub'),
        subtitle: t('令牌只保留在当前宿主内存中，不进入日志、模型或交付附件。'),
        width: 640,
      };
    case 'webhook':
      return {
        title: t('CI/Webhook 自动返修'),
        subtitle: t('Webhook 只提供证据；原交付未勾选来源时转人工。'),
        width: 700,
      };
    case 'organization-create':
      return { title: t('创建组织'), subtitle: t('仅当当前项目还没有交付历史时可创建并绑定。'), width: 640 };
    case 'organization-rename':
      return { title: t('重命名组织'), subtitle: t('名称用于界面识别，不改变组织身份。'), width: 640 };
    case 'organization-transfer':
      return { title: t('转移组织所有权'), subtitle: t('当前所有者会保留管理员角色。'), width: 640 };
    case 'organization-delete':
      return { title: t('删除组织'), subtitle: t('运行中交付和未结算费用会阻止删除。'), width: 640 };
    case 'repair':
      return { title: t('核对返修授权'), subtitle: t('沿用原仓库范围、轮次与额度。'), width: 700 };
    case 'reconcile':
      return { title: t('核对实际费用'), subtitle: t('按账单或用量证据填写实际金额。'), width: 640 };
    case 'merge':
      return {
        title: t('确认合并'),
        subtitle: t('将重新核对提交、检查、独立评审、前置 PR 和内部验收。'),
        width: 640,
      };
    case 'publish':
      return { title: t('发布预览与授权'), subtitle: t('推送与创建 PR 分别授权，本授权不包含合并。'), width: 860 };
    case 'archive':
      return { title: t('归档与清理'), subtitle: t('用户原目录、其他任务和历史费用不删除。'), width: 640 };
    default:
      return { title: t('任务交付'), subtitle: '', width: 640 };
  }
}

/** 提交按钮文案：三个动作有专门的动词，其余统一「确认保存」。 */
function submitLabel(modal: string): string {
  if (modal === 'publish') return t('确认发布');
  if (modal === 'merge') return t('确认合并');
  return t('确认保存');
}

/** 底栏左侧的一句结果说明。 */
function footerNote(modal: string): string {
  if (modal === 'repository') return t('保存后立即生效；名称变化不改变仓库身份。');
  if (modal === 'create') return t('确认后生成草稿，可先核对计划再执行。');
  if (modal === 'plan') return t('保留旧工作树与执行记录。');
  if (modal === 'publish') return t('本授权不包含合并、强制覆盖或发送评论。');
  return '';
}

/**
 * 所有交付弹窗。
 * @param props controller + 视图状态
 * @returns 弹窗集合
 */
export function CollaborationForms({ controller: c, state: s }: Props): React.ReactElement {
  const form = s.draft;
  const data = s.snapshot?.data;
  const modal = s.modal;
  const result =
    typeof s.result === 'object' && s.result !== null
      ? (s.result as Record<string, unknown>)
      : {};
  const pull =
    modal === 'publish' && typeof result['id'] === 'string'
      ? data?.pullRequests.find((item) => item.id === result['id'])
      : undefined;
  const copy = modalCopy(modal ?? '', typeof form['id'] === 'string' && form['id'] !== '');
  const editing = typeof form['id'] === 'string' && form['id'] !== '';

  const str = (key: string): string =>
    typeof form[key] === 'string' ? String(form[key]) : '';
  const bool = (key: string): boolean => form[key] === true;
  const set = (key: string): ((value: string) => void) => (value) => c.draft(key, value);

  return (
    <CollabModal
      open={modal !== null}
      title={copy.title}
      subtitle={copy.subtitle}
      width={copy.width}
      busy={s.busy}
      error={s.error}
      submitLabel={submitLabel(modal ?? '')}
      footerNote={footerNote(modal ?? '')}
      showSubmit={modal !== 'invite-result'}
      onSubmit={() => void c.submit()}
      onCancel={() => c.closeModal()}
      secondaryActions={
        s.busy && modal === 'repair' ? (
          <Button danger onClick={() => void c.cancelRepair()}>
            {t('停止返修分析')}
          </Button>
        ) : null
      }
    >
      {modal === 'repository' ? (
        <>
          <FormSection
            step="01"
            title={t('仓库信息')}
            description={t('指向执行工作站上的 Git 根目录，名称只用于界面识别。')}
          >
            <FormField label={t('仓库名称')} hint={t('建议与目录名一致，便于在交付单里辨认。')}>
              <TextInput
                value={str('name')}
                onChange={set('name')}
                placeholder={t('例如 attestkern-app')}
              />
            </FormField>
            <FormField label={t('目标分支')} hint={t('交付从该分支已提交的 HEAD 建立工作树。')}>
              <TextInput value={str('target')} onChange={set('target')} placeholder="main" />
            </FormField>
            <Span>
              <FormField
                label={t('执行工作站上的 Git 根目录')}
                mono
                hint={
                  editing
                    ? t('路径已锁定：身份由路径决定，迁移仓库请新建一条。')
                    : t('填写执行工作站上的绝对路径；保存后不可修改。')
                }
              >
                <TextInput
                  value={str('path')}
                  onChange={set('path')}
                  readOnly={editing}
                  placeholder="D:\\work\\attestkern-app"
                />
              </FormField>
            </Span>
          </FormSection>

          <FormSection
            step="02"
            title={t('必需检查')}
            description={t('候选提交必须全部通过这里的命令，才算验证通过。')}
          >
            <Span>
              <FormField
                label={t('必需检查命令，每行一项')}
                mono
                hint={t('按顺序执行；每行一条命令，支持 npm / pnpm / cargo 等现有脚本。')}
              >
                <TextArea
                  value={str('checks')}
                  onChange={set('checks')}
                  rows={4}
                  placeholder={'npm run typecheck\nnpm run web:test'}
                />
              </FormField>
            </Span>
          </FormSection>

          <FormSection
            step="03"
            title={t('GitHub 远端')}
            description={t('可选。绑定后可在交付详情预览并创建 PR。')}
          >
            <FormField label={t('GitHub 所有者（可选）')}>
              <TextInput
                value={str('remoteOwner')}
                onChange={set('remoteOwner')}
                placeholder="mylong227"
              />
            </FormField>
            <FormField label={t('GitHub 仓库名（可选）')}>
              <TextInput
                value={str('remoteRepository')}
                onChange={set('remoteRepository')}
                placeholder="AttestKernel"
              />
            </FormField>
            {editing ? (
              <Span>
                <CheckRow
                  checked={bool('active')}
                  onChange={(checked) => c.draft('active', checked)}
                  label={t('启用仓库')}
                  description={t('停用后不会出现在新建交付的仓库选择里，历史记录保留。')}
                />
              </Span>
            ) : null}
          </FormSection>
        </>
      ) : null}

      {(modal === 'create' || modal === 'plan') && (
        <>
          {modal === 'create' ? (
            <FormSection
              step="01"
              title={t('目标与验收')}
              description={t('验收要求会被逐条保存，作为人工验收的依据。')}
            >
              <Span>
                <FormField
                  label={t('交付目标')}
                  hint={t('一句话说明这一单要交付什么，写进交付单标题。')}
                >
                  <TextArea value={str('goal')} onChange={set('goal')} rows={2} />
                </FormField>
              </Span>
              <Span>
                <FormField label={t('验收要求，每行一项')} hint={t('每行一条可核对的结果。')}>
                  <TextArea value={str('acceptance')} onChange={set('acceptance')} rows={3} />
                </FormField>
              </Span>
              {s.snapshot?.actions.includes('*') ||
              s.snapshot?.actions.includes('repositories') ? (
                <Span>
                  <FormField
                    label={t('联合检查命令（可选），每行一项')}
                    mono
                    hint={t('跨仓库共同执行的检查；留空表示只跑各仓库自己的检查。')}
                  >
                    <TextArea
                      value={str('jointChecks')}
                      onChange={set('jointChecks')}
                      rows={3}
                    />
                  </FormField>
                </Span>
              ) : null}
            </FormSection>
          ) : null}

          {modal === 'create' ? (
            <FormSection
              step="02"
              title={t('预算与执行')}
              description={t('默认并发 2；执行名额上限 3，检查名额 1。')}
            >
              <FormField label={t('本次预算上限')} hint={t('按模型价格折算货币金额。')}>
                <TextInput
                  type="number"
                  inputMode="decimal"
                  value={str('budget')}
                  onChange={set('budget')}
                />
              </FormField>
              <FormField label={t('并发数（1—3）')}>
                <SelectInput value={str('concurrency')} onChange={set('concurrency')}>
                  <option value="1">1</option>
                  <option value="2">2</option>
                  <option value="3">3</option>
                </SelectInput>
              </FormField>
              <FormField label={t('依赖准备')}>
                <SelectInput value={str('dependencyPolicy')} onChange={set('dependencyPolicy')}>
                  <option value="manual">{t('手动准备')}</option>
                  <option value="lockfile">{t('按锁文件安装')}</option>
                </SelectInput>
              </FormField>
              <Span>
                <p className="collab-note">{t('固定在执行工作站运行，不包含云端沙箱。')}</p>
              </Span>
            </FormSection>
          ) : null}

          <FormSection
            step={modal === 'create' ? '03' : '01'}
            title={t('任务与仓库范围')}
            description={t('每项任务在独立工作树执行；依赖决定执行顺序。')}
          >
            <Span>
              <div className="collab-task-list">
                {s.tasks.map((task, index) => (
                  <section className="collab-task-editor" key={task.id}>
                    <header className="collab-task-head">
                      <span className="collab-task-index">
                        {t('任务')} {index + 1}
                      </span>
                      <Button size="small" onClick={() => c.removeTask(task.id)}>
                        {t('移除')}
                      </Button>
                    </header>
                    <div className="collab-grid">
                      <FormField label={t('所属仓库')}>
                        <SelectInput
                          value={task.repositoryId}
                          onChange={(value) => c.task(task.id, { repositoryId: value })}
                        >
                          <option value="">{t('请选择仓库')}</option>
                          {data?.repositories
                            .filter((repo) => repo.active)
                            .map((repo) => (
                              <option key={repo.id} value={repo.id}>
                                {repo.name}
                              </option>
                            ))}
                        </SelectInput>
                      </FormField>
                      <FormField label={t('任务标题')}>
                        <TextInput
                          value={task.title}
                          onChange={(value) => c.task(task.id, { title: value })}
                        />
                      </FormField>
                      <Span>
                        <FormField label={t('具体修改要求')}>
                          <TextArea
                            value={task.prompt}
                            onChange={(value) => c.task(task.id, { prompt: value })}
                            rows={2}
                          />
                        </FormField>
                      </Span>
                      <Span>
                        <FormField label={t('本任务验收要求')}>
                          <TextArea
                            value={task.acceptance}
                            onChange={(value) => c.task(task.id, { acceptance: value })}
                            rows={2}
                          />
                        </FormField>
                      </Span>
                      <FormField label={t('子任务预算（留空沿用交付上限）')}>
                        <TextInput
                          type="number"
                          inputMode="decimal"
                          readOnly={modal === 'plan'}
                          value={task.budget}
                          onChange={(value) => c.task(task.id, { budget: value })}
                        />
                      </FormField>
                      <Span>
                        <FormField label={t('对下游交付的合同或成果说明')}>
                          <TextArea
                            value={task.contract}
                            onChange={(value) => c.task(task.id, { contract: value })}
                            rows={2}
                          />
                        </FormField>
                      </Span>
                    </div>
                    {s.tasks.filter((item) => item.id !== task.id).length > 0 ? (
                      <div className="collab-dependencies">
                        {s.tasks
                          .filter((item) => item.id !== task.id)
                          .map((upstream) => (
                            <label className="collab-dependency" key={upstream.id}>
                              <span>
                                {t('依赖')} {upstream.id}
                              </span>
                              <SelectInput
                                value={
                                  task.dependencies.find(
                                    (edge) => edge.taskId === upstream.id,
                                  )?.kind ?? ''
                                }
                                onChange={(value) =>
                                  c.task(task.id, {
                                    dependencies: [
                                      ...task.dependencies.filter(
                                        (edge) => edge.taskId !== upstream.id,
                                      ),
                                      ...(value
                                        ? [
                                            {
                                              taskId: upstream.id,
                                              kind: value as 'commit' | 'contract' | 'order',
                                            },
                                          ]
                                        : []),
                                    ],
                                  })
                                }
                              >
                                <option value="">{t('无依赖')}</option>
                                <option value="order">{t('仅等待完成')}</option>
                                {upstream.repositoryId === task.repositoryId ? (
                                  <option value="commit">{t('消费同仓库提交')}</option>
                                ) : null}
                                <option value="contract">{t('消费合同或制品')}</option>
                              </SelectInput>
                            </label>
                          ))}
                      </div>
                    ) : null}
                  </section>
                ))}
              </div>
              <Button disabled={s.tasks.length >= 5} onClick={() => c.addTask()}>
                {t('添加任务（最多5项）')}
              </Button>
            </Span>

            {modal === 'create' ? (
              <Span>
                <details className="collab-details">
                  <summary>{t('只读参考仓库与固定文件')}</summary>
                  <p className="collab-note">
                    {t('只复制选定提交中的文本，不开放参考仓库写权限。')}
                  </p>
                  {data?.repositories
                    .filter(
                      (repo) =>
                        repo.active && !s.tasks.some((task) => task.repositoryId === repo.id),
                    )
                    .map((repo) => (
                      <div className="collab-reference" key={repo.id}>
                        <CheckRow
                          checked={bool('reference:' + repo.id)}
                          onChange={(checked) => c.draft('reference:' + repo.id, checked)}
                          label={repo.name}
                        />
                        {bool('reference:' + repo.id) ? (
                          <FormField label={t('参考文件路径，每行一项')}>
                            <TextArea
                              value={str('reference-files:' + repo.id)}
                              onChange={set('reference-files:' + repo.id)}
                              rows={2}
                            />
                          </FormField>
                        ) : null}
                      </div>
                    ))}
                </details>
              </Span>
            ) : null}
          </FormSection>

          {modal === 'create' ? (
            <FormSection
              step="04"
              title={t('自动返修')}
              description={t('默认关闭；返修沿用本单仓库范围与独立额度。')}
            >
              <Span>
                <CheckRow
                  checked={bool('repairEnabled')}
                  onChange={(checked) => c.draft('repairEnabled', checked)}
                  label={t('允许在限定范围内自动返修')}
                />
                <CheckRow
                  checked={bool('repairWebhookChecks')}
                  onChange={(checked) => c.draft('repairWebhookChecks', checked)}
                  label={t('允许失败 CI 事件触发关联返修')}
                />
                <CheckRow
                  checked={bool('repairWebhookReview')}
                  onChange={(checked) => c.draft('repairWebhookReview', checked)}
                  label={t('允许 Changes requested 评审触发关联返修')}
                />
              </Span>
              <FormField label={t('最大返修轮次')}>
                <TextInput
                  type="number"
                  inputMode="numeric"
                  value={str('repairRounds')}
                  onChange={set('repairRounds')}
                />
              </FormField>
              <FormField label={t('返修独立额度')}>
                <TextInput
                  type="number"
                  inputMode="decimal"
                  value={str('repairBudget')}
                  onChange={set('repairBudget')}
                />
              </FormField>
              <Span>
                <p className="collab-note">
                  {t(
                    'Webhook 只提供证据；原交付未勾选来源时转人工。创建 PR 与合并 PR 仍需分别授权。',
                  )}
                </p>
              </Span>
            </FormSection>
          ) : null}

          {modal === 'create' ? (
            <div className="collab-inline-actions">
              <Button onClick={() => void c.estimate()}>{t('估算模型费用区间')}</Button>
              {s.result !== null ? <code>{JSON.stringify(s.result)}</code> : null}
            </div>
          ) : null}
        </>
      )}

      {modal === 'budget' ? (
        <>
          <FormSection step="01" title={t('额度')} description={t('零表示不设该项额度。')}>
            <FormField label={t('币种')}>
              <TextInput value={str('currency')} onChange={set('currency')} />
            </FormField>
            <FormField label={t('组织本期上限')}>
              <TextInput
                type="number"
                inputMode="decimal"
                value={str('organizationLimit')}
                onChange={set('organizationLimit')}
              />
            </FormField>
            <FormField label={t('项目本期上限')}>
              <TextInput
                type="number"
                inputMode="decimal"
                value={str('projectLimit')}
                onChange={set('projectLimit')}
              />
            </FormField>
            {form['orderBudget'] !== undefined ? (
              <FormField label={t('所选交付预算上限')}>
                <TextInput
                  type="number"
                  inputMode="decimal"
                  value={str('orderBudget')}
                  onChange={set('orderBudget')}
                />
              </FormField>
            ) : null}
          </FormSection>
          <FormSection
            step="02"
            title={t('模型价格')}
            description={t('每百万 token 的货币金额；缺少价格时禁止新增付费请求。')}
          >
            <FormField label={t('模型名称')}>
              <TextInput value={str('model')} onChange={set('model')} />
            </FormField>
            <FormField label={t('价格来源')}>
              <TextInput value={str('priceSource')} onChange={set('priceSource')} />
            </FormField>
            <FormField label={t('输入价格 / 百万 token')}>
              <TextInput
                type="number"
                inputMode="decimal"
                value={str('inputPrice')}
                onChange={set('inputPrice')}
              />
            </FormField>
            <FormField label={t('输出价格 / 百万 token')}>
              <TextInput
                type="number"
                inputMode="decimal"
                value={str('outputPrice')}
                onChange={set('outputPrice')}
              />
            </FormField>
            <FormField label={t('价格生效时间')}>
              <TextInput
                type="datetime-local"
                value={str('effectiveAt')}
                onChange={set('effectiveAt')}
              />
            </FormField>
            <FormField label={t('计费能力')}>
              <SelectInput value={str('capability')} onChange={set('capability')}>
                <option value="bounded">{t('可计算费用上界')}</option>
                <option value="unknown">{t('无法确认上界')}</option>
              </SelectInput>
            </FormField>
            <Span>
              <FormField label={t('调整原因')}>
                <TextArea value={str('reason')} onChange={set('reason')} rows={2} />
              </FormField>
            </Span>
          </FormSection>
          <CheckRow
            checked={bool('strictBudget')}
            onChange={(checked) => c.draft('strictBudget', checked)}
            label={t('严格预算：无法确认上界的服务不自动执行')}
          />
        </>
      ) : null}

      {modal === 'invite' ? (
        <>
          <FormSection step="01" title={t('成员')} description={t('凭证只显示一次，过期即失效。')}>
            <FormField label={t('成员名称')}>
              <TextInput value={str('name')} onChange={set('name')} />
            </FormField>
            <FormField label={t('角色')}>
              <SelectInput value={str('role')} onChange={set('role')}>
                {INVITABLE_ROLE_OPTIONS.map((role) => (
                  <option key={role} value={role}>
                    {role}
                  </option>
                ))}
              </SelectInput>
            </FormField>
            <FormField label={t('有效天数')}>
              <TextInput
                type="number"
                inputMode="numeric"
                value={str('days')}
                onChange={set('days')}
              />
            </FormField>
          </FormSection>
          <FormSection
            step="02"
            title={t('允许访问的仓库与目录')}
            description={t('留空表示仓库内全部路径；有写权限时会同时允许读取。')}
          >
            <Span>
              {data?.repositories
                .filter((repo) => repo.active)
                .map((repo) => (
                  <div className="collab-reference" key={repo.id}>
                    <CheckRow
                      checked={bool('scope:' + repo.id)}
                      onChange={(checked) => c.draft('scope:' + repo.id, checked)}
                      label={repo.name}
                    />
                    {bool('scope:' + repo.id) ? (
                      <div className="collab-grid">
                        <FormField label={t('可读目录或通配路径，每行一项')} mono>
                          <TextArea
                            value={str('readPaths:' + repo.id)}
                            onChange={set('readPaths:' + repo.id)}
                            rows={2}
                          />
                        </FormField>
                        <FormField label={t('可写目录或通配路径，每行一项')} mono>
                          <TextArea
                            value={str('writePaths:' + repo.id)}
                            onChange={set('writePaths:' + repo.id)}
                            rows={2}
                          />
                        </FormField>
                      </div>
                    ) : null}
                  </div>
                ))}
            </Span>
          </FormSection>
          <p className="collab-note">{t('凭证只显示一次；成员使用独立入口，不共享工作站管理令牌。')}</p>
        </>
      ) : null}

      {modal === 'invite-result' ? (
        <FormSection title={t('成员访问凭证')} description={t('请将入口与凭证交给对应成员。')}>
          <Span>
            <FormField label={t('成员令牌')} mono>
              <TextInput
                value={String(result['token'] ?? '')}
                onChange={() => undefined}
                readOnly
              />
            </FormField>
            <p className="collab-note">
              {s.snapshot?.teamUrl ?? t('先启动成员服务以获得访问入口。')}
            </p>
          </Span>
        </FormSection>
      ) : null}

      {modal === 'github' ? (
        <FormSection title={t('GitHub 访问令牌')} description={t('只保留在当前宿主内存中。')}>
          <Span>
            <FormField label={t('GitHub 访问令牌')} mono>
              <TextInput type="password" value={str('token')} onChange={set('token')} />
            </FormField>
            <p className="collab-note">
              {t('只保留在当前宿主内存中，重启后需要重新连接。令牌不会进入日志、模型或交付附件。')}
            </p>
          </Span>
        </FormSection>
      ) : null}

      {modal === 'webhook' ? (
        <>
          <FormSection title={t('Webhook 密钥')} description={t('入口为 /webhooks/github，使用 X-Hub-Signature-256 校验。')}>
            <Span>
              <FormField label={t('GitHub Webhook Secret')} mono>
                <TextInput type="password" value={str('secret')} onChange={set('secret')} />
              </FormField>
            </Span>
          </FormSection>
          <FormSection title={t('触发来源')} description={t('只处理一次同一 delivery。')}>
            <Span>
              <CheckRow
                checked={bool('autoRepair')}
                onChange={(checked) => c.draft('autoRepair', checked)}
                label={t('失败事件符合原交付授权时自动创建关联返修')}
              />
              <CheckRow
                checked={bool('repairChecks')}
                onChange={(checked) => c.draft('repairChecks', checked)}
                label={t('接受 CI/check/workflow 失败')}
              />
              <CheckRow
                checked={bool('repairReview')}
                onChange={(checked) => c.draft('repairReview', checked)}
                label={t('接受 Changes requested 评审')}
              />
            </Span>
          </FormSection>
          <p className="collab-note">
            {t('入口为 /webhooks/github；使用 X-Hub-Signature-256 校验，同一 delivery 只处理一次。Secret 仅在当前宿主内存中保留。')}
          </p>
        </>
      ) : null}

      {modal === 'organization-create' || modal === 'organization-rename' ? (
        <FormSection title={t('组织名称')} description={t('仅当当前项目还没有交付历史时可创建并绑定新组织。')}>
          <Span>
            <FormField label={t('组织名称')}>
              <TextInput value={str('organizationName')} onChange={set('organizationName')} />
            </FormField>
          </Span>
        </FormSection>
      ) : null}

      {modal === 'organization-transfer' ? (
        <FormSection title={t('新所有者')} description={t('当前所有者会保留管理员角色；最后一名所有者规则持续生效。')}>
          <Span>
            <FormField label={t('新所有者')}>
              <SelectInput value={str('newOwnerId')} onChange={set('newOwnerId')}>
                <option value="">{t('请选择成员')}</option>
                {data?.members
                  .filter((item) => item.active && item.role !== COLLAB_ROLE.owner)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </SelectInput>
            </FormField>
          </Span>
        </FormSection>
      ) : null}

      {modal === 'organization-delete' ? (
        <FormSection title={t('删除组织')} description={t('运行中交付和未结算费用会阻止删除；历史、审计和已结算收据保留。')}>
          <Span>
            <CheckRow
              checked={bool('confirmed')}
              onChange={(checked) => c.draft('confirmed', checked)}
              label={t('确认软删除组织并停用其仓库入口')}
            />
          </Span>
        </FormSection>
      ) : null}

      {modal === 'repair' ? (
        <FormSection title={t('返修证据')} description={t('已验收交付保持不变，新返修关联原记录。')}>
          <Span>
            <FormField label={t('选定的失败证据或评审问题')}>
              <TextArea value={str('evidence')} onChange={set('evidence')} rows={4} />
            </FormField>
            <CheckRow
              checked={bool('authorized')}
              onChange={(checked) => c.draft('authorized', checked)}
              label={t('授权按原仓库范围、轮次与额度进行本次返修')}
            />
          </Span>
        </FormSection>
      ) : null}

      {modal === 'reconcile' ? (
        <FormSection title={t('实际金额')} description={t('按账单或用量证据核对。')}>
          <FormField label={t('已核实的实际金额')}>
            <TextInput
              type="number"
              inputMode="decimal"
              value={str('amount')}
              onChange={set('amount')}
            />
          </FormField>
          <Span>
            <FormField label={t('账单或用量核对依据')}>
              <TextArea value={str('receipt')} onChange={set('receipt')} rows={3} />
            </FormField>
          </Span>
        </FormSection>
      ) : null}

      {modal === 'merge' ? (
        <FormSection title={t('合并前复核')}>
          <Span>
            <p>{t('将重新核对当前提交、检查、独立评审、前置 PR 和内部验收。')}</p>
            <CheckRow
              checked={bool('authorized')}
              onChange={(checked) => c.draft('authorized', checked)}
              label={t('明确授权合并当前 PR')}
            />
          </Span>
        </FormSection>
      ) : null}

      {modal === 'publish' && pull !== undefined ? (
        <div className="collab-stack">
          <div className="collab-publish-meta">
            <strong>{pull.preview?.repository}</strong>
            <span>
              <code>{pull.branch}</code>
              <span aria-hidden="true"> → </span>
              <code>{pull.base}</code>
            </span>
            <span>
              {t('成果提交')} <code>{pull.head}</code>
            </span>
          </div>
          {pull.preview?.sensitive.length ? (
            <div role="alert" className="collab-callout">
              {t('需核对的敏感路径')}：{pull.preview.sensitive.join(', ')}
            </div>
          ) : null}
          <h4 className="collab-block-title">{t('检查与差异')}</h4>
          <ul className="collab-check-results">
            {pull.preview?.checks.map((item) => (
              <li key={item.name}>
                <span>{item.name}</span>
                <code>{item.command}</code>
                <span className={'collab-pill tone-' + (item.status === STATUS.passed ? 'ok' : 'err')}>
                  {item.status}
                </span>
              </li>
            ))}
          </ul>
          <pre className="collab-output">{pull.preview?.diff}</pre>
          <h4 className="collab-block-title">{t('PR 正文')}</h4>
          <pre className="collab-output">{pull.preview?.body}</pre>
          <CheckRow
            checked={bool('authorizePush')}
            onChange={(checked) => c.draft('authorizePush', checked)}
            label={t('授权推送当前预览中的提交')}
          />
          <CheckRow
            checked={bool('authorizeCreate')}
            onChange={(checked) => c.draft('authorizeCreate', checked)}
            label={t('授权创建或更新关联 PR')}
          />
          <CheckRow
            checked={bool('ready')}
            onChange={(checked) => c.draft('ready', checked)}
            label={t('首次创建时直接进入可评审状态（默认草稿）')}
          />
          <p className="collab-note">{t('本授权不包含合并、强制覆盖或发送评论。')}</p>
        </div>
      ) : null}

      {modal === 'archive' ? (
        <FormSection title={t('归档与清理')} description={t('用户原目录、其他任务和历史费用不删除。')}>
          <Span>
            <CheckRow
              checked={bool('discard')}
              onChange={(checked) => c.draft('discard', checked)}
              label={t('同时清理受管任务工作区')}
            />
            <CheckRow
              checked={bool('confirmed')}
              onChange={(checked) => c.draft('confirmed', checked)}
              label={t('已确认成果保存，允许清理本任务工作区')}
            />
          </Span>
        </FormSection>
      ) : null}
    </CollabModal>
  );
}
