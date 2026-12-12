/**
 * 다크 바탕 세 곳(시안 v2 — 감사 G14 · G15 · G16). 라이트 바탕은 그대로이고 다크에서만 바뀐다.
 * - 입력창: 다크 바탕 surface-2(시안 .x-comp 다크) — 생성 중 테두리 빛의 덮개도 같은 바탕이어야 가운데가 비지 않는다.
 * - 빈 화면 제안 카드: 다크 바탕 surface-2 60%(.x-sug 다크), 아이콘 바탕 surface-3. 다크 hover 는 surface-2 로 밝힌다
 *   (라이트 hover 의 surface 는 다크에서 카드보다 어두워 눌린 것처럼 보인다).
 * - 답 코드 블록: 바탕 토큰 --code-block-bg(라이트 surface-2 · 다크 #0a0c10, .x-code).
 * - 답 표 머리: 다크 바탕 surface(.x-prose th 다크).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';
import { EmptyHero } from '../../apps/web/components/chat/empty-hero';
import { withComposer } from './composer-socket-harness';

const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
/** 줄 머리에서 시작하는 `head {` 블록의 본문(선택자 목록의 뒷줄은 건너뜀) */
function block(head: string): string {
  let at = css.indexOf(`\n${head} {\n`);
  while (at > 0 && css[at - 1] === ',') at = css.indexOf(`\n${head} {\n`, at + 1);
  assert.ok(at >= 0, `${head} 블록 없음`);
  const open = css.indexOf('{', at);
  return css.slice(open + 1, css.indexOf('\n}', open));
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop.replace(/[-]/g, '\\-')}\\s*:\\s*([^;]+);`))?.[1].trim();
const classes = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);
const DARK = '[[data-theme=dark]_&]:';

test('코드 블록 바탕 토큰 — 라이트 surface-2 그대로 · 다크 #0a0c10, 유틸리티 bg-code-block 으로 노출', () => {
  assert.equal(decl(block(':root'), '--code-block-bg'), 'var(--surface-2)');
  assert.equal(decl(block('[data-theme="dark"]'), '--code-block-bg'), '#0a0c10');
  assert.equal(decl(block('@theme inline'), '--color-code-block'), 'var(--code-block-bg)');
});

test('답 코드 블록은 bg-code-block 바탕이다(surface-2 를 직접 쓰지 않는다)', () => {
  const doc = new JSDOM(renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
      <Markdown content={'```ts\nconst a = 1;\n```'} />
    </NextIntlClientProvider>,
  )).window.document;
  const block = doc.querySelector('[data-code-block]');
  assert.ok(classes(block).includes('bg-code-block'), `코드 블록 바탕: ${block?.className}`);
  assert.equal(classes(block).includes('bg-surface-2'), false);
});

test('표 머리 — 라이트 surface-2 그대로, 다크만 surface', () => {
  assert.equal(decl(block('.prose-chat table th'), 'background'), 'var(--surface-2)');
  assert.equal(decl(block('[data-theme="dark"] .prose-chat table th'), 'background'), 'var(--surface)');
});

test('빈 화면 제안 카드 — 라이트 surface 70% 그대로, 다크 surface-2 60% · hover surface-2 · 아이콘 surface-3', () => {
  const doc = new JSDOM(renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
      <EmptyHero />
    </NextIntlClientProvider>,
  )).window.document;
  const cards = [...doc.querySelectorAll('[class*="md:grid-cols-4"] > *')];
  assert.ok(cards.length >= 4, `제안 카드 ${cards.length}개`);
  for (const card of cards) {
    const c = classes(card);
    // 테두리는 안쪽 1px 고리(시안 .x-sug inset box-shadow — 묶음 8)로 그린다. 바탕 계약은 그대로
    for (const k of ['bg-surface/70', 'hover:bg-surface', 'inset-ring', 'inset-ring-border', `${DARK}bg-surface-2/60`, `${DARK}hover:bg-surface-2`]) assert.ok(c.includes(k), `카드에 ${k} 없음: ${card.className}`);
    const icon = card.querySelector('svg');
    for (const k of ['bg-surface-2', `${DARK}bg-surface-3`]) assert.ok(classes(icon).includes(k), `아이콘에 ${k} 없음: ${icon?.getAttribute('class')}`);
  }
});

test('입력창 — 라이트 bg-surface 그대로, 다크 surface-2. 생성 중 테두리 빛의 덮개도 같은 바탕', async () => {
  await withComposer(async (h) => {
    const root = h.textarea().closest('[class*="z-30"]');
    assert.ok(root, '입력창 바깥 상자를 못 찾음');
    for (const k of ['bg-surface', `${DARK}bg-surface-2`]) assert.ok(classes(root).includes(k), `입력창에 ${k} 없음: ${root?.className}`);
    await h.type('다크 입력창 시험');
    await h.send();
    const cover = [...root!.querySelectorAll('span')].find((s) => classes(s).includes('inset-[1.5px]'));
    assert.ok(cover, '생성 중 덮개가 없다(보내기 뒤 생성 중이어야 한다)');
    for (const k of ['bg-surface', `${DARK}bg-surface-2`]) assert.ok(classes(cover).includes(k), `덮개에 ${k} 없음: ${cover?.className}`);
  });
});
