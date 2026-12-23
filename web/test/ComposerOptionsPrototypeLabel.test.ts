import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ComposerOptions } from '../src/ui/models/ComposerOptions.ts';

const prototypeNames = Object.getOwnPropertyNames(Object.prototype);

test('unknown reasoning levels shadowing prototype members keep their original string labels', () => {
  for (const level of prototypeNames) {
    for (const label of [
      ComposerOptions.reasoningLabel(level),
      ...ComposerOptions.reasoning(level, ['low', 'high']).map((item) => item.label),
      ...ComposerOptions.ladder([level, 'low', 'high']).map((item) => item.label),
    ]) {
      assert.equal(typeof label, 'string', `${level} must never yield an inherited object or function as a label`);
    }
    assert.equal(ComposerOptions.reasoningLabel(level), level);
    assert.deepEqual(ComposerOptions.reasoning(level, ['low', 'high']), [
      { value: level, label: level },
      { value: 'low', label: '弱' },
      { value: 'high', label: '强' },
    ]);
    assert.deepEqual(ComposerOptions.ladder([level, 'low', 'high']), [
      { value: 'low', label: '弱' },
      { value: 'high', label: '强' },
      { value: level, label: level },
    ]);
  }
});

test('known reasoning labels and normal unknown values keep their existing labels', () => {
  assert.equal(ComposerOptions.reasoningLabel('none'), '无');
  assert.equal(ComposerOptions.reasoningLabel('minimal'), '极简');
  assert.equal(ComposerOptions.reasoningLabel('low'), '弱');
  assert.equal(ComposerOptions.reasoningLabel('medium'), '中');
  assert.equal(ComposerOptions.reasoningLabel('high'), '强');
  assert.equal(ComposerOptions.reasoningLabel('xhigh'), '极强');
  assert.equal(ComposerOptions.reasoningLabel('max'), '极致');
  assert.equal(ComposerOptions.reasoningLabel('brand-new-level'), 'brand-new-level');
  assert.equal(ComposerOptions.reasoningLabel(''), '');
  assert.deepEqual(ComposerOptions.ladder(undefined), [
    { value: 'low', label: '弱' }, { value: 'medium', label: '中' },
    { value: 'high', label: '强' }, { value: 'xhigh', label: '极强' },
  ]);
  assert.deepEqual(ComposerOptions.reasoning('none', ['low', 'high']), [
    { value: 'none', label: '无' }, { value: 'low', label: '弱' }, { value: 'high', label: '强' },
  ]);
});
