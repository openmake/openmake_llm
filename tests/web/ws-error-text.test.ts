/**
 * WS error 이벤트 표시 문구 — 사용량 한도 초과는 서버 안내문이 이미 다시 시도할 수 있는 시점을 담으므로
 * retryAfter 를 한 번 더 붙이지 않는다. 다른 오류는 "약 N초 후 다시 시도할 수 있습니다" 를 화면 언어로
 * 붙인다(next-intl `chatSocket.withRetryAfter`, 코드에 박힌 한·영 병기 꼬리말이 아니다).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTranslator } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { wsErrorText, type WithRetryAfter } from '../../apps/web/lib/ws-error-text';

const locales = { ko, en, ja, zh, de };
type Locale = keyof typeof locales;

/** 호출부(use-chat-socket·use-compare-lane)와 같은 방식으로 화면 언어 꼬리말 함수를 만든다 */
function withRetryAfterFor(locale: Locale): WithRetryAfter {
  const t = createTranslator({ locale, messages: locales[locale], namespace: 'chatSocket' });
  return (message, seconds) => t('withRetryAfter', { message, seconds });
}

/** 받은 인자를 기록하는 꼬리말 함수 */
function recorder() {
  const calls: [string, number][] = [];
  const fn: WithRetryAfter = (message, seconds) => {
    calls.push([message, seconds]);
    return `${message} <${seconds}>`;
  };
  return { calls, fn };
}

test('quota_exceeded 는 retryAfter 가 있어도 서버 문구 그대로 — 꼬리말을 만들지 않는다', () => {
  const message = '⚠️ 시간당 토큰 사용 한도를 초과했습니다 (1,200 / 1,000 토큰). 약 1시간 후 다시 시도할 수 있습니다.';
  const { calls, fn } = recorder();
  assert.equal(wsErrorText({ message, errorType: 'quota_exceeded', retryAfter: 3600 }, 'fallback', fn), message);
  assert.deepEqual(calls, []);
  for (const locale of Object.keys(locales) as Locale[]) {
    assert.equal(
      wsErrorText({ message, errorType: 'quota_exceeded', retryAfter: 3600 }, 'fallback', withRetryAfterFor(locale)),
      message,
      `${locale}: 시점이 두 번 나오면 안 된다`,
    );
  }
});

test('다른 오류는 안내문과 올림한 초를 꼬리말 함수에 넘긴다', () => {
  const { calls, fn } = recorder();
  assert.equal(wsErrorText({ message: '저장소 장애', errorType: 'quota_unavailable', retryAfter: 30 }, 'fallback', fn), '저장소 장애 <30>');
  assert.equal(wsErrorText({ message: 'x', retryAfter: 1.2 }, 'fallback', fn), 'x <2>');
  assert.equal(wsErrorText({ message: undefined as unknown as string, retryAfter: 5 }, 'fallback', fn), 'fallback <5>');
  assert.deepEqual(calls, [['저장소 장애', 30], ['x', 2], ['fallback', 5]]);
});

test('꼬리말은 화면 언어로 나온다 (5개 언어)', () => {
  const expected: Record<Locale, string> = {
    ko: '저장소 장애 (약 30초 후 다시 시도할 수 있습니다)',
    en: '저장소 장애 (you can try again in about 30 seconds)',
    ja: '저장소 장애（約30秒後に再試行できます）',
    zh: '저장소 장애（约30秒后可重试）',
    de: '저장소 장애 (Wartezeit bis zum nächsten Versuch: etwa 30 Sekunden)',
  };
  for (const locale of Object.keys(locales) as Locale[]) {
    const text = wsErrorText({ message: '저장소 장애', errorType: 'quota_unavailable', retryAfter: 30 }, 'fallback', withRetryAfterFor(locale));
    assert.equal(text, expected[locale], locale);
    assert.doesNotMatch(text, /재시도 가능|retry in ~/, `${locale}: 종전 한·영 병기 꼬리말이 남으면 안 된다`);
  }
});

test('영어·독일어는 1초를 단수로 쓴다', () => {
  assert.equal(wsErrorText({ message: 'x', retryAfter: 0.4 }, 'fallback', withRetryAfterFor('en')), 'x (you can try again in about 1 second)');
  assert.equal(wsErrorText({ message: 'x', retryAfter: 1 }, 'fallback', withRetryAfterFor('de')), 'x (Wartezeit bis zum nächsten Versuch: etwa 1 Sekunde)');
});

test('retryAfter 가 없거나 0 이면 문구만, 문구가 없으면 대체 문구', () => {
  const { calls, fn } = recorder();
  assert.equal(wsErrorText({ message: 'x' }, 'fallback', fn), 'x');
  assert.equal(wsErrorText({ message: 'x', retryAfter: 0 }, 'fallback', fn), 'x');
  assert.equal(wsErrorText({ message: undefined as unknown as string }, 'fallback', fn), 'fallback');
  assert.deepEqual(calls, []);
});
