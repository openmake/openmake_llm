/**
 * REST 실패 원인 분류·문구 — 대화 삭제 알림이 원인 없는 한 줄이던 것을 고치며 생겼다(2026-12-05).
 * 서버 응답(상태·코드)·응답 없음(요청 끊김)·그 밖을 나누고, 5개 화면 언어 문구가 변수를 채워 그려지는지 본다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslator } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { ApiError } from '../../apps/web/lib/api-client';
import { describeRequestFailure, requestFailureText, type RequestFailureTranslator } from '../../apps/web/lib/request-failure';

const locales = { ko, en, ja, zh, de };

test('ApiError → http(상태·error.code·메시지)', () => {
  const err = new ApiError(403, '권한이 없습니다', { success: false, error: { code: 'FORBIDDEN', message: '권한이 없습니다' } });
  assert.deepEqual(describeRequestFailure(err), { kind: 'http', status: 403, code: 'FORBIDDEN', message: '권한이 없습니다' });
  // 본문이 JSON 이 아니면(프록시 평문 500) 코드 없이
  assert.deepEqual(describeRequestFailure(new ApiError(500, '요청 실패 (500)', null)), { kind: 'http', status: 500, message: '요청 실패 (500)' });
});

test('fetch 거절(TypeError·AbortError) → network', () => {
  assert.deepEqual(describeRequestFailure(new TypeError('Failed to fetch')), { kind: 'network', name: 'TypeError', message: 'Failed to fetch' });
  const abort = new Error('The user aborted a request.');
  abort.name = 'AbortError';
  assert.deepEqual(describeRequestFailure(abort), { kind: 'network', name: 'AbortError', message: 'The user aborted a request.' });
});

test('그 밖 → unknown', () => {
  assert.deepEqual(describeRequestFailure(new RangeError('x')), { kind: 'unknown', name: 'RangeError', message: 'x' });
  assert.deepEqual(describeRequestFailure('boom'), { kind: 'unknown', name: 'string', message: 'boom' });
});

for (const [locale, messages] of Object.entries(locales)) {
  test(`${locale} — 네 가지 문구가 변수를 채워 그려진다`, () => {
    const errors: string[] = [];
    const t = createTranslator({ locale, messages, namespace: 'requestFailure', onError: (e) => errors.push(e.message) }) as unknown as RequestFailureTranslator;
    const withCode = requestFailureText({ kind: 'http', status: 403, code: 'FORBIDDEN', message: 'm' }, t);
    const noCode = requestFailureText({ kind: 'http', status: 500, message: 'm' }, t);
    const network = requestFailureText({ kind: 'network', name: 'TypeError', message: 'Failed to fetch' }, t);
    const unknown = requestFailureText({ kind: 'unknown', name: 'RangeError', message: 'x' }, t);
    assert.deepEqual(errors, []);
    assert.match(withCode, /403/);
    assert.match(withCode, /FORBIDDEN/);
    assert.match(noCode, /500/);
    assert.doesNotMatch(noCode, /\{|\}/);
    assert.ok(network.length > 10 && !/\{|\}/.test(network), network);
    assert.match(unknown, /RangeError/);
  });
}
