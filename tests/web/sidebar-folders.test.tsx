/**
 * 사이드바 v2(시안 04) — 폴더 묶음 · 대화 행 ⋯ 메뉴(키보드) · 폴더로 옮기기 · 이름 바꾸기 · 사용량 요약.
 * 폴더 API 는 대화 기록 화면과 같은 `/api/chat/folders` 와 세션 PATCH `{folderId}` 를 쓴다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Sidebar } from '../../apps/web/components/sidebar';
import { ToastHost } from '../../apps/web/components/toast-host';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Call, type Routes, type View } from './install-harness';
import { chooseRowMenuItem, exposeMenuGlobals, findSidebarRow, menuItem, menuItems, menuOf, rowMenuTrigger } from './sidebar-test-helpers';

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
    // 최근 대화(excludeHidden)와 폴더 안 대화(folderId)를 같은 경로로 받는다 — 익명 id 가 붙을 수 있어 경로로 맞춘다
    'GET /api/chat/conversations': (call) => ok({ sessions: call.path.includes('folderId=f-work') ? [B] : [A, B] }),
    'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
    'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
    'GET /api/usage/quota': () => ok({ quota: null }),
    ...extra,
  };
}

async function view(routes: Routes, { loggedIn = true }: { loggedIn?: boolean } = {}) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth(loggedIn
    ? { currentUser: { id: 'u1', email: 'u1@example.com', name: '유저', role: 'user' }, isGuestMode: false }
    : { currentUser: null, isGuestMode: true });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}><Sidebar /><ToastHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
  exposeMenuGlobals(v);
  return v;
}

const folderButton = (v: View, name: string) =>
  [...v.window.document.querySelectorAll<HTMLButtonElement>('aside button[aria-expanded]')].find(
    (b) => b.querySelector('span')?.textContent?.trim() === name,
  );
const patches = (v: View) => v.calls.filter((c: Call) => c.method === 'PATCH');

test('폴더 묶음 — 이름 muted 머리 아래 폴더와 대화 수, 누르면 그 폴더의 대화만 불러와 편다', async () => {
  const v = await view(baseRoutes());
  try {
    await v.until(() => !!folderButton(v, '업무'), '폴더 목록');
    const heading = v.byText<HTMLHeadingElement>('aside h2', ko.sidebar.folders.heading)!;
    assert.ok(heading, '폴더 머리');
    assert.match(heading.className, /text-muted/);
    assert.doesNotMatch(heading.className, /text-faint/);
    const work = folderButton(v, '업무')!;
    assert.equal(work.textContent?.replace(/\s+/g, ''), '업무1');
    assert.equal(work.getAttribute('aria-expanded'), 'false');
    // 펼치기 전에는 폴더 안 대화를 묻지 않는다 — 목록 요청은 최근 대화 한 번뿐
    assert.equal(v.calls.filter((c) => c.path.startsWith('/api/chat/conversations')).length, 1);

    await v.click(work);
    assert.equal(work.getAttribute('aria-expanded'), 'true');
    await v.until(() => v.calls.some((c) => c.path === '/api/chat/conversations?folderId=f-work&limit=20'), '폴더 대화 요청');
    const list = v.window.document.getElementById(work.getAttribute('aria-controls')!)!;
    await v.until(() => !!list.querySelector('li > button'), '폴더 대화');
    assert.deepEqual([...list.querySelectorAll('li > button')].map((b) => b.textContent?.trim()), [B.title]);

    // 날짜 묶음 이름도 muted
    const today = v.byText<HTMLHeadingElement>('aside h2', ko.sidebar.groups.today)!;
    assert.match(today.className, /text-muted/);
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('폴더 묶음 — ＋ 로 새 폴더를 만든다(POST 후 목록을 다시 받는다)', async () => {
  let created = false;
  const v = await view(baseRoutes({
    'GET /api/chat/folders': () => ok({ folders: created ? [...FOLDERS, { ...FOLDERS[1], id: 'f-new', name: '여행', position: 2 }] : FOLDERS }),
    'POST /api/chat/folders': () => { created = true; return ok({ folder: { id: 'f-new', name: '여행' } }); },
  }));
  try {
    await v.until(() => !!folderButton(v, '업무'), '폴더 목록');
    await v.click(v.window.document.querySelector<HTMLButtonElement>(`aside button[aria-label="${ko.sidebar.folders.create}"]`)!);
    const input = v.window.document.querySelector<HTMLInputElement>(`aside input[aria-label="${ko.sidebar.folders.namePlaceholder}"]`)!;
    assert.ok(input, '이름 입력');
    assert.equal(input.maxLength, 64);
    await v.type(input, '  여행 ');
    await v.press(input, 'Enter');
    await v.until(() => !!folderButton(v, '여행'), '새 폴더');
    assert.deepEqual(v.calls.find((c) => c.method === 'POST' && c.path === '/api/chat/folders')?.body, { name: '여행' });
    assert.equal(v.window.document.querySelector(`aside input[aria-label="${ko.sidebar.folders.namePlaceholder}"]`), null);
  } finally {
    await v.cleanup();
  }
});

test('대화 행 ⋯ 메뉴 — 키보드로 열고(Enter) 화살표로 하위 메뉴에 들어가 폴더를 고르면 PATCH {folderId} 를 보낸다', async () => {
  const v = await view(baseRoutes({
    'PATCH /api/chat/sessions/s-a': () => ok({ updated: true }),
  }));
  try {
    await v.until(() => !!folderButton(v, '업무') && !!findSidebarRow(v, A.title), '목록');
    const trigger = rowMenuTrigger(v, A.title);
    assert.equal(trigger.getAttribute('aria-haspopup'), 'menu');
    trigger.focus();
    await v.press(trigger, 'Enter');
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴 열림');
    const menu = menuOf(v, trigger);
    assert.deepEqual(
      menuItems(menu).map((el) => el.textContent?.trim()),
      [ko.sidebar.rowMenu.rename, ko.sidebar.rowMenu.moveToFolder, ko.sidebar.rowMenu.pin, ko.conversationShare.button, ko.sidebar.rowMenu.delete], '시안 v2 행 메뉴 — 고정(227) · 공유(RM1)',
    );
    // 첫 항목에 포커스 → ↓ 로 "폴더로 옮기기"
    const doc = v.window.document;
    await v.until(() => doc.activeElement === menuItem(menu, ko.sidebar.rowMenu.rename), '첫 항목 포커스');
    await v.press(doc.activeElement!, 'ArrowDown');
    const move = menuItem(menu, ko.sidebar.rowMenu.moveToFolder)!;
    assert.equal(doc.activeElement, move);
    // → 로 하위 메뉴(폴더 목록)를 열고 첫 폴더에 들어간다
    await v.press(move, 'ArrowRight');
    await v.until(() => doc.activeElement === menuItem(menu, '업무'), '하위 메뉴 첫 폴더');
    assert.ok(menuItem(menu, '공부'));
    await v.press(doc.activeElement!, 'Enter');
    await v.until(() => patches(v).length > 0, 'PATCH');

    assert.deepEqual(patches(v).map((c) => [c.path.split('?')[0], c.body]), [['/api/chat/sessions/s-a', { folderId: 'f-work' }]]);
    // 옮긴 뒤 목록·폴더 수를 다시 받고, 토스트로 알린다(시안 v2 — 사이드바 안 sr-only 알림 대신 스스로 알리는 토스트)
    await v.until(() => v.calls.filter((c) => c.path === '/api/chat/folders').length > 1, '폴더 재조회');
    await v.until(() => !!doc.querySelector('[data-toast-tone]'), '토스트');
    assert.equal(doc.querySelector('[data-toast-tone] span.block')?.textContent, ko.sidebar.rowMenu.moved.replace('{folder}', '업무'));
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('대화 행 ⋯ 메뉴 — Escape 로 닫히고 포커스가 ⋯ 단추로 돌아온다', async () => {
  const v = await view(baseRoutes());
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    const trigger = rowMenuTrigger(v, A.title);
    trigger.focus();
    await v.press(trigger, 'Enter');
    const doc = v.window.document;
    await v.until(() => doc.activeElement === menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.rename), '첫 항목 포커스');
    await v.press(doc.activeElement!, 'Escape');
    await v.until(() => trigger.getAttribute('aria-expanded') !== 'true', '메뉴 닫힘');
    await v.until(() => doc.activeElement === trigger, '포커스 복귀');
    assert.equal(patches(v).length, 0);
  } finally {
    await v.cleanup();
  }
});

test('폴더 안의 대화는 "폴더에서 빼기"로 PATCH {folderId:null}, 지금 폴더는 고를 수 없다', async () => {
  const v = await view(baseRoutes({
    'PATCH /api/chat/sessions/s-b': () => ok({ updated: true }),
  }));
  try {
    await v.until(() => !!folderButton(v, '업무') && !!findSidebarRow(v, B.title), '목록');
    const trigger = rowMenuTrigger(v, B.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    const menu = menuOf(v, trigger);
    const move = menuItem(menu, ko.sidebar.rowMenu.moveToFolder)!;
    move.focus();
    await v.press(move, 'ArrowRight');
    await v.until(() => !!menuItem(menu, ko.sidebar.rowMenu.removeFromFolder), '하위 메뉴');
    assert.equal(menuItem(menu, '업무')?.getAttribute('aria-disabled'), 'true');
    assert.notEqual(menuItem(menu, '공부')?.getAttribute('aria-disabled'), 'true');
    await v.click(menuItem(menu, ko.sidebar.rowMenu.removeFromFolder)!);
    await v.until(() => patches(v).length > 0, 'PATCH');
    assert.deepEqual(patches(v)[0].body, { folderId: null });
  } finally {
    await v.cleanup();
  }
});

test('이름 바꾸기 — 행이 입력칸이 되고 Enter 로 PATCH {title}, 목록은 바로 새 이름', async () => {
  let title = A.title;
  const v = await view(baseRoutes({
    'GET /api/chat/conversations': () => ok({ sessions: [{ ...A, title }, B] }),
    'PATCH /api/chat/sessions/s-a': (call) => { title = (call.body as { title: string }).title; return ok({ updated: true }); },
  }));
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    await chooseRowMenuItem(v, A.title, ko.sidebar.rowMenu.rename);
    const doc = v.window.document;
    const input = await (async () => {
      await v.until(() => !!doc.querySelector(`aside input[aria-label="${ko.sidebar.rowMenu.renameLabel}"]`), '이름 입력');
      return doc.querySelector<HTMLInputElement>(`aside input[aria-label="${ko.sidebar.rowMenu.renameLabel}"]`)!;
    })();
    assert.equal(input.value, A.title);
    // 메뉴가 닫히며 포커스를 ⋯ 로 돌려도 입력칸이 포커스를 지키고 편집이 이어진다
    await v.settle(50);
    assert.equal(doc.activeElement, input);
    // 한글 조합 중 Enter 는 저장하지 않는다
    await v.type(input, '분기 보고서 최종');
    await v.press(input, 'Enter', { isComposing: true });
    assert.equal(patches(v).length, 0);
    await v.press(input, 'Enter');
    await v.until(() => patches(v).length > 0, 'PATCH');
    assert.deepEqual(patches(v)[0].body, { title: '분기 보고서 최종' });
    await v.until(() => !!v.byText('aside li > button', '분기 보고서 최종'), '새 제목');
  } finally {
    await v.cleanup();
  }
});

test('게스트 — 폴더 묶음과 "폴더로 옮기기"가 없다(서버가 로그인한 본인 대화만 받는다), 폴더 API 도 부르지 않는다', async () => {
  const v = await view(baseRoutes(), { loggedIn: false });
  try {
    await v.until(() => !!findSidebarRow(v, A.title), '목록');
    assert.equal(v.byText('aside h2', ko.sidebar.folders.heading), undefined);
    const trigger = rowMenuTrigger(v, A.title);
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴');
    assert.deepEqual(menuItems(menuOf(v, trigger), { nested: true }).map((el) => el.textContent?.trim()), [ko.sidebar.rowMenu.rename, ko.conversationShare.button, ko.sidebar.rowMenu.delete]);
    assert.equal(v.calls.some((c) => c.path.startsWith('/api/chat/folders')), false);
  } finally {
    await v.cleanup();
  }
});

test('사용량 요약 — 주간 한도가 있으면 비율 막대, 무제한이면 그리지 않는다', async () => {
  const limited = await view(baseRoutes({
    'GET /api/usage/quota': () => ok({ quota: { hourly: { used: 0, limit: 0 }, weekly: { used: 250, limit: 1000 } } }),
  }));
  try {
    const label = ko.sidebar.usage.aria.replace('{label}', ko.sidebar.usage.weekly).replace('{pct}', '25');
    await limited.until(() => !!limited.window.document.querySelector(`aside a[href="/usage"][aria-label="${label}"]`), '사용량 링크');
  } finally {
    await limited.cleanup();
  }
  const unlimited = await view(baseRoutes({
    'GET /api/usage/quota': () => ok({ quota: { hourly: { used: 5, limit: 0 }, weekly: { used: 5, limit: 0 } } }),
  }));
  try {
    await unlimited.until(() => unlimited.calls.some((c) => c.path === '/api/usage/quota'), '사용량 요청');
    await unlimited.settle(20);
    // 계정 메뉴의 "사용량" 항목(닫힌 메뉴라도 DOM 에 있다)과 달리 요약 링크는 aria-label 을 가진다
    assert.equal(unlimited.window.document.querySelector('aside a[href="/usage"][aria-label]'), null);
  } finally {
    await unlimited.cleanup();
  }
});

test('행 메뉴 지우기 — 한국어는 시안 v2 처럼 "삭제", 확인 창 단추는 대상이 드러나는 "대화 삭제"(사용자 결정 2026-12-12), 다른 언어는 그대로', async () => {
  assert.equal(ko.sidebar.rowMenu.delete, '삭제');
  assert.equal(ko.sidebar.deleteChat, '대화 삭제', '확인 창 단추(시안에 확인 창이 없어 종전 문구)');
  for (const locale of ['en', 'ja', 'zh', 'de'] as const) {
    const m = (await import(`../../apps/web/messages/${locale}.json`)).default as typeof ko;
    assert.equal(m.sidebar.rowMenu.delete, m.sidebar.deleteChat, `${locale}: 행 메뉴 이름은 종전 그대로`);
  }
});
