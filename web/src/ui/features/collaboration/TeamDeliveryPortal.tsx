import * as React from 'react';
import { createRoot } from 'react-dom/client';
import Button from 'antd/es/button';
import Input from 'antd/es/input';
import { ThemeProvider } from '../../theme/ThemeProvider.tsx';
import { t } from '../../i18n/I18n.ts';
import { CollaborationController } from './CollaborationController.ts';
import { CollaborationTransport } from './CollaborationTransport.ts';
import { CollaborationWorkspace } from './CollaborationWorkspace.tsx';

function TeamDeliveryPortal(): React.ReactElement {
  const [token, setToken] = React.useState('');
  const [controller, setController] = React.useState<CollaborationController | null>(null);
  const [dark, setDark] = React.useState(document.documentElement.dataset['theme'] === 'dark');
  React.useEffect(() => { document.documentElement.dataset['theme'] = dark ? 'dark' : 'light'; }, [dark]);
  const connect = (): void => {
    const transport = new CollaborationTransport(token.trim());
    setController(new CollaborationController((op, input) => transport.call(op, input))); setToken('');
  };
  return <ThemeProvider theme={dark ? 'dark' : 'light'}><div className="collab-portal">
    <div className="collab-toolbar"><strong>{t('团队交付入口')}</strong><Button onClick={() => setDark(!dark)}>{t('切换主题')}</Button>{controller && <Button onClick={() => setController(null)}>{t('退出成员连接')}</Button>}</div>
    {controller ? <CollaborationWorkspace controller={controller} portal onDisconnect={() => setController(null)} onTheme={() => setDark(!dark)} /> : <form className="collab-login" onSubmit={(event) => { event.preventDefault(); connect(); }}>
      <p>{t('输入管理员提供的成员令牌。令牌仅保留在当前页面内存中。')}</p>
      <Input.Password aria-label={t('成员令牌')} value={token} onChange={(event) => setToken(event.target.value)} autoComplete="off" />
      <Button htmlType="submit" disabled={!token.trim()}>{t('连接工作站')}</Button>
    </form>}
  </div></ThemeProvider>;
}

export function mountTeamDeliveryPortal(element: HTMLElement): void { createRoot(element).render(<TeamDeliveryPortal />); }
