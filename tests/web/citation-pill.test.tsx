/**
 * 인용 알약(시안 v2) — 번호 상자 → 글자 원 + 도메인 알약. 붙어 있는 인용은 "도메인 +N" 하나로 묶고, 미리보기는 누르기(터치·키보드)와
 * 마우스 올리기로 연다. 답을 골라 복사하면 도메인 글자가 본문에 섞이지 않고 번호만 남는다 — 알약 안의 DOM 글자는 번호뿐이고
 * 글자 원·도메인·"+N" 은 data 속성(CSS content: attr())이라 textContent·복사에 들어가지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';
import {
  CITATION_HOVER_CLOSE_MS,
  CITATION_HOVER_OPEN_MS,
  SOURCE_MARK_TONES,
  citationNumbers,
  rehypeGroupCitations,
  sourceInitial,
  sourceMarkTone,
} from '../../apps/web/lib/citations';

const SOURCES: SearchSourceRef[] = [
  { n: 1, title: 'Automatic Prefix Caching — vLLM', url: 'https://docs.vllm.ai/en/latest/apc.html', snippet: '같은 앞부분의 KV 캐시 블록을 재사용한다.' },
  { n: 2, title: 'PagedAttention', url: 'https://arxiv.org/abs/2309.06180', snippet: 'KV 캐시를 고정 크기 블록으로 나눈다.' },
  { n: 3, title: 'vLLM V1', url: 'https://www.blog.vllm.ai/2025/01/27/v1.html', snippet: '' },
];

const renderDoc = (content: string, sources: SearchSourceRef[] = SOURCES) => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
      <Markdown content={content} sources={sources} />
    </NextIntlClientProvider>,
  );
  return new JSDOM(html).window.document;
};
/** 브라우저 공백 접기 흉내 — 복사·innerText 의 글자 */
const copied = (doc: Document) => (doc.body.textContent ?? '').replace(/\s+/g, ' ').trim();
const pills = (doc: Document) => [...doc.querySelectorAll('button')];

test('알약의 접근 가능한 이름은 `출처 N: 제목`, 화면 글자는 글자 원 + 도메인(data 속성)', () => {
  const doc = renderDoc('같은 앞부분을 다시 쓰는 기능이에요 [출처 1].');
  const [pill] = pills(doc);
  assert.equal(pills(doc).length, 1);
  assert.equal(pill.getAttribute('aria-label'), '출처 1: Automatic Prefix Caching — vLLM');
  assert.equal(pill.getAttribute('aria-expanded'), 'false');
  const domain = pill.querySelector('[data-domain]');
  assert.equal(domain?.getAttribute('data-domain'), 'docs.vllm.ai');
  assert.equal(domain?.getAttribute('aria-hidden'), 'true');
  const mark = pill.querySelector('[data-initial]');
  assert.equal(mark?.getAttribute('data-initial'), 'D');
  assert.equal(mark?.getAttribute('aria-hidden'), 'true');
  assert.ok(SOURCE_MARK_TONES.some((tone) => mark?.className.split(/\s+/).includes(tone)), '글자 원 바탕은 모델 색 토큰 클래스');
  assert.equal(pill.querySelector('[data-more]'), null, '혼자인 인용엔 +N 이 없다');
  assert.equal(doc.querySelector('img'), null, '원격 파비콘을 받지 않는다');
});

test('복사 결과 — 도메인·글자 원 글자는 섞이지 않고 번호만 남는다(앞 0폭 공백 규칙 유지)', () => {
  const doc = renderDoc('효과는 공통 앞부분 길이에 달려 있어요 [출처 1]. 블록마다 해시를 매겨요[2]. V1 은 기본으로 켜져 있어요 [출처 3, 1].');
  assert.equal(copied(doc), '효과는 공통 앞부분 길이에 달려 있어요 1. 블록마다 해시를 매겨요 2. V1 은 기본으로 켜져 있어요 3 1.');
  for (const host of ['docs.vllm.ai', 'arxiv.org', 'blog.vllm.ai']) {
    assert.doesNotMatch(doc.body.textContent ?? '', new RegExp(host.replace(/\./g, '\\.')), `${host} 가 본문 글자에 섞였다`);
  }
  // 화면에만 보이는 조각은 DOM 글자가 비어 있다
  for (const el of doc.querySelectorAll('[data-domain], [data-initial], [data-more]')) {
    assert.equal(el.textContent, '', `${el.outerHTML} 에 글자가 있다`);
  }
});

test('묶음 — 붙어 있는 인용은 "도메인 +N" 알약 하나, 이름에 번호가 다 있고 복사 글자는 번호들', () => {
  for (const md of ['근거 [출처 1, 2, 3].', '근거 [출처 1][출처 2][출처 3].', '근거 [1][2][3].']) {
    const doc = renderDoc(md);
    assert.equal(pills(doc).length, 1, md);
    const [pill] = pills(doc);
    assert.equal(pill.getAttribute('aria-label'), '출처 1, 2, 3: Automatic Prefix Caching — vLLM 외 2건', md);
    assert.equal(pill.querySelector('[data-domain]')?.getAttribute('data-domain'), 'docs.vllm.ai', '첫 출처의 도메인');
    assert.equal(pill.querySelector('[data-more]')?.getAttribute('data-more'), '+2');
    assert.equal(copied(doc), '근거 1 2 3.', md);
  }
});

test('묶음 — 사이에 글자(공백 포함)가 있으면 묶지 않고, 같은 번호는 한 번만', () => {
  assert.equal(pills(renderDoc('앞 [출처 1] [출처 2] 뒤')).length, 2);
  assert.equal(pills(renderDoc('앞 [1], [2] 뒤')).length, 2);
  const dup = renderDoc('앞 [1][1] 뒤');
  assert.equal(pills(dup).length, 1);
  assert.equal(pills(dup)[0].getAttribute('aria-label'), '출처 1: Automatic Prefix Caching — vLLM');
});

test('묶음 — 범위 밖 번호가 낀 라벨 마커는 종전처럼 글자 그대로(치환 규칙 불변)', () => {
  const doc = renderDoc('없는 출처 [출처 2, 9] 있는 출처 [출처 2].');
  assert.equal(pills(doc).length, 1);
  assert.match(doc.body.textContent ?? '', /\[출처 2, 9\]/);
});

test('citationNumbers·rehypeGroupCitations — 묶음 주소와 hast 묶기', () => {
  assert.deepEqual(citationNumbers('#cite-3'), [3]);
  assert.deepEqual(citationNumbers('#cite-19,20'), [19, 20]);
  assert.equal(citationNumbers('#cite-'), null);
  assert.equal(citationNumbers('#cite-1,x'), null);
  assert.equal(citationNumbers('https://example.com'), null);

  const a = (n: number) => ({ type: 'element', tagName: 'a', properties: { href: `#cite-${n}` }, children: [{ type: 'text', value: String(n) }] });
  const tree = { type: 'root', children: [{ type: 'element', tagName: 'p', properties: {}, children: [{ type: 'text', value: '앞 ' }, a(1), a(2), { type: 'text', value: ' ' }, a(3)] }] };
  rehypeGroupCitations()(tree);
  const p = tree.children[0];
  assert.deepEqual(p.children.map((c) => ('properties' in c ? (c.properties as { href: string }).href : c.value)), ['앞 ', '#cite-1,2', ' ', '#cite-3']);
});

test('글자 원 — 첫 글자 대문자, 같은 도메인은 늘 같은 색', () => {
  assert.equal(sourceInitial('docs.vllm.ai'), 'D');
  assert.equal(sourceInitial('사내 규정'), '사');
  assert.equal(sourceMarkTone('arxiv.org'), sourceMarkTone('arxiv.org'));
  assert.ok(SOURCE_MARK_TONES.includes(sourceMarkTone('example.com')));
});

async function mount(content: string) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <Markdown content={content} sources={SOURCES} />
      </NextIntlClientProvider>,
    );
  });
  const pill = () => document.querySelector('button')!;
  const wrap = () => pill().parentElement!;
  const pointer = async (type: 'pointerover' | 'pointerout', pointerType: string, target: Element) => {
    await act(async () => {
      target.dispatchEvent(new dom.window.PointerEvent(type, { bubbles: true, pointerType, relatedTarget: document.body }));
    });
  };
  const wait = async (ms: number) => { await act(async () => { await new Promise((r) => setTimeout(r, ms)); }); };
  const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); }); };
  const dialog = () => document.querySelector('[role="dialog"]');
  return { dom, root, pill, wrap, pointer, wait, click, dialog };
}

test('미리보기 — 마우스를 올리면 열리고 벗어나면 닫힌다(터치 포인터는 올리기로 열지 않는다)', async () => {
  const p = await mount('근거 [출처 2].');
  await p.pointer('pointerover', 'touch', p.pill());
  await p.wait(CITATION_HOVER_OPEN_MS + 30);
  assert.equal(p.dialog(), null, '터치는 누르기로만 연다');

  await p.pointer('pointerover', 'mouse', p.pill());
  assert.equal(p.dialog(), null, '스쳐 지나가면 열지 않게 잠깐 기다린다');
  await p.wait(CITATION_HOVER_OPEN_MS + 30);
  assert.ok(p.dialog(), '올려 두면 열린다');
  assert.equal(p.pill().getAttribute('aria-expanded'), 'true');
  assert.equal(p.dialog()!.querySelector('[data-cite-title]')?.textContent, 'PagedAttention');

  await p.pointer('pointerout', 'mouse', p.pill());
  await p.wait(CITATION_HOVER_CLOSE_MS + 30);
  assert.equal(p.dialog(), null, '벗어나면 닫힌다');
  await act(async () => p.root.unmount());
});

test('미리보기 — 누르기(터치·키보드)는 종전처럼 열고 닫고, 누른 뒤에는 마우스가 벗어나도 남는다', async () => {
  const p = await mount('근거 [출처 1].');
  await p.click(p.pill());
  assert.ok(p.dialog());
  await p.pointer('pointerover', 'mouse', p.pill());
  await p.pointer('pointerout', 'mouse', p.pill());
  await p.wait(CITATION_HOVER_CLOSE_MS + 30);
  assert.ok(p.dialog(), '누른 미리보기는 남는다');
  await p.click(p.pill());
  assert.equal(p.dialog(), null);

  // Escape 로 닫힌다
  await p.click(p.pill());
  await act(async () => { document.dispatchEvent(new p.dom.window.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(p.dialog(), null);
  await act(async () => p.root.unmount());
});

test('묶음 미리보기 — 묶인 출처 목록(번호·제목·원문 열기 새 탭)', async () => {
  const p = await mount('근거 [출처 1, 2, 3].');
  await p.click(p.pill());
  const dialog = p.dialog()!;
  assert.equal(dialog.getAttribute('aria-label'), '출처 1, 2, 3 미리보기');
  const entries = [...dialog.querySelectorAll('[data-cite-n]')];
  assert.deepEqual(entries.map((e) => e.getAttribute('data-cite-n')), ['1', '2', '3']);
  assert.deepEqual(entries.map((e) => e.querySelector('[data-cite-domain]')?.textContent), ['docs.vllm.ai', 'arxiv.org', 'blog.vllm.ai']);
  for (const [i, e] of entries.entries()) {
    const link = e.querySelector('a')!;
    assert.equal(link.getAttribute('href'), SOURCES[i].url);
    assert.equal(link.getAttribute('target'), '_blank');
    assert.equal(link.getAttribute('rel'), 'noopener noreferrer');
  }
  await act(async () => p.root.unmount());
});
