// 国际化（i18n）核心：以「中文原文」为键的单向词条表。
//
// 设计口径（为什么用中文原文当键）：
// - zh 语言恒等回落（t('已保存') === '已保存'），零词条维护成本，存量中文串只需包一层 t()；
// - en 语言查 en/index.ts 聚合的词条表，缺词条时回落中文原文（优雅降级，页面不出空洞），
//   词条完整性由 web/test/i18nCoverage.test.ts 静态扫描兜底（源码里每个 t('…') 键必须入表）。
//
// 语言状态：模块级单例 + 订阅通知（LayoutController.setLocale 经 App 状态触发全树重渲染，
// 本订阅供未来非 React 场景使用）；持久化 localStorage('attestkern-locale')，挂载时 initLocale 恢复。

import { EN } from './en/index.ts';
import * as StorageKeys from '../models/StorageKeys.ts';
import { DESKTOP_LOCALE } from '@attestkern/app-contracts';
import type { AppLocale } from '@attestkern/app-contracts';

/** 支持的语言（值表见 contracts `LOCALE_VALUES`；`Locale` 这个名字保留给既有调用点）。 */
export type Locale = AppLocale;

/** localStorage 持久化键（与 attestkern-theme 同族）。 */
const STORAGE_KEY = StorageKeys.LOCALE;

let current: Locale = 'zh';
const listeners = new Set<() => void>();

/** 当前语言。 */
export function getLocale(): Locale {
  return current;
}

/** 当前语言（组件内做 locale 分支时用；切换经 setLocale 同步）。 */
export function currentLocale(): Locale {
  return current;
}

/** 把 <html lang> 对齐当前语言（读屏发音跟随 UI 语言；中文用 zh-CN，与 index.html 静态初值一致）。 */
function syncDocumentLang(l: Locale): void {
  document.documentElement.lang = l === 'en' ? 'en' : DESKTOP_LOCALE.zh;
}

/**
 * 切换语言并持久化（语言变化的重渲染由 App 状态 patch 承接，这里只管模块态与存储）。
 * @param l 目标语言
 */
export function setLocale(l: Locale): void {
  if (l === current) return;
  current = l;
  syncDocumentLang(l);
  try {
    localStorage.setItem(STORAGE_KEY, l);
  } catch {
    /* 忽略：隐私模式下写不了存储，仅本次会话生效 */
  }
  listeners.forEach((fn) => fn());
}

/** 挂载时恢复上次选择的语言（localStorage 损坏时静默回落 zh）。 */
export function initLocale(): void {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'zh' || saved === 'en') current = saved;
  } catch {
    /* 忽略 */
  }
  syncDocumentLang(current);
}

/** t() 的插值参数形态。 */
export interface I18nParams {
  readonly [key: string]: string | number;
}

/**
 * 取词条：zh 恒回原文；en 查表缺词回落原文。插值用 {name} 占位（replaceAll 语义）。
 * @param key 中文原文（含占位符）
 * @param params 插值参数
 * @returns 当前语言的文案
 */
export function t(key: string, params?: I18nParams): string {
  let s = current === 'en' ? (EN[key] ?? key) : key;
  if (params !== undefined) {
    for (const k of Object.keys(params)) {
      s = s.split('{' + k + '}').join(String(params[k]));
    }
  }
  return s;
}
