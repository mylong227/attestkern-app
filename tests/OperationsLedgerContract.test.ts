import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { OPERATION_TRANSITIONS, OPERATION_STATE_VALUES } from '@attestkern/app-contracts';
import { OperationsRepository } from '../src/apps/server/operations/OperationsRepository.ts';
import { OperationService } from '../src/apps/server/operations/OperationService.ts';
import { StorageRuntime } from '../src/apps/server/storage/StorageRuntime.ts';
import { AppError } from '../src/apps/server/runtime/AppError.ts';

const scratch = (): string => mkdtempSync(join(tmpdir(), 'attestkern-operation-ledger-'));

test('state machine is explicit, terminal states never reopen, and every state has a row', () => {
  assert.deepEqual([...OPERATION_STATE_VALUES].sort(), Object.keys(OPERATION_TRANSITIONS).sort());
  for (const terminal of ['succeeded', 'failed', 'canceled', 'interrupted'] as const) {
    assert.deepEqual(OPERATION_TRANSITIONS[terminal], []);
  }
  for (const [from, tos] of Object.entries(OPERATION_TRANSITIONS)) {
    for (const to of tos) {
      if (from === 'succeeded' || from === 'failed' || from === 'canceled' || from === 'interrupted') {
        throw new Error(`终态 ${from} 不允许迁移到 ${to}`);
      }
    }
  }
});

test('start is idempotent on same digest, rejects changed input, and scopes reads to a workspace', () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      const mission = {
        workspaceId: storage.metadata.workspaceId(root), workspaceRoot: root, kind: 'turn',
        idempotencyKey: 'double-submit', input: { prompt: 'check the tree' }, ownerEpoch: 1,
      };
      const first = repo.start(mission);
      assert.equal(first.created, true);
      assert.equal(first.operation.state, 'queued');
      assert.equal(first.operation.version, 1);
      const duplicate = repo.start({ ...mission, input: { prompt: 'check the tree' } });
      assert.equal(duplicate.created, false);
      assert.equal(duplicate.operation.id, first.operation.id);
      assert.throws(
        () => repo.start({ ...mission, input: { prompt: 'different task' } }),
        (error: unknown) => error instanceof AppError && error.appCode === 'conflict',
      );
      assert.equal(repo.events(first.operation.id, 0, 100).length, 1);
      assert.throws(() => repo.requireForWorkspace(first.operation.id, 'another-workspace'), AppError);
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('running work becomes needs_reconciliation after restart, never replayed', () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      const input = {
        workspaceId: storage.metadata.workspaceId(root), workspaceRoot: root, kind: 'turn',
        input: { threadId: 'sess-1', prompt: 'do something' }, ownerEpoch: 1,
      };
      const started = repo.start(input);
      repo.transition(started.operation.id, 1, 'running');
      const recovered = repo.recover(input.workspaceId, 2);
      assert.equal(recovered, 1);
      const next = repo.require(started.operation.id);
      assert.equal(next.state, 'needs_reconciliation');
      assert.equal(next.error?.effect, 'possible');
      assert.equal(next.ownerEpoch, 2);
      assert.equal(next.version, 3);
      assert.equal(repo.recoveryCandidates(input.workspaceId, 2).some((record) => record.id === next.id), true);
      const events = repo.events(next.id, 0, 100);
      assert.deepEqual(events.map((event) => event.type), ['operation.queued', 'operation.running', 'operation.needs_reconciliation']);
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('idempotency keys are isolated per workspace while legacy unscoped rows remain replayable only by their owning workspace', () => {
  const home = scratch();
  const rootA = join(home, 'workspace-a');
  const rootB = join(home, 'workspace-b');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      const workspaceA = storage.metadata.workspaceId(rootA);
      const workspaceB = storage.metadata.workspaceId(rootB);
      const input = { prompt: 'same request in each workspace' };
      const mission = (workspaceId: string, workspaceRoot: string, key: string, payload: Record<string, unknown> = input) => ({
        workspaceId, workspaceRoot, kind: 'turn', idempotencyKey: key, input: payload, ownerEpoch: 1,
      });

      const aFirst = repo.start(mission(workspaceA, rootA, 'shared-key'));
      assert.equal(aFirst.created, true);
      const bFirst = repo.start(mission(workspaceB, rootB, 'shared-key'));
      assert.equal(bFirst.created, true, 'same key and digest in another workspace creates its own operation');
      assert.notEqual(bFirst.operation.id, aFirst.operation.id);
      assert.equal(bFirst.operation.workspaceId, workspaceB);
      assert.equal(repo.start(mission(workspaceB, rootB, 'shared-key')).operation.id, bFirst.operation.id);
      assert.throws(
        () => repo.start(mission(workspaceA, rootA, 'shared-key', { prompt: 'changed in A' })),
        (error: unknown) => error instanceof AppError && error.appCode === 'conflict',
      );
      assert.throws(
        () => repo.start(mission(workspaceB, rootB, 'shared-key', { prompt: 'changed in B' })),
        (error: unknown) => error instanceof AppError && error.appCode === 'conflict',
      );

      const legacy = repo.start(mission(workspaceA, rootA, 'legacy-key'));
      assert.equal(legacy.created, true);
      storage.database.run(
        "UPDATE idempotency_keys SET scope='operation:turn', expires_at=NULL WHERE key='legacy-key'",
      );
      const legacyReplay = repo.start(mission(workspaceA, rootA, 'legacy-key'));
      assert.equal(legacyReplay.created, false);
      assert.equal(legacyReplay.operation.id, legacy.operation.id);
      assert.throws(
        () => repo.start(mission(workspaceA, rootA, 'legacy-key', { prompt: 'changed legacy input' })),
        (error: unknown) => error instanceof AppError && error.appCode === 'conflict',
      );
      const bLegacyKey = repo.start(mission(workspaceB, rootB, 'legacy-key'));
      assert.equal(bLegacyKey.created, true, 'a legacy row owned by A never blocks or leaks into B');
      assert.equal(bLegacyKey.operation.workspaceId, workspaceB);
      assert.equal(repo.start(mission(workspaceB, rootB, 'legacy-key')).operation.id, bLegacyKey.operation.id);
      assert.equal(repo.start(mission(workspaceA, rootA, 'legacy-key')).operation.id, legacy.operation.id);
      assert.equal(
        storage.database.all<{ idempotency_key: string }>(
          'SELECT idempotency_key FROM operations WHERE workspace_id=? AND idempotency_key=?', workspaceA, 'shared-key',
        ).length,
        1,
      );
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('service cancel reaches canceled only from runner completion, and reports busy signal effect', async () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      let release: (() => void) | undefined;
      let cancelled = 0;
      const redispatched: string[] = [];
      const service = new OperationService({
        repository: repo,
        workspaceId: () => storage.metadata.workspaceId(root),
        workspaceRoot: () => root,
        ownerEpoch: () => 7,
        execute: async (_operation, signal) => {
          await new Promise<void>((resolve, reject) => {
            release = resolve;
            signal.addEventListener('abort', () => reject(AppError.aborted('执行器确认取消')), { once: true });
          });
          return { completed: true };
        },
        cancelExecution: () => { cancelled += 1; },
        notify: (event) => { redispatched.push(event); },
      });
      const started = await service.start({ kind: 'turn', input: { prompt: 'long work' }, idempotencyKey: 'cancel-race' });
      while (repo.require(started.id).state === 'queued') await new Promise<void>((resolve) => setTimeout(resolve, 5));
      assert.equal(repo.require(started.id).state, 'running');
      const canceling = service.cancel(started.id);
      assert.equal(canceling.state, 'canceling');
      assert.equal(cancelled, 1);
      release?.();
      await service.awaitTerminal(started.id, undefined, 1000);
      const final = repo.require(started.id);
      assert.equal(final.state, 'canceled');
      assert.equal(final.error?.effect, 'possible');
      assert.equal(redispatched.includes('operation.canceled'), true);
      assert.equal(redispatched.every((event) => event.startsWith('operation.')), true);
      await service.close();
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('malformed persisted operation payloads fail with a stable typed error instead of raw parser exceptions or invented records', () => {
  const home = scratch();
  const root = join(home, 'workspace');
  try {
    const storage = StorageRuntime.open({ home });
    try {
      const repo = new OperationsRepository(storage.database, storage.metadata);
      const workspaceId = storage.metadata.workspaceId(root);
      const started = repo.start({
        workspaceId, workspaceRoot: root, kind: 'turn', idempotencyKey: 'decode',
        input: { prompt: 'check the tree' }, ownerEpoch: 0,
      });
      const id = started.operation.id;
      repo.transition(id, 1, 'running');
      repo.transition(id, 2, 'failed', {
        error: { code: 'unavailable', message: 'saved failure', retryable: false, effect: 'none' },
      });
      const healthy = repo.require(id);
      assert.equal(healthy.ownerEpoch, 0);
      assert.equal(healthy.input['prompt'], 'check the tree');
      assert.deepEqual(healthy.error, { code: 'unavailable', message: 'saved failure', retryable: false, effect: 'none' });
      const clean = () => {
        storage.database.run('UPDATE operations SET input_json=?, progress_json=NULL, error_json=NULL, result_json=NULL WHERE id=?', JSON.stringify({ prompt: 'check the tree' }), id);
        storage.database.run('UPDATE operation_events SET data_json=? WHERE operation_id=?', '{}', id);
      };
      const marker = 'malformed-operation-secret-marker';
      const malformed: readonly [string, string, string][] = [
        ['input JSON syntax', 'input_json', `{${marker}`],
        ['input null', 'input_json', 'null'],
        ['input array', 'input_json', '[]'],
        ['input scalar', 'input_json', '7'],
        ['progress scalar', 'progress_json', '7'],
        ['progress null', 'progress_json', 'null'],
        ['progress array', 'progress_json', '[]'],
        ['error JSON syntax', 'error_json', `{${marker}`],
        ['error null', 'error_json', 'null'],
        ['error array', 'error_json', '[]'],
        ['error scalar', 'error_json', '"bad"'],
        ['result JSON syntax', 'result_json', `{${marker}`],
      ];
      for (const [label, column, value] of malformed) {
        clean();
        storage.database.run(`UPDATE operations SET ${column}=? WHERE id=?`, value, id);
        let caught: unknown;
        try {
          repo.require(id);
        } catch (error) {
          caught = error;
        }
        assert.ok(caught instanceof AppError, label);
        if (!(caught instanceof AppError)) continue;
        assert.equal(caught.appCode, 'internal', label);
        assert.equal(caught.effect, 'none', label);
        assert.equal(caught.retryable, false, label);
        assert.equal(caught.message, 'Malformed persisted operation record', label);
        assert.equal(caught.message.includes(marker), false, label);
      }
      // Secondary reads — list, recovery and workspace filtering — must not return the corrupt record either.
      clean();
      storage.database.run('UPDATE operations SET result_json=? WHERE id=?', 'null', id);
      const cleared = repo.require(id);
      assert.equal(cleared.result, null, 'a legitimate persisted null result is retained');
      storage.database.run('UPDATE operations SET result_json=? WHERE id=?', `{${marker}`, id);
      // Put the row in states actually selected by recovery/active readers before checking those paths.
      storage.database.run("UPDATE operations SET state='needs_reconciliation' WHERE id=?", id);
      for (const [label, read] of [
        ['list', () => repo.list({ workspaceId })],
        ['recovery', () => repo.recoveryCandidates(workspaceId, 0)],
        ['active', () => repo.activeForWorkspace(workspaceId)],
        ['events', () => repo.events(id)],
      ] as const) {
        assert.throws(() => read(), (error: unknown) => error instanceof AppError && error.message === 'Malformed persisted operation record', label);
      }
      // Stored events and progress are records; bad JSON or scalar/array shapes must not become view records.
      clean();
      storage.database.run("UPDATE operations SET state='failed' WHERE id=?", id);
      storage.database.run('UPDATE operations SET progress_json=? WHERE id=?', '{"phase":"checking"}', id);
      assert.deepEqual(repo.require(id).progress, { phase: 'checking' });
      for (const bad of [`{${marker}`, 'null', '[]', '7']) {
        storage.database.run('UPDATE operation_events SET data_json=? WHERE operation_id=?', bad, id);
        assert.throws(() => repo.events(id), (error: unknown) => error instanceof AppError && error.message === 'Malformed persisted operation record');
      }
    } finally {
      storage.close();
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
