/**
 * 채팅 헤더 제목(2026-12-05) — 보고 있는 대화의 제목을 보이고, 새 대화이거나 제목을 모르면 "새 대화".
 * 예전엔 늘 "새 대화"라, 로고로 돌아와 이어지는 대화도 새 대화처럼 보였다.
 * 실제 Sidebar 와 ChatHeaderTitle 을 함께 그려, 헤더가 사이드바가 받은 "최근 대화" 목록 캐시만 읽는지 본다.
 * 목록에 없는 대화(프로젝트 대화·/history 의 오래된 대화·방금 분기한 대화)는 대화를 연 쪽이 넘긴 제목을 쓴다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act, type ReactNode } from 'react';
import type { KnowledgeSpaceDetail, KnowledgeSpaceSummary } from '@openmake/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import { SpaceDetail } from '../../apps/web/addons/knowledge/pages/space-detail';
import { ChatHeaderTitle } from '../../apps/web/components/chat/chat-header-title';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { Sidebar } from '../../apps/web/components/sidebar';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { conversationsQueryKey, type ConversationRow } from '../../apps/web/lib/conversations-query';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { fail, mount, ok, type Call, type Routes } from './install-harness';
import { chooseRowMenuItem } from './sidebar-test-helpers';
import { answerConfirm } from './confirm-test-helpers';

const NEW_CHAT = ko.sidebar.newChat;
const LONG = Array.from({ length: 12 }, (_, i) => `아주 긴 대화 제목 ${i + 1}`).join(' ');
const isListCall = (c: Call) => c.method === 'GET' && c.path.startsWith('/api/chat/conversations');

const messages = (content: string) => () => ok({ messages: [{ role: 'user', content }] });

async function view(
  rows: ConversationRow[],
  { sidebar = true, children = null, routes = {} }: { sidebar?: boolean; children?: ReactNode; routes?: Routes } = {},
) {
  const server = { rows };
  // 헤더는 캐시를 붙잡지 않는다(관찰자 없음) — 실제 앱은 사이드바가 늘 관찰한다. 헤더만 그릴 때는 캐시를 치우지 않게 둔다.
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: sidebar ? 0 : Infinity, retry: false } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}>
          {sidebar && <Sidebar />}
          {sidebar && <ConfirmHost />}
          <header><ChatHeaderTitle /></header>
          {children}
        </QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    {
      'GET /api/addons': () => ok({ addons: [] }),
      'GET /api/chat/conversations': () => ok({ sessions: server.rows }),
      'GET /api/chat/sessions/s1/messages': messages('first'),
      'GET /api/chat/sessions/s2/messages': messages('second'),
      'DELETE /api/chat/sessions/s1': () => ok({}),
      'DELETE /api/chat/sessions/s2': () => ok({}),
      ...routes,
    },
  );
  const heading = () => v.window.document.querySelector('header h1') as HTMLHeadingElement;
  /** 쪽 제목의 이름 — 저장된 대화는 제목 단추 안 글자(aria-labelledby, 메뉴 항목이 h1 안에 함께 있다), 그 밖은 h1 글자 */
  const headingText = () => {
    const id = heading().getAttribute('aria-labelledby');
    return id ? v.window.document.getElementById(id)?.textContent : heading().textContent;
  };
  const waitHeading = (text: string) => v.until(() => headingText() === text, `헤더 "${text}" — 지금 "${headingText()}"`);
  const row = (title: string) => v.byText('aside li button', title)!;
  return { v, client, server, heading, headingText, waitHeading, row };
}

function resetStore() {
  useAppStore.getState().clearChat();
  useAppStore.getState().setAuth({ currentUser: null, isGuestMode: true });
}

test('헤더는 연 대화의 제목을 보이고 대화를 바꾸면 따라 바뀐다 — 긴 제목은 한 줄 말줄임', async () => {
  resetStore();
  const { v, heading, headingText, waitHeading, row } = await view([
    { id: 's1', title: '첫 번째 대화' },
    { id: 's2', title: LONG },
  ]);
  try {
    await v.until(() => !!row('첫 번째 대화'), '사이드바 최근 대화');
    assert.equal(headingText(), NEW_CHAT, '세션이 없으면 "새 대화"');
    assert.equal(heading().hasAttribute('title'), false);

    await v.click(row('첫 번째 대화'));
    await waitHeading('첫 번째 대화');

    await v.click(row(LONG));
    await waitHeading(LONG);
    // 저장된 대화의 제목은 단추(▾ 메뉴, G4) — 글자 칸이 한 줄 말줄임, 전체 제목은 단추의 툴팁
    const titleButton = heading().querySelector('[data-chat-title]')!;
    assert.ok(titleButton.querySelector('span.truncate'), '긴 제목은 한 줄 말줄임');
    assert.equal(titleButton.getAttribute('title'), LONG, '말줄임된 제목 전체는 툴팁으로');

    assert.equal(v.calls.filter(isListCall).length, 1, '목록 요청은 사이드바의 한 번뿐 — 헤더는 부르지 않는다');
  } finally {
    await v.cleanup();
  }
});

test('"새 대화"를 누르거나 연 대화를 지우면 "새 대화"로, 다른 대화를 지우면 그대로', async () => {
  resetStore();
  const { v, server, heading, headingText, waitHeading, row } = await view([
    { id: 's1', title: '첫 번째 대화' },
    { id: 's2', title: '두 번째 대화' },
  ]);
  // 시안 v2 04 부터 삭제는 행의 ⋯ 메뉴 항목이다(휴지통 단추 대신) — 확인은 앱 확인 대화상자에서
  const deleteFromSidebar = async (title: string) => {
    await chooseRowMenuItem(v, title, ko.sidebar.rowMenu.delete);
    await answerConfirm(v.window, true);
  };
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
    await deleteFromSidebar('첫 번째 대화');
    await v.until(() => !row('첫 번째 대화'), '지운 대화가 목록에서 빠짐');
    assert.equal(headingText(), '두 번째 대화', '보고 있지 않은 대화를 지워도 헤더는 그대로');

    server.rows = [];
    await deleteFromSidebar('두 번째 대화');
    await waitHeading(NEW_CHAT);
    assert.equal(useAppStore.getState().currentSessionId, null);
  } finally {
    await v.cleanup();
  }
});

test('첫 메시지 뒤에는 "새 대화"였다가, 답변이 끝나 목록을 다시 받으면 붙은 제목으로 바뀐다', async () => {
  resetStore();
  const { v, client, server, heading, headingText, waitHeading } = await view([]);
  try {
    assert.equal(headingText(), NEW_CHAT);

    // 스트림이 새 세션 id 를 알려 준 때(use-chat-socket) — 아직 목록에 없어 제목을 모른다
    await act(async () => { useAppStore.getState().setCurrentSessionId('fresh'); });
    await v.settle();
    assert.equal(headingText(), NEW_CHAT, '제목을 모르면 "새 대화"');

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
  const { v, client, heading, headingText, waitHeading } = await view([], { sidebar: false });
  try {
    await v.settle(20);
    assert.equal(headingText(), NEW_CHAT, '캐시가 비었으면 "새 대화"');

    await act(async () => { client.setQueryData(conversationsQueryKey(undefined), [{ id: 's1', title: '게스트 목록 제목' }]); });
    await v.settle();
    assert.equal(headingText(), NEW_CHAT, '다른 사용자 키의 목록은 쓰지 않는다');

    await act(async () => { client.setQueryData(conversationsQueryKey('u1'), [{ id: 's1', title: '캐시의 제목' }]); });
    await waitHeading('캐시의 제목');

    await act(async () => { await client.invalidateQueries({ queryKey: ['conversations'] }); });
    await v.settle(20);
    assert.equal(v.calls.filter(isListCall).length, 0, '헤더만 있으면 목록 요청이 없다');
    assert.equal(headingText(), '캐시의 제목');
  } finally {
    await v.cleanup();
    client.clear();
    resetStore();
  }
});

test('목록에 없는 대화는 연 쪽이 넘긴 제목 — 목록 쪽이 먼저이고, 세션이 바뀌거나 "새 대화"면 쓰지 않는다', async () => {
  resetStore();
  const { v, client, waitHeading } = await view([], {
    sidebar: false,
    routes: { 'GET /api/chat/sessions/old/messages': messages('old') },
  });
  try {
    await act(async () => { assert.equal(await openChatSession('old', { title: '오래된 대화' }), 'opened'); });
    await waitHeading('오래된 대화');

    await act(async () => { client.setQueryData(conversationsQueryKey(undefined), [{ id: 'old', title: '목록의 새 제목' }]); });
    await waitHeading('목록의 새 제목');
    await act(async () => { client.setQueryData(conversationsQueryKey(undefined), []); });
    await waitHeading('오래된 대화');

    // 스트림이 다른 세션 id 를 알려 준 때(메시지 편집 분기 등) — 앞 대화의 제목을 붙이지 않는다.
    // 제목을 모르는 동안은 첫 질문 앞부분이 임시 제목이다(L8 — 서버도 첫 질문으로 제목을 붙인다)
    await act(async () => { useAppStore.getState().setCurrentSessionId('fork'); });
    await waitHeading('old');

    await act(async () => { useAppStore.getState().clearChat(); });
    assert.equal(useAppStore.getState().knownSessionTitle, null, '"새 대화"는 넘겨받은 제목도 비운다');
  } finally {
    await v.cleanup();
    client.clear();
  }
});

test('대화 열기에 실패하면 앞 대화와 그 제목이 돌아온다', async () => {
  resetStore();
  const { v, client, waitHeading } = await view([], {
    sidebar: false,
    routes: {
      'GET /api/chat/sessions/a/messages': messages('a'),
      'GET /api/chat/sessions/b/messages': () => fail(403, 'FORBIDDEN', 'x'),
    },
  });
  try {
    await act(async () => { assert.equal(await openChatSession('a', { title: '앞 대화' }), 'opened'); });
    await waitHeading('앞 대화');
    await act(async () => { assert.equal(await openChatSession('b', { title: '열리지 않는 대화' }), 'failed'); });
    await waitHeading('앞 대화');
    assert.equal(useAppStore.getState().currentSessionId, 'a');
  } finally {
    await v.cleanup();
    client.clear();
  }
});

test('/history 에서 연 대화는 최근 대화 목록 밖이어도 그 제목', async () => {
  resetStore();
  const { v, client, waitHeading } = await view([], {
    sidebar: false,
    children: <HistoryPage />,
    routes: {
      'GET /api/chat/conversations': () => ok({ sessions: [{ id: 'old', title: '오래된 대화', updatedAt: '2026-01-02T00:00:00.000Z' }] }),
      'GET /api/agent-tasks': () => ok({ tasks: [] }),
      'GET /api/chat/sessions/old/messages': messages('old'),
    },
  });
  try {
    const card = () => [...v.window.document.querySelectorAll('main *, body *')]
      .find((el) => el.children.length === 0 && el.textContent === '오래된 대화' && !el.closest('header'));
    await v.until(() => !!card(), '/history 목록');
    await v.click(card()!);
    await waitHeading('오래된 대화');
    assert.equal(useAppStore.getState().currentSessionId, 'old');
  } finally {
    await v.cleanup();
    client.clear();
  }
});

test('방금 분기한 대화는 분기 응답의 제목', async () => {
  resetStore();
  const store = useAppStore.getState();
  store.setCurrentSessionId('orig');
  store.setChatHistory(() => [
    { role: 'user', content: 'question', dbId: '5' },
    { role: 'assistant', content: 'answer', dbId: '6' },
  ]);
  const { v, client, waitHeading } = await view([], {
    sidebar: false,
    children: <main><MessageList /></main>,
    routes: {
      'POST /api/chat/sessions/orig/clone': () => ok({ session: { id: 'branch', title: '분기한 대화' }, copied: 2 }),
      'GET /api/chat/sessions/branch/messages': messages('question'),
    },
  });
  try {
    const branch = v.window.document.querySelector<HTMLButtonElement>(`main button[aria-label="${ko.chat.branchHere}"]`)!;
    // D16 — 좁은 화면(lg 아래)의 답 아래 줄은 복사 · 다시 생성 · 좋아요 · 싫어요 넷만(분기는 넓은 화면에서만)
    assert.ok(branch.hasAttribute('data-branch-here') && branch.className.split(/\s+/).includes('max-lg:hidden'), '분기 단추는 lg 아래에서 숨김');
    await v.click(branch);
    await waitHeading('분기한 대화');
    assert.equal(useAppStore.getState().currentSessionId, 'branch');
  } finally {
    await v.cleanup();
    client.clear();
  }
});

const SPACE: KnowledgeSpaceSummary = {
  id: 'sp1', name: '프로젝트', description: null, icon: null, scopeType: 'user', instructions: null, canEdit: true,
  documentCount: 0, conversationCount: 1, processingCount: 0, failedCount: 0, lastUsedAt: null,
  updatedAt: '2026-12-01T00:00:00.000Z',
  embedding: { index: null, status: 'ready', effective: null, mismatch: false },
};
const PROJECT_ROUTES: Routes = {
  'GET /api/knowledge/spaces': () => ok({ spaces: [SPACE] }),
  'GET /api/knowledge/spaces/sp1': () => ok({
    space: { ...SPACE, documents: [], conversations: [{ sessionId: 'p1', title: '프로젝트 대화', updatedAt: null }] } satisfies KnowledgeSpaceDetail,
  }),
  'GET /api/knowledge/spaces/sp1/memories': () => ok({ memories: [] }),
  'GET /api/knowledge/capabilities': () => ok({ ready: true, blockedReasons: [], maxFileBytes: 0, supportedMimeTypes: [] }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/chat/sessions/p1/messages': messages('project'),
};

test('사이드바 프로젝트 섹션에서 연 대화(최근 대화 목록에서 빠짐)는 그 제목', async () => {
  resetStore();
  useAppStore.getState().setAuth({ currentUser: { id: 'u1', email: '', role: 'user' }, isGuestMode: false });
  const { v, waitHeading } = await view([], { routes: PROJECT_ROUTES });
  try {
    const expand = () => v.window.document.querySelector<HTMLButtonElement>(
      `aside button[aria-label="${ko.knowledge.sidebar.expandSpace.replace('{name}', SPACE.name)}"]`,
    );
    await v.until(() => !!expand(), '사이드바 프로젝트');
    await v.click(expand()!);
    await v.until(() => !!v.byText('aside li button', '프로젝트 대화'), '프로젝트 대화 목록');
    await v.click(v.byText('aside li button', '프로젝트 대화')!);
    await waitHeading('프로젝트 대화');
  } finally {
    await v.cleanup();
    resetStore();
  }
});

test('프로젝트 상세 화면에서 연 대화는 그 제목', async () => {
  resetStore();
  useAppStore.getState().setAuth({ currentUser: { id: 'u1', email: '', role: 'user' }, isGuestMode: false });
  const { v, client, waitHeading } = await view([], {
    sidebar: false,
    children: <main><SpaceDetail spaceId="sp1" docId={null} chunkId={null} /></main>,
    routes: PROJECT_ROUTES,
  });
  try {
    await v.until(() => !!v.byText('main li button', '프로젝트 대화'), '프로젝트 상세의 대화 목록');
    await v.click(v.byText('main li button', '프로젝트 대화')!);
    await waitHeading('프로젝트 대화');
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
