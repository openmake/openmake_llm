/**
 * 채팅 무대(ChatStage) — 새 대화의 빈 화면(인사·가운데 입력창·빠른 시작·이어서 하기)과 대화 중 배치가 바뀌어도
 * 입력창(Composer)은 다시 마운트되지 않는다: 같은 textarea 노드·쓰던 글·첨부·소켓이 그대로다.
 * 다시 마운트하면 소켓이 새로 열리고 임시 저장·첨부가 사라진다(시안 01 "새 대화 · 빈 상태").
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ChatStage } from '../../apps/web/components/chat/chat-stage';
import { recentConversations } from '../../apps/web/components/chat/recent-work';
import { dayPartOf } from '../../apps/web/components/chat/empty-hero';
import { conversationsQueryKey, type ConversationRow } from '../../apps/web/lib/conversations-query';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { formatRelative } from '../../apps/web/lib/date-format';
import { FakeWebSocket, removeLabel } from './composer-socket-harness';
import { mount, ok, type Routes, type View } from './install-harness';

const HOUR = 60 * 60 * 1000;

async function withStage(fn: (view: View, client: QueryClient) => Promise<void>, { routes = {}, rows }: { routes?: Routes; rows?: ConversationRow[] } = {}) {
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
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }), ...routes },
    );
    Object.assign(globalThis, { FileReader: view.window.FileReader });
    view.window.HTMLElement.prototype.scrollIntoView ??= () => {};
    try {
      await fn(view, client);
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

const stage = (view: View) => view.window.document.querySelector('[data-chat-stage]')!;
const quickStarts = (view: View) => view.window.document.querySelector('[data-testid="quick-starts"]');
const recentWork = (view: View) => view.window.document.querySelector('[data-testid="recent-work"]');
const chips = (view: View) => [...view.window.document.querySelectorAll('button[aria-label$=" 첨부 제거"]')].map((b) => b.getAttribute('aria-label'));

test('빈 화면 ↔ 대화 중 — 입력창은 같은 노드로 남고 쓰던 글·첨부·소켓이 이어진다', async () => {
  await withStage(async (view) => {
    const doc = view.window.document;
    assert.equal(stage(view).getAttribute('data-chat-stage'), 'empty');
    assert.ok(quickStarts(view), '빈 화면에 빠른 시작 카드');
    assert.ok(doc.querySelector('[data-composer-hero]'), '입력창이 가운데 떠 있는 모양');
    assert.equal(view.text().includes(ko.composer.disclaimer), false, '빈 화면에는 안내 문구를 두지 않는다');

    const textarea = doc.querySelector('textarea')!;
    await view.type(textarea, '쓰던 글');
    const input = doc.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: [new view.window.File(['본문'], 'notes.txt', { type: 'text/plain' })], configurable: true });
    await act(async () => { input.dispatchEvent(new view.window.Event('change', { bubbles: true })); });
    await view.until(() => chips(view).length === 1, '첨부가 붙는다');
    const sockets = FakeWebSocket.all.length;
    assert.ok(sockets >= 1, '입력창이 소켓을 연다');

    // 다른 곳(다른 탭의 답변·대화 열기)에서 대화가 시작된다
    await act(async () => { useAppStore.getState().setChatHistory(() => [{ role: 'user', content: '안녕' }, { role: 'assistant', content: '반가워요' }]); });
    await view.settle();
    assert.equal(stage(view).getAttribute('data-chat-stage'), 'conversation');
    assert.equal(quickStarts(view), null, '대화가 시작되면 빠른 시작이 사라진다');
    assert.equal(recentWork(view), null);
    assert.equal(doc.querySelector('textarea'), textarea, '같은 textarea 노드 — 다시 마운트하지 않았다');
    assert.equal(textarea.value, '쓰던 글');
    assert.deepEqual(chips(view), [removeLabel('notes.txt')], '첨부가 남아 있다');
    assert.equal(doc.querySelector('[data-composer-hero]'), null, '입력창은 아래 배치');
    assert.ok(view.text().includes(ko.composer.disclaimer), '대화 중에는 안내 문구');
    assert.equal(FakeWebSocket.all.length, sockets, '소켓을 새로 열지 않았다');

    await act(async () => { useAppStore.getState().setChatHistory(() => []); });
    await view.settle();
    assert.equal(stage(view).getAttribute('data-chat-stage'), 'empty');
    assert.equal(doc.querySelector('textarea'), textarea, '돌아와도 같은 노드');
    assert.equal(textarea.value, '쓰던 글');
    assert.equal(FakeWebSocket.all.length, sockets);
  });
});

test('이어서 하기 — 사이드바가 받아 둔 최근 대화에서 최근 3개를 제목·시간으로 보이고, 누르면 그 대화를 연다', async () => {
  const now = Date.now();
  const rows: ConversationRow[] = [
    { id: 's-old', title: '오래된 대화', updatedAt: new Date(now - 72 * HOUR).toISOString() },
    { id: 's-new', title: 'vLLM 프리픽스 캐싱 정리', updatedAt: new Date(now - 2 * HOUR).toISOString() },
    { id: 's-mid', title: '', updatedAt: new Date(now - 26 * HOUR).toISOString() },
    { id: 's-older', title: '더 오래된 대화', updatedAt: new Date(now - 200 * HOUR).toISOString() },
  ];
  let opened = '';
  await withStage(async (view) => {
    const section = recentWork(view);
    assert.ok(section, '이어서 하기 영역');
    assert.ok(section.textContent?.includes(ko.chat.emptyState.recent.heading));
    const viewAll = section.querySelector('a[href="/history"]');
    assert.equal(viewAll?.textContent, ko.chat.emptyState.recent.viewAll);
    const cards = [...section.querySelectorAll('li button')];
    assert.equal(cards.length, 3, '최근 3개만');
    assert.deepEqual(cards.map((c) => c.querySelector('.truncate')?.textContent), ['vLLM 프리픽스 캐싱 정리', ko.sidebar.untitledChat, '오래된 대화']);
    // 시안 "대화 · 2시간 전" — 자정 직후(00~02시)에는 "어제" 라 기대값은 같은 형식 함수로 만든다. 정확한 시각은 <time> 의 dateTime · title
    const stamp = cards[0].querySelector('time')!;
    assert.equal(stamp?.textContent, ko.chat.emptyState.recent.meta.replace('{time}', formatRelative(rows[1].updatedAt, new Date(), 'ko-KR', ko.time.justNow)));
    assert.equal(stamp.getAttribute('datetime'), rows[1].updatedAt);
    assert.ok(stamp.getAttribute('title'));
    assert.equal(view.calls.filter((c) => c.path.startsWith('/api/chat/conversations')).length, 0, '이 카드 때문에 목록을 부르지 않는다');

    const textarea = view.window.document.querySelector('textarea')!;
    await view.click(cards[0]);
    await view.until(() => useAppStore.getState().chatHistory.length === 2, '대화를 연다');
    assert.equal(opened, 's-new');
    assert.equal(useAppStore.getState().currentSessionId, 's-new');
    assert.equal(recentWork(view), null, '대화가 열리면 이어서 하기가 사라진다');
    assert.equal(view.window.document.querySelector('textarea'), textarea, '입력창은 그대로');
  }, {
    rows,
    routes: {
      'GET /api/chat/sessions/s-new/messages': (call) => {
        opened = call.path.split('/')[4];
        return ok({ messages: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '답' }] });
      },
    },
  });
});

test('이어서 하기 — 대화가 없으면 영역을 그리지 않는다(가짜 카드 없음)', async () => {
  await withStage(async (view) => {
    assert.equal(recentWork(view), null);
    assert.ok(quickStarts(view));
  }, { rows: [] });
});

test('recentConversations — 바뀐 시각 내림차순, id 없는 줄 제외, 시각 없는 줄은 뒤로', () => {
  const rows: ConversationRow[] = [
    { id: 'a', updatedAt: '2026-12-01T00:00:00Z' },
    { title: 'id 없음', updatedAt: '2026-12-10T00:00:00Z' },
    { sessionId: 'b', createdAt: '2026-12-05T00:00:00Z' },
    { id: 'c' },
    { id: 'd', updatedAt: '2026-12-09T00:00:00Z' },
  ];
  assert.deepEqual(recentConversations(rows).map((r) => r.id ?? r.sessionId), ['d', 'b', 'a']);
  assert.deepEqual(recentConversations(undefined), []);
});

test('인사 시간대 — 5시 아침 · 12시 오후 · 18시 저녁 · 22시~4시 밤', () => {
  assert.deepEqual([5, 11, 12, 17, 18, 21, 22, 0, 4].map(dayPartOf), ['morning', 'morning', 'afternoon', 'afternoon', 'evening', 'evening', 'night', 'night', 'night']);
});

test('빈 화면 인사 — 로그인 사용자는 이름과 함께, 시간대 인사를 보인다', async () => {
  await withStage(async (view) => {
    await act(async () => { useAppStore.setState({ auth: { currentUser: { id: 'u1', email: 'u@test', name: '민지', role: 'user' }, isGuestMode: false } }); });
    await view.settle();
    const greeting = ko.chat.emptyState.greeting[dayPartOf(new Date().getHours())];
    const expected = ko.chat.emptyState.greetingNamed.replace('{greeting}', greeting).replace('{name}', '민지');
    assert.ok(view.text().includes(expected), view.text());
    assert.ok(view.window.document.querySelector('h2')?.textContent?.includes('시작할까요?'));
    assert.equal(view.text().includes(ko.chat.emptyState.languageHint), false, '언어 안내는 게스트에게만');
  });
});

test('빈 화면 인사 — 이름이 이메일 주소인 소셜 로그인 계정은 @ 앞부분만 부른다', async () => {
  await withStage(async (view) => {
    await act(async () => { useAppStore.setState({ auth: { currentUser: { id: 'u2', email: 'jihoon@example.com', name: 'jihoon@example.com', role: 'user' }, isGuestMode: false } }); });
    await view.settle();
    const greeting = ko.chat.emptyState.greeting[dayPartOf(new Date().getHours())];
    const expected = ko.chat.emptyState.greetingNamed.replace('{greeting}', greeting).replace('{name}', 'jihoon');
    assert.ok(view.text().includes(expected), view.text());
    assert.equal(view.text().includes('jihoon@example.com'), false, '인사에 이메일 주소 전체가 나오면 안 된다');
  });
});
