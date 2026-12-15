// 应用上下文：把核心服务（ApiClient / ToastService）通过 React Context 注入组件树，
// 各 Tab 与面板通过 useApp() 取用，避免逐层透传 props。

import * as React from 'react';
import type { ApiClient } from '../core/ApiClient.ts';
import type { ToastKind } from '../core/ToastService.ts';
import type { DialogService } from '../core/DialogService.ts';
import { t } from './i18n/I18n.ts';

export interface AppContextValue {
  api: ApiClient;
  toast: (message: string, kind?: ToastKind) => void;
  /** 应用内对话框服务（确认 / 输入），替代 window.confirm / window.prompt。 */
  dialog: DialogService;
  /** 重新拉取厂商目录（model.catalog）：检测/启用厂商后调用，Composer 模型下拉即时反映真实可用清单。 */
  refreshModelCatalog?: () => void;
  /**
   * 设置页保存成功后的壳层回写（2026-12-13）：审批档位 / 模型 / 推理强度这类
   * 同时存在于「设置页」与「输入区控件」的字段，设置页落盘后必须同步 App 状态，
   * 否则输入区的权限 chip、模型名会停留在旧值——用户看到的就是「设置了但不生效」。
   * @param patch 本次成功落盘的配置补丁
   */
  onConfigSaved?: (patch: Record<string, unknown>) => void;
  /**
   * 打开「控制室 · 上下文」面板（2026-11-17 粘性批次）：容量坞在上下文接近上限时给一条
   * 「去压缩」出口——压缩操作（含确认）在控制室，这里只负责把用户带到正确的位置。
   */
  openContextPane?: () => void;
  /** 当前会话 id（null = 尚未创建会话 / 新会话态）。 */
  sessionId: string | null;
  /** 会话数据版本号：切换会话或回合推进后 +1，面板据此重新拉取自己的数据。 */
  sessionTick: number;
  /**
   * 工作区切换代数：**当前项目真的变了**才 +1（打开别家项目的会话会隐式切项目）。
   *
   * 为什么不能复用 `sessionTick`：它随每个语义事件都变，拿它重取项目清单等于每回合打一串
   * `workspace.list`；而"项目身份变了"是一个稀疏、可精确标记的事实（2026-10-28 审计：
   * 打开别家项目的会话后，侧栏项目名 / 面包屑 / 文件树仍停在旧项目）。
   */
  workspaceEpoch?: number;
}

export const AppContext = React.createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = React.useContext(AppContext);
  if (!ctx) throw new Error(t('useApp 必须在 AppContext.Provider 内使用'));
  return ctx;
}
