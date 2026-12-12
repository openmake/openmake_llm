/**
 * 토스트(시안 v2 "window.alert → Toast") — `notify()` 를 워크스페이스의 ToastHost(Astryx ToastViewport)가 받아 그린다.
 * 사이드바: 폴더로 옮기면 "되돌리기"가 달린 토스트(누르면 원래 폴더로 다시 PATCH), 삭제하면 완료 토스트, 실패는 오류 토스트.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { act } from 'react';
import { Sidebar } from '../../apps/web/components/sidebar';
import { ToastHost } from '../../apps/web/components/toast-host';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { useAppStore } from '../../apps/web/lib/store';
import { notify } from '../../apps/web/lib/toast';
import ko from '../../apps/web/messages/ko.json';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { exposeMenuGlobals, findSidebarRow, menuItem, menuOf, rowMenuTrigger, chooseRowMenuItem } from './sidebar-test-helpers';
import { answerConfirm } from './confirm-test-helpers';

const NOW = new Date().toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const B = { id: 's-b', title: '계약서 검토', updatedAt: NOW, createdAt: NOW, folderId: 'f-work' };
const FOLDERS = [
  { id: 'f-work', name: '업무', position: 0, sessionCount: 1, createdAt: NOW, updatedAt: NOW },
  { id: 'f-study', name: '공부', position: 1, sessionCount: 0, createdAt: NOW, updatedAt: NOW },
];

function baseRoutes(extra: Routes = {}): Routes {
  return {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/chat/conversations': () => ok({ sessions: [A, B] }),
    'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
    'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
    'GET /api/usage/quota': () => ok({ quota: null }),
    ...extra,
  };
}

async function view(routes: Routes, { host = true }: { host?: boolean } = {}) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth({ currentUser: { id: 'u1', email: 'u1@example.com', name: '유저', role: 'user' }, isGuestMode: false });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}>
          <Sidebar />
          {host && <ToastHost />}
          {host && <ConfirmHost />}
        </QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
  exposeMenuGlobals(v);
  return v;
}

/** 떠 있는 토스트 — 본문(첫 줄·둘째 줄)과 그 카드의 단추 */
function toasts(v: View) {
  return [...v.window.document.querySelectorAll<HTMLElement>('[data-toast-tone]')].map((body) => {
    let card: HTMLElement | null = body;
    while (card && card.parentElement && !card.parentElement.matches('[role="region"]') && !card.querySelector('button')) card = card.parentElement;
    return {
      tone: body.dataset.toastTone,
      text: [...body.querySelectorAll('span.block')].map((s) => s.textContent).join('\n'),
      buttons: [...(card?.querySelectorAll<HTMLButtonElement>('button') ?? [])],
    };
  });
}
const patches = (v: View) => v.calls.filter((c) => c.method === 'PATCH').map((c) => c.body);

/** 그 대화를 ⋯ → 폴더로 옮기기 → 폴더 이름 으로 옮긴다 */
async function moveTo(v: View, title: string, folder: string) {
  const trigger = rowMenuTrigger(v, title);
  await v.click(trigger);
  await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
  const menu = menuOf(v, trigger);
  const move = menuItem(menu, ko.sidebar.rowMenu.moveToFolder)!;
  move.focus();
  await v.press(move, 'ArrowRight');
  await v.until(() => !!menuItem(menu, folder), '하위 메뉴');
  await v.click(menuItem(menu, folder)!);
}

test('폴더로 옮기면 "되돌리기" 토스트 — 누르면 원래 폴더로 다시 PATCH 하고, 되돌린 것은 다시 알리지 않는다', async () => {
  const v = await view(baseRoutes({ 'PATCH /api/chat/sessions/s-b': () => ok({ updated: true }) }));
  try {
    await v.until(() => !!findSidebarRow(v, B.title), '목록');
    await moveTo(v, B.title, '공부');
    await v.until(() => toasts(v).length === 1, '토스트');
    const [toast] = toasts(v);
    assert.equal(toast.tone, 'success');
    assert.equal(toast.text, ko.sidebar.rowMenu.moved.replace('{folder}', '공부'));
    const region = v.window.document.querySelector(`[role="region"][aria-label="${ko.toast.region}"]`);
    assert.ok(region, '알림 영역 이름은 앱 번역');
    assert.ok(region!.querySelector(`button[aria-label="${ko.toast.dismiss}"]`), '닫기 단추 이름도 앱 번역');
    // 사이드바의 sr-only 알림은 없앴다 — 토스트가 스스로 알린다(같은 말을 두 번 읽지 않게)
    assert.equal(v.window.document.querySelector('aside [role="status"]'), null);

    const undo = toast.buttons.find((b) => b.textContent === ko.toast.undo)!;
    assert.ok(undo, '되돌리기 단추');
    await v.click(undo);
    await v.until(() => patches(v).length === 2, '되돌리기 PATCH');
    assert.deepEqual(patches(v), [{ folderId: 'f-study' }, { folderId: 'f-work' }]);
    await v.settle(50);
    assert.ok(toasts(v).every((t) => t.text !== ko.sidebar.rowMenu.moved.replace('{folder}', '업무')), '되돌린 이동은 새 토스트가 없다');
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('폴더에 없던 대화를 옮겼다 되돌리면 폴더 밖(null)으로', async () => {
  const v = await view(baseRoutes({ 'PATCH /api/chat/sessions/s-a': () => ok({ updated: true }) }));
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    await moveTo(v, A.title, '업무');
    await v.until(() => toasts(v).length === 1, '토스트');
    await v.click(toasts(v)[0].buttons.find((b) => b.textContent === ko.toast.undo)!);
    await v.until(() => patches(v).length === 2, '되돌리기');
    assert.deepEqual(patches(v), [{ folderId: 'f-work' }, { folderId: null }]);
  } finally {
    await v.cleanup();
  }
});

test('옮기기에 실패하면 원인을 담은 오류 토스트 — 되돌리기는 없다', async () => {
  const v = await view(baseRoutes({ 'PATCH /api/chat/sessions/s-a': () => fail(403, 'FORBIDDEN', '권한이 없습니다') }));
  const originalError = console.error;
  console.error = () => {};
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    await moveTo(v, A.title, '업무');
    await v.until(() => toasts(v).length === 1, '오류 토스트');
    assert.deepEqual(
      toasts(v).map(({ tone, text }) => ({ tone, text })),
      [{ tone: 'error', text: `${ko.sidebar.rowMenu.moveFailed}\n서버 응답: HTTP 403 · FORBIDDEN` }],
    );
    assert.equal(toasts(v)[0].buttons.some((b) => b.textContent === ko.toast.undo), false, '실패에는 되돌리기가 없다');
  } finally {
    console.error = originalError;
    await v.cleanup();
  }
});

test('대화를 지우면 완료 토스트', async () => {
  const v = await view(baseRoutes({ 'DELETE /api/chat/sessions/s-a': () => ok({ deleted: true }) }));
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    await chooseRowMenuItem(v, A.title, ko.sidebar.rowMenu.delete);
    await answerConfirm(v.window, true);
    await v.until(() => toasts(v).length === 1, '토스트');
    assert.deepEqual(toasts(v).map(({ tone, text }) => ({ tone, text })), [{ tone: 'success', text: ko.toast.chatDeleted }]);
  } finally {
    await v.cleanup();
  }
});

test('호스트가 없는 화면에서는 notify 가 조용히 버려진다(오류 없음)', async () => {
  const v = await view(baseRoutes(), { host: false });
  try {
    await act(async () => notify({ tone: 'error', message: '보이지 않는 알림' }));
    assert.equal(toasts(v).length, 0);
  } finally {
    await v.cleanup();
  }
});
