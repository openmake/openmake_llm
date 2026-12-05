/**
 * 번호가 큰 인용 칩 — 출처 114건 턴의 본문 `[출처 85]`·`[출처 114]`·`[출처 48]` 이 칩으로 그려지고, 칩이 그 번호의 출처를 가리키는지.
 * 2026-12-05 운영 v1.162.6: 48·56 만 칩이 되고 69·85·92·114 는 글자 그대로 보였다(저장 상한 60 + 웹 규칙 1~2자리).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';

const sources: SearchSourceRef[] = Array.from({ length: 114 }, (_, i) => ({
  n: i + 1, title: `기사 ${i + 1}`, url: `https://news.example/${i + 1}`, snippet: '요약',
}));

const render = (content: string, list: SearchSourceRef[] = sources) => renderToStaticMarkup(
  <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
    <Markdown content={content} sources={list} />
  </NextIntlClientProvider>,
);

/** 칩 버튼의 aria-label(`출처 {n}: {title}`) — 칩이 가리키는 출처 */
const chipLabels = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);

test('라이브 본문의 인용 6개가 모두 칩이 되고, 칩마다 같은 번호의 출처를 가리킨다', () => {
  const html = render('첫째 [출처 85] [출처 92]. 둘째 [출처 56] [출처 69]. 셋째 [출처 48] [출처 114].');
  assert.deepEqual(chipLabels(html), [85, 92, 56, 69, 48, 114].map((n) => `출처 ${n}: 기사 ${n}`));
  assert.doesNotMatch(html, /\[출처 \d+\]/);
});

test('범위 밖 세 자리 숫자([404]·[출처 115])는 칩이 아니다', () => {
  const html = render('오류 코드 [404], 없는 출처 [출처 115], 있는 출처 [출처 100].');
  assert.deepEqual(chipLabels(html), ['출처 100: 기사 100']);
  assert.match(html, /\[404\]/);
  assert.match(html, /\[출처 115\]/);
});
