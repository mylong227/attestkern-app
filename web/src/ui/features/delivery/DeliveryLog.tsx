import * as React from 'react';
import Alert from 'antd/es/alert';
import { useApp } from '../../Context.ts';
import { useSessionResource } from '../../hooks/UseSessionResource.ts';

interface Props { readonly repo: string; readonly orderId: string; readonly evidenceId: string; }
export function DeliveryLog(props: Props): React.ReactElement {
  const { api } = useApp();
  const load = React.useCallback(() => api.delivery.log(props.repo, props.orderId, props.evidenceId), [api, props.repo, props.orderId, props.evidenceId]);
  const { data, error } = useSessionResource({ enabled: true, load, followTick: false, resetKey: props.evidenceId });
  return error ? <Alert type="error" message={error} /> : <pre className="delivery-output">{data ?? '…'}</pre>;
}
