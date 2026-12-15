/**
 * 모바일 드로어 — 지금 화면과 같은 곳을 가리키는 링크를 눌러도 드로어가 닫힌다(drawer-close 보고서 ⑥-1).
 * 드로어는 주소·새 대화 신호·팔레트가 바뀔 때만 닫혀서, `/agent-tasks` 에서 "에이전트 작업"·`/` 에서 로고·`/settings` 에서
 * 계정 메뉴의 "설정"처럼 주소가 그대로인 링크는 눌러도 드로어가 남았다. 드로어가 안의 링크 클릭을 받아 닫는다.
 * 이동이 아닌 것 — 새 탭으로 여는 클릭(⌘/Ctrl/Shift/가운데 단추)·target=_blank 링크·메뉴를 여는 단추·접기 단추 — 에서는
 * 닫지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { MobileMenuButton } from '../../apps/web/components/chat/mobile-chat-header';
import { EXTERNAL_LINKS } from '../../apps/web/lib/external-links';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type View } from './install-harness';
import { exposeMenuGlobals, menuItem, menuOf, rowMenuTrigger } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 0, createdAt: NOW, updatedAt: NOW }];
const SPACE = {
  id: 'sp-1', name: '제품 문서', description: null, icon: null, scopeType: 'personal', instructions: null, canEdit: true,
  documentCount: 0, conversationCount: 0, processingCount: 0, failedCount: 0, createdAt: NOW, updatedAt: NOW,
};

const ROUTES = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [A] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
  'GET /api/knowledge/spaces': () => ok({ spaces: [SPACE] }),
  'GET /api/knowledge/spaces/sp-1': () => ok({ space: { ...SPACE, documents: [], conversations: [] } }),
};

async function view(pathname: string) {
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
        <QueryClientProvider client={client}>{pathname === '/' && <MobileMenuButton />}<MobileSidebar /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    ROUTES,
  );
  exposeMenuGlobals(v);
  return { v, pushes, done: async () => { await v.cleanup(); client.clear(); } };
}

const drawer = (v: View) => v.window.document.querySelector('[role="dialog"]');

async function openDrawer(v: View) {
  await v.click(v.window.document.querySelector(`button[aria-label="${ko.mobileNav.openMenu}"]`)!);
  await v.until(() => !!drawer(v), '드로어 열림');
  await v.until(() => !!drawer(v)?.querySelector('aside li > button'), '드로어의 대화 목록');
}

const link = (v: View, text: string) => {
  const a = v.byText<HTMLAnchorElement>('[role="dialog"] a', text);
  if (!a) throw new Error(`드로어에 링크 없음: ${text}`);
  return a;
};

/** 수정 키·단추를 고른 클릭 — 하네스의 click 은 수정 키 없는 왼쪽 단추다 */
async function clickWith(v: View, el: Element, init: MouseEventInit, type: 'click' | 'auxclick' = 'click') {
  await act(async () => { el.dispatchEvent(new v.window.MouseEvent(type, { bubbles: true, cancelable: true, ...init })); });
}

/** 닫히지 않아야 하는 동작 뒤에 — 닫힘이 늦게 오는 것까지 잡도록 잠시 기다린 뒤 본다 */
async function assertStaysOpen(v: View, what: string) {
  await v.settle(50);
  assert.ok(drawer(v), `${what} — 드로어가 그대로 있어야 한다`);
}

test('/agent-tasks 에서 드로어의 "에이전트 작업"(지금 화면) — 드로어가 닫힌다', async () => {
  const { v, done } = await view('/agent-tasks');
  try {
    await openDrawer(v);
    const a = link(v, ko.nav.items.agentTasks);
    assert.equal(a.getAttribute('href'), '/agent-tasks');
    assert.equal(a.getAttribute('aria-current'), 'page', '지금 화면 링크');
    await v.click(a);
    await v.until(() => !drawer(v), '드로어가 닫힌다');
  } finally {
    await done();
  }
});

// 실제 브라우저는 사용자 클릭의 리스너 사이마다 microtask 를 돌린다. 닫기가 microtask 에서 반영되면 버블 단계 전에 드로어가
// 내려가 링크가 DOM 에서 빠지고, Next Link 가 클릭을 받지 못해 문서를 통째로 다시 불러온다(2026-12-12 390 폭 실측).
// 그래서 닫기는 클릭 처리가 다 끝난 다음 작업에서 반영돼야 한다 — 클릭 직후 microtask 를 다 돌려도 링크는 아직 붙어 있다.
// (act 안에서는 React 가 갱신을 act 끝에 모아 반영해 이 순서가 안 보이므로, 이 클릭만 act 밖에서 보낸다)
test('닫기는 클릭 처리가 끝난 다음 작업에서 — 같은 클릭 안(microtask)에서 링크를 떼지 않는다', async () => {
  const { v, done } = await view('/agent-tasks');
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const actEnv = g.IS_REACT_ACT_ENVIRONMENT;
  try {
    await openDrawer(v);
    const a = link(v, ko.nav.items.agentTasks);
    g.IS_REACT_ACT_ENVIRONMENT = false;
    a.dispatchEvent(new v.window.MouseEvent('click', { bubbles: true, cancelable: true }));
    for (let i = 0; i < 10; i++) await Promise.resolve();
    assert.ok(a.isConnected && drawer(v), '클릭 직후 microtask 를 다 돌려도 링크·드로어는 그대로');
    g.IS_REACT_ACT_ENVIRONMENT = actEnv;
    await v.until(() => !drawer(v), '다음 작업에서 드로어가 닫힌다');
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = actEnv;
    await done();
  }
});

test('/ 에서 드로어의 로고(지금 화면) — 드로어가 닫히고, 대화는 그대로', async () => {
  const { v, done } = await view('/');
  try {
    useAppStore.getState().setCurrentSessionId('s-a');
    await openDrawer(v);
    const logo = drawer(v)!.querySelector('aside a svg[role="img"][aria-label="OpenMake"]')!.closest('a')!;
    assert.equal(logo.getAttribute('href'), '/');
    await v.click(logo);
    await v.until(() => !drawer(v), '드로어가 닫힌다');
    assert.equal(useAppStore.getState().currentSessionId, 's-a', '로고는 지금 대화를 유지한다(새 대화가 아니다)');
  } finally {
    await done();
  }
});

test('/settings 에서 계정 메뉴의 "설정"(지금 화면) — 메뉴를 열 때는 그대로, 고르면 드로어가 닫힌다', async () => {
  const { v, done } = await view('/settings');
  try {
    await openDrawer(v);
    const trigger = drawer(v)!.querySelector<HTMLButtonElement>(`button[aria-label="${ko.sidebar.accountMenu}"]`)!;
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '계정 메뉴 열림');
    await assertStaysOpen(v, '계정 메뉴를 여는 단추');

    const settings = menuItem(menuOf(v, trigger), ko.nav.items.settings)!;
    assert.equal(settings.tagName, 'A');
    assert.equal(settings.getAttribute('href'), '/settings');
    assert.ok(drawer(v)!.contains(settings), '계정 메뉴(popover)도 드로어 DOM 안이다');
    await v.click(settings);
    await v.until(() => !drawer(v), '드로어가 닫힌다');
  } finally {
    await done();
  }
});

test('새 탭으로 여는 클릭(⌘·Ctrl·Shift·가운데 단추)은 드로어를 닫지 않는다', async () => {
  const { v, done } = await view('/agent-tasks');
  try {
    await openDrawer(v);
    const a = () => link(v, ko.nav.items.agentTasks);
    await clickWith(v, a(), { metaKey: true });
    await assertStaysOpen(v, '⌘ 클릭');
    await clickWith(v, a(), { ctrlKey: true });
    await assertStaysOpen(v, 'Ctrl 클릭');
    await clickWith(v, a(), { shiftKey: true });
    await assertStaysOpen(v, 'Shift 클릭');
    // 가운데 단추는 click 이 아니라 auxclick 이다 — 브라우저처럼 보낸다
    await clickWith(v, a(), { button: 1 }, 'auxclick');
    await assertStaysOpen(v, '가운데 단추');
  } finally {
    await done();
  }
});

test('메뉴를 여는 단추·접기 단추는 드로어를 닫지 않는다', async () => {
  const { v, done } = await view('/');
  try {
    await openDrawer(v);
    const doc = v.window.document;

    const rowMenu = rowMenuTrigger(v, A.title);
    await v.click(rowMenu);
    await v.until(() => rowMenu.getAttribute('aria-expanded') === 'true', '⋯ 메뉴 열림');
    await assertStaysOpen(v, '대화 ⋯ 메뉴');
    await v.click(rowMenu);

    const folder = v.byText('[role="dialog"] aside button', `${FOLDERS[0].name}0`)!;
    await v.click(folder);
    await v.until(() => folder.getAttribute('aria-expanded') === 'true', '폴더 펼침');
    await assertStaysOpen(v, '폴더 펼치기');

    const space = doc.querySelector<HTMLButtonElement>(
      `[role="dialog"] button[aria-label="${ko.knowledge.sidebar.expandSpace.replace('{name}', SPACE.name)}"]`,
    )!;
    await v.click(space);
    await v.until(() => space.getAttribute('aria-expanded') === 'true', '프로젝트 펼침');
    await assertStaysOpen(v, '프로젝트 펼치기');

    const activity = v.byText('[role="dialog"] aside button', ko.activity.title)!;
    await v.click(activity);
    await v.until(() => activity.getAttribute('aria-expanded') === 'true', '지금 하는 일 펼침');
    await assertStaysOpen(v, '지금 하는 일 펼치기');
  } finally {
    await done();
  }
});

test('계정 메뉴의 자매 서비스(target=_blank) — 메뉴만 닫히고 드로어는 그대로', async () => {
  // homepage 는 다른 출처, bench 는 같은 출처의 SSO 경로(`/api/auth/sso/authorize?client=bench`) — 둘 다 새 탭으로 연다
  const links = EXTERNAL_LINKS as { homepage: string; bench: string };
  const before = { ...links };
  links.homepage = 'https://homepage.example.com/';
  links.bench = 'https://bench.example.com/';
  const { v, done } = await view('/');
  try {
    await openDrawer(v);
    const trigger = drawer(v)!.querySelector<HTMLButtonElement>(`button[aria-label="${ko.sidebar.accountMenu}"]`)!;
    for (const [label, href] of [[ko.sidebar.homepage, links.homepage], [ko.sidebar.bench, EXTERNAL_LINKS.benchSso]]) {
      if (trigger.getAttribute('aria-expanded') !== 'true') await v.click(trigger);
      await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '계정 메뉴 열림');
      const item = menuItem(menuOf(v, trigger), label)!;
      assert.equal(item.getAttribute('href'), href);
      assert.equal(item.getAttribute('target'), '_blank');
      await v.click(item);
      await assertStaysOpen(v, `새 탭으로 여는 ${label}`);
    }
  } finally {
    await done();
    Object.assign(links, before);
  }
});
