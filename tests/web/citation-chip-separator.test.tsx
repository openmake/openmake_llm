/**
 * 연속한 인용 칩의 글자 구분 — `[출처 19][출처 20]`(또는 `[출처 19, 20]`)이 칩 둘로 바뀐 자리가 복사·텍스트 추출에서
 * `1920` 으로 붙어 읽히던 결함(2026-12-05 라이브). 화면에서는 칩 사이가 떨어져 보이지만 DOM 글자에 구분자가 없었다.
 * 칩마다 앞에 화면 폭 0 의 구분 공백을 두어 글자로는 `19 20` 이 된다.
 * 시안 v2 부터 붙어 있는 인용은 "도메인 +1" 알약 하나로 묶인다 — 알약 앞 구분 공백은 그대로이고, 알약 안 번호 글자가 `19 20` 이다.
 *
 * 렌더 결과는 정적 HTML 이라 브라우저의 공백 접기를 `collapse()`(연속 공백 하나로·앞뒤 공백 제거)로 흉내 낸다 —
 * 칩 앞에 공백이 이미 있으면 구분 공백이 그 공백과 접혀 두 칸이 되지 않는다(Chromium 에서 복사·innerText 로 확인).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { JSDOM } from 'jsdom';
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';

const sources: SearchSourceRef[] = Array.from({ length: 30 }, (_, i) => ({
  n: i + 1, title: `기사 ${i + 1}`, url: `https://news.example/${i + 1}`, snippet: '요약',
}));

const render = (content: string) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
      <Markdown content={content} sources={sources} />
    </NextIntlClientProvider>,
  );
  return new JSDOM(html).window.document;
};

/** 브라우저 공백 접기(white-space: normal) 흉내 — 연속 공백은 하나, 줄 앞뒤 공백은 지운다 */
const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();
const text = (doc: Document) => collapse(doc.body.textContent ?? '');
const chipLabels = (doc: Document) => [...doc.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'));

test('연속 인용은 글자로 `19 20` 으로 나뉜다 — 알약 하나로 묶이고 이름에 두 번호가 다 있다', () => {
  for (const md of ['…조회 기준) [출처 19][출처 20].', '…조회 기준) [출처 19, 20].', '…조회 기준) [19][20].']) {
    const doc = render(md);
    assert.equal(text(doc), '…조회 기준) 19 20.', md);
    assert.deepEqual(chipLabels(doc), ['출처 19, 20: 기사 19 외 1건'], md);
  }
});

test('칩이 문장 부호 앞에 와도 `19 .` 이 되지 않고, 앞 공백이 있든 없든 공백은 한 칸이다', () => {
  assert.equal(text(render('…했다 [19].')), '…했다 19.');
  assert.equal(text(render('…했다[19].')), '…했다 19.');
  assert.equal(text(render('…했다 [출처 19, 20], 그리고')), '…했다 19 20, 그리고');
});

test('숫자 바로 뒤 인용도 숫자와 붙지 않는다(`120[3]` → `120 3`)', () => {
  assert.equal(text(render('매출 120[3] 이었다.')), '매출 120 3 이었다.');
});

test('문단 첫머리 칩은 앞에 공백이 생기지 않는다', () => {
  const doc = render('[19] 문장 첫머리.');
  assert.equal(text(doc), '19 문장 첫머리.');
  assert.deepEqual(chipLabels(doc), ['출처 19: 기사 19']);
});

test('구분 공백은 칩 버튼 밖·칩 상자 앞에 있고 스크린 리더에는 숨긴다(absolute 요소가 아니다)', () => {
  const doc = render('기준) [출처 19][출처 20].');
  for (const button of doc.querySelectorAll('button')) {
    assert.match(button.textContent ?? '', /^\d+( \d+)*$/, '버튼 글자는 번호뿐이다(묶음은 공백으로 나눈 번호)');
    const sep = button.parentElement?.previousElementSibling;
    assert.ok(sep, '칩 상자 앞에 구분 공백이 있다');
    assert.equal(sep.textContent, ' ');
    assert.equal(sep.getAttribute('aria-hidden'), 'true');
    assert.doesNotMatch(sep.className, /\b(sr-only|absolute)\b/);
    assert.equal(sep.parentElement?.tagName, 'P', '문단과 같은 인라인 문맥 — 앞 공백과 접힌다');
  }
});
