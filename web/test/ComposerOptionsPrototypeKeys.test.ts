import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ComposerOptions } from '../src/ui/models/ComposerOptions.ts';

const FOUR = ['low', 'medium', 'high', 'xhigh'] as const;
const provider = ['minimal', 'low', 'medium', 'high', 'xhigh'] as const;
const prototypeNames = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf'] as const;

test('model effort lookup does not return inherited Object.prototype members', () => {
  const catalog = { 'normal-model': FOUR } as Record<string, readonly string[]>;
  for (const model of prototypeNames) {
    const hit = ComposerOptions.effortsFor(model, catalog, provider);
    assert.equal(hit, provider, `${model} falls back to the provider efforts`);
    assert.equal(Array.isArray(hit), true);
    assert.deepEqual(ComposerOptions.ladder(hit).map((item) => item.value), [...provider]);
    assert.equal(ComposerOptions.closestLevel(hit!, 'xhigh'), 'xhigh');
  }
});

test('own catalog entries for prototype-like model IDs resolve and serialize through wire JSON', () => {
  const catalog = Object.defineProperty(
    { 'normal-model': provider },
    '__proto__',
    { value: ['low', 'high'], enumerable: true, writable: true, configurable: true },
  ) as Record<string, readonly string[]>;
  // This is how JSON.parse restores the server's catalog map on the client.
  const parsed = JSON.parse(JSON.stringify({
    ...catalog,
    [`constructor`]: ['medium', 'xhigh'],
    [`toString`]: ['low', 'xhigh'],
  })) as Record<string, readonly string[]>;
  assert.deepEqual(ComposerOptions.effortsFor('__proto__', parsed, provider), ['low', 'high']);
  assert.deepEqual(ComposerOptions.effortsFor('constructor', parsed, provider), ['medium', 'xhigh']);
  assert.deepEqual(ComposerOptions.effortsFor('toString', parsed, provider), ['low', 'xhigh']);
  assert.equal(ComposerOptions.effortsFor('hasOwnProperty', parsed, provider), provider);
  assert.deepEqual(ComposerOptions.ladder(ComposerOptions.effortsFor('__proto__', parsed)).map((item) => item.value),
    ['low', 'high']);
});

test('empty own effort arrays remain authoritative and malformed own values fall back to provider', () => {
  const catalog = Object.defineProperty({}, '__proto__', {
    value: [], enumerable: true, writable: true, configurable: true,
  }) as Record<string, readonly string[]>;
  assert.deepEqual(ComposerOptions.effortsFor('__proto__', catalog, provider), []);
  const malformed = { constructor: 'not-an-array' } as unknown as Record<string, readonly string[]>;
  assert.equal(ComposerOptions.effortsFor('constructor', malformed, provider), provider);
  assert.equal(ComposerOptions.effortsFor('constructor', undefined, provider), provider);
  assert.equal(ComposerOptions.effortsFor('constructor', undefined, undefined), undefined);
});
