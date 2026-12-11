/**
 * 인용 칩 팝오버의 도메인 — 2026-12-05 운영 v1.162.8 라이브(한 건): 칩 86번의 "열기"는 원문
 * `https://www.huffingtonpost.kr/article/261995` 인데 팝오버 도메인 표기만 `naver.com` 이었다.
 * 출처의 `source` 에 검색 provider 라벨이 실려 왔고 웹이 그것을 주소보다 먼저 썼다(저장된 대화에도 그 값이 남아 있다).
 * 도메인은 실제 열리는 주소에서 뽑고, `source` 는 주소에 호스트가 없을 때(앱 상대 딥링크)만 쓴다.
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

const LIVE_TITLE = '철도노조 “12월10일부터 무기한 총파업”, 서울 지하철도 25일부터 파업 예고 : ....';
const LIVE_URL = 'https://www.huffingtonpost.kr/article/261995';

/** 라이브 대화의 저장 모양 — 86번만 의미 있고 나머지는 번호를 채운다. 86번의 source 는 provider 라벨 */
const liveSources: SearchSourceRef[] = Array.from({ length: 86 }, (_, i) => ({
  n: i + 1, title: `기사 ${i + 1}`, url: `https://news.example/${i + 1}`, snippet: '요약',
}));
liveSources[85] = { n: 86, title: LIVE_TITLE, url: LIVE_URL, snippet: '전국철도노동조합이 총파업을 예고했다.', source: 'naver.com' };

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
  const chip = [...document.querySelectorAll('button')].find((b) => b.textContent === String(n));
  assert.ok(chip, `칩 ${n} 이 없다`);
  await act(async () => { chip.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
  const dialog = document.querySelector('[role="dialog"]');
  assert.ok(dialog, '팝오버가 열리지 않았다');
  // 미리보기 항목(시안 v2: 도메인 줄 → 제목 → 발췌 → 원문 열기) — 자식 순서 대신 항목의 data 속성으로 찾는다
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

test('라이브 모양 — 칩 86번 팝오버의 도메인은 열리는 주소의 도메인(huffingtonpost.kr)이다', async () => {
  const popover = await openChip('철도노조가 12월 10일부터 무기한 총파업을 예고했습니다 [출처 86].', liveSources, 86);
  assert.equal(popover.title, LIVE_TITLE);
  assert.equal(popover.href, LIVE_URL);
  assert.equal(popover.domain, 'huffingtonpost.kr');
});

test('sourceDomain — 주소의 호스트가 먼저, www. 만 떼고 소문자', () => {
  assert.equal(sourceDomain({ url: LIVE_URL, source: 'naver.com' }), 'huffingtonpost.kr');
  assert.equal(sourceDomain({ url: 'https://n.news.naver.com/mnews/article/1', source: 'naver.com' }), 'n.news.naver.com');
  assert.equal(sourceDomain({ url: 'https://WWW.Example.COM/a' }), 'example.com');
  assert.equal(sourceDomain({ url: 'http://www2.example.com/' }), 'www2.example.com');
});

test('sourceDomain — 주소에 호스트가 없으면 source(앱 상대 딥링크의 라벨), 그것도 없으면 주소 그대로', () => {
  assert.equal(sourceDomain({ url: '/knowledge/s1?doc=d&chunk=c', source: '사내 규정' }), '사내 규정');
  assert.equal(sourceDomain({ url: 'not-a-url', source: 'label.example' }), 'label.example');
  assert.equal(sourceDomain({ url: 'not-a-url' }), 'not-a-url');
  assert.equal(sourceDomain({ url: 'mailto:a@example.com', source: '메일' }), '메일');
});
