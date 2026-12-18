import { SessionLeaseManager } from '../../src/apps/server/runtime/SessionLeaseManager.ts';
import { WorkspaceOwnership } from '../../src/apps/server/runtime/WorkspaceOwnership.ts';

const [mode, root, home, id, leaseValue] = process.argv.slice(2);
const leaseMs = Number(leaseValue ?? '');
if (
  (mode !== 'workspace' && mode !== 'workspace-crash' && mode !== 'session') ||
  root === undefined ||
  home === undefined
) {
  process.stderr.write('usage: WorkspaceOwnershipProbe.ts workspace|workspace-crash|session <root> <home> [sessionId] [leaseMs]\n');
  process.exit(2);
}

if (mode === 'workspace' || mode === 'workspace-crash') {
  const ownership = new WorkspaceOwnership({
    root,
    home,
    ...(Number.isFinite(leaseMs) && leaseMs > 0 ? { leaseMs } : {}),
  });
  try {
    ownership.acquire();
    process.stdout.write(JSON.stringify({ ok: true, epoch: ownership.status().epoch }) + '\n');
    if (mode === 'workspace') ownership.release();
    else process.exit(0);
  } catch (error) {
    process.stdout.write(
      JSON.stringify({ ok: false, code: (error as { code?: unknown }).code ?? 'error' }) + '\n',
    );
  }
} else {
  const leases = new SessionLeaseManager({ home });
  const lease = leases.acquire(id ?? 'sess-probe');
  process.stdout.write(JSON.stringify({ ok: lease !== null, epoch: lease?.epoch }) + '\n');
  lease?.release();
}
