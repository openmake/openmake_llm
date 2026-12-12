/**
 * 사이드바 시안 v2 다듬기(mockup-audit 묶음 3) — G8 묶음 이름 서체 · G7 단축키 키캡 · G18 메뉴 고정.
 *
 * - G8: 묶음 이름은 시안 `.x-gh` 처럼 본문 서체 · 500 · 행간 1.45 다. 요소가 h2 라 `app/globals.css` 의 층 밖 전역
 *   `h1–h4`(제목 서체 · --fw-heading · 제목 자간)가 utilities 층의 클래스를 이겨 라이트에서 Space Grotesk 600 으로 그려졌다.
 * - G7: 단축키는 글쇠마다 키캡 하나(시안 `X.kbd('⌘','⇧','O')`). 행의 글자는 이름 그대로다(키 글자는 ::after).
 * - G18: 메뉴는 고정하고 폴더 · 대화 목록만 스크롤한다(시안 `.x-side-actions` · `.x-side-scroll`). 목록 칸은 메뉴를 담은
 *   nav 의 자식이고 최소 높이가 있어, 낮은 화면에서는 nav 가 스크롤돼 메뉴도 닿는다(브라우저 실측은 보고서).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Sidebar } from '../../apps/web/components/sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import { isMacPlatform, shortcutKeys, shortcutLabel, type ShortcutId } from '../../apps/web/lib/keyboard-shortcuts';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes } from './install-harness';
import { sidebarRow } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 0, createdAt: NOW, updatedAt: NOW }];

const routes: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [A] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
};

async function view(size: 'desktop' | 'drawer' = 'desktop') {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth({ currentUser: { id: 'u1', email: 'name@example.com', name: '관리자', role: 'admin' }, isGuestMode: false });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}><Sidebar size={size} /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
  await v.until(() => !!v.byText('aside h2', ko.sidebar.groups.today) && !!v.byText('aside h2', ko.sidebar.folders.heading), '목록');
  return { v, done: async () => { await v.cleanup(); client.clear(); } };
}

const classes = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

test('G8 묶음 이름 — 본문 서체 · 500 · 자간 0 을 전역 h1–h4 보다 앞세우고(!), 행간은 1.45', async () => {
  const { v, done } = await view();
  try {
    for (const name of [ko.sidebar.groups.today, ko.sidebar.folders.heading]) {
      const heading = v.byText<HTMLHeadingElement>('aside h2', name)!;
      const cls = classes(heading);
      for (const want of ['font-sans!', 'font-medium!', 'tracking-normal!', 'leading-[1.45]', 'text-xs', 'text-muted']) {
        assert.ok(cls.includes(want), `${name}: ${want} — ${heading.className}`);
      }
    }
  } finally {
    await done();
  }
});

test('G7 단축키 표기 — 글쇠 목록과 이어 붙인 표기는 지금과 같다', () => {
  assert.deepEqual(shortcutKeys('newChat', true), ['⌘', '⇧', 'O']);
  assert.deepEqual(shortcutKeys('newChat', false), ['Ctrl', 'Shift', 'O']);
  assert.deepEqual(shortcutKeys('commandPalette', true), ['⌘', 'K']);
  assert.deepEqual(shortcutKeys('toggleSidebar', false), ['Ctrl', '\\']);
  assert.equal(shortcutLabel('newChat', true), '⌘⇧O');
  assert.equal(shortcutLabel('newChat', false), 'Ctrl+Shift+O');
  assert.equal(shortcutLabel('commandPalette', false), 'Ctrl+K');
});

test('G7 사이드바 단축키 — 글쇠마다 키캡(kbd) 하나, 행의 글자는 이름 그대로', async () => {
  const { v, done } = await view();
  try {
    const mac = isMacPlatform();
    const rows: [string, ShortcutId][] = [[ko.sidebar.newChat, 'newChat'], [ko.sidebarRail.search, 'commandPalette']];
    for (const [name, id] of rows) {
      const row = v.byText<HTMLElement>('aside a, aside button', name);
      assert.ok(row, `${name} 행의 글자에 키 글자가 섞이지 않는다`);
      const hint = row.querySelector('[data-shortcut]')!;
      assert.equal(hint.getAttribute('aria-hidden'), 'true');
      assert.equal(hint.getAttribute('data-shortcut'), shortcutLabel(id, mac));
      const keys = [...hint.querySelectorAll('kbd')];
      assert.deepEqual(keys.map((k) => k.getAttribute('data-key')), shortcutKeys(id, mac));
      for (const key of keys) {
        assert.equal(key.textContent, '', '글자는 ::after');
        for (const want of ['after:content-[attr(data-key)]', 'border', 'border-b-2', 'rounded-sm', 'bg-surface', 'text-[11px]', 'font-medium', 'text-muted', 'min-w-[18px]']) {
          assert.ok(classes(key).includes(want), `${want} — ${key.className}`);
        }
      }
    }
  } finally {
    await done();
  }
});

/** 그 요소를 스크롤하는 가장 가까운 조상 칸(overflow-y-auto) */
const scroller = (el: Element) => el.parentElement?.closest('.overflow-y-auto') ?? null;

for (const size of ['desktop', 'drawer'] as const) {
  test(`G18 메뉴 고정(${size}) — 메뉴와 폴더·대화 목록은 다른 스크롤 칸, 목록 칸은 메뉴를 담은 nav 의 자식이고 최소 높이가 있다`, async () => {
    const { v, done } = await view(size);
    try {
      const doc = v.window.document;
      const firstMenu = doc.querySelector('aside a[href="/agent-tasks"]')!;
      const lastMenu = doc.querySelector('aside a[href="/admin"]')!;
      const chat = sidebarRow(v, A.title).querySelector(':scope > button')!;
      const folders = v.byText<HTMLHeadingElement>('aside h2', ko.sidebar.folders.heading)!;
      const nav = scroller(firstMenu)!;
      const list = scroller(chat)!;
      assert.ok(nav && list);
      assert.notEqual(nav, list, '메뉴는 대화 목록과 함께 스크롤하지 않는다');
      assert.equal(nav.tagName, 'NAV');
      assert.equal(scroller(lastMenu), nav);
      assert.equal(scroller(folders), list, '폴더도 목록 칸에 있다');
      assert.ok(classes(firstMenu.closest('nav > div')!).includes('shrink-0'), '메뉴 칸은 줄지 않는다');
      // 낮은 화면 — 목록 칸이 최소 높이에 닿으면 nav 가 메뉴와 목록을 함께 스크롤한다(잘리거나 닿지 못하는 메뉴가 없다)
      assert.equal(list.parentElement, nav);
      for (const want of ['flex', 'flex-col', 'overflow-y-auto', 'min-h-0', 'flex-1']) assert.ok(classes(nav).includes(want), `nav: ${want}`);
      for (const want of ['flex-1', 'overflow-y-auto', size === 'drawer' ? 'min-h-44' : 'min-h-36']) assert.ok(classes(list).includes(want), `목록: ${want}`);
      // 새 대화 · 검색은 nav 밖 — 늘 보인다
      assert.equal(nav.contains(v.byText('aside a', ko.sidebar.newChat)!), false);
    } finally {
      await done();
    }
  });
}
