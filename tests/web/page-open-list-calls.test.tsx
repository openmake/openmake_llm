/**
 * 화면을 새로 열 때 같은 목록을 한 번만 받는다 — 로그인 확인(`/api/auth/me`)이 끝나기 전에는 손님으로 보여,
 * 손님 이름으로 한 번 · 내 이름으로 또 한 번 받았다. `/api/chat` 은 목록 읽기와 전송이 1분 한도를 함께 쓴다.
 */
import { mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import SettingsPage from '../../apps/web/app/(workspace)/settings/settings-screen';
import { ServedModelBadge } from '../../apps/web/components/chat/served-model-badge';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { RoleModelFallbackRow } from '../../apps/web/components/settings/role-model-fallback-row';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { Sidebar } from '../../apps/web/components/sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';

const NOW = new Date().toISOString();
const USER = { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' as const };
const FOLDERS = [{ id: 'f1', name: '업무', position: 0, sessionCount: 1, createdAt: NOW, updatedAt: NOW }];
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };

const routes = (extra: Routes = {}): Routes => ({
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [{ id: 's1', title: '분기 보고서', updatedAt: NOW, createdAt: NOW, folderId: 'f1' }] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/chat/sessions/summary': () => ok({}),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
  'GET /api/models': () => ok({ defaultModel: 'local-llm:fixture', models: [{ modelId: 'local-llm:fixture', name: '시험 모델', provider: 'local-llm' }] }),
  'GET /api/users/me/model-assignments': () => ok({ slots: [], assignments: [], effective: [] }),
  'GET /api/users/me/preferences': () => ok({ preferences: {} }),
  'GET /api/users/me/custom-instructions': () => ok({ customInstructions: null }),
  'GET /api/users/me/consent': () => ok({ consents: [] }),
  'GET /api/external-keys': () => ok({ providers: [] }),
  ...extra,
});

/** 새로 연 화면 — 로그인 확인이 끝나지 않아 손님으로 보인다 */
async function opened(node: ReactNode, search = '', extra: Routes = {}): Promise<View> {
  useAppStore.getState().clearChat();
  useAppStore.setState({ auth: { currentUser: null, isGuestMode: true } });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <SearchParamsContext.Provider value={new URLSearchParams(search) as never}>
          <QueryClientProvider client={client}>{node}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes(extra), { url: `http://localhost/?${search}`, authResolved: false },
  );
  await v.settle(20);
  return v;
}
/** 확인이 끝났다 — auth-sync 와 같은 순서(사용자를 먼저 넣고, 끝났다고 적는다) */
async function resolved(v: View, user: typeof USER | null): Promise<void> {
  await act(async () => { if (user) useAppStore.getState().setAuth({ currentUser: user, isGuestMode: false } as never); });
  await act(async () => { useAppStore.getState().setAuthResolved(true); });
  await v.settle(30);
}
/** 받은 목록 — 경로마다 몇 번(익명 id 는 뺀다) */
const reads = (v: View, match: RegExp) => {
  const count: Record<string, number> = {};
  for (const { method, path } of v.calls) {
    if (method !== 'GET' || !match.test(path)) continue;
    const key = path.replace(/[?&]anonSessionId=[^&]*/, '').replace('/api/', '');
    count[key] = (count[key] ?? 0) + 1;
  }
  return count;
};

test('사이드바 — 확인 전에는 읽지 않고, 끝나면 최근 대화와 폴더를 한 번씩 받는다', async () => {
  const v = await opened(<Sidebar />);
  try {
    assert.deepEqual(reads(v, /\/api\/chat/), {});
    await resolved(v, USER);
    await v.until(() => v.text().includes('분기 보고서'), '최근 대화');
    assert.deepEqual(reads(v, /\/api\/chat/), { 'chat/conversations?excludeHidden=true': 1, 'chat/folders': 1 });
  } finally { await v.cleanup(); }
});

test('사이드바 — 손님으로 판정되면 최근 대화만 한 번 받는다', async () => {
  const v = await opened(<Sidebar />);
  try {
    await resolved(v, null);
    await v.until(() => v.text().includes('분기 보고서'), '최근 대화');
    assert.deepEqual(reads(v, /\/api\/chat/), { 'chat/conversations?excludeHidden=true': 1 });
  } finally { await v.cleanup(); }
});

test('대화 기록 — 목록은 한 번, 폴더는 사이드바와 같은 것을 한 번만 받는다', async () => {
  const v = await opened(<><Sidebar /><HistoryPage /></>);
  try {
    assert.deepEqual(reads(v, /\/api\/(chat|agent-tasks$)/), {});
    assert.ok(v.text().includes(ko.history.loading), '확인하는 동안은 "없음"이 아니라 읽는 중이다');
    await resolved(v, USER);
    await v.until(() => v.calls.some((c) => c.path.includes('limit=100')) && !v.text().includes(ko.history.loading), '목록');
    assert.deepEqual(reads(v, /\/api\/chat/), {
      'chat/conversations?excludeHidden=true': 1, 'chat/conversations?limit=100': 1, 'chat/folders': 1, 'chat/sessions/summary': 1,
    });
  } finally { await v.cleanup(); }
});

test('대화 기록 — 폴더를 지우면 사이드바의 폴더도 함께 사라진다', async () => {
  let folders = FOLDERS;
  const v = await opened(<><Sidebar /><HistoryPage /><ConfirmHost /></>, '', {
    'GET /api/chat/folders': () => ok({ folders }),
    'DELETE /api/chat/folders/f1': () => { folders = []; return ok({}); },
  });
  const inSidebar = () => !!v.window.document.querySelector('aside')?.textContent?.includes('업무');
  try {
    await resolved(v, USER);
    await v.until(inSidebar, '사이드바의 폴더');
    const name = ko.history.folders.deleteAria.replace('{name}', '업무');
    const remove = v.window.document.querySelector(`[aria-label="${name}"]`);
    assert.ok(!!remove, '폴더 지우기 단추');
    await v.click(remove);
    await v.until(() => !!v.byText('dialog button, [role="alertdialog"] button, [role="dialog"] button', name), '확인 창');
    await v.click(v.byText('dialog button, [role="alertdialog"] button, [role="dialog"] button', name)!);
    await v.until(() => !inSidebar(), '사라짐');
  } finally { await v.cleanup(); }
});

test('모델 목록 — 답변의 모델 이름과 모델 배정은 확인이 끝난 뒤 한 번씩만 받는다', async () => {
  const v = await opened(<><ServedModelBadge model="local-llm:fixture" /><ModelAssignmentsSection scope="user" /><RoleModelFallbackRow /></>);
  try {
    assert.deepEqual(reads(v, /./), {});
    assert.ok(v.text().includes(ko.modelAssignments.loading), '확인하는 동안은 읽는 중이다');
    await resolved(v, USER);
    await v.until(() => v.text().includes('시험 모델'), '모델 이름');
    assert.deepEqual(reads(v, /\/api\/(models|users)/), {
      'models?chatOnly=1': 1, 'models?usableOnly=1': 1, models: 1, 'users/me/model-assignments': 1, 'users/me/preferences': 1,
    });
  } finally { await v.cleanup(); }
});

test('설정 — 채팅 모델 목록은 기본 모델을 고르는 탭에서만 받는다', async () => {
  for (const [tab, expected] of [['general', {}], ['model', { 'models?chatOnly=1': 1 }]] as const) {
    const v = await opened(<SettingsPage />, `tab=${tab}`);
    try {
      await resolved(v, USER);
      await v.settle(30);
      assert.deepEqual(reads(v, /\/api\/models\?chatOnly/), expected, tab);
    } finally { await v.cleanup(); }
  }
});
