// 面向对象的服务层：轻提示（toast）的发布者。组件通过 React 状态订阅，
// 这里仅做"消息 → 订阅槽"的解耦，便于在任意位置触发反馈而不污染组件树。

import type { ToastKind } from '@attestkern/app-contracts';

/** 轻提示语义（值表见 contracts `TOAST_KIND`；此处只为既有 import 路径再导出）。 */
export type { ToastKind };

type ToastSink = (message: string, kind: ToastKind) => void;

export class ToastService {
  private sink: ToastSink | null = null;

  /** 由 App 在挂载时绑定到 React 状态，使 toast 真正渲染出来。 */
  public bind(sink: ToastSink): void {
    this.sink = sink;
  }

  public show(message: string, kind: ToastKind = 'info'): void {
    this.sink?.(message, kind);
  }

  public ok(message: string): void {
    this.show(message, 'ok');
  }

  public err(message: string): void {
    this.show(message, 'err');
  }
}
