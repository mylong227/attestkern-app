import type { TuiEventKind } from './TuiEventKind.ts';

/**
 * @beta
 * 待渲染的事件（SessionEvent 的精简视图）。
 */
export interface TuiEvent {
  readonly kind: TuiEventKind;
  readonly text: string;
  readonly meta?: string;
}
