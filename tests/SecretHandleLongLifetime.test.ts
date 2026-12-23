import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { AppError } from '../src/apps/server/runtime/AppError.ts';
import { SecretHandle } from '../src/apps/server/services/security/SecretHandle.ts';
import { SecretProvider } from '../src/apps/server/services/security/SecretProvider.ts';
import type { SecretBackend } from '../src/apps/server/services/security/SecretBackend.ts';

const NODE_MAX_DELAY_MS = 2_147_483_647;
const DAY_MS = 86_400_000;

interface ScheduledTimer {
  readonly callback: () => void;
  readonly delay: number;
  readonly token: ReturnType<typeof setTimeout>;
  unrefCalls: number;
  cleared: boolean;
}

/** Deterministic scheduling seam around the real handle without waiting or letting Node clamp overlong delays. */
function controlTimers(): ScheduledTimer[] {
  const scheduled: ScheduledTimer[] = [];
  const issued = new Map<ReturnType<typeof setTimeout>, ScheduledTimer>();
  vi.spyOn(globalThis, 'setTimeout').mockImplementation(((callback: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
    assert.equal(typeof callback, 'function');
    assert.deepEqual(args, []);
    let token: ReturnType<typeof setTimeout>;
    const timer: ScheduledTimer = {
      callback: callback as () => void,
      delay: Number(delay),
      get token() { return token; },
      unrefCalls: 0,
      cleared: false,
    };
    token = {
      unref() { timer.unrefCalls += 1; return token; },
      hasRef() { return true; },
      refresh() { return token; },
    } as unknown as ReturnType<typeof setTimeout>;
    scheduled.push(timer);
    issued.set(token, timer);
    return token;
  }) as typeof setTimeout);
  vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((token?: unknown) => {
    const found = issued.get(token as ReturnType<typeof setTimeout>);
    if (found !== undefined) found.cleared = true;
  }) as typeof clearTimeout);
  return scheduled;
}

afterEach(() => {
  vi.restoreAllMocks();
});

test('a 30-day secret lifetime uses bounded timer segments and cleans its value and provider entry at the exact deadline', async () => {
  const scheduled = controlTimers();
  const ttlMs = 30 * DAY_MS;
  const value = 'long-lived-private-marker';
  let now = 1_000;
  const backend: SecretBackend = {
    kind: 'os',
    async get(name: string): Promise<string | undefined> { return name === 'model.long' ? value : undefined; },
    async set(): Promise<void> {},
    async delete(): Promise<boolean> { return false; },
    async list(): Promise<readonly string[]> { return ['model.long']; },
  };
  const provider = new SecretProvider({ os: backend, clock: () => now });
  try {
    const handle = await provider.issueHandle('model.long', { ttlMs });
    assert.equal(handle.reference, 'model.long');
    assert.equal(handle.expiresAt, now + ttlMs);
    assert.equal(scheduled.length, 1);
    const first = scheduled.shift()!;
    assert.equal(first.delay, NODE_MAX_DELAY_MS, 'the Node clamp boundary is respected');
    assert.equal(first.unrefCalls, 1, 'the timer never keeps the process alive');
    assert.equal(first.cleared, false);
    assert.equal(handle.usable, true);
    assert.equal(handle.use((secret) => secret), value);
    assert.equal((provider as unknown as { handles: Set<SecretHandle> }).handles.size, 1);

    now += first.delay;
    first.callback();
    assert.equal(now, 1_000 + NODE_MAX_DELAY_MS);
    assert.equal(handle.expiresAt, 1_000 + ttlMs);
    assert.equal(scheduled.length, 1, 'the final lifetime segment remains scheduled');
    const final = scheduled.shift()!;
    assert.equal(final.delay, ttlMs - NODE_MAX_DELAY_MS);
    assert.equal(final.unrefCalls, 1);
    assert.equal(handle.usable, true, 'still valid before the full lifetime has elapsed');
    assert.equal(handle.use((secret) => secret), value);

    now = handle.expiresAt - 1;
    assert.equal(handle.usable, true);
    assert.equal(handle.use((secret) => secret), value, 'the value remains usable one millisecond before expiry');
    now += 1;
    final.callback();
    assert.equal(handle.usable, false, 'the timer proactively disposes at expiry without a lazy metadata read');
    assert.equal(handle.metadata().active, false);
    assert.throws(() => handle.use(() => value), (error: unknown) => (
      error instanceof AppError && error.appCode === 'forbidden'
    ));
    assert.equal((provider as unknown as { handles: Set<SecretHandle> }).handles.size, 0, 'provider drops the expired handle');
    assert.equal(scheduled.length, 0, 'expiry leaves no replacement timer');
  } finally {
    await provider.close();
  }
});

test('lifetime segments stay positive and bounded, firing only when the original deadline is reached', () => {
  const scheduled = controlTimers();
  const cases: readonly { readonly ttlMs: number; readonly delays: readonly number[] }[] = [
    { ttlMs: NODE_MAX_DELAY_MS, delays: [NODE_MAX_DELAY_MS] },
    { ttlMs: NODE_MAX_DELAY_MS + 1, delays: [NODE_MAX_DELAY_MS, 1] },
    { ttlMs: 2 * NODE_MAX_DELAY_MS + 7, delays: [NODE_MAX_DELAY_MS, NODE_MAX_DELAY_MS, 7] },
  ];
  for (const { ttlMs, delays } of cases) {
    let now = 5_000;
    let disposed = 0;
    const handle = SecretHandle.issue({
      value: 'private', reference: 'model.boundary', backend: 'os', ttlMs, clock: () => now,
      onDispose: () => { disposed += 1; },
    });
    const expiry = handle.expiresAt;
    for (let index = 0; index < delays.length; index += 1) {
      const timer = scheduled.shift()!;
      assert.equal(timer.delay, delays[index], `ttl ${ttlMs} segment ${index}`);
      assert.equal(timer.unrefCalls, 1);
      assert.ok(timer.delay > 0 && timer.delay <= NODE_MAX_DELAY_MS);
      assert.equal(timer.cleared, false);
      assert.equal(disposed, 0, 'no full segment disposes before the original TTL');
      now += timer.delay;
      timer.callback();
    }
    assert.equal(now, expiry);
    assert.equal(disposed, 1);
    assert.equal(handle.metadata().active, false);
    assert.equal(scheduled.length, 0);
  }
});

test('manual release clears only its real pending timer and makes scheduled callbacks inert', () => {
  const scheduled = controlTimers();
  let now = 3_000;
  let disposed = 0;
  const handle = SecretHandle.issue({
    value: 'private', reference: 'model.cancel', backend: 'os', ttlMs: 2 * NODE_MAX_DELAY_MS + 5,
    clock: () => now, onDispose: () => { disposed += 1; },
  });
  assert.equal(scheduled.length, 1);
  const first = scheduled.shift()!;
  handle.dispose();
  assert.equal(first.cleared, true, 'immediate disposal cancels the scheduled timer');
  assert.equal(disposed, 1);
  first.callback();
  assert.equal(disposed, 1, 'a timer that fires after disposal is ignorable and cannot dispose twice');
  assert.equal(scheduled.length, 0, 'a cancelled timer cannot continue the segment chain');
  assert.equal(handle.usable, false);
});
