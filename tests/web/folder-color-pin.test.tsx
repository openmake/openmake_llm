/**
 * 폴더 색 · 대화 고정(227, 시안 v2 G10 · H7 · RM1) — 서버는 색 이름과 고정 시각(pinnedAt)을 준다.
 *  - 폴더 색: 사이드바 · 기록 레일 · 기록 행 배지 · 폴더로 옮기기 하위 메뉴에 색 점(색 없는 폴더는 폴더 아이콘).
 *    색 고르기는 라디오 묶음(색 이름 aria-label · 고른 칸 ✓) — 방향키로 옮기면 골라진다. 16진수는 쓰지 않는다(토큰 클래스).
 *  - 고정: 사이드바 "고정됨" 묶음(폴더 다음 · 날짜 묶음 앞, 줄마다 핀) · 날짜 묶음에서는 빠진다 · 고정 시각이 늦은 것부터.
 *    행 메뉴(사이드바 · 기록 · 머리줄 ▾) "고정 / 고정 풀기" → PATCH {pinned}. 상한(409 PIN_LIMIT)은 안내 문구 + 되돌림.
 *    게스트는 고정 항목이 없다(서버가 로그인한 본인 대화만 받는다).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { CONVERSATION_FOLDER_COLORS } from '@openmake/config';
import { Sidebar } from '../../apps/web/components/sidebar';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { MobileMenuButton } from '../../apps/web/components/chat/mobile-chat-header';
import { ChatHeaderTitle } from '../../apps/web/components/chat/chat-header-title';
import { ToastHost } from '../../apps/web/components/toast-host';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import { FOLDER_COLOR_CLASS } from '../../apps/web/lib/constants/folder-colors';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { fail, mount, ok, type Call, type Routes, type View } from './install-harness';
import { exposeMenuGlobals, findSidebarRow, menuItem, menuItems, menuOf, rowMenuTrigger } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const USER = { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' as const };
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null, pinnedAt: null };
const B = { id: 's-b', title: '계약서 검토', updatedAt: NOW, createdAt: NOW, folderId: 'f-work', pinnedAt: '2026-12-10T00:00:00.000Z' };
const C = { id: 's-c', title: '여행 일정', updatedAt: NOW, createdAt: NOW, folderId: null, pinnedAt: '2026-12-12T00:00:00.000Z' };
const FOLDERS = [
  { id: 'f-work', name: '업무', position: 0, sessionCount: 1, color: 'green', createdAt: NOW, updatedAt: NOW },
  { id: 'f-study', name: '공부', position: 1, sessionCount: 0, color: null, createdAt: NOW, updatedAt: NOW },
];

function routes(extra: Routes = {}, sessions: unknown[] = [A, B, C]): Routes {
  return {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/chat/conversations': () => ok({ sessions }),
    'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
    'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
    'GET /api/usage/quota': () => ok({ quota: null }),
    'GET /api/knowledge/spaces': () => ok({ spaces: [] }),
    ...extra,
  };
}

function Shell({ children, pathname = '/' }: { children: ReactNode; pathname?: string }) {
  const [c] = useState(() => new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <QueryClientProvider client={c}>{children}<ToastHost /><ConfirmHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

function signIn(loggedIn = true) {
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth(loggedIn ? { currentUser: USER, isGuestMode: false } : { currentUser: null, isGuestMode: true });
}

async function sidebarView(r: Routes, loggedIn = true): Promise<View> {
  signIn(loggedIn);
  const v = await mount(<Shell><Sidebar /></Shell>, r);
  exposeMenuGlobals(v);
  return v;
}

const doc = (v: View) => v.window.document;
const pinnedSection = (root: ParentNode) => root.querySelector<HTMLElement>('[data-pinned-sessions]');
const titlesIn = (el: Element | null | undefined) => [...(el?.querySelectorAll('li > button') ?? [])].map((b) => b.textContent?.trim());
const precedes = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & 4 /* DOCUMENT_POSITION_FOLLOWING */);
const patches = (v: View) => v.calls.filter((c: Call) => c.method === 'PATCH');

test('색 이름 → 토큰 클래스 — 서버 목록과 같은 이름 · 16진수 없음 · 다섯 언어에 이름', () => {
  assert.deepEqual(Object.keys(FOLDER_COLOR_CLASS).sort(), [...CONVERSATION_FOLDER_COLORS].sort());
  for (const cls of Object.values(FOLDER_COLOR_CLASS)) assert.match(cls, /^bg-m-[a-z]+$/);
  for (const messages of [ko, en, ja, zh, de]) {
    for (const name of [...CONVERSATION_FOLDER_COLORS, 'none', 'label']) {
      assert.ok((messages.folderColors as Record<string, string>)[name], `folderColors.${name}`);
    }
  }
});

test('사이드바 — 색 있는 폴더는 색 점, 색 없는 폴더는 폴더 아이콘', async () => {
  const v = await sidebarView(routes());
  try {
    // 폴더 줄(펼치기 단추)만 본다 — 닫힌 행 메뉴의 폴더 하위 메뉴도 DOM 에 있어 그 점까지 세지 않게
    await v.until(() => !!doc(v).querySelector('aside button[aria-expanded] [data-folder-color]'), '색 점');
    const dots = [...doc(v).querySelectorAll('aside button[aria-expanded] [data-folder-color]')];
    assert.deepEqual(dots.map((d) => d.getAttribute('data-folder-color')), ['green']);
    assert.match(dots[0].className, /bg-m-fast/);
    assert.equal(dots[0].getAttribute('aria-hidden'), 'true', '점은 꾸밈 — 이름이 뜻을 전한다');
    const study = [...doc(v).querySelectorAll<HTMLButtonElement>('aside button[aria-expanded]')].find((b) => b.textContent?.includes('공부'))!;
    assert.ok(study.querySelector('svg'), '색 없는 폴더는 아이콘');
    assert.equal(study.querySelector('[data-folder-color]'), null);
  } finally { await v.cleanup(); }
});

test('사이드바 — 새 폴더에 색을 고른다(라디오 · 방향키) → POST {name, color}', async () => {
  const v = await sidebarView(routes({ 'POST /api/chat/folders': () => ok({ folder: { id: 'f-new', name: '여행' } }) }));
  try {
    await v.until(() => !!doc(v).querySelector(`aside button[aria-label="${ko.sidebar.folders.create}"]`), '＋');
    await v.click(doc(v).querySelector(`aside button[aria-label="${ko.sidebar.folders.create}"]`)!);
    const group = doc(v).querySelector<HTMLElement>(`aside [role="radiogroup"][aria-label="${ko.folderColors.label}"]`)!;
    assert.ok(group, '색 고르기');
    const radios = [...group.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    assert.deepEqual(radios.map((r) => r.getAttribute('aria-label')), [ko.folderColors.none, ...CONVERSATION_FOLDER_COLORS.map((c) => ko.folderColors[c])]);
    assert.equal(radios[0].getAttribute('aria-checked'), 'true', '처음엔 색 없음');
    assert.deepEqual(radios.map((r) => r.tabIndex), radios.map((_, i) => (i === 0 ? 0 : -1)), 'Tab 은 묶음을 한 번에');
    assert.ok(radios.every((r) => r.className.includes('pointer-coarse:h-11')), '터치 44');
    // 방향키 → 다음 칸이 골라지고 포커스가 따라간다
    radios[0].focus();
    await v.press(radios[0], 'ArrowRight');
    const blue = () => group.querySelector<HTMLButtonElement>(`[aria-label="${ko.folderColors.blue}"]`)!;
    assert.equal(blue().getAttribute('aria-checked'), 'true');
    assert.equal(doc(v).activeElement, blue());
    assert.ok(blue().querySelector('svg'), '고른 칸에 ✓');
    // 색 칸으로 포커스가 옮겨 가도 입력 칸은 닫히지 않는다 · 누르면 그 색
    await v.click(group.querySelector(`[aria-label="${ko.folderColors.green}"]`)!);
    const input = doc(v).querySelector<HTMLInputElement>(`aside input[aria-label="${ko.sidebar.folders.namePlaceholder}"]`)!;
    assert.ok(input, '입력 칸 그대로');
    await v.type(input, '여행');
    await v.press(input, 'Enter');
    await v.until(() => v.calls.some((c) => c.method === 'POST' && c.path === '/api/chat/folders'), 'POST');
    assert.deepEqual(v.calls.find((c) => c.method === 'POST')?.body, { name: '여행', color: 'green' });
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('사이드바 — 고정됨 묶음: 폴더 다음 · 날짜 묶음 앞, 고정 시각이 늦은 것부터, 날짜 묶음에서는 빠진다', async () => {
  const v = await sidebarView(routes());
  try {
    await v.until(() => !!pinnedSection(doc(v)) && !!doc(v).querySelector('[data-recent-sessions] li'), '고정 · 날짜 묶음');
    const pinned = pinnedSection(doc(v))!;
    assert.equal(pinned.querySelector('h2')?.textContent, ko.sidebar.groups.pinned);
    assert.deepEqual(titlesIn(pinned), [C.title, B.title]);
    assert.equal(pinned.querySelectorAll('li > button svg').length, 2, '줄마다 핀');
    assert.deepEqual(titlesIn(doc(v).querySelector('[data-recent-sessions]')), [A.title]);
    const folders = [...doc(v).querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === ko.sidebar.folders.heading)!;
    assert.ok(precedes(folders, pinned) && precedes(pinned, doc(v).querySelector('[data-recent-sessions]')!), '폴더 → 고정됨 → 날짜');
  } finally { await v.cleanup(); }
});

test('드로어(390) — 고정됨이 최근 대화 맨 위(폴더보다 위)', async () => {
  signIn();
  // 채팅(`/`)은 하단 탭바가 없어 머리줄 ☰ 로 드로어를 연다
  const v = await mount(<Shell><MobileMenuButton /><MobileSidebar /></Shell>, routes());
  try {
    await v.click(doc(v).querySelector(`button[aria-label="${ko.mobileNav.openMenu}"]`)!);
    await v.until(() => !!doc(v).querySelector('[role="dialog"] [data-pinned-sessions] li'), '드로어 고정됨');
    const dialog = doc(v).querySelector('[role="dialog"]')!;
    await v.until(() => [...dialog.querySelectorAll('h2')].some((h) => h.textContent === ko.sidebar.folders.heading), '드로어 폴더');
    const pinned = pinnedSection(dialog)!;
    const folders = [...dialog.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === ko.sidebar.folders.heading)!;
    assert.ok(precedes(pinned, dialog.querySelector('[data-recent-sessions]')!) && precedes(pinned, folders));
  } finally { await v.cleanup(); }
});

test('행 메뉴 "고정" → PATCH {pinned:true}, 줄이 고정됨으로 · "고정 풀기" → {pinned:false}', async () => {
  // 서버처럼 PATCH 를 기억한다 — 목록을 다시 받아도 바뀐 고정이 남는다
  const pinnedAt: Record<string, string | null> = { 's-a': null, 's-c': C.pinnedAt };
  const v = await sidebarView(routes({
    'GET /api/chat/conversations': () => ok({ sessions: [A, B, C].map((s) => (s.id in pinnedAt ? { ...s, pinnedAt: pinnedAt[s.id] } : s)) }),
    'PATCH /api/chat/sessions/s-a': () => { pinnedAt['s-a'] = '2026-12-13T00:00:00.000Z'; return ok({ updated: true, pinnedAt: pinnedAt['s-a'] }); },
    'PATCH /api/chat/sessions/s-c': () => { pinnedAt['s-c'] = null; return ok({ updated: true, pinnedAt: null }); },
  }));
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    // 고정하지 않은 줄은 "고정"
    let trigger = rowMenuTrigger(v, A.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    assert.equal(menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.unpin), undefined);
    await v.click(menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.pin)!);
    await v.until(() => patches(v).length === 1, 'PATCH');
    assert.deepEqual(patches(v).map((c) => [c.path.split('?')[0], c.body]), [['/api/chat/sessions/s-a', { pinned: true }]]);
    await v.until(() => titlesIn(pinnedSection(doc(v))).includes(A.title), '고정됨으로');

    // 고정한 줄은 "고정 풀기"
    trigger = rowMenuTrigger(v, C.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    await v.click(menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.unpin)!);
    await v.until(() => patches(v).length === 2, 'PATCH 풀기');
    assert.deepEqual(patches(v)[1].body, { pinned: false });
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('고정 상한(409 PIN_LIMIT) — 안내 문구를 보이고 줄을 되돌린다', async () => {
  const v = await sidebarView(routes({
    'PATCH /api/chat/sessions/s-a': () => fail(409, 'PIN_LIMIT', '대화는 최대 10개까지 고정할 수 있습니다'),
  }));
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    const trigger = rowMenuTrigger(v, A.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    await v.click(menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.pin)!);
    await v.until(() => !!doc(v).querySelector('[data-toast-tone="error"]'), '안내');
    assert.equal(doc(v).querySelector('[data-toast-tone="error"] span.block')?.textContent, ko.sidebar.rowMenu.pinLimit);
    assert.ok(!titlesIn(pinnedSection(doc(v))).includes(A.title), '고정됨에 남지 않는다');
  } finally { await v.cleanup(); }
});

test('게스트 — 행 메뉴에 고정이 없다', async () => {
  const v = await sidebarView(routes({}, [A]), false);
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    const trigger = rowMenuTrigger(v, A.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    const labels = menuItems(menuOf(v, trigger)).map((el) => el.textContent?.trim());
    assert.ok(!labels.includes(ko.sidebar.rowMenu.pin) && !labels.includes(ko.sidebar.rowMenu.unpin), labels.join(','));
  } finally { await v.cleanup(); }
});

test('폴더로 옮기기 하위 메뉴 — 색 있는 폴더 이름 앞에 색 점', async () => {
  const v = await sidebarView(routes());
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    const trigger = rowMenuTrigger(v, A.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    const work = menuItem(menuOf(v, trigger), '업무')!;
    assert.equal(work.querySelector('[data-folder-color]')?.getAttribute('data-folder-color'), 'green');
    assert.equal(menuItem(menuOf(v, trigger), '공부')!.querySelector('[data-folder-color]'), null);
  } finally { await v.cleanup(); }
});

test('머리줄 제목 ▾ — 고정한 대화는 "고정 풀기", 누르면 PATCH {pinned:false}', async () => {
  signIn();
  useAppStore.setState({ currentSessionId: C.id, chatHistory: [{ role: 'user', content: '질문' }] });
  const v = await mount(<Shell><Sidebar /><header><ChatHeaderTitle /></header></Shell>, routes({
    'PATCH /api/chat/sessions/s-c': () => ok({ updated: true, pinnedAt: null }),
  }));
  try {
    exposeMenuGlobals(v);
    await v.until(() => !!doc(v).querySelector('[data-chat-title]')?.textContent?.includes(C.title), '제목');
    const trigger = doc(v).querySelector<HTMLButtonElement>('[data-chat-title]')!;
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    const labels = menuItems(menuOf(v, trigger)).map((el) => el.textContent?.trim());
    assert.ok(labels.includes(ko.sidebar.rowMenu.unpin), labels.join(','));
    await v.click(menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.unpin)!);
    await v.until(() => patches(v).length === 1, 'PATCH');
    assert.deepEqual(patches(v)[0].body, { pinned: false });
  } finally { await v.cleanup(); }
});

test('기록 화면 — 고정됨 묶음이 맨 위 · 폴더 배지에 색 점 · 행 메뉴 고정 풀기', async () => {
  signIn();
  const v = await mount(<Shell pathname="/history"><HistoryPage /></Shell>, routes({
    'PATCH /api/chat/sessions/s-b': () => ok({ updated: true, pinnedAt: null }),
  }));
  try {
    exposeMenuGlobals(v);
    await v.until(() => !!doc(v).querySelector('#history-group-pinned'), '고정됨 묶음');
    assert.equal(doc(v).querySelector('#history-group-pinned')?.textContent, ko.history.group.pinned);
    const sectionsInOrder = [...doc(v).querySelectorAll('section[aria-labelledby^="history-group-"]')].map((s) => s.getAttribute('aria-labelledby'));
    assert.equal(sectionsInOrder[0], 'history-group-pinned');
    const pinned = doc(v).querySelector('section[aria-labelledby="history-group-pinned"]')!;
    assert.deepEqual([...pinned.querySelectorAll('li span.block')].map((s) => s.textContent), [C.title, B.title]);
    // B 는 초록 폴더 — 배지 앞에 색 점
    await v.until(() => !!pinned.querySelector('[data-folder-color="green"]'), '배지 색 점');
    // 행 메뉴 "고정 풀기" — 같은 PATCH
    const trigger = [...pinned.querySelectorAll<HTMLButtonElement>('button[data-history-row-menu]')][1];
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    await v.click(menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.unpin)!);
    await v.until(() => patches(v).length === 1, 'PATCH');
    assert.deepEqual([patches(v)[0].path.split('?')[0], patches(v)[0].body], ['/api/chat/sessions/s-b', { pinned: false }]);
    await v.until(() => ![...pinned.querySelectorAll('li span.block')].some((s) => s.textContent === B.title), '고정됨에서 빠진다');
  } finally { await v.cleanup(); }
});

test('기록 레일 — 색 점 · 새 폴더 색 POST · 고치기에서 색만 바꾸면 PATCH {color} 만', async () => {
  signIn();
  const v = await mount(<Shell pathname="/history"><HistoryPage /></Shell>, routes({
    'POST /api/chat/folders': () => ok({ folder: { id: 'f-new', name: '여행' } }),
    'PATCH /api/chat/folders/f-work': () => ok({ folder: { ...FOLDERS[0], color: 'purple' } }),
  }));
  try {
    const rail = () => doc(v).querySelector<HTMLElement>(`nav[aria-label="${ko.history.folders.railFolders}"]`)!;
    await v.until(() => !!rail()?.querySelector('[data-folder-color="green"]'), '레일 색 점');
    // 새 폴더 + 색
    await v.click(rail().querySelector(`button[aria-label="${ko.history.folders.create}"]`)!);
    const createForm = rail().querySelector('form')!;
    await v.click(createForm.querySelector(`[role="radio"][aria-label="${ko.folderColors.amber}"]`)!);
    await v.type(createForm.querySelector<HTMLInputElement>(`input[aria-label="${ko.history.folders.namePlaceholder}"]`)!, '여행');
    await v.click(createForm.querySelector(`button[aria-label="${ko.history.folders.save}"]`)!);
    await v.until(() => v.calls.some((c) => c.method === 'POST' && c.path === '/api/chat/folders'), 'POST');
    assert.deepEqual(v.calls.find((c) => c.method === 'POST')?.body, { name: '여행', color: 'amber' });
    // 고치기 — 지금 색이 골라진 채 열리고, 색만 바꾸면 이름은 보내지 않는다
    await v.click(rail().querySelector(`button[aria-label="${ko.history.folders.renameAria.replace('{name}', '업무')}"]`)!);
    const editForm = [...rail().querySelectorAll('form')].find((f) => f.querySelector(`input[aria-label="${ko.history.folders.rename}"]`))!;
    assert.equal(editForm.querySelector(`[role="radio"][aria-label="${ko.folderColors.green}"]`)?.getAttribute('aria-checked'), 'true');
    await v.click(editForm.querySelector(`[role="radio"][aria-label="${ko.folderColors.purple}"]`)!);
    await v.click(editForm.querySelector(`button[aria-label="${ko.history.folders.save}"]`)!);
    await v.until(() => patches(v).length === 1, 'PATCH');
    assert.deepEqual([patches(v)[0].path, patches(v)[0].body], ['/api/chat/folders/f-work', { color: 'purple' }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
