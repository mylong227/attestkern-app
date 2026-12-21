import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ProofVerifier } from '../src/apps/server/services/proof/ProofVerifier.ts';
import { AuditBundles, ExecutionCertificates } from '../src/host/kernel/util.ts';
import type { SessionEvent } from '../src/host/kernel/contracts.ts';

const event = (index: number, content: string): SessionEvent => ({
  id: `evt_${index}`,
  sessionId: 'sess_proof',
  type: index === 0 ? 'user' : 'assistant',
  timestamp: new Date(1_700_000_000_000 + index).toISOString(),
  payload: { content },
});

test('proof verifier returns structured failure when untrusted accessors throw during summary extraction', () => {
  const verifier = new ProofVerifier();
  const throwingSessions = { version: 1, get sessions(): unknown { return new Proxy([], { get: () => { throw new Error('attacker-session-accessor'); } }); } };
  const throwingExportedAt = new Proxy({ version: 1, sessions: [] }, { get: (target, key, receiver) => { if (key === 'exportedAt') throw new Error('attacker-exported-at'); return Reflect.get(target, key, receiver); } });
  const throwingCertificate = { version: 1, sessions: [{ sessionId: 's', events: [], get certificate(): unknown { throw new Error('attacker-certificate-accessor'); } }] };
  for (const bundle of [throwingSessions, throwingExportedAt, throwingCertificate]) {
    const result = verifier.verifyOf(bundle);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.code, 'bundle_invalid');
    assert.equal(JSON.stringify(result).includes('attacker-'), false);
    // A bad packet must not poison subsequent verification.
    const subsequent = verifier.verifyOf({ version: 1, sessions: [] });
    assert.equal(subsequent.ok, true);
    if (subsequent.ok) {
      assert.equal(subsequent.verdict.ok, false);
      assert.equal(subsequent.verdict.signatureChecked, false);
      assert.equal(subsequent.summary.eventCount, 0);
    }
  }
});

test('proof verifier keeps valid structural/signature verdicts and finite summary on genuine bundle', () => {
  const events = [event(0, 'hello'), event(1, 'done')];
  const certificate = ExecutionCertificates.build({ events });
  const bundle = AuditBundles.build({ runs: [{ events, certificate }] });
  const result = new ProofVerifier().verifyOf(bundle);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.verdict.ok, true);
  assert.equal(result.verdict.signatureChecked, false);
  assert.equal(result.verdict.commitmentChecked, false);
  assert.equal(result.summary.eventCount, 2);
  assert.equal(result.summary.sessions[0]?.eventCount, 2);
});

test('proof verifier refuses forged proxy or over-limit packet without uncaught exception or data disclosure', () => {
  const verifier = new ProofVerifier();
  const forged = new Proxy({ version: 1, sessions: [{ sessionId: 'x', events: [] }] }, {
    get: (target, key, receiver) => {
      if (key === 'sessions') return new Proxy([], { get: () => { throw new Error('attacker-forged-sessions'); } });
      return Reflect.get(target, key, receiver);
    },
  });
  const forgedResult = verifier.verifyOf(forged);
  assert.equal(forgedResult.ok, false);
  if (!forgedResult.ok) {
    assert.equal(forgedResult.code, 'bundle_invalid');
    assert.equal(JSON.stringify(forgedResult).includes('attacker-'), false);
  }
  const big = { version: 1, sessions: [], padding: 'x'.repeat(2 * 1024 * 1024) };
  const largeResult = verifier.verifyOf(big);
  assert.equal(largeResult.ok, false);
  if (!largeResult.ok) assert.equal(largeResult.code, 'bundle_too_large');
});
