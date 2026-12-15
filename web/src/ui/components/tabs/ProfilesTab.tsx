// 插件集 Profile + Bundle：列出 / 应用 / 删除配置集，保存当前运行时为配置集，打包 / 解包发布单元。
//
// 函数组件范式：配置集列表与当前激活插件集各一个 useState；表单三处输入为非受控（useRef 读写）；
// 「挂载装载 + reloadKey 变化重载」合为一个依赖 reloadKey 的 effect；行渲染下沉为模块级函数。

import * as React from 'react';
import { useApp } from '../../Context.ts';
import { useSessionResource } from '../../hooks/UseSessionResource.ts';
import { emptyState } from '../../Format.ts';
import { icon } from '../../kit/Icon.tsx';
import type { Profile, ActivePlugins } from '../../../types/Models.ts';
// 面板级 antd 一律子路径导入（不走 'antd' 桶文件，理由见 vite.config.ts「分块改造」注释）。
import Input from 'antd/es/input';
import Table from 'antd/es/table';
import type { ColumnsType } from 'antd/es/table';
import Button from 'antd/es/button';
import { FilePicker } from '../FilePicker.tsx';
import { t } from '../../i18n/I18n.ts';

/**
 * 「选择…」按钮（解包 zip 路径用）：弹起统一资源选择面板（FilePicker），选中后
 * **回填输入框**（不自动解包——解包仍是显式按钮，保持两步确认）。
 * @param props 选中回调
 * @returns 按钮与弹层
 */
function ZipBrowseButton(props: { onPick: (path: string) => void }): ReactElement {
  const { api } = useApp();
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button
        type="text"
        size="small"
        aria-label={t('选择 zip 文件…')}
        onClick={() => setOpen(true)}
      >
        {t('选择…')}
      </Button>
      {open ? (
        <FilePicker
          api={api}
          title={t('选择插件包（.zip）')}
          onCancel={() => setOpen(false)}
          onPick={(paths) => {
            setOpen(false);
            if (paths[0] !== undefined) props.onPick(paths[0]);
          }}
        />
      ) : null}
    </>
  );
}

/** ProfilesTab 组件的入参。 */
export interface ProfilesTabProps {
  /** 外部重载信号（SSE profile 事件时自增，触发重新拉取）。 */
  reloadKey: number;
}

/** 行渲染所需的回调。 */
interface RowActions {
  /** 应用该配置集。 */
  onApply: (id: string) => void;
  /** 删除该配置集。 */
  onDelete: (id: string) => void;
}

/**
 * 已存配置集表（2026-10-30 W4：mem-row 行 → antd Table）。
 * @param props 配置集数组与应用 / 删除回调
 * @returns 表格节点
 */
function ProfilesTable(props: {
  profiles: Profile[];
  onApply: (id: string) => void;
  onDelete: (id: string) => void;
}): ReactElement {
  return (
    <Table<Profile>
      className="profiles-table"
      size="small"
      bordered={false}
      pagination={false}
      columns={profileColumns({ onApply: props.onApply, onDelete: props.onDelete })}
      dataSource={[...props.profiles]}
      rowKey="id"
      scroll={{ x: 'max-content' }}
    />
  );
}

/**
 * 配置集表列定义（2026-10-30 W4：mem-row 行 → antd Table）。
 * @param actions 应用 / 删除回调
 * @returns 列定义
 */
function profileColumns(actions: RowActions): ColumnsType<Profile> {
  return [
    { title: t('名称'), dataIndex: 'name', key: 'name' },
    { title: t('描述'), dataIndex: 'description', key: 'description' },
    {
      title: t('插件'),
      key: 'plugins',
      // `profile.list` 只回摘要（pluginCount），不含插件名；plugins 仅在完整 profile 上才有。
      render: (_, p) =>
        p.plugins === undefined ? (
          <span className="badge">{String(p.pluginCount ?? 0)}</span>
        ) : (
          <>
            {p.plugins.map((n: string) => (
              <span className="badge" key={n}>
                {n}
              </span>
            ))}
          </>
        ),
    },
    {
      title: t('操作'),
      key: 'op',
      width: 150,
      render: (_, p) => (
        <>
          <Button size="small" onClick={() => actions.onApply(p.id)}>
            {t('应用')}
          </Button>{' '}
          <Button size="small" danger onClick={() => actions.onDelete(p.id)}>
            {t('删除')}
          </Button>
        </>
      ),
    },
  ];
}

/** useProfilesStore 的返回面（数据 + 数据操作）。 */
interface ProfilesStore {
  profiles: Profile[];
  active: ActivePlugins;
  load: () => Promise<void>;
}

/**
 * 配置集数据源（2026-11-21 批次六 A1 收编 useSessionResource）：挂载与 reloadKey 变化时重载。
 * profile 数据不随回合推进变化——followTick:false（顺带修正旧实现 deps 里多带的 sessionTick）。
 * @param reloadKey 外部重载信号（SSE profile 事件时自增）
 * @returns profiles 配置集列表；active 当前激活插件集；load 重载
 */
function useProfilesStore(reloadKey: number): ProfilesStore {
  const { api, toast } = useApp();
  const load = React.useCallback(async (): Promise<{ profiles: Profile[]; active: ActivePlugins }> => {
    try {
      const [list, act] = await Promise.all([api.profile.listProfiles(), api.profile.getActiveProfile()]);
      // 形状归一（同 MemoryTab）：异常/桩响应可能不是数组，别让 .map 触发错误边界。
      return {
        profiles: Array.isArray(list) ? list : [],
        active:
          act !== null && typeof act === 'object' && Array.isArray(act.plugins)
            ? act
            : { plugins: [] },
      };
    } catch (e) {
      toast(t('加载失败：{msg}', { msg: (e as Error).message }), 'err');
      throw e;
    }
  }, [api, toast]);
  const { data, refresh } = useSessionResource({
    enabled: true,
    load,
    followTick: false,
    reloadTick: reloadKey,
  });

  return { profiles: data?.profiles ?? [], active: data?.active ?? { plugins: [] }, load: refresh };
}

/** useProfileActions 的返回面（配置集三动作）。 */
interface ProfileActions {
  saveCurrent: () => Promise<void>;
  applyProfile: (id: string) => Promise<void>;
  delProfile: (id: string) => Promise<void>;
}

/**
 * 配置集动作集：保存当前、应用、删除（先经 DialogService 确认）。
 * @param refs 表单非受控输入（名称）
 * @param reload 动作成功后的数据重载（通常传 store.load）
 * @returns 三个动作
 */
function useProfileActions(
  refs: { name: React.RefObject<HTMLInputElement | null> },
  reload: () => Promise<void>,
): ProfileActions {
  const { api, toast, dialog } = useApp();
  const { name: nameRef } = refs;

  /** 把当前激活插件集存成配置集；名称为空 fail-closed 提示，不发请求。 */
  const saveCurrent = async (): Promise<void> => {
    const name = nameRef.current ? nameRef.current.value.trim() : '';
    if (!name) {
      toast(t('请填写配置集名称'), 'err');
      return;
    }
    const act = await api.profile.getActiveProfile();
    try {
      await api.profile.saveProfile({
        name,
        plugins: act.plugins ?? [],
        description: t('保存于 Web 控制台'),
      });
      toast(t('已保存配置集：{name}', { name }), 'ok');
      if (nameRef.current) nameRef.current.value = '';
      await reload();
    } catch (e) {
      toast(t('保存失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  };

  /**
   * 应用配置集并提示载入 / 停用数量。
   * @param id 配置集 id
   */
  const applyProfile = async (id: string): Promise<void> => {
    try {
      const r = await api.profile.applyProfile(id);
      toast(
        t('已应用配置集：{name}（载入 {loaded}，停用 {unloaded}）', {
          name: r.name || id,
          loaded: (r.loaded || []).length,
          unloaded: (r.unloaded || []).length,
        }),
        'ok',
      );
      await reload();
    } catch (e) {
      toast(t('应用失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  };

  /**
   * 删除配置集（先经 DialogService 确认）。
   * @param id 配置集 id
   */
  const delProfile = async (id: string): Promise<void> => {
    const ok = await dialog.confirm(t('确认删除该配置集？'), {
      title: t('删除配置集'),
      confirmLabel: t('删除'),
      danger: true,
    });
    if (!ok) return;
    try {
      await api.profile.deleteProfile(id);
      toast(t('已删除'), 'ok');
      await reload();
    } catch (e) {
      toast(t('删除失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  };

  return { saveCurrent, applyProfile, delProfile };
}

/** useBundleActions 的返回面（打包 / 解包）。 */
interface BundleActions {
  pack: () => Promise<void>;
  unpack: () => Promise<void>;
}

/**
 * Bundle 发布单元动作集：打包（指定配置集 id，或退化为「当前激活」快照）与解包。
 * @param refs 表单两处非受控输入（配置集 / zip 路径）
 * @param active 当前激活插件集（打包退化为「当前激活」快照时用）
 * @param reload 解包成功后的数据重载（通常传 store.load）
 * @returns 两个动作
 */
function useBundleActions(
  refs: { bundleProfile: React.RefObject<HTMLInputElement | null>; bundleZip: React.RefObject<HTMLInputElement | null> },
  active: ActivePlugins,
  reload: () => Promise<void>,
): BundleActions {
  const { api, toast } = useApp();
  const { bundleProfile: bundleProfileRef, bundleZip: bundleZipRef } = refs;

  /** 打包：指定配置集 id，或退化为「当前激活」快照。 */
  const pack = async (): Promise<void> => {
    const id = bundleProfileRef.current ? bundleProfileRef.current.value.trim() : '';
    const params = id ? { id } : { profile: { name: 'current', plugins: active.plugins ?? [] } };
    try {
      const r = await api.profile.packBundle(params);
      if (bundleZipRef.current) bundleZipRef.current.value = r.path;
      toast(t('已打包：{path}', { path: r.path }), 'ok');
    } catch (e) {
      toast(t('打包失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  };

  /** 解包：按 zip 路径安装插件并可能写入补丁层。 */
  const unpack = async (): Promise<void> => {
    const zip = bundleZipRef.current ? bundleZipRef.current.value.trim() : '';
    if (!zip) {
      toast(t('请填写 zip 路径'), 'err');
      return;
    }
    try {
      const r = await api.profile.unpackBundle(zip);
      toast(
        r.patchFile
          ? t('已解包：安装 {count} 个插件，补丁层已写 {path}', { count: (r.installed || []).length, path: r.patchFile })
          : t('已解包：安装 {count} 个插件', { count: (r.installed || []).length }),
        'ok',
      );
      await reload();
    } catch (e) {
      toast(t('解包失败：{msg}', { msg: (e as Error).message }), 'err');
    }
  };

  return { pack, unpack };
}

/**
 * Bundle 发布单元区块（打包 / 解包表单）。
 * @param props refs 表单 ref；pack 打包动作；unpack 解包动作
 * @returns 区块节点
 */
function BundleForm(props: {
  refs: { bundleProfile: React.RefObject<HTMLInputElement | null>; bundleZip: React.RefObject<HTMLInputElement | null> };
  pack: () => Promise<void>;
  unpack: () => Promise<void>;
}): ReactElement {
  const { refs, pack, unpack } = props;
  return (
    <div className="pm-section">
      <div className="pm-title">{t('Bundle 发布单元（可 patch 插件叠层）')}</div>
      <div className="form">
        <label>
          {t('配置集（留空=当前激活）')}
          <Input
            aria-label={t('配置集（留空=当前激活）')}
            ref={(el) => {
              refs.bundleProfile.current = el?.input ?? null;
            }}
            placeholder={t('配置集 id 或名称')}
          />
        </label>
        <div className="row">
          <Button type="text" onClick={() => void pack()}>
            {t('打包 .zip')}
          </Button>
          <Button type="text" onClick={() => void unpack()}>
            {t('解包 .zip')}
          </Button>
        </div>
        <label>
          {t('解包 zip 路径')}
          <Input
            aria-label={t('解包 zip 路径')}
            ref={(el) => {
              refs.bundleZip.current = el?.input ?? null;
            }}
            placeholder={t('.zip 绝对路径')}
            suffix={
              <ZipBrowseButton
                onPick={(path) => {
                  if (refs.bundleZip.current) refs.bundleZip.current.value = path;
                }}
              />
            }
          />
        </label>
      </div>
    </div>
  );
}

/**
 * 配置集与发布单元面板：保存 / 应用 / 删除配置集，打包与解包 Bundle。
 * @param props 组件入参
 * @returns 配置集面板节点
 */
export function ProfilesTab(props: ProfilesTabProps): ReactElement {
  const { reloadKey } = props;
  const store = useProfilesStore(reloadKey);
  const nameRef = React.useRef<HTMLInputElement | null>(null);
  const bundleProfileRef = React.useRef<HTMLInputElement | null>(null);
  const bundleZipRef = React.useRef<HTMLInputElement | null>(null);
  const refs = { name: nameRef, bundleProfile: bundleProfileRef, bundleZip: bundleZipRef };
  const actions = useProfileActions({ name: nameRef }, store.load);
  const bundle = useBundleActions(refs, store.active, store.load);

  return (
    <div>
      <div className="pm-head">
        <Button type="text" onClick={() => void store.load()}>
          {t('刷新')}
        </Button>
        <span className="dim">
          {t('运行时插件（{count}）：', { count: store.active.plugins?.length || 0 })}
          {store.active.plugins?.length ? store.active.plugins.join(', ') : '—'}
        </span>
      </div>
      <div className="pm-section">
        <div className="pm-title">{t('已存配置集（{count}）', { count: store.profiles.length })}</div>
        {store.profiles.length ? (
          <ProfilesTable
            profiles={store.profiles}
            onApply={(id) => void actions.applyProfile(id)}
            onDelete={(id) => void actions.delProfile(id)}
          />
        )
          : emptyState(
              icon('package', { size: 20 }),
              t('暂无配置集'),
              t('在下方「保存当前为配置集」创建，或用 CLI --plugin-profile 指定。'),
            )}
      </div>
      <div className="pm-section">
        <div className="pm-title">{t('保存当前运行时为配置集')}</div>
        <div className="form">
          <label>
            {t('名称')}
            <Input
              aria-label={t('名称')}
              ref={(el) => {
                nameRef.current = el?.input ?? null;
              }}
              placeholder={t('如：minimal / web-dev')}
            />
          </label>
          <div className="pane-actions">
            <span className="flex-spacer"></span>
            <Button type="primary" onClick={() => void actions.saveCurrent()}>
              {t('保存当前为配置集')}
            </Button>
          </div>
        </div>
      </div>
      <BundleForm refs={refs} pack={bundle.pack} unpack={bundle.unpack} />
    </div>
  );
}
