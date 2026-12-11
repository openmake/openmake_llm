/**
 * Google News 출처 칩의 도메인 — 2026-12-05 운영 v1.162.9 라이브: 칩 65 팝오버 제목은 `… - 조선일보` 인데 도메인은 `news.google.com`
 * ("원문 열기" = `https://news.google.com/rss/articles/CBMi…?oc=5` 리디렉션). 서버가 RSS `<source url>` 에서 언론사 도메인을
 * 출처의 `source` 에 싣고, 웹은 주소의 호스트가 중계 호스트(SOURCE_RELAY_HOSTS)이고 `source` 가 다른 도메인 꼴일 때만 그것을 쓴다.
 * 링크는 그대로 구글 리디렉션이다. 저장된 옛 대화(`source` = 언론사 이름 글자)는 종전대로 `news.google.com`.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';
import { sourceDomain } from '../../apps/web/lib/citations';

const LIVE_TITLE = '尹 ‘평양 무인기 침투’ 2심 30년→23년 감형… 외환 혐의 일부 무죄로 - 조선일보';
const LIVE_URL = 'https://news.google.com/rss/articles/CBMihwFBVV95cUxOZDk3VzIyVktJSjFQemVDUjRIaEpZRE5VQ3d1b2loZ2c2bEJqMWY4UGZWck9lRWd3RTloWHAxWG9RV2VLY1dVbHhsN2hDbmsyellaMjlUREd4Y2x6SGNOUFVMaHJfZHdKWFJ1YVMzNkFOV1BXbmMwZWhVNEYyZ2dJQWJ4S1U5Zmc?oc=5';

/** 라이브 대화 모양 — 65번만 의미 있고 나머지는 번호를 채운다 */
function liveSources(source: string | undefined): SearchSourceRef[] {
  const list: SearchSourceRef[] = Array.from({ length: 78 }, (_, i) => ({ n: i + 1, title: `기사 ${i + 1}`, url: `https://news.example/${i + 1}`, snippet: '요약' }));
  list[64] = { n: 65, title: LIVE_TITLE, url: LIVE_URL, snippet: '출처: 조선일보', ...(source !== undefined ? { source } : {}) };
  return list;
}

async function openChip(content: string, sources: SearchSourceRef[], n: number) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <Markdown content={content} sources={sources} />
      </NextIntlClientProvider>,
    );
  });
  // 붙어 있는 인용(`[출처 56, 65]`)은 알약 하나로 묶인다 — 알약의 글자(복사용 번호 `56 65`)에 그 번호가 있는 것
  const chip = [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').split(' ').includes(String(n)));
  assert.ok(chip, `칩 ${n} 이 없다`);
  await act(async () => { chip.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog, '팝오버가 열리지 않았다');
  // 묶음 미리보기는 출처 목록이다 — 그 번호의 항목에서 읽는다
  const entry = dialog.querySelector(`[data-cite-n="${n}"]`);
  assert.ok(entry, `미리보기에 출처 ${n} 항목이 없다`);
  const result = {
    title: entry.querySelector('[data-cite-title]')?.textContent,
    domain: entry.querySelector('[data-cite-domain]')?.textContent,
    href: entry.querySelector('a')?.getAttribute('href'),
  };
  await act(async () => root.unmount());
  return result;
}

const BODY = '외환 혐의 일부는 무죄로 판단됐다는 보도가 있습니다 [출처 56, 65].';

test('라이브 모양 — 칩 65 팝오버의 도메인은 언론사 도메인(chosun.com), 링크는 구글 리디렉션 그대로', async () => {
  const popover = await openChip(BODY, liveSources('chosun.com'), 65);
  assert.equal(popover.title, LIVE_TITLE);
  assert.equal(popover.href, LIVE_URL);
  assert.equal(popover.domain, 'chosun.com');
});

test('저장된 옛 대화(source = 언론사 이름 글자·이름에 점·news.google.com·없음)는 news.google.com 으로 폴백', async () => {
  for (const source of ['조선일보', 'Chosun.com', 'news.google.com', undefined]) {
    const popover = await openChip(BODY, liveSources(source), 65);
    assert.equal(popover.domain, 'news.google.com', `source=${String(source)}`);
    assert.equal(popover.href, LIVE_URL);
  }
});

test('sourceDomain — 중계 호스트가 아닌 주소는 #2287 규칙 그대로(주소 호스트가 먼저)', () => {
  assert.equal(sourceDomain({ url: 'https://www.huffingtonpost.kr/article/261995', source: 'naver.com' }), 'huffingtonpost.kr');
  assert.equal(sourceDomain({ url: 'https://example.com/a', source: 'chosun.com' }), 'example.com');
  assert.equal(sourceDomain({ url: LIVE_URL, source: 'www.hani.co.kr' }), 'hani.co.kr');
  assert.equal(sourceDomain({ url: '/knowledge/s1?doc=d', source: '사내 규정' }), '사내 규정');
});
