/**
 * 授权失效横幅（2026-11-06 审计 P2 引入；2026-11-08 升级为可就地换令牌）：监听
 * `attestkern:auth-required`（ApiClient 在 HTTP 401 时派发），在页面顶部挂一条不可关闭的提示。
 *
 * 就地换会话：服务端重启后内存会话失效。横幅输入访问令牌后只 POST 一次到
 * `/auth/session` 换取 HttpOnly Cookie，令牌不写入 URL 或浏览器存储；成功后派发
 * `attestkern:token-updated`，AppController 重建 SSE 流（Cookie 自动随请求携带）。
 *
 * 为什么放 ui/ 而不是 core/：core 无 DOM 是既定约定（Router 都做了 `typeof window` 守卫）；
 * 本模块创建元素、挂载表单——是 UI 呈现，不属于服务层。事件协议不变：core 派发
 * `attestkern:auth-required`，本模块消费；向上的 `attestkern:token-updated` 由 AppController 消费。
 *
 * 为什么不进 React 状态树：401 可能在**任何**控制器路径发生（含 App 尚未挂载完成的早期请求），
 * DOM 级单例最简单且幂等（重复事件只挂一次横幅）；样式内联对齐 minimal 主题的警示色。
 */

import { exchangeBrowserCredential } from '../core/AuthSession.ts';
import { t } from './i18n/I18n.ts';
import { DOM_EVENT } from '../core/DomEvents.ts';

/** 横幅是否已装监听（幂等锚点）。 */
let installed = false;

/** 横幅挂载期间的输入框引用（重挂时复用 DOM 前先取值）。 */
let tokenInput: HTMLInputElement | null = null;

/**
 * 安装监听（main.ts 启动期调用一次；重复调用无害）。
 * @returns 无返回值。
 */
export function installAuthRequiredBanner(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener(DOM_EVENT.authRequired, () => {
    if (document.getElementById('attestkern-auth-banner') !== null) return;
    const banner = document.createElement('div');
    banner.id = 'attestkern-auth-banner';
    banner.setAttribute('role', 'alert');
    banner.style.cssText = [
      'position:fixed',
      'top:0',
      'left:0',
      'right:0',
      'z-index:10000',
      'display:flex',
      'gap:8px',
      'align-items:center',
      'justify-content:center',
      'flex-wrap:wrap',
      'padding:10px 16px',
      'background:#8a3a12',
      'color:#fff',
      'font:13px/1.6 var(--font-sans, system-ui, sans-serif)',
      'text-align:center',
    ].join(';');

    const text = document.createElement('span');
    // 文案过 t()（2026-11-17 i18n 收口）：这是掉线即见的全局横幅，en 界面下不该冒出中文。
    // t() 读取当前语言并随 attestkern:locale-changed 动态切换——横幅是重建型 DOM（每次 401 重建），
    // 切语言后下一次 401 自然落新语言，无需额外订阅。
    text.textContent = t('需要授权：访问令牌缺失或已失效（服务端可能已重启）。');

    tokenInput = document.createElement('input');
    tokenInput.type = 'password';
    tokenInput.placeholder = t('粘贴新令牌就地重连');
    tokenInput.setAttribute('aria-label', t('新的访问令牌'));
    tokenInput.style.cssText =
      'font:inherit;color:inherit;background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.45);' +
      'border-radius:4px;padding:2px 8px;min-width:220px';

    const submit = document.createElement('button');
    submit.type = 'button';
    submit.textContent = t('连接');
    submit.style.cssText =
      'font:inherit;color:#8a3a12;background:#fff;border:none;border-radius:4px;padding:2px 12px;cursor:pointer';

    let applying = false;
    const applyToken = async (): Promise<void> => {
      const token = (tokenInput?.value ?? '').trim();
      if (token === '' || applying) return;
      applying = true;
      submit.disabled = true;
      const accepted = await exchangeBrowserCredential(token);
      applying = false;
      submit.disabled = false;
      if (!accepted) return;
      if (tokenInput !== null) tokenInput.value = '';
      banner.remove();
      tokenInput = null;
      // Cookie 已由响应 Set-Cookie 保存；AppController 收到后重建 SSE 流。
      window.dispatchEvent(new CustomEvent(DOM_EVENT.tokenUpdated));
    };
    submit.addEventListener('click', () => void applyToken());
    tokenInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void applyToken();
    });

    const hint = document.createElement('span');
    hint.style.cssText = 'opacity:.72';
    hint.textContent = t('（或用服务端打印的新地址重新打开本页）');

    banner.append(text, tokenInput, submit, hint);
    document.body.appendChild(banner);
    tokenInput.focus();
  });
}

/**
 * 收起横幅（AppController 在 SSE 重连成功后调用）：用户没提交令牌、但服务端带着原令牌回来了
 * （宽限期自愈路径），「需要授权」的横幅已不成立。无横幅时调用无害。
 * @returns 无返回值。
 */
export function dismissAuthBanner(): void {
  document.getElementById('attestkern-auth-banner')?.remove();
  tokenInput = null;
}
