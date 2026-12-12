import test from 'node:test';
import assert from 'node:assert/strict';
import { autoTaskLimit } from '../../apps/web/lib/auto-task-limit';

test('explicit limits in auto-delegated goals', () => {
  for (const text of ['max_turns=4', 'maxTurns: 4', '최대 4턴으로', '최대 3개 파일을 최대 4턴에', 'max_turns는 4로 설정하세요.']) {
    assert.deepEqual(autoTaskLimit(text), { maxTurns: 4 }, text);
  }
});

test('keep defaults for unrelated counts and ambiguous limits', () => {
  for (const text of ['최대 4개', '4턴 전', 'max_turns=0', 'max_turns=4.5', 'max_turns=999', '최대 4턴 말고 최대 6턴', 'max_turns=4~8']) {
    assert.deepEqual(autoTaskLimit(text), {}, text);
  }
});
