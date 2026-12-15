import * as React from 'react';
import Button from 'antd/es/button';
import { useApp } from '../../Context.ts';
import { t } from '../../i18n/I18n.ts';
import { CollaborationController } from '../collaboration/CollaborationController.ts';
import { CollaborationWorkspace } from '../collaboration/CollaborationWorkspace.tsx';
import { LegacyDeliveryTab } from './LegacyDeliveryTab.tsx';

export function DeliveryTab(): React.ReactElement {
  const { api, workspaceEpoch } = useApp();
  const controller = React.useMemo(() => new CollaborationController((op, input, repo) => api.delivery.collaborate(op, input, repo)), [api, workspaceEpoch]);
  const [legacy, setLegacy] = React.useState(false);
  if (legacy) return <><Button onClick={() => setLegacy(false)}>{t('返回协作工作台')}</Button><LegacyDeliveryTab /></>;
  return <CollaborationWorkspace controller={controller} onLegacy={() => setLegacy(true)} />;
}
