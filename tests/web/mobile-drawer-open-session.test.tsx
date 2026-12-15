/**
 * 모바일 드로어 — 지난 대화를 열면 드로어가 닫힌다(mockup-audit F1).
 * 채팅 화면(`/`)에서 지난 대화를 열면 주소·새 대화 신호(chatEpoch)·팔레트가 모두 그대로라, 드로어가 그것만 보고 닫던
 * 때는 대화가 뒤에서 열려도 드로어가 남았다. 열기가 끝난(opened) 뒤에 닫히고, 실패(failed)면 이전 대화로 되돌린 채
 * 드로어를 그대로 둔다(데스크톱 사이드바처럼 — 알림만 뜨고 다시 누를 수 있다).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { MobileMenuButton } from '../../apps/web/components/chat/mobile-chat-header';
import { ToastHost } from '../../apps/web/components/toast-host';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { sidebarRow } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const B = { id: 's-b', title: '계약서 검토', updatedAt: NOW, createdAt: NOW, folderId: 'f-work' };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 1, createdAt: NOW, updatedAt: NOW }];
const SPACE = {
  id: 'sp-1', name: '제품 문서', description: null, icon: null, scopeType: 'personal', instructions: null, canEdit: true,
  documentCount: 0, conversationCount: 1, processingCount: 0, failedCount: 0, createdAt: NOW, updatedAt: NOW,
};
const PROJECT_CHAT = { sessionId: 's-k', title: '프로젝트 대화', updatedAt: NOW };

const messages = (title: string) => ok({ messages: [{ id: 1, role: 'user', content: `${title} 질문` }] });

function baseRoutes(extra: Routes = {}): Routes {
  return {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/chat/conversations': (call) => ok({ sessions: call.path.includes('folderId=f-work') ? [B] : [A, B] }),
    'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
    'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
    'GET /api/usage/quota': () => ok({ quota: null }),
    'GET /api/knowledge/spaces': () => ok({ spaces: [SPACE] }),
    'GET /api/knowledge/spaces/sp-1': () => ok({ space: { ...SPACE, documents: [], conversations: [PROJECT_CHAT] } }),
    'GET /api/chat/sessions/s-a/messages': () => messages(A.title),
    'GET /api/chat/sessions/s-b/messages': () => messages(B.title),
    'GET /api/chat/sessions/s-k/messages': () => messages(PROJECT_CHAT.title),
    ...extra,
  };
}

async function view(routes: Routes, { pathname = '/' }: { pathname?: string } = {}) {
  const pushes: string[] = [];
  const router = { push(href: string) { pushes.push(href); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth({ currentUser: { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' }, isGuestMode: false });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        {/* 채팅(`/`)은 하단 탭바가 없어 머리줄 ☰ 로 드로어를 연다 — 다른 화면은 탭바 "메뉴"(같은 이름) */}
        <QueryClientProvider client={client}>{pathname === '/' && <MobileMenuButton />}<MobileSidebar /><ToastHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
  return { v, pushes, done: async () => { await v.cleanup(); client.clear(); } };
}

const drawer = (v: View) => v.window.document.querySelector('[role="dialog"]');

async function openDrawer(v: View) {
  await v.click(v.window.document.querySelector(`button[aria-label="${ko.mobileNav.openMenu}"]`)!);
  await v.until(() => !!drawer(v), '드로어 열림');
  await v.until(() => !!drawer(v)?.querySelector('aside li > button'), '드로어의 대화 목록');
}

const titleButton = (v: View, title: string) => sidebarRow(v, title).querySelector<HTMLButtonElement>(':scope > button')!;

test('채팅 화면에서 지난 대화를 열면 — 불러온 뒤 드로어가 닫힌다', async () => {
  const gate = Promise.withResolvers<void>();
  const { v, pushes, done } = await view(baseRoutes({
    'GET /api/chat/sessions/s-a/messages': async () => { await gate.promise; return messages(A.title); },
  }));
  try {
    await openDrawer(v);
    await v.click(titleButton(v, A.title));
    // 불러오는 동안에는 드로어가 남는다(열린 뒤에 닫는다)
    assert.equal(useAppStore.getState().currentSessionId, A.id);
    assert.ok(drawer(v), '불러오는 중에는 열려 있다');

    gate.resolve();
    await v.until(() => drawer(v) === null, '대화가 열리면 드로어가 닫힌다');
    assert.deepEqual(useAppStore.getState().chatHistory.map((m) => m.content), [`${A.title} 질문`]);
    assert.deepEqual(pushes, [], '이미 채팅 화면이라 이동하지 않는다');
  } finally {
    await done();
  }
});

test('지금 열린 대화를 다시 눌러도 드로어가 닫힌다', async () => {
  const { v, done } = await view(baseRoutes());
  try {
    await openDrawer(v);
    await v.click(titleButton(v, A.title));
    await v.until(() => drawer(v) === null, '처음 열기');

    await openDrawer(v);
    assert.equal(titleButton(v, A.title).getAttribute('aria-current'), 'true');
    await v.click(titleButton(v, A.title));
    await v.until(() => drawer(v) === null, '같은 대화를 다시 열기');
    assert.equal(useAppStore.getState().currentSessionId, A.id);
  } finally {
    await done();
  }
});

test('폴더 안의 대화를 열어도 드로어가 닫힌다', async () => {
  const { v, done } = await view(baseRoutes());
  try {
    await openDrawer(v);
    const folder = [...drawer(v)!.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
      (b) => b.querySelector('span')?.textContent?.trim() === FOLDERS[0].name,
    )!;
    await v.click(folder);
    const list = v.window.document.getElementById(folder.getAttribute('aria-controls')!)!;
    await v.until(() => !!list.querySelector('li > button'), '폴더 안 대화');
    await v.click(list.querySelector<HTMLButtonElement>('li > button')!);
    await v.until(() => drawer(v) === null, '폴더 대화를 열면 닫힌다');
    assert.equal(useAppStore.getState().currentSessionId, B.id);
  } finally {
    await done();
  }
});

test('프로젝트(add-on 구역) 안의 대화를 열어도 드로어가 닫힌다', async () => {
  const { v, done } = await view(baseRoutes());
  try {
    await openDrawer(v);
    const expandLabel = ko.knowledge.sidebar.expandSpace.replace('{name}', SPACE.name);
    await v.until(() => !!drawer(v)?.querySelector(`button[aria-label="${expandLabel}"]`), '프로젝트 목록');
    await v.click(drawer(v)!.querySelector(`button[aria-label="${expandLabel}"]`)!);
    await v.until(() => !!v.byText('[role="dialog"] button', PROJECT_CHAT.title), '프로젝트 대화');
    await v.click(v.byText('[role="dialog"] button', PROJECT_CHAT.title)!);
    await v.until(() => drawer(v) === null, '프로젝트 대화를 열면 닫힌다');
    assert.equal(useAppStore.getState().currentSessionId, PROJECT_CHAT.sessionId);
  } finally {
    await done();
  }
});

test('다른 화면에서 지난 대화를 열면 — 드로어가 닫히고 채팅 화면으로 간다', async () => {
  const { v, pushes, done } = await view(baseRoutes(), { pathname: '/history' });
  try {
    await openDrawer(v);
    await v.click(titleButton(v, A.title));
    await v.until(() => drawer(v) === null, '닫힘');
    assert.deepEqual(pushes, ['/']);
  } finally {
    await done();
  }
});

test('불러오기에 실패하면 — 이전 대화로 되돌리고 드로어는 그대로 둔다(알림이 뜨고 다시 누를 수 있다)', async () => {
  const { v, done } = await view(baseRoutes({
    'GET /api/chat/sessions/s-a/messages': () => fail(500, 'INTERNAL', 'x'),
  }));
  try {
    const store = useAppStore.getState();
    store.setCurrentSessionId('previous');
    store.setChatHistory(() => [{ role: 'user', content: '이전 대화' }]);
    await openDrawer(v);
    await v.click(titleButton(v, A.title));
    await v.until(() => v.text().includes(ko.chat.openSessionFailed), '실패 알림');

    assert.equal(useAppStore.getState().currentSessionId, 'previous');
    assert.deepEqual(useAppStore.getState().chatHistory.map((m) => m.content), ['이전 대화']);
    assert.ok(drawer(v), '드로어가 남는다');
    assert.equal(titleButton(v, A.title).getAttribute('aria-current'), null, '누른 행은 지금 대화로 표시되지 않는다');
  } finally {
    await done();
  }
});
