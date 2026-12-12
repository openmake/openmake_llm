/**
 * 대화 삭제 실패 — 원인을 알림·콘솔에 남기고, 실패해도 목록을 서버 기준으로 다시 받는다(2026-12-05).
 * 알림은 시안 v2 부터 알림창(window.alert) 대신 토스트다 — 사이드바(2026-12-11)에 이어 대화 기록 화면도(2026-12-12).
 *
 * 계기: v1.162.8·v1.162.10 라이브 테스트에서 "대화 삭제에 실패했습니다." 가 원인 없이 떴고 운영 로그에도 4xx·5xx 가 없었다.
 * 확인창이 떠 있는 동안 테스트 브라우저 도구가 Page.stopLoading 을 보내, 확인창을 닫자마자 나간 DELETE 가
 * 응답 전에 끊긴 것이다(`TypeError: Failed to fetch` — 로컬 Chromium 으로 재현, 요청은 서버에 닿았다).
 * 그때 목록을 다시 받지 않아 서버에서 지워졌을 수 있는 대화가 남아 보였다.
 * 삭제 확인은 브라우저 확인창 대신 앱 확인 대화상자(ConfirmHost)다(2026-12-12) — 시험은 그 대화상자에서 확인을 누른다.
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
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { chooseRowMenuItem, exposeMenuGlobals, menuItem, menuOf } from './sidebar-test-helpers';
import { answerConfirm } from './confirm-test-helpers';

const NOW = new Date().toISOString();
const SAVED = { id: 'saved', title: '방금 답한 대화', updatedAt: NOW, createdAt: NOW, messageCount: 2 };
const OTHER = { id: 'other', title: '다른 대화', updatedAt: NOW, createdAt: NOW, messageCount: 2 };

/** 목록 응답 — 삭제 요청 뒤에는 서버가 실제로 지웠는지(afterDelete)에 따라 바뀐다 */
function listRoutes(state: { deletedOnServer: boolean }, del: Routes[string]): Routes {
  const list = () => ok({ sessions: state.deletedOnServer ? [OTHER] : [SAVED, OTHER] });
  return {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/chat/conversations': list,
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'DELETE /api/chat/sessions/saved': del,
  };
}

function hooks(v: View) {
  const alerts: string[] = [];
  const errors: unknown[][] = [];
  v.window.alert = (m?: unknown) => { alerts.push(String(m)); };
  const originalError = console.error;
  console.error = (...args: unknown[]) => { if (args[0] === '[sidebar] 대화 삭제 실패' || args[0] === '[history] 대화 삭제 실패') errors.push(args); };
  return { alerts, errors, restore: () => { console.error = originalError; } };
}

/** 떠 있는 오류 토스트의 글(첫 줄·둘째 줄) — 종전 알림창 문구와 같은 모양 */
const errorToasts = (v: View) =>
  [...v.window.document.querySelectorAll('[data-toast-tone="error"]')].map((t) =>
    [...t.querySelectorAll('span.block')].map((s) => s.textContent).join('\n'));

const listCalls = (v: View) => v.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/chat/conversations')).length;

async function sidebarView(routes: Routes) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setCurrentSessionId('saved');
  store.setChatHistory(() => [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]);
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}><Sidebar /><ToastHost /><ConfirmHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
}

/** 사이드바에서 그 대화를 지운다 — 행의 ⋯ 메뉴 → "대화 삭제"(시안 v2 04 부터 휴지통 단추 대신 행 메뉴) → 확인 대화상자에서 확인 */
const deleteFromSidebar = async (v: View, title: string) => {
  await chooseRowMenuItem(v, title, ko.sidebar.rowMenu.delete);
  await answerConfirm(v.window, true);
};
const sidebarTitles = (v: View) => [...v.window.document.querySelectorAll('aside li > button:first-child')].map((b) => b.textContent?.trim());

test('사이드바 — 서버가 403 을 주면 알림에 상태·코드를 싣고 콘솔에 남긴다, 지금 대화는 그대로', async () => {
  const state = { deletedOnServer: false };
  const v = await sidebarView(listRoutes(state, () => fail(403, 'FORBIDDEN', '권한이 없습니다')));
  const h = hooks(v);
  try {
    await v.until(() => sidebarTitles(v).includes(SAVED.title), '목록');
    const before = listCalls(v);
    await deleteFromSidebar(v, SAVED.title);
    await v.until(() => errorToasts(v).length > 0, '알림');

    assert.deepEqual(errorToasts(v), [`${ko.sidebar.deleteFailed}\n서버 응답: HTTP 403 · FORBIDDEN`]);
    assert.deepEqual(h.alerts, [], '알림창은 띄우지 않는다');
    assert.equal(h.errors.length, 1);
    assert.deepEqual(h.errors[0][1], { sessionId: 'saved', kind: 'http', status: 403, code: 'FORBIDDEN', message: '권한이 없습니다' });
    assert.equal(useAppStore.getState().currentSessionId, 'saved');
    await v.until(() => listCalls(v) > before, '목록 재조회');
    assert.deepEqual(v.intlErrors, []);
  } finally {
    h.restore();
    await v.cleanup();
  }
});

test('사이드바 — 응답 없이 끊기면(요청 중단) 그렇다고 알리고, 목록을 다시 받아 서버에서 지워진 대화를 걷는다', async () => {
  const state = { deletedOnServer: false };
  const v = await sidebarView(listRoutes(state, () => {
    state.deletedOnServer = true; // 요청은 서버에 닿아 지워졌지만
    throw new TypeError('Failed to fetch'); // 브라우저는 응답을 받기 전에 요청을 끊었다
  }));
  const h = hooks(v);
  try {
    await v.until(() => sidebarTitles(v).includes(SAVED.title), '목록');
    await deleteFromSidebar(v, SAVED.title);
    await v.until(() => errorToasts(v).length > 0, '알림');

    assert.deepEqual(errorToasts(v), [`${ko.sidebar.deleteFailed}\n${ko.requestFailure.network}`]);
    assert.deepEqual(h.errors[0][1], { sessionId: 'saved', kind: 'network', name: 'TypeError', message: 'Failed to fetch' });
    // 결과를 모르는 삭제 — 목록을 다시 받아 서버의 사실(이미 지워짐)을 보여 준다
    await v.until(() => !sidebarTitles(v).includes(SAVED.title), '지워진 대화가 목록에서 빠짐');
    assert.deepEqual(sidebarTitles(v), [OTHER.title]);
  } finally {
    h.restore();
    await v.cleanup();
  }
});

test('사이드바 — 성공하면 지금 대화를 비우고 목록을 다시 받는다(알림 없음)', async () => {
  const state = { deletedOnServer: false };
  const v = await sidebarView(listRoutes(state, () => { state.deletedOnServer = true; return ok({ deleted: true }); }));
  const h = hooks(v);
  try {
    await v.until(() => sidebarTitles(v).includes(SAVED.title), '목록');
    await deleteFromSidebar(v, SAVED.title);
    await v.until(() => !sidebarTitles(v).includes(SAVED.title), '목록에서 빠짐');

    assert.deepEqual(h.alerts, []);
    assert.deepEqual(errorToasts(v), []);
    assert.deepEqual(h.errors, []);
    assert.equal(useAppStore.getState().currentSessionId, null);
    assert.deepEqual(useAppStore.getState().chatHistory, []);
  } finally {
    h.restore();
    await v.cleanup();
  }
});

/* ── 대화 기록(/history) — 같은 삭제, 같은 규칙 ── */

async function historyView(routes: Routes) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setCurrentSessionId('saved');
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/history">
        <QueryClientProvider client={client}><HistoryPage /><ToastHost /><ConfirmHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
}

/** 기록 행의 ⋯ 단추(H8 — 삭제는 행 메뉴 안) */
function historyDeleteButtons(v: View): HTMLButtonElement[] {
  return [...v.window.document.querySelectorAll<HTMLButtonElement>('button[data-history-row-menu]')];
}
/** 그 제목 행의 ⋯ 메뉴를 열고 "삭제"를 누른다 */
async function deleteFromHistory(v: View, title: string): Promise<void> {
  exposeMenuGlobals(v);
  const trigger = v.window.document.querySelector<HTMLButtonElement>(
    `button[data-history-row-menu][aria-label="${ko.sidebar.rowMenu.label.replace('{title}', title)}"]`,
  );
  if (!trigger) throw new Error(`⋯ 단추 없음: ${title}`);
  await v.click(trigger);
  await v.until(() => trigger.getAttribute('aria-expanded') === 'true', `${title} 메뉴 열림`);
  const item = menuItem(menuOf(v, trigger), ko.sidebar.rowMenu.delete);
  if (!item) throw new Error('메뉴 항목 없음: 삭제');
  await v.click(item);
}
const historyHas = (v: View, title: string) => v.text().includes(title);

test('대화 기록 — 응답 없이 끊기면 원인을 알리고 목록을 서버에서 다시 받는다', async () => {
  const state = { deletedOnServer: false };
  const v = await historyView(listRoutes(state, () => {
    state.deletedOnServer = true;
    throw new TypeError('Failed to fetch');
  }));
  const h = hooks(v);
  try {
    await v.until(() => historyHas(v, SAVED.title) && historyDeleteButtons(v).length === 2, '목록');
    const before = listCalls(v);
    await deleteFromHistory(v, SAVED.title);
    await answerConfirm(v.window, true);
    await v.until(() => errorToasts(v).length > 0, '알림');

    assert.deepEqual(errorToasts(v), [`${ko.history.deleteError}\n${ko.requestFailure.network}`]);
    assert.deepEqual(h.alerts, [], '알림창은 띄우지 않는다');
    assert.deepEqual(h.errors[0][1], { sessionId: 'saved', kind: 'network', name: 'TypeError', message: 'Failed to fetch' });
    await v.until(() => listCalls(v) > before, '목록 재조회');
    await v.until(() => !historyHas(v, SAVED.title), '지워진 대화가 목록에서 빠짐');
    assert.equal(useAppStore.getState().currentSessionId, 'saved'); // 성공을 확인하지 못했으니 지금 대화는 건드리지 않는다
  } finally {
    h.restore();
    await v.cleanup();
  }
});

test('대화 기록 — 서버가 500 을 주면 알림에 상태를 싣는다', async () => {
  const state = { deletedOnServer: false };
  const v = await historyView(listRoutes(state, () => new Response('Internal Server Error', { status: 500 })));
  const h = hooks(v);
  try {
    await v.until(() => historyDeleteButtons(v).length === 2, '목록');
    await deleteFromHistory(v, SAVED.title);
    await answerConfirm(v.window, true);
    await v.until(() => errorToasts(v).length > 0, '알림');
    assert.deepEqual(errorToasts(v), [`${ko.history.deleteError}\n서버 응답: HTTP 500`]);
    assert.deepEqual(h.alerts, []);
    assert.equal(historyHas(v, SAVED.title), true);
  } finally {
    h.restore();
    await v.cleanup();
  }
});
