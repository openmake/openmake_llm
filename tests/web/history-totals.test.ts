/**
 * 기록 화면 머리 총계(시안 v2 H3) — 서버 집계 응답 해석과 다섯 언어 문구.
 * 목록 API 는 상한이 있어 길이를 총계로 쓰지 않는다 — 이상한 응답이면 설명 문장으로 둔다(가짜 숫자 금지).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslator } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { parseHistoryTotals } from '../../apps/web/lib/history-totals';

test('parseHistoryTotals — 0 이상 정수 둘이 있을 때만 총계', () => {
  assert.deepEqual(parseHistoryTotals({ conversations: 312, agentTasks: 28, folders: 3 }), { conversations: 312, agentTasks: 28 });
  assert.deepEqual(parseHistoryTotals({ conversations: 0, agentTasks: 0 }), { conversations: 0, agentTasks: 0 });
});

test('parseHistoryTotals — 빠졌거나 숫자가 아니거나 음수·소수면 null', () => {
  for (const bad of [null, undefined, 'x', {}, { conversations: 1 }, { conversations: '3', agentTasks: 1 }, { conversations: -1, agentTasks: 0 }, { conversations: 1.5, agentTasks: 0 }]) {
    assert.equal(parseHistoryTotals(bad), null, JSON.stringify(bad));
  }
});

test('history.summary — 다섯 언어 모두 있고 숫자 셋을 채운다(ko 는 시안 문구)', () => {
  const values = { conversations: 312, agentTasks: 28, folders: 3 };
  const tr = (locale: string, messages: object) => {
    const errors: string[] = [];
    const t = createTranslator({ locale, messages: messages as typeof ko, namespace: 'history', onError: (e) => errors.push(e.message) });
    return { t: (v: typeof values) => t('summary', v), errors };
  };
  const koT = tr('ko', ko);
  assert.equal(koT.t(values), '대화 312 · 에이전트 작업 28 · 폴더 3');
  // 천 단위는 언어 서식을 따른다
  assert.equal(koT.t({ conversations: 1284, agentTasks: 1, folders: 0 }), '대화 1,284 · 에이전트 작업 1 · 폴더 0');
  const enT = tr('en', en);
  assert.equal(enT.t(values), '312 conversations · 28 agent tasks · 3 folders');
  assert.equal(enT.t({ conversations: 1, agentTasks: 1, folders: 1 }), '1 conversation · 1 agent task · 1 folder');
  for (const [locale, messages] of [['ja', ja], ['zh', zh], ['de', de]] as const) {
    const { t, errors } = tr(locale, messages);
    const text = t(values);
    for (const n of ['312', '28', '3']) assert.ok(text.includes(n), `${locale}: ${text}`);
    assert.deepEqual(errors, [], locale);
  }
  assert.deepEqual([...koT.errors, ...enT.errors], []);
});
