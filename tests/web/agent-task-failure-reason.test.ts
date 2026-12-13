/**
 * 실패 사유 문구 대응 — 실행 근거 없음(tool_execution_unverified)은 분류가 unknown 이어도 원문 대신
 * 코드별 원인 라벨과 다음 행동 문구를 보여 준다. 다섯 언어 모두 두 문구가 있다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { failureClassOf, failureLabelKey, failureNextKey } from '../../apps/web/lib/agent-task-failure';

const CODE = 'tool_execution_unverified';

/** 'errorReason.next.x' → messages.agentTasks.errorReason.next.x */
const lookup = (messages: unknown, key: string): unknown =>
  `agentTasks.${key}`.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], messages);

test('실행 근거 없음: 분류는 서버와 같은 unknown, 라벨·다음 행동은 코드별 문구', () => {
  assert.equal(failureClassOf(CODE, 'unknown'), 'unknown');
  assert.equal(failureClassOf(CODE), 'unknown');
  assert.equal(failureLabelKey(CODE, 'unknown'), `errorReason.${CODE}`);
  assert.equal(failureNextKey(CODE, 'unknown'), `errorReason.next.${CODE}`);
});

test('실행 근거 없음 문구가 다섯 언어에 모두 있다', () => {
  for (const [lang, messages] of Object.entries({ ko, en, ja, zh, de })) {
    for (const key of [failureLabelKey(CODE, 'unknown')!, failureNextKey(CODE, 'unknown')]) {
      const text = lookup(messages, key);
      assert.equal(typeof text, 'string', `${lang}: ${key}`);
      assert.ok((text as string).length > 0, `${lang}: ${key}`);
    }
  }
});

test('종전 자유 문구로 남은 실패는 그대로 원문을 보여 준다(라벨 없음, unknown 다음 행동)', () => {
  const legacy = '필요한 도구 실행을 확인할 수 없어 작업을 완료하지 않았습니다.';
  assert.equal(failureLabelKey(legacy, 'unknown'), null);
  assert.equal(failureNextKey(legacy, 'unknown'), 'errorReason.next.unknown');
});
