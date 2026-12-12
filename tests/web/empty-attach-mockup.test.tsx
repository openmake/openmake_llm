/**
 * 시안 맞춤 묶음 8 — 빈 화면 · 첨부(design/web-app-mockup assets/v2 app.css · ui.js).
 *
 * - 첨부(E15): 파일은 높이 44 카드(모서리 12, 바탕 surface-2 · 다크 surface-3) — 32 파일 칸(PDF 는 빨강) · 이름 13px ·
 *   둘째 줄 "형식 · 크기" 12px · 지우기 ×. 그림은 같은 높이 44 썸네일. 지우기 단추는 터치에서 누르는 영역만 44.
 * - 빠른 시작(E10 · E16): 모서리 12 · 안쪽 1px 고리 · 여백 12/14/13 · 아이콘 칸 모서리 8 · 설명 13/1.4. 모바일은 아이콘 28 · 여백 10/14/10/12.
 * - 세로 배치(E2): 입력창 → 카드 16(감싸개 아래 18 에서 2 겹침), 제목 아래 30, 빈 화면 무대 아래 56 · 인사 위 16(시안 아래 40 과 같은 가운데).
 * - 이어서 하기(E11): 머리 13/500 본문 서체(전역 h3 규칙을 ! 로 이긴다) · "모두 보기" 24(터치 44) 13/500 fg-2 · 카드 모서리 12.
 * - 모드 메뉴(E14): 폭 300, 입력창 왼쪽에서 44, 가로채기 모드는 딥 리서치 → 토론.
 * JSDOM 은 배치를 계산하지 않으므로 실제 치수는 Playwright 로 쟀다(보고서 mockup-empty.md) — 여기서는 그 치수를 만드는 클래스 계약을 고정한다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { WEB_CHAT_MODES } from '../../apps/web/addons/registry';
import { ChatStage } from '../../apps/web/components/chat/chat-stage';
import { ComposerAttachments, fileKindLabel, fileMetaLine } from '../../apps/web/components/chat/composer-attachments';
import { conversationsQueryKey, type ConversationRow } from '../../apps/web/lib/conversations-query';
import { formatSize } from '../../apps/web/lib/install-plan';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { FakeWebSocket, removeLabel, withComposer } from './composer-socket-harness';
import { mount, ok, type View } from './install-harness';

const classes = (el: Element | null | undefined) => new Set((el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
const hasAll = (el: Element | null | undefined, list: string[], what: string) => {
  assert.ok(el, `${what}: 요소가 있다`);
  const c = classes(el);
  for (const x of list) assert.ok(c.has(x), `${what}: ${x} — 지금 "${el!.getAttribute('class')}"`);
};
const hasNone = (el: Element | null | undefined, list: string[], what: string) => {
  const c = classes(el);
  for (const x of list) assert.ok(!c.has(x), `${what}: ${x} 가 없어야 한다`);
};
const MB = 1024 * 1024;

test('파일 카드 둘째 줄 — 확장자(대문자) · 크기, 모르는 것은 빼고 둘 다 모르면 빈 글자', () => {
  assert.equal(fileKindLabel('2026-Q3-실적.pdf'), 'PDF');
  assert.equal(fileKindLabel('archive.tar.gz'), 'GZ');
  assert.equal(fileKindLabel('README'), '');
  assert.equal(fileKindLabel('.env'), '', '점으로 시작하는 이름은 확장자가 아니다');
  assert.equal(fileKindLabel('끝에점.'), '');
  assert.equal(fileMetaLine({ name: '2026-Q3-실적.pdf', size: 2.4 * MB }), `PDF · ${formatSize(2.4 * MB)}`);
  assert.equal(fileMetaLine({ name: '2026-Q3-실적.pdf' }), 'PDF');
  assert.equal(fileMetaLine({ name: 'Makefile', size: 512 }), formatSize(512));
  assert.equal(fileMetaLine({ name: 'Makefile' }), '');
});

test('첨부 줄 — 파일은 44 카드(파일 칸 · 이름 · 형식 · 크기 · ×), 그림은 44 썸네일, 지우기는 누른 것만 지운다', async () => {
  const removed: string[] = [];
  const view = await mount(
    <ComposerAttachments
      images={[{ id: 'i1', name: '화면.png', dataUrl: 'data:image/png;base64,AAAA' }]}
      files={[
        { id: 'f1', name: '2026-Q3-실적.pdf', size: 2.4 * MB },
        { id: 'f2', name: 'sales.xlsx', size: 52_000 },
        { id: 'f3', name: 'notes.txt', size: 900, truncated: true },
      ]}
      onRemoveImage={(id) => removed.push(`img:${id}`)}
      onRemoveFile={(id) => removed.push(`file:${id}`)}
    />,
  );
  try {
    const doc = view.window.document;
    const row = doc.querySelector('[data-composer-attachments]');
    // 줄 — 입력창 안쪽 14(좁은 폭 10)에서 시작, 카드 사이 8, 아래 입력칸 위 여백 중 4 를 겹친다
    hasAll(row, ['-mb-1', 'flex', 'flex-wrap', 'items-center', 'gap-2', 'px-2.5', 'pt-2.5', 'sm:px-3.5', 'sm:pt-3.5'], '첨부 줄');

    const cards = [...doc.querySelectorAll('[data-composer-file]')];
    assert.equal(cards.length, 3);
    for (const card of cards) {
      hasAll(card, ['h-11', 'rounded-lg', 'bg-surface-2', '[[data-theme=dark]_&]:bg-surface-3', 'px-1.5', 'gap-2', 'text-[13px]', 'max-w-60'], '파일 카드');
      hasNone(card, ['border', 'rounded-md', 'text-xs', 'py-1'], '종전 알약 모양');
    }
    assert.ok(cards[0].textContent?.includes('2026-Q3-실적.pdf'));
    assert.ok(cards[0].textContent?.includes(`PDF · ${formatSize(2.4 * MB)}`), '둘째 줄 형식 · 크기');
    assert.ok(cards[1].textContent?.includes(`XLSX · ${formatSize(52_000)}`));
    // 파일 칸 — PDF 는 시안의 빨강, 다른 형식은 중립
    const tile = (card: Element) => card.querySelector('span[aria-hidden]');
    hasAll(tile(cards[0]), ['h-8', 'w-8', 'rounded-md', 'bg-danger-soft', 'text-[var(--color-text-error)]'], 'PDF 파일 칸');
    hasAll(tile(cards[1]), ['h-8', 'w-8', 'rounded-md', 'bg-surface-3', 'text-muted'], '표 파일 칸');
    // 잘린 글 파일 표시는 그대로 남는다
    assert.ok(cards[2].querySelector(`svg[aria-label="${ko.composer.attachTruncated.replace('{name}', 'notes.txt')}"]`), '잘림 표시');
    assert.equal(cards[2].getAttribute('title'), ko.composer.attachTruncated.replace('{name}', 'notes.txt'));

    // 지우기 × — 보이는 크기 24(size-*: 전역 터치 규칙 button.h-6 → 36 을 피한다), 터치는 ::before 로 누르는 영역 44
    const fileX = doc.querySelector<HTMLButtonElement>(`button[aria-label="${removeLabel('2026-Q3-실적.pdf')}"]`)!;
    hasAll(fileX, ['relative', 'size-6', 'pointer-coarse:before:absolute', 'pointer-coarse:before:h-11', 'pointer-coarse:before:w-11'], '파일 ×');
    hasNone(fileX, ['h-6', 'w-6'], '파일 ×');
    assert.equal(fileX.getAttribute('type'), 'button');

    // 그림 — 44 정사각, × 는 썸네일 위에 떠 있다(absolute). relative 가 섞이면 × 가 흐름에 들어가 썸네일을 누른다
    const imgX = doc.querySelector<HTMLButtonElement>(`button[aria-label="${removeLabel('화면.png')}"]`)!;
    hasAll(imgX.parentElement, ['relative', 'h-11', 'w-11', 'shrink-0'], '그림 칸');
    hasAll(imgX, ['absolute', 'right-1', 'top-1', 'size-5', 'pointer-coarse:before:h-11'], '그림 ×');
    hasNone(imgX, ['relative'], '그림 ×');
    hasAll(doc.querySelector('img[alt="화면.png"]')?.parentElement, ['h-full', 'w-full', 'overflow-hidden', 'rounded-lg'], '그림 틀');

    await view.click(fileX);
    await view.click(imgX);
    assert.deepEqual(removed, ['file:f1', 'img:i1']);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
  }
});

test('첨부가 없으면 첨부 줄을 그리지 않는다', async () => {
  const view = await mount(<ComposerAttachments images={[]} files={[]} onRemoveImage={() => {}} onRemoveFile={() => {}} />);
  try {
    assert.equal(view.window.document.querySelector('[data-composer-attachments]'), null);
  } finally {
    await view.cleanup();
  }
});

test('입력창 — 붙인 파일이 카드로 보이고(형식 · 크기), × 로 지우면 보내는 첨부에서도 빠진다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.attach(h.file('report.pdf', '%PDF-1.4', 'application/pdf'), h.file('notes.txt', '회의록', 'text/plain'));
    const cards = () => [...h.view.window.document.querySelectorAll('[data-composer-file]')];
    assert.equal(cards().length, 2);
    assert.ok(cards()[0].textContent?.includes(`PDF · ${formatSize(8)}`), cards()[0].textContent ?? '');
    assert.ok(cards()[1].textContent?.includes('TXT · '), cards()[1].textContent ?? '');
    await h.view.click(h.view.window.document.querySelector(`button[aria-label="${removeLabel('report.pdf')}"]`)!);
    assert.deepEqual(h.chips(), [removeLabel('notes.txt')]);
    await h.type('바로 가는 질문');
    await h.send();
    const files = h.ws().chats()[0].files as { name: string }[];
    assert.deepEqual(files.map((f) => f.name), ['notes.txt']);
  });
});

async function withStage(fn: (view: View) => Promise<void>, rows?: ConversationRow[]) {
  const originalWebSocket = globalThis.WebSocket;
  const originalFileReader = (globalThis as { FileReader?: unknown }).FileReader;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  FakeWebSocket.all = [];
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/'), configurable: true });
  useAppStore.getState().clearChat();
  useAppStore.setState({ inputDraft: '', followupQueue: [], agentTaskMode: false, activeChatMode: null, auth: { currentUser: null, isGuestMode: true } });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  if (rows) client.setQueryData(conversationsQueryKey(null), rows);
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  try {
    const view = await mount(
      <AppRouterContext.Provider value={router as never}>
        <PathnameContext.Provider value="/">
          <QueryClientProvider client={client}>
            <ChatStage />
          </QueryClientProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }) },
    );
    Object.assign(globalThis, { FileReader: view.window.FileReader });
    view.window.HTMLElement.prototype.scrollIntoView ??= () => {};
    try {
      await fn(view);
    } finally {
      await view.cleanup();
    }
  } finally {
    client.clear();
    useAppStore.getState().clearChat();
    globalThis.WebSocket = originalWebSocket;
    Object.assign(globalThis, { FileReader: originalFileReader });
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else Reflect.deleteProperty(globalThis, 'location');
  }
}

test('빈 화면 — 세로 배치 · 빠른 시작 카드 · 이어서 하기가 시안 치수를 만드는 클래스', async () => {
  const at = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  await withStage(async (view) => {
    const doc = view.window.document;
    const stage = doc.querySelector('[data-chat-stage]');
    // 무대 아래 56 — 시안 .x-hero 아래 40 + 인사 위 16 을 맞바꿔 세로 가운데가 시안과 같은 자리
    hasAll(stage, ['md:justify-center-safe', 'md:pb-14'], '빈 화면 무대');
    hasAll(doc.querySelector('h2')?.parentElement, ['md:pt-4', 'md:pb-7.5', 'pt-10', 'pb-6'], '인사 · 제목 덩어리(좁은 폭은 종전)');

    const quick = doc.querySelector('[data-testid="quick-starts"]');
    hasAll(quick, ['md:-mt-0.5', 'md:pb-0', 'md:grid', 'md:grid-cols-4', 'md:gap-2.5'], '빠른 시작 줄');
    hasNone(quick, ['md:pt-4'], '빠른 시작 줄 — 입력창 감싸개 아래 18 에 더하던 16');
    const cards = [...quick!.querySelectorAll('button')];
    assert.equal(cards.length, 4);
    for (const card of cards) {
      hasAll(card, ['min-h-14', 'rounded-lg', 'inset-ring', 'inset-ring-border', 'hover:inset-ring-border-strong', 'py-2.5', 'pl-3', 'pr-3.5',
        'md:px-3.5', 'md:pt-3', 'md:pb-3.25', 'md:gap-2.75', '[[data-theme=dark]_&]:bg-surface-2/60'], '빠른 시작 카드');
      hasNone(card, ['rounded-xl', 'border', 'border-border', 'md:py-3', 'md:gap-2'], '빠른 시작 카드 — 종전 모양');
      hasAll(card.querySelector('svg'), ['rounded-md', 'p-1.25', 'md:p-1.5', 'h-[18px]', 'w-[18px]'], '아이콘 칸');
      const [label, desc] = [...card.querySelectorAll('span > span')];
      hasAll(label, ['leading-[1.45]'], '카드 이름');
      hasAll(desc, ['text-[13px]', 'leading-[1.4]', 'mt-px', 'md:mt-0.75', 'max-md:truncate', 'text-muted'], '카드 설명');
      hasNone(desc, ['text-xs', 'leading-snug'], '카드 설명 — 종전 12px');
    }

    const recent = doc.querySelector('[data-testid="recent-work"]');
    hasAll(recent, ['pt-8.5', 'md:block', 'hidden'], '이어서 하기');
    hasNone(recent, ['pb-8', 'pt-8'], '이어서 하기 — 아래 여백은 무대가 맡는다');
    hasAll(recent!.querySelector('h3'), ['font-sans!', 'font-medium!', 'tracking-normal!', 'text-[13px]', 'leading-[1.45]', 'text-fg-2'], '이어서 하기 머리');
    const all = recent!.querySelector('a[href="/history"]');
    hasAll(all, ['min-h-6', 'pointer-coarse:min-h-11', 'px-2.5', 'gap-1.5', 'rounded-md', 'text-[13px]', 'font-medium', 'text-fg-2'], '모두 보기');
    hasNone(all, ['min-h-8', 'text-sm', 'text-muted'], '모두 보기 — 종전');
    hasAll(all!.querySelector('svg'), ['h-[13px]', 'w-[13px]'], '모두 보기 화살표');
    const card = recent!.querySelector('li button');
    hasAll(card, ['rounded-lg', 'inset-ring', 'inset-ring-border', 'px-3.5', 'py-3', 'gap-2'], '이어서 하기 카드');
    hasNone(card, ['rounded-xl', 'border'], '이어서 하기 카드 — 종전');
    assert.deepEqual(view.intlErrors, []);

    // 대화가 시작되면 무대의 빈 화면 여백은 사라진다
    await view.settle();
    useAppStore.setState({ chatHistory: [{ role: 'user', content: '안녕' }] as never });
    await view.settle(10);
    assert.equal(doc.querySelector('[data-chat-stage]')?.getAttribute('data-chat-stage'), 'conversation');
    hasNone(doc.querySelector('[data-chat-stage]'), ['md:pb-14', 'md:justify-center-safe'], '대화 중 무대');
  }, [{ id: 's1', title: 'vLLM 프리픽스 캐싱 정리', updatedAt: at } as ConversationRow]);
});

test('모드 메뉴 — 폭 300 · 입력창 왼쪽에서 44(좁은 폭은 입력창 폭), 가로채기 모드는 딥 리서치 → 토론', async () => {
  // 확장점의 자리 값 — Base 토글(생각 20 · 에이전트 50) 사이, 딥 리서치가 앞
  const order = (id: string) => WEB_CHAT_MODES.find((m) => m.id === id)!.toggleOrder;
  assert.ok(order('deep-research') < order('discussion'), '딥 리서치 → 토론');
  for (const m of WEB_CHAT_MODES) assert.ok(m.toggleOrder > 20 && m.toggleOrder < 50, `${m.id} 는 생각 · 에이전트 사이`);

  useAppStore.setState({ thinkingEnabled: false, agentTaskMode: false, activeChatMode: null });
  await withComposer(async (h) => {
    const doc = h.view.window.document;
    await h.view.click(doc.querySelector(`button[aria-label="${ko.composer.modeSelect}"]`)!);
    const panel = doc.querySelector('[role="dialog"]');
    hasAll(panel, ['left-0', 'right-0', 'sm:left-11', 'sm:right-auto', 'sm:w-75'], '모드 메뉴');
    hasNone(panel, ['sm:w-[22rem]'], '모드 메뉴 — 종전 352');
    const labels = [...panel!.querySelectorAll('[data-mode-item]')].map((b) => b.textContent);
    assert.deepEqual(labels, [ko.composer.toggle.thinking, ko.composer.toggle.agent, ko.composer.toggle.deepResearch, ko.composer.toggle.discussion]);
  });
});

test('소스 계약 — 빈 화면 무대 여백은 넓은 폭 빈 화면에서만', () => {
  const src = readFileSync(join(process.cwd(), 'apps/web/components/chat/chat-stage.tsx'), 'utf8');
  assert.match(src, /empty && "overflow-y-auto overflow-x-hidden md:justify-center-safe md:pb-14"/);
});
