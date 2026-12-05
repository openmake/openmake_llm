/**
 * 채팅 헤더 제목(2026-12-05) — 보고 있는 대화의 제목을 보이고, 새 대화이거나 제목을 모르면 "새 대화".
 * 예전엔 늘 "새 대화"라, 로고로 돌아와 이어지는 대화도 새 대화처럼 보였다.
 * 실제 Sidebar 와 ChatHeaderTitle 을 함께 그려, 헤더가 사이드바가 받은 "최근 대화" 목록 캐시만 읽는지 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ChatHeaderTitle } from '../../apps/web/components/chat/chat-header-title';
import { Sidebar } from '../../apps/web/components/sidebar';
import { conversationsQueryKey, type ConversationRow } from '../../apps/web/lib/conversations-query';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Call } from './install-harness';

const NEW_CHAT = ko.sidebar.newChat;
const LONG = Array.from({ length: 12 }, (_, i) => `아주 긴 대화 제목 ${i + 1}`).join(' ');
const isListCall = (c: Call) => c.method === 'GET' && c.path.startsWith('/api/chat/conversations');

async function view(rows: ConversationRow[], { sidebar = true } = {}) {
  const server = { rows };
  // 헤더는 캐시를 붙잡지 않는다(관찰자 없음) — 실제 앱은 사이드바가 늘 관찰한다. 헤더만 그릴 때는 캐시를 치우지 않게 둔다.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: sidebar ? 0 : Infinity, retry: false } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}>
          {sidebar && <Sidebar />}
          <header><ChatHeaderTitle /></header>
        </QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    {
      'GET /api/addons': () => ok({ addons: [] }),
      'GET /api/chat/conversations': () => ok({ sessions: server.rows }),
      'GET /api/chat/sessions/s1/messages': () => ok({ messages: [{ role: 'user', content: 'first' }] }),
      'GET /api/chat/sessions/s2/messages': () => ok({ messages: [{ role: 'user', content: 'second' }] }),
      'DELETE /api/chat/sessions/s1': () => ok({}),
      'DELETE /api/chat/sessions/s2': () => ok({}),
    },
  );
  const heading = () => v.window.document.querySelector('header h1') as HTMLHeadingElement;
  const waitHeading = (text: string) => v.until(() => heading().textContent === text, `헤더 "${text}"`);
  const row = (title: string) => v.byText('aside li button', title)!;
  return { v, client, server, heading, waitHeading, row };
}

function resetStore() {
  useAppStore.getState().clearChat();
  useAppStore.getState().setAuth({ currentUser: null, isGuestMode: true });
}

test('헤더는 연 대화의 제목을 보이고 대화를 바꾸면 따라 바뀐다 — 긴 제목은 한 줄 말줄임', async () => {
  resetStore();
  const { v, heading, waitHeading, row } = await view([
    { id: 's1', title: '첫 번째 대화' },
    { id: 's2', title: LONG },
  ]);
  try {
    await v.until(() => !!row('첫 번째 대화'), '사이드바 최근 대화');
    assert.equal(heading().textContent, NEW_CHAT, '세션이 없으면 "새 대화"');
    assert.equal(heading().hasAttribute('title'), false);

    await v.click(row('첫 번째 대화'));
    await waitHeading('첫 번째 대화');

    await v.click(row(LONG));
    await waitHeading(LONG);
    assert.ok(heading().classList.contains('truncate'), '긴 제목은 한 줄 말줄임');
    assert.equal(heading().getAttribute('title'), LONG, '말줄임된 제목 전체는 툴팁으로');

    assert.equal(v.calls.filter(isListCall).length, 1, '목록 요청은 사이드바의 한 번뿐 — 헤더는 부르지 않는다');
  } finally {
    await v.cleanup();
  }
});

test('"새 대화"를 누르거나 연 대화를 지우면 "새 대화"로, 다른 대화를 지우면 그대로', async () => {
  resetStore();
  const { v, server, heading, waitHeading, row } = await view([
    { id: 's1', title: '첫 번째 대화' },
    { id: 's2', title: '두 번째 대화' },
  ]);
  v.window.confirm = () => true;
  const deleteButton = (title: string) =>
    row(title).closest('li')!.querySelector<HTMLButtonElement>(`button[aria-label="${ko.sidebar.deleteChat}"]`)!;
  try {
    await v.until(() => !!row('첫 번째 대화'), '사이드바 최근 대화');
    await v.click(row('첫 번째 대화'));
    await waitHeading('첫 번째 대화');

    await v.click(v.byText<HTMLAnchorElement>('aside a', NEW_CHAT)!);
    await waitHeading(NEW_CHAT);
    assert.equal(useAppStore.getState().currentSessionId, null);

    await v.click(row('두 번째 대화'));
    await waitHeading('두 번째 대화');

    server.rows = [{ id: 's2', title: '두 번째 대화' }];
    await v.click(deleteButton('첫 번째 대화'));
    await v.until(() => !row('첫 번째 대화'), '지운 대화가 목록에서 빠짐');
    assert.equal(heading().textContent, '두 번째 대화', '보고 있지 않은 대화를 지워도 헤더는 그대로');

    server.rows = [];
    await v.click(deleteButton('두 번째 대화'));
    await waitHeading(NEW_CHAT);
    assert.equal(useAppStore.getState().currentSessionId, null);
  } finally {
    await v.cleanup();
  }
});

test('첫 메시지 뒤에는 "새 대화"였다가, 답변이 끝나 목록을 다시 받으면 붙은 제목으로 바뀐다', async () => {
  resetStore();
  const { v, client, server, heading, waitHeading } = await view([]);
  try {
    assert.equal(heading().textContent, NEW_CHAT);

    // 스트림이 새 세션 id 를 알려 준 때(use-chat-socket) — 아직 목록에 없어 제목을 모른다
    await act(async () => { useAppStore.getState().setCurrentSessionId('fresh'); });
    await v.settle();
    assert.equal(heading().textContent, NEW_CHAT, '제목을 모르면 "새 대화"');

    // 답변이 끝나면 use-chat-socket 이 목록을 무효화한다 — 사이드바가 다시 받은 제목이 헤더에도 온다
    server.rows = [{ id: 'fresh', title: '첫 질문으로 붙은 제목' }];
    await act(async () => { await client.invalidateQueries({ queryKey: ['conversations'] }); });
    await waitHeading('첫 질문으로 붙은 제목');
  } finally {
    await v.cleanup();
  }
});

test('헤더는 지금 사용자 키의 목록 캐시만 읽고, 혼자서는 목록을 부르지 않는다', async () => {
  resetStore();
  useAppStore.getState().setAuth({ currentUser: { id: 'u1', email: '', role: 'user' }, isGuestMode: false });
  useAppStore.getState().setCurrentSessionId('s1');
  const { v, client, heading, waitHeading } = await view([], { sidebar: false });
  try {
    await v.settle(20);
    assert.equal(heading().textContent, NEW_CHAT, '캐시가 비었으면 "새 대화"');

    await act(async () => { client.setQueryData(conversationsQueryKey(undefined), [{ id: 's1', title: '게스트 목록 제목' }]); });
    await v.settle();
    assert.equal(heading().textContent, NEW_CHAT, '다른 사용자 키의 목록은 쓰지 않는다');

    await act(async () => { client.setQueryData(conversationsQueryKey('u1'), [{ id: 's1', title: '캐시의 제목' }]); });
    await waitHeading('캐시의 제목');

    await act(async () => { await client.invalidateQueries({ queryKey: ['conversations'] }); });
    await v.settle(20);
    assert.equal(v.calls.filter(isListCall).length, 0, '헤더만 있으면 목록 요청이 없다');
    assert.equal(heading().textContent, '캐시의 제목');
  } finally {
    await v.cleanup();
    client.clear();
    resetStore();
  }
});

test('채팅 페이지 헤더는 ChatHeaderTitle 을 쓴다 — 고정 문구 "새 대화" 제목이 아니다', () => {
  // page.tsx 는 서버 컴포넌트(getTranslations)라 여기서 그리지 않고 소스로 본다. run-tests.mjs 가 저장소 루트를 cwd 로 준다.
  const src = readFileSync(join(process.cwd(), 'apps/web/app/(workspace)/page.tsx'), 'utf8');
  assert.ok(src.includes('<ChatHeaderTitle />'), '헤더 제목은 ChatHeaderTitle');
  assert.ok(!src.includes('t("sidebar.newChat")'), '헤더에 "새 대화"를 고정으로 쓰지 않는다');
});
