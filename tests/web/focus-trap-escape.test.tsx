/**
 * 포커스 트랩의 Escape — 안쪽 팝업(메뉴·목록)이 열려 있으면 그 팝업만 닫히고, 다음 Escape 가 대화상자를 닫는다.
 * 모바일 드로어에서 대화 행 ⋯ 메뉴(Astryx DropdownMenu)를 연 채 Escape 를 누르면 드로어 전체가 닫히던 결함의 회귀 시험.
 * 공용 훅(useFocusTrap)이라 일반 대화상자(Dialog)의 Escape 닫기가 그대로인지도 함께 본다.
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
import { Dialog } from '../../apps/web/components/ui/primitives';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes, type View } from './install-harness';
import { exposeMenuGlobals, findSidebarRow, menuItem, menuOf, rowMenuTrigger } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 0, createdAt: NOW, updatedAt: NOW }];

const ROUTES: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [A] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
};

async function openDrawer(): Promise<View> {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth({ currentUser: { id: 'u1', email: 'u1@example.com', name: '유저', role: 'user' }, isGuestMode: false });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        {/* 채팅(`/`)은 하단 탭바가 없어 머리줄 ☰ 로 드로어를 연다 */}
        <QueryClientProvider client={client}><MobileMenuButton /><MobileSidebar /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    ROUTES,
  );
  exposeMenuGlobals(v);
  await v.click(v.window.document.querySelector(`button[aria-label="${ko.mobileNav.openMenu}"]`)!);
  await v.until(() => !!findSidebarRow(v, A.title), '드로어 안 대화 목록');
  return v;
}

const drawerOf = (v: View) => v.window.document.querySelector('[role="dialog"]');

test('모바일 드로어 — ⋯ 메뉴를 연 채 Escape 는 메뉴만 닫고, 다음 Escape 가 드로어를 닫는다', async () => {
  const v = await openDrawer();
  try {
    const doc = v.window.document;
    const trigger = rowMenuTrigger(v, A.title);
    trigger.focus();
    await v.press(trigger, 'Enter');
    await v.until(() => doc.activeElement === menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.rename), '첫 항목 포커스');

    await v.press(doc.activeElement!, 'Escape');
    await v.until(() => trigger.getAttribute('aria-expanded') !== 'true', '메뉴 닫힘');
    assert.ok(drawerOf(v), '메뉴만 닫히고 드로어는 남는다');
    await v.until(() => doc.activeElement === trigger, '포커스가 ⋯ 단추로 돌아온다');

    await v.press(doc.activeElement!, 'Escape');
    assert.equal(drawerOf(v), null, '두 번째 Escape 는 드로어를 닫는다');
  } finally {
    await v.cleanup();
  }
});

test('모바일 드로어 — 마우스로 연 ⋯ 메뉴도 Escape 는 메뉴부터 닫는다', async () => {
  const v = await openDrawer();
  try {
    const trigger = rowMenuTrigger(v, A.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴 열림');

    await v.press(v.window.document.activeElement!, 'Escape');
    await v.until(() => trigger.getAttribute('aria-expanded') !== 'true', '메뉴 닫힘');
    assert.ok(drawerOf(v), '메뉴만 닫히고 드로어는 남는다');
  } finally {
    await v.cleanup();
  }
});

test('모바일 드로어 — 펼친 폴더 단추(팝업 아님)에서 Escape 는 드로어를 닫는다', async () => {
  const v = await openDrawer();
  try {
    const folder = [...v.window.document.querySelectorAll<HTMLButtonElement>('[role="dialog"] aside button[aria-expanded]')]
      .find((b) => b.textContent?.includes('업무'));
    assert.ok(folder, '폴더 단추');
    await v.click(folder);
    await v.until(() => folder.getAttribute('aria-expanded') === 'true', '폴더 펼침');

    await v.press(folder, 'Escape');
    assert.equal(drawerOf(v), null);
  } finally {
    await v.cleanup();
  }
});

function DialogWithInnerPopup({ onClose }: { onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} title="대화상자">
      <button type="button">평범한 단추</button>
      <button type="button" aria-haspopup="listbox" aria-expanded="true">고르기</button>
      <div role="listbox" aria-label="목록">
        <div role="option" aria-selected="false" tabIndex={0}>항목</div>
      </div>
      <input aria-label="스스로 처리" onKeyDownCapture={(e) => { if (e.key === 'Escape') e.preventDefault(); }} />
    </Dialog>
  );
}

test('Dialog — 평범한 요소에서 Escape 는 닫고, 안쪽 팝업·펼친 팝업 트리거·이미 처리된 키는 넘긴다', async () => {
  let closed = 0;
  const v = await mount(<DialogWithInnerPopup onClose={() => { closed++; }} />);
  try {
    const doc = v.window.document;
    await v.press(doc.querySelector('[role="option"]')!, 'Escape');
    assert.equal(closed, 0, '목록 안의 Escape 는 목록 몫');
    await v.press(doc.querySelector('button[aria-haspopup]')!, 'Escape');
    assert.equal(closed, 0, '펼친 팝업의 트리거에서 Escape 는 팝업 몫');
    await v.press(doc.querySelector('input')!, 'Escape');
    assert.equal(closed, 0, '안에서 이미 처리한(preventDefault) Escape');
    await v.press(v.byText('button', '평범한 단추')!, 'Escape');
    assert.equal(closed, 1, '평범한 단추에서는 닫는다');
    await v.press(doc.querySelector('[role="dialog"]')!, 'Escape');
    assert.equal(closed, 2, '패널 자신에서도 닫는다');
  } finally {
    await v.cleanup();
  }
});
