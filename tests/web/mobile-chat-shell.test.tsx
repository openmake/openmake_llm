/**
 * 좁은 화면 채팅 셸(시안 v2 L19 · MB1 · MB2) — 채팅(`/`)만 하단 탭바를 그리지 않고, 머리줄 ☰ · 제목 ▾ · ✎ 를 쓴다.
 *  - ☰ 는 탭바 "메뉴" 와 같은 드로어를 연다(store.mobileDrawerOpen) — 닫으면 포커스가 ☰ 로 돌아온다.
 *  - <main> 아래 여백(탭바 높이)은 탭바가 있는 화면에만.
 *  - 머리줄 오른쪽의 공유 · 아티팩트는 좁은 화면에서 제목 ▾ 메뉴로 옮긴다 — 넓은 화면의 제목 메뉴는 그대로.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { MobileMenuButton, MobileNewChatButton } from '../../apps/web/components/chat/mobile-chat-header';
import { ChatHeaderTitle } from '../../apps/web/components/chat/chat-header-title';
import { WorkspaceMain } from '../../apps/web/components/workspace-main';
import { hasMobileTabBar } from '../../apps/web/lib/mobile-shell';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes, type View } from './install-harness';
import { exposeMenuGlobals, menuItem, menuItems, menuOf } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const SESSION = { id: 's-1', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null, pinnedAt: null };
const routes: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [SESSION] }),
  'GET /api/chat/folders': () => ok({ folders: [] }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
  'GET /api/knowledge/spaces': () => ok({ spaces: [] }),
};

function Shell({ children, pathname }: { children: ReactNode; pathname: string }) {
  const [c] = useState(() => new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <QueryClientProvider client={c}>{children}</QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

function signIn() {
  const store = useAppStore.getState();
  store.clearChat();
  store.setMobileDrawerOpen(false);
  store.setAuth({ currentUser: { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' }, isGuestMode: false });
}

/** 좁은 셸(lg 아래)로 보이게 — useNarrowShell 이 보는 matchMedia */
const narrow = (w: View['window']) => {
  (w as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => ({
    matches: q === '(max-width: 63.99rem)', addEventListener() {}, removeEventListener() {},
  });
};

const doc = (v: View) => v.window.document;
const tabBar = (v: View) => doc(v).querySelector('nav[data-toast-clearance]');
const drawer = (v: View) => doc(v).querySelector(`[role="dialog"][aria-label="${ko.mobileNav.openMenu}"]`);

test('하단 탭바는 채팅(/)에서만 빠지고, <main> 아래 여백도 탭바가 있는 화면에만 둔다', async () => {
  signIn();
  assert.equal(hasMobileTabBar('/'), false);
  assert.equal(hasMobileTabBar('/history'), true);
  for (const [pathname, bar] of [['/', false], ['/history', true], ['/admin/users', true]] as const) {
    const v = await mount(<Shell pathname={pathname}><MobileSidebar /><WorkspaceMain><p>본문</p></WorkspaceMain></Shell>, routes);
    try {
      assert.equal(!!tabBar(v), bar, `${pathname} 탭바`);
      const cls = (doc(v).querySelector('main[data-workspace-main]')!.getAttribute('class') ?? '').split(/\s+/);
      assert.equal(cls.includes('pb-[calc(3.25rem+env(safe-area-inset-bottom))]'), bar, `${pathname} 아래 여백`);
      assert.ok(cls.includes('lg:pb-0'), 'lg 이상은 0');
    } finally { await v.cleanup(); }
  }
});

test('머리줄 ☰ 는 탭바 "메뉴" 와 같은 드로어를 열고, 닫으면 포커스가 ☰ 로 돌아온다', async () => {
  signIn();
  const v = await mount(<Shell pathname="/"><header><MobileMenuButton /></header><MobileSidebar /></Shell>, routes);
  try {
    const menu = doc(v).querySelector<HTMLButtonElement>(`header button[aria-label="${ko.mobileNav.openMenu}"]`)!;
    assert.ok(menu, '☰ 단추(이름 openMenu)');
    assert.equal(menu.getAttribute('aria-haspopup'), 'dialog');
    assert.ok(menu.getAttribute('class')!.split(/\s+/).includes('h-11') && menu.getAttribute('class')!.split(/\s+/).includes('w-11'), '44×44');
    assert.ok(menu.getAttribute('class')!.split(/\s+/).includes('lg:hidden'), 'lg 이상은 그리지 않는다');
    await v.click(menu);
    await v.until(() => !!drawer(v), '드로어 열림');
    assert.equal(useAppStore.getState().mobileDrawerOpen, true);
    await v.until(() => drawer(v)!.contains(doc(v).activeElement), '포커스가 드로어 안');
    await v.press(drawer(v)!, 'Escape');
    await v.until(() => !drawer(v), '드로어 닫힘');
    assert.equal(doc(v).activeElement, menu, '닫은 뒤 포커스는 ☰');
  } finally { await v.cleanup(); }
});

test('✎ 는 새 대화 — 쓰던 대화를 비운다', async () => {
  signIn();
  useAppStore.setState({ currentSessionId: SESSION.id, chatHistory: [{ role: 'user', content: '질문' }] as never });
  const v = await mount(<Shell pathname="/"><header><MobileNewChatButton /></header></Shell>, routes);
  try {
    const compose = doc(v).querySelector<HTMLAnchorElement>(`header a[aria-label="${ko.sidebar.newChat}"]`)!;
    assert.equal(compose.getAttribute('href'), '/');
    assert.ok(compose.getAttribute('class')!.split(/\s+/).includes('lg:hidden'));
    await v.click(compose);
    assert.equal(useAppStore.getState().currentSessionId, null);
    assert.equal(useAppStore.getState().chatHistory.length, 0);
  } finally { await v.cleanup(); }
});

async function titleMenu(v: View): Promise<HTMLElement> {
  exposeMenuGlobals(v);
  // 목록 캐시를 채우는 사이드바가 없어 제목은 첫 질문 앞부분(임시 제목)이다
  await v.until(() => !!doc(v).querySelector('[data-chat-title]')?.textContent?.includes('질문'), '제목');
  const trigger = doc(v).querySelector<HTMLButtonElement>('[data-chat-title]')!;
  await v.click(trigger);
  await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
  return menuOf(v, trigger);
}

test('좁은 화면 — 제목 ▾ 메뉴에 공유 · 아티팩트가 들고, 공유는 공유 창을, 아티팩트는 패널을 연다', async () => {
  signIn();
  useAppStore.setState({
    currentSessionId: SESSION.id, chatHistory: [{ role: 'user', content: '질문' }] as never,
    artifacts: [{ id: 'a1' }, { id: 'a2' }] as never, artifactPanelOpen: false,
  });
  const v = await mount(<Shell pathname="/"><header><ChatHeaderTitle /></header></Shell>, routes, { beforeRender: narrow });
  try {
    const labels = menuItems(await titleMenu(v)).map((el) => el.textContent?.trim());
    const artifacts = ko.artifacts.artifactCount.replace('{count}', '2');
    assert.ok(labels.includes(ko.conversationShare.button), labels.join(','));
    assert.ok(labels.includes(artifacts), labels.join(','));
    assert.ok(labels.indexOf(artifacts) < labels.indexOf(ko.sidebar.rowMenu.delete), '삭제 앞');
    const trigger = doc(v).querySelector<HTMLButtonElement>('[data-chat-title]')!;
    await v.click(menuItem(menuOf(v, trigger), artifacts)!);
    assert.equal(useAppStore.getState().artifactPanelOpen, true);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴 다시');
    await v.click(menuItem(menuOf(v, trigger), ko.conversationShare.button)!);
    await v.until(() => v.text().includes(ko.conversationShare.title), '공유 창');
  } finally { await v.cleanup(); }
});

test('넓은 화면(lg 이상) — 제목 ▾ 메뉴는 종전 그대로(공유 · 아티팩트는 머리줄 오른쪽 단추)', async () => {
  signIn();
  useAppStore.setState({ currentSessionId: SESSION.id, chatHistory: [{ role: 'user', content: '질문' }] as never, artifacts: [{ id: 'a1' }] as never });
  const v = await mount(<Shell pathname="/"><header><ChatHeaderTitle /></header></Shell>, routes);
  try {
    const labels = menuItems(await titleMenu(v)).map((el) => el.textContent?.trim());
    assert.ok(!labels.includes(ko.conversationShare.button), labels.join(','));
    assert.ok(!labels.includes(ko.artifacts.artifactCount.replace('{count}', '1')), labels.join(','));
  } finally { await v.cleanup(); }
});
