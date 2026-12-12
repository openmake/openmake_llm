/**
 * 답 본문 글자 · 표 · 인용 알약이 시안 v2(.x-prose · .x-cite)와 같은 모양이다(시안 맞춤 묶음 1 — D1 · D4 · D5 · D6 · G17).
 * - 단락: Astryx reset(@layer reset 의 `:where(p)`)이 단락에만 본문 크기(데스크톱 14/20 · 터치 16/24, 다크 굵기 400)를 직접 줘서
 *   같은 답 안에서 목록 · 표(15.5)와 단락만 달랐다. 마크다운 단락(본문 바로 아래 · 목록 항목 · 인용)은 크기 · 행간 · 굵기를 부모에서
 *   받는다 — 층 밖 규칙이라 reset 층을 이긴다. 답 안에 그려지는 카드의 <p> 는 고르지 않는다(제 유틸리티 크기를 지킨다).
 * - h3: 18px/1.4 · 자간 -.02em · 굵기 --fw-heading(라이트 600 · 다크 500).
 * - 표: 둥근 바깥 테두리는 가로 스크롤 상자에(넓은 표는 테두리 안에서 넘겨 본다), 칸은 가로줄만 · 머리 13px/500 옅은 색 · 여백 9/14 · 행간 1.75.
 * - 인용 알약: 22px · 12px/500 · 여백 0 8 0 4 · 글자 원 15px · 2px 올림 — 단락 · 목록 · 표 어디서나 같은 크기.
 * 사용자 말풍선(D2)은 chat-turn-activity.test.tsx 가 본다.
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
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';

const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** 줄 머리에서 시작하는 `head {` 규칙의 본문과, 그 자리가 어떤 블록(@layer · @media) 안인지 */
function rule(head: string): { body: string; depth: number } {
  // 선택자 목록의 뒷줄(`a,\nhead {`)은 단독 규칙이 아니다 — 앞 글자가 `,` 인 자리는 건너뛴다
  let at = css.indexOf(`\n${head} {\n`);
  while (at > 0 && css[at - 1] === ',') at = css.indexOf(`\n${head} {\n`, at + 1);
  assert.ok(at >= 0, `${head} 규칙 없음`);
  let depth = 0;
  for (let i = 0; i < at; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') depth--;
  }
  const open = css.indexOf('{', at);
  return { body: css.slice(open + 1, css.indexOf('}', open)), depth };
}
const decl = (body: string, prop: string) => body.match(new RegExp(`(?:^|[;{\\s])${prop}\\s*:\\s*([^;]+);`))?.[1].trim();

const SOURCES: SearchSourceRef[] = [
  { n: 1, title: 'Automatic Prefix Caching — vLLM', url: 'https://docs.vllm.ai/en/latest/apc.html', snippet: '' },
];
const render = (content: string, sources?: SearchSourceRef[]) =>
  new JSDOM(
    renderToStaticMarkup(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <Markdown content={content} sources={sources} />
      </NextIntlClientProvider>,
    ),
  ).window.document;
const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/);

test('마크다운 단락(본문 · 목록 항목 · 인용)은 글자 크기 · 행간 · 굵기를 부모에서 받는다 — 층 밖 규칙이라 Astryx reset 층을 이긴다', () => {
  const { body, depth } = rule('.prose-chat > p,\n.prose-chat li > p,\n.prose-chat blockquote > p');
  assert.equal(depth, 0, '@layer · @media 안이면 reset 층의 `:where(p)` 를 못 이기거나 일부 화면에서만 맞는다');
  assert.equal(decl(body, 'font-size'), 'inherit');
  assert.equal(decl(body, 'line-height'), 'inherit');
  assert.equal(decl(body, 'font-weight'), 'inherit', '다크 본문 굵기 300(--fw-body)을 받는다 — reset 은 400 을 준다');
  // 답 본문 자체가 15.5/1.75 · 본문 굵기를 갖는다(부모에서 받는 값의 출처)
  const root = rule('.prose-chat').body;
  assert.equal(decl(root, 'font-size'), 'var(--text-prose-size)');
  assert.equal(decl(root, 'line-height'), 'var(--text-prose-leading)');
});

test('마크다운이 만드는 단락은 위 세 자리 중 하나다 — 본문 바로 아래 · 느슨한 목록 항목 · 인용', () => {
  const doc = render('첫 단락\n\n1. 항목\n\n   항목 안 단락\n\n2. 둘째\n\n> 인용 단락');
  const ps = [...doc.querySelectorAll('.prose-chat p')];
  assert.ok(ps.length >= 4);
  for (const p of ps) {
    const parent = p.parentElement!;
    assert.ok(
      parent.classList.contains('prose-chat') || parent.tagName === 'LI' || parent.tagName === 'BLOCKQUOTE',
      `단락의 부모가 ${parent.tagName}.${parent.className} — 단락 규칙이 닿지 않는다`,
    );
  }
});

test('단락 간격 12px · 굵게 600 · 본문 자간 -0.003em(시안 .x-prose > * + * · strong · .x-app)', () => {
  assert.equal(decl(rule('.prose-chat p').body, 'margin'), '0.75rem 0');
  assert.equal(decl(rule('.prose-chat strong').body, 'font-weight'), '600');
  assert.equal(decl(rule('.prose-chat').body, 'letter-spacing'), '-0.003em');
});

test('코드 블록 본문 여백은 위아래 12 · 좌우 14(시안 .x-code pre) — 머리 36 은 그대로', () => {
  const doc = render('```ts\nconst a = 1;\n```');
  const block = doc.querySelector('[data-code-block]')!;
  const pre = block.querySelector('pre')!;
  for (const c of ['px-3.5', 'py-3']) assert.ok(classes(pre).includes(c), `pre 에 ${c} 없음: ${pre.className}`);
  assert.equal(classes(pre).includes('p-3.5'), false, '위아래 14 면 시안보다 4px 크다');
  assert.ok(classes(block.firstElementChild).includes('h-9'), '머리 줄 36px');
});

test('h3 는 18px/1.4 · 자간 -.02em · 굵기 --fw-heading(다크 500)', () => {
  const { body } = rule('.prose-chat h3');
  assert.equal(decl(body, 'font-size'), '1.125rem');
  assert.equal(decl(body, 'line-height'), '1.4');
  assert.equal(decl(body, 'letter-spacing'), '-0.02em');
  assert.equal(decl(body, 'font-weight'), 'var(--fw-heading)');
});

test('표 칸은 가로줄만 — 머리 13px/500 옅은 색 · 바탕 surface-2, 칸 여백 9/14, 세로줄 없음', () => {
  const cell = rule('.prose-chat table th,\n.prose-chat table td').body;
  assert.equal(decl(cell, 'padding'), '9px 14px');
  assert.equal(decl(cell, 'border'), undefined, '칸마다 네 변을 그으면 세로줄이 생긴다');
  const th = rule('.prose-chat table th').body;
  assert.equal(decl(th, 'font-size'), '0.8125rem');
  assert.equal(decl(th, 'font-weight'), '500');
  assert.equal(decl(th, 'color'), 'var(--muted)');
  assert.equal(decl(th, 'background'), 'var(--surface-2)');
  const td = rule('.prose-chat table td').body;
  assert.equal(decl(td, 'border-top'), '1px solid var(--border)');
  assert.equal(/border(-left|-right)?\s*:/.test(td), false, '본문 칸은 위 선 하나만');
});

test('표 칸 안 한글은 낱말 단위로만 꺾는다(keep-all) — 최소 폭을 한 글자로 만드는 anywhere · break-all 은 칸에 닿지 않는다', () => {
  // 넓은 표가 넘치면 표 자동 배치는 열마다 최소 폭을 준다. 기본 줄바꿈이면 한글 첫 열이 "서/울/특/별/시" 로 눌린다.
  const cell = rule('.prose-chat table th,\n.prose-chat table td').body;
  assert.equal(decl(cell, 'word-break'), 'keep-all');
  // overflow-wrap: anywhere · word-break: break-all 은 최소 폭 계산에 들어가 넘치는 표의 모든 열(숫자 · 머리 포함)을 한 글자 폭으로 누른다.
  // 두 속성은 상속되므로 칸 규칙뿐 아니라 .prose-chat 의 어느 규칙에도 두지 않는다.
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, sel]) => sel.includes('.prose-chat'));
  assert.ok(rules.length > 10);
  for (const [, sel, body] of rules) {
    assert.notEqual(decl(body, 'overflow-wrap'), 'anywhere', `${sel.trim()} 에 overflow-wrap: anywhere`);
    assert.notEqual(decl(body, 'word-wrap'), 'anywhere', `${sel.trim()} 에 word-wrap: anywhere`);
    assert.notEqual(decl(body, 'word-break'), 'break-all', `${sel.trim()} 에 word-break: break-all`);
  }
  const doc = render('| 지역 | 1월 |\n|---|---|\n| 서울특별시 | 1,204 |');
  const table = doc.querySelector('.prose-chat table')!;
  for (const el of [table.parentElement!, table, doc.querySelector('.prose-chat')!]) {
    const bad = classes(el).filter((c) => /^(wrap-anywhere|break-all)$|overflow-wrap:anywhere|word-break:break-all/.test(c));
    assert.deepEqual(bad, [], `${el.tagName} 에 ${bad.join(' ')}`);
  }
});

test('표는 둥근 테두리 상자 안에서 가로로 넘긴다 — 칸 사이 간격 없는 separate 표, 행간 1.75', () => {
  const doc = render('| 상황 | 첫 토큰 지연 |\n|---|---|\n| 긴 공통 프롬프트 | 크게 줄어듦 |');
  const table = doc.querySelector('.prose-chat table')!;
  const box = table.parentElement!;
  for (const c of ['overflow-x-auto', 'rounded-lg', 'border', 'border-border']) assert.ok(classes(box).includes(c), `상자에 ${c} 없음: ${box.className}`);
  for (const c of ['w-full', 'border-separate', 'border-spacing-0', 'text-sm', 'leading-[var(--text-prose-leading)]']) assert.ok(classes(table).includes(c), `표에 ${c} 없음: ${table.className}`);
  assert.equal(classes(table).includes('border-collapse'), false, 'collapse 면 둥근 상자 안에서 칸 선이 겹친다');
});

test('인용 알약은 22px · 12px/500 · 여백 0 8 0 4 · 글자 원 15px(간격 5) · 2px 올림 — 감싼 글자 크기를 따르지 않는다', () => {
  const doc = render('같은 앞부분을 다시 쓰는 기능이에요 [출처 1].\n\n- 목록 안 인용 [출처 1]', SOURCES);
  const pills = [...doc.querySelectorAll('.prose-chat button[aria-controls]')];
  assert.equal(pills.length, 2);
  for (const pill of pills) {
    for (const c of ['h-[22px]', 'text-[12px]', 'font-medium', 'leading-none', 'pl-1', 'pr-2', 'align-[2px]', 'rounded-full', 'bg-surface-2']) {
      assert.ok(classes(pill).includes(c), `알약에 ${c} 없음: ${pill.className}`);
    }
    assert.equal(classes(pill).some((c) => /\d(\.\d+)?em\]$/.test(c) && /^(h|text|pl|pr|align)-/.test(c)), false, `em 단위면 단락 · 목록 · 표마다 크기가 달라진다: ${pill.className}`);
    const mark = pill.querySelector('[data-initial]');
    for (const c of ['size-[15px]', 'mr-[5px]']) assert.ok(classes(mark).includes(c), `글자 원에 ${c} 없음: ${mark?.className}`);
  }
});
