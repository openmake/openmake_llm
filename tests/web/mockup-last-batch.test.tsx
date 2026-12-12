/**
 * 시안 마지막 묶음(재감사 3장 · 6장) — 작은 화면 조각을 하나씩 고정한다.
 *
 * - S3 인용 미리보기: 시안 .x-hc — 폭 320 · 안쪽 14 · 모서리 container · 팝오버 바탕(테두리 대신 그림자 고리), 제목 600 14/1.45,
 *   본문 13/1.55, "열기" 26px ghost(터치 44).
 * - AG7 산출물 행: 파일 이름과 폴더를 나누고 종류 아이콘을 고른다(outputFileParts).
 * - AG7 작업 지시 카드: 한 줄로 시작하는 입력(rows=1)이 내용에 따라 늘어나고, Shift+Enter 줄바꿈 · Enter 보내기 — 여러 줄 지시를 잃지 않는다.
 * - N6 머리 단추 줄: PageHeader actionsClassName 이 단추 줄에만 붙는다.
 * - N8 /compare 부제: 말줄임으로 자르지 않는다(머리 띠가 늘어난다).
 * - L15 토스트 아이콘: 원 없는 ✓ 15px.
 * - N1 중단 요청: 입력창 밖의 "중단"이 window 이벤트로 소켓 훅의 abort 에 닿는다.
 * - N2 빈 미리보기 판단: 본문이 오기 전에 끊긴 HTML 은 그릴 것이 없다(보수적으로 — 스크립트 · 글자 · 태그가 있으면 있다).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import type { SearchSourceRef } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';
import { SteeringInput, STEERING_CARD_MAX_HEIGHT_PX } from '../../apps/web/components/chat/steering-input';
import { PageFrame, PageHeader } from '../../apps/web/components/ui/primitives';
import { outputFileParts } from '../../apps/web/components/agent-tasks/task-model';
import { isPreviewBlank } from '../../apps/web/lib/artifact-render';
import { GENERATION_STOP_EVENT, onGenerationStopRequest, requestGenerationStop } from '../../apps/web/lib/generation-stop';

/** run-tests.mjs 가 저장소 루트를 cwd 로 준다 */
const src = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const classes = (el: Element | null | undefined) => new Set((el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));

function installDom(t: TestContext, url = 'http://localhost/') {
  const dom = new JSDOM('<div id="root"></div>', { url, pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event, CustomEvent: dom.window.CustomEvent,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  t.after(() => dom.window.close());
  return dom;
}

async function render(t: TestContext, dom: JSDOM, node: React.ReactNode) {
  const root = createRoot(dom.window.document.getElementById('root')!);
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>);
  });
  t.after(async () => { await act(async () => root.unmount()); });
  return root;
}

/* ── S3 인용 미리보기 ─────────────────────────────────────── */

const SOURCES: SearchSourceRef[] = [
  { n: 1, title: 'Automatic Prefix Caching — vLLM', url: 'https://docs.vllm.ai/en/latest/apc.html', snippet: '같은 앞부분의 KV 캐시 블록을 재사용한다.' },
];

test('S3 인용 미리보기 — 시안 .x-hc 치수(320 · 14 · container · 팝오버 바탕 · 그림자 고리), 제목 600 14/1.45, 본문 13/1.55, 열기 26(터치 44)', async (t) => {
  const dom = installDom(t);
  await render(t, dom, <Markdown content="근거 [출처 1]." sources={SOURCES} />);
  const pill = dom.window.document.querySelector('button')!;
  await act(async () => { pill.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
  const card = dom.window.document.querySelector('[role="dialog"] [data-cite-card]');
  assert.ok(card, '누르면 미리보기가 열린다');
  const box = classes(card);
  for (const c of ['w-80', 'p-3.5', 'rounded-[var(--radius-container)]', 'bg-[var(--color-background-popover)]', 'text-[13px]', '[[data-theme=dark]_&]:bg-surface-2']) {
    assert.ok(box.has(c), `상자: ${c}`);
  }
  assert.ok(![...box].some((c) => c === 'border' || c.startsWith('border-')), '테두리는 그림자 고리(--sh-pop)가 맡는다 — 선을 겹쳐 그리지 않는다');
  const title = classes(card!.querySelector('[data-cite-title]'));
  for (const c of ['text-[14px]', 'font-semibold', 'leading-[1.45]']) assert.ok(title.has(c), `제목: ${c}`);
  const snippet = classes(card!.querySelector('[data-cite-snippet]'));
  for (const c of ['text-[13px]', 'leading-[1.55]', 'line-clamp-3']) assert.ok(snippet.has(c), `본문: ${c}`);
  const open = card!.querySelector('a[data-cite-open]');
  assert.equal(open?.textContent?.trim(), ko.chat.citation.open);
  const openClasses = classes(open);
  for (const c of ['h-[26px]', 'text-[13px]', 'font-medium', '-ml-2', 'pointer-coarse:h-11']) assert.ok(openClasses.has(c), `열기: ${c}`);
  assert.equal(open?.getAttribute('target'), '_blank');
  assert.equal(open?.getAttribute('rel'), 'noopener noreferrer');
});

/* ── AG7 산출물 행 ───────────────────────────────────────── */

test('AG7 산출물 — 이름 · 폴더 · 종류를 나눈다(역슬래시 · 끝 슬래시 · 대문자 확장자)', () => {
  assert.deepEqual(outputFileParts('reports/2026/weekly.md'), { name: 'weekly.md', dir: 'reports/2026/', kind: 'text' });
  assert.deepEqual(outputFileParts('sales.CSV'), { name: 'sales.CSV', dir: '', kind: 'table' });
  assert.deepEqual(outputFileParts('out\\charts\\q4.png'), { name: 'q4.png', dir: 'out/charts/', kind: 'image' });
  assert.equal(outputFileParts('src/app.tsx').kind, 'code');
  assert.equal(outputFileParts('data/book.xlsx').kind, 'table');
  assert.equal(outputFileParts('README').kind, 'text', '확장자가 없으면 글');
  assert.equal(outputFileParts('dist/').name, 'dist', '끝 슬래시는 걷는다');
});

/* ── AG7 작업 지시 카드 ──────────────────────────────────── */

test('AG7 작업 지시 카드 — 한 줄로 시작해 늘어나는 입력, Shift+Enter 는 줄바꿈 · Enter 는 보내기(여러 줄 지시 유지)', async (t) => {
  const dom = installDom(t);
  const posts: Array<{ path: string; body: unknown }> = [];
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (init?.method === 'POST') posts.push({ path: pathname, body: JSON.parse(String(init.body)) });
    return Response.json({ success: true, data: {} });
  });
  await render(t, dom, <SteeringInput taskId="task-7" variant="card" />);
  const doc = dom.window.document;
  const card = doc.querySelector('[data-steering="card"]');
  assert.ok(card, '카드 모양');
  const heading = card!.querySelector('h2');
  assert.equal(heading?.textContent, ko.chat.steering.label, '카드 제목(시안 "작업 방향 지시")');
  const box = card!.querySelector('textarea')!;
  assert.equal(box.getAttribute('rows'), '1', '한 줄로 시작한다');
  assert.equal(box.getAttribute('aria-labelledby'), heading!.id, '제목이 입력의 이름');
  assert.ok(classes(box).has('min-h-9') && classes(box).has('max-h-40'), '36 에서 시작해 160 까지 늘어난다');
  assert.equal(STEERING_CARD_MAX_HEIGHT_PX, 160);
  assert.equal(box.getAttribute('placeholder'), ko.chat.steering.cardPlaceholder, '한 줄 칸의 안내는 짧은 예시(시안)');
  assert.ok(classes(box).has('placeholder:truncate'), '긴 번역도 안내 글은 한 줄 — 접힌 안내가 높이를 늘리지 않는다');
  assert.equal(box.style.height, '', '빈 입력은 재지 않는다(한 줄 36)');
  const send = card!.querySelector('button')!;
  assert.equal(send.getAttribute('aria-label'), ko.composer.send, '아이콘 단추에 이름');
  assert.ok(classes(send).has('pointer-coarse:h-11') && classes(send).has('pointer-coarse:min-w-11'), '터치 44');

  const type = async (value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(dom.window.HTMLTextAreaElement.prototype, 'value')!.set!.call(box, value);
      box.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
    });
  };
  const key = async (init: KeyboardEventInit) => {
    await act(async () => { box.dispatchEvent(new dom.window.KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })); });
  };
  await type('첫 줄');
  await key({ key: 'Enter', shiftKey: true });
  assert.equal(posts.length, 0, 'Shift+Enter 는 보내지 않는다(줄바꿈)');
  assert.ok(box.style.height !== '', '입력할 때 높이를 내용에 맞춘다');
  await type('첫 줄\n둘째 줄');
  await key({ key: 'Enter' });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.deepEqual(posts, [{ path: '/api/agent-tasks/task-7/steer', body: { message: '첫 줄\n둘째 줄' } }], '여러 줄 지시가 그대로 간다');
  assert.equal(box.value, '', '보낸 뒤 비운다');
  assert.equal(box.style.height, '', '비면 다시 한 줄');
});

test('AG7 작업 지시 — 채팅 안(inline) 모양은 그대로이고 이름만 더한다', () => {
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><SteeringInput taskId="t" /></NextIntlClientProvider>,
  );
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelector('[data-steering="card"]'), null);
  const box = doc.querySelector('textarea')!;
  assert.equal(box.getAttribute('rows'), '2', '채팅 안 입력은 두 줄 그대로');
  assert.equal(box.getAttribute('placeholder'), ko.chat.steering.placeholder, '채팅 안 입력은 키 안내 문구 그대로');
  assert.ok(box.getAttribute('aria-labelledby'));
  assert.equal(doc.querySelector('button')?.getAttribute('aria-label'), ko.composer.send);
});

/* ── N6 머리 단추 줄 ─────────────────────────────────────── */

test('N6 PageHeader actionsClassName — 단추 줄에만 붙고, 없으면 지금 모양 그대로', () => {
  // 단추 칸은 틀(PageFrame) 안 머리에서 그린다 — 에이전트 상세도 틀 안이다
  const markup = (node: React.ReactNode) => new JSDOM(renderToStaticMarkup(<PageFrame>{node}</PageFrame>)).window.document;
  const plain = markup(<PageHeader title="작업" actions={<button type="button">다시 시도</button>} />);
  assert.deepEqual([...classes(plain.querySelector('[data-page-actions]'))].sort(), ['flex', 'flex-wrap', 'gap-2', 'items-center', 'ml-auto']);
  const tuned = markup(<PageHeader title="작업" actions={<button type="button">다시 시도</button>} actionsClassName="max-sm:ml-0" />);
  const actions = classes(tuned.querySelector('[data-page-actions]'));
  assert.ok(actions.has('max-sm:ml-0') && actions.has('ml-auto'), '좁은 폭에서만 왼쪽 정렬');
});

test('N6 에이전트 상세 — 머리 단추 줄은 좁은 폭에서 왼쪽에서 시작한다', () => {
  assert.match(src('apps/web/components/agent-tasks/task-detail-screen.tsx'), /actionsClassName="max-sm:ml-0"/);
});

/* ── ST8 설정 카드 안쪽 ──────────────────────────────────── */

test('ST8 설정 카드 — 행 여백 좌우 18(테두리 안 17): 설정 화면의 모든 카드와 조직 카드', () => {
  const screen = src('apps/web/app/(workspace)/settings/settings-screen.tsx');
  assert.match(screen, /const FIELD_CARD_CONTENT = "px-\[17px\] py-0";/);
  assert.doesNotMatch(screen, /<CardContent className="py-0">/, '좌우 여백 없이 남은 카드가 없다');
  const org = src('apps/web/components/settings/organization-section.tsx');
  assert.match(org, /<CardHeader className="px-\[17px\]"/);
  assert.match(org, /<CardContent className="px-\[17px\] py-0"/);
});

/* ── N8 /compare 부제 ────────────────────────────────────── */

test('N8 /compare 부제 — 말줄임으로 자르지 않고 머리 띠가 늘어난다(넓은 폭 56 그대로)', () => {
  const page = src('apps/web/app/(workspace)/compare/page.tsx');
  const subtitle = page.match(/<p data-compare-subtitle="" className="([^"]+)"/);
  assert.ok(subtitle, '부제 줄');
  assert.ok(!subtitle![1].split(/\s+/).includes('truncate'), '부제를 말줄임으로 자르지 않는다');
  const header = page.match(/<header className="([^"]+)"/)![1].split(/\s+/);
  assert.ok(header.includes('min-h-14') && !header.includes('h-14'), '고정 56 대신 최소 56');
});

/* ── L15 토스트 아이콘 ───────────────────────────────────── */

test('L15 성공 토스트 — 원 없는 ✓ 15px(시안 I(\'check\', 15))', () => {
  const host = src('apps/web/components/toast-host.tsx');
  assert.match(host, /tone === "success" && <Check data-toast-icon="check" className="[^"]*h-\[15px\] w-\[15px\]/);
  assert.doesNotMatch(host, /CircleCheck/);
});

/* ── N1 중단 요청 ────────────────────────────────────────── */

test('N1 중단 요청 — window 이벤트 하나로 구독자를 부르고, 해제하면 부르지 않는다', (t) => {
  const dom = installDom(t);
  let calls = 0;
  const off = onGenerationStopRequest(() => { calls += 1; });
  requestGenerationStop();
  assert.equal(calls, 1);
  dom.window.dispatchEvent(new dom.window.Event(GENERATION_STOP_EVENT));
  assert.equal(calls, 2, '이름이 같은 이벤트면 같다');
  off();
  requestGenerationStop();
  assert.equal(calls, 2, '해제 뒤에는 부르지 않는다');
});

test('N1 소켓 훅 — 중단 요청을 입력창 중단과 같은 abort 로 잇는다', () => {
  assert.match(src('apps/web/lib/use-chat-socket.ts'), /useEffect\(\(\) => onGenerationStopRequest\(abort\), \[abort\]\);/);
});

/* ── N2 빈 미리보기 판단 ─────────────────────────────────── */

test('N2 빈 미리보기 — 본문이 오기 전에 끊긴 HTML 은 그릴 것이 없다', () => {
  const head = '<!doctype html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n<title>분기 매출</title>\n<style>\n:root { --bg: #fff; }\nbody { margin: 0;';
  assert.equal(isPreviewBlank('html', 'html', head), true, '닫히지 않은 style 까지만 받음');
  assert.equal(isPreviewBlank('html', 'html', `${head} }</style></head><body>`), true, '빈 body');
  assert.equal(isPreviewBlank('html', 'html', '<!doctype html><html><head><link rel="stylesheet" href="a.css"><!-- 곧 --></head><body><di'), true, '끝의 덜 온 태그');
  assert.equal(isPreviewBlank('html', 'html', ''), true);
  assert.equal(isPreviewBlank('code', 'html', '<!doctype html><html><head>'), true, 'code + html 펜스도 같다');
});

test('N2 빈 미리보기 — 보수적으로: 글자 · 태그 · 스크립트가 하나라도 있으면 그릴 것이 있다', () => {
  assert.equal(isPreviewBlank('html', 'html', '<!doctype html><body><p>첫 줄</p>'), false);
  assert.equal(isPreviewBlank('html', 'html', '<!doctype html><body>글자만'), false);
  assert.equal(isPreviewBlank('html', 'html', '<!doctype html><body><div class="chart"></div>'), false, '빈 태그라도 CSS 가 그릴 수 있다');
  assert.equal(isPreviewBlank('html', 'html', '<html><head><script>document.write("x")</script></head>'), false, '스크립트가 그릴 수 있다');
  assert.equal(isPreviewBlank('svg', null, '<svg viewBox="0 0 10 10"></svg>'), false, 'HTML 이 아닌 종류는 본문이 있으면 있다');
  assert.equal(isPreviewBlank('mermaid', null, '  \n'), true, '비었으면 없다');
});
