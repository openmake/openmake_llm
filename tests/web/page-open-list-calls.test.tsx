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
import CustomAgentsPage from '../../apps/web/app/(workspace)/custom-agents/page';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import SettingsPage from '../../apps/web/app/(workspace)/settings/settings-screen';
import { ServedModelBadge } from '../../apps/web/components/chat/served-model-badge';
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { RoleModelFallbackRow } from '../../apps/web/components/settings/role-model-fallback-row';
import { AdminGuard } from '../../apps/web/components/admin-guard';
import { CommandPalette } from '../../apps/web/components/command-palette';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { InstallPage } from '../../apps/web/components/install/install-page';
import { syncAuthFromServer } from '../../apps/web/lib/auth-sync';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { readMyPreferences, saveMyPreferences } from '../../apps/web/lib/my-preferences';
import { Sidebar } from '../../apps/web/components/sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import { useChatModels } from '../../apps/web/lib/use-chat-models';
import ko from '../../apps/web/messages/ko.json';

const NOW = new Date().toISOString();
const USER = { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' as const };
const FOLDERS = [{ id: 'f1', name: '업무', position: 0, sessionCount: 1, createdAt: NOW, updatedAt: NOW }];
/** 서버는 모델마다 채팅·배정에 쓸 수 있는지 단다 */
const MODELS = [
  { modelId: 'local-llm:fixture', name: '시험 모델', provider: 'local-llm', chatCapable: true, roleAssignable: true },
  { modelId: 'acme:small', name: '작은 모델', provider: 'acme', chatCapable: true, roleAssignable: false },
  { modelId: 'acme:drawer', name: '그림 모델', provider: 'acme', chatCapable: false, roleAssignable: false },
];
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
  'GET /api/models': () => ok({ defaultModel: 'local-llm:fixture', models: MODELS }),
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
      'models?fields=basic': 1, 'users/me/model-assignments': 1, 'users/me/preferences': 1,
    });
  } finally { await v.cleanup(); }
});

/** 자리의 선택 상자에 나온 모델 */
const offered = (v: View, label: string) => [...v.window.document.querySelectorAll<HTMLOptionElement>(`select[aria-label="${label}"] option`)].map((o) => o.value).filter(Boolean);
const slot = (id: string, kind: string, group: string) => ({ id, group, kind, roles: [], capabilities: [], paramKeys: [], available: true });
const SLOTS = { slots: [slot('code', 'text', 'quality'), slot('image.generate', 'modality', 'multimodal')], assignments: [], effective: [] };
const [CODE, IMAGE] = [ko.modelAssignments.slots.code.title, ko.modelAssignments.slots.image_generate.title];

test('모델 목록 — 하나를 받아 채팅·대화형 자리·기능 자리로 가르고, 표시가 없는 옛 서버에는 쓰임마다 따로 묻는다', async () => {
  const strip = (models: typeof MODELS) => models.map(({ modelId, name, provider }) => ({ modelId, name, provider }));
  const old: Routes = {
    'GET /api/models': () => ok({ defaultModel: '', models: strip(MODELS) }),
    'GET /api/models?chatOnly=1': () => ok({ defaultModel: '', models: strip(MODELS.filter((m) => m.chatCapable)) }),
    'GET /api/models?usableOnly=1': () => ok({ defaultModel: '', models: strip(MODELS.filter((m) => m.roleAssignable)) }),
  };
  for (const [name, server, calls] of [
    ['새 서버', {}, { 'models?fields=basic': 1 }],
    ['옛 서버', old, { 'models?fields=basic': 1, 'models?chatOnly=1': 1, 'models?usableOnly=1': 1 }],
  ] as const) {
    let chat: string[] | undefined;
    const Chat = () => { chat = useChatModels().data?.models.map((m) => m.modelId); return null; };
    const v = await opened(<><Chat /><ModelAssignmentsSection scope="user" /></>, '', { 'GET /api/users/me/model-assignments': () => ok(SLOTS), ...server });
    try {
      await resolved(v, USER);
      await v.until(() => offered(v, CODE).length > 0, `${name} 목록`);
      assert.deepEqual(chat, ['local-llm:fixture', 'acme:small'], name);
      assert.deepEqual(offered(v, CODE), ['local-llm:fixture'], name);
      assert.deepEqual(offered(v, IMAGE), ['local-llm:fixture', 'acme:small', 'acme:drawer'], name);
      assert.deepEqual(reads(v, /\/api\/models/), calls, name);
    } finally { await v.cleanup(); }
  }
});

test('모델 목록 — 받지 못하면 모델 배정이 까닭을 보이고, 옛 서버의 둘째 요청이 실패해도 같다', async () => {
  const broken = () => Response.json({ success: false, error: { code: 'X', message: '목록 실패' } }, { status: 500 });
  const unmarked = () => ok({ defaultModel: '', models: [{ modelId: 'local-llm:fixture', name: '시험 모델', provider: 'local-llm' }] });
  for (const server of [{ 'GET /api/models': broken }, { 'GET /api/models': unmarked, 'GET /api/models?usableOnly=1': broken }] as Routes[]) {
    const v = await opened(<ModelAssignmentsSection scope="user" />, '', { 'GET /api/users/me/model-assignments': () => ok(SLOTS), ...server });
    try {
      await resolved(v, USER);
      await v.until(() => v.text().includes('목록 실패'), '까닭');
      assert.ok(!v.text().includes(ko.modelAssignments.loading));
    } finally { await v.cleanup(); }
  }
});

test('모델 목록 — 응답에 목록이 없어도 화면이 멈추지 않는다', async () => {
  const v = await opened(<ServedModelBadge model="local-llm:fixture" />, '', { 'GET /api/models': () => ok({}) });
  try {
    await resolved(v, USER);
    assert.ok(v.text().includes('local-llm:fixture'));
  } finally { await v.cleanup(); }
});

test('커스텀 에이전트 — 대화형 자리에 배정할 수 있는 모델만 고르게 하고, 받아 둔 목록을 쓴다', async () => {
  const v = await opened(<><ServedModelBadge model="local-llm:fixture" /><CustomAgentsPage /></>, '', { 'GET /api/users/me/agents': () => ok({ agents: [] }) });
  try {
    await resolved(v, USER);
    await v.until(() => !!v.button(ko.customAgents.createNewAgent), '만들기');
    await v.click(v.button(ko.customAgents.createNewAgent));
    const values = [...v.window.document.querySelectorAll<HTMLOptionElement>('select option')].map((o) => o.value);
    assert.ok(values.includes('local-llm:fixture') && !values.includes('acme:small') && !values.includes('acme:drawer'), values.join());
    assert.deepEqual(reads(v, /\/api\/models/), { 'models?fields=basic': 1 });
  } finally { await v.cleanup(); }
});

test('설정 — 채팅 모델 목록은 기본 모델을 고르는 탭에서만 받는다', async () => {
  for (const [tab, expected] of [['general', {}], ['model', { 'models?fields=basic': 1 }]] as const) {
    const v = await opened(<SettingsPage />, `tab=${tab}`);
    try {
      await resolved(v, USER);
      await v.settle(30);
      assert.deepEqual(reads(v, /\/api\/models/), expected, tab);
    } finally { await v.cleanup(); }
  }
});

test('명령 팔레트 — 확인 전에 열어도 최근 대화를 묻지 않고, 끝나면 한 번 받는다', async () => {
  const v = await opened(<CommandPalette />);
  try {
    await act(async () => { useAppStore.getState().setCommandPaletteOpen(true); });
    await v.settle(20);
    assert.ok(!!v.window.document.querySelector('[role="dialog"], dialog'), '열림');
    assert.deepEqual(reads(v, /\/api\/chat/), {});
    await resolved(v, USER);
    await v.until(() => v.text().includes('분기 보고서'), '최근 대화');
    assert.deepEqual(reads(v, /\/api\/chat\/conversations/), { 'chat/conversations?excludeHidden=true': 1 });
  } finally { useAppStore.getState().setCommandPaletteOpen(false); await v.cleanup(); }
});

/** 답을 기다리는 시간을 줄여(또는 0 으로) 로그인 확인을 매단다 — 끝내는 함수를 돌려준다 */
async function hanging(waitMs: number, node: ReactNode, run: (v: View, finish: () => Promise<void>) => Promise<void>): Promise<void> {
  const wait = CLIENT_TIMING.AUTH_SYNC_WAIT_MS;
  let answer: (r: Response) => void = () => {};
  const v = await opened(node, '', {
    'GET /api/auth/me': () => new Promise<Response>((done) => { answer = done; }), 'GET /api/users/me/agents': () => ok({ agents: [] }),
  });
  try {
    Object.assign(CLIENT_TIMING, { AUTH_SYNC_WAIT_MS: waitMs });
    const checking = syncAuthFromServer();
    await v.settle(10);
    await run(v, async () => {
      await act(async () => { answer(ok({ user: { id: 'u1', email: USER.email, username: USER.name, role: 'admin' } })); assert.equal(await checking, true); });
    });
  } finally { Object.assign(CLIENT_TIMING, { AUTH_SYNC_WAIT_MS: wait }); await v.cleanup(); }
}

test('로그인 확인이 매달리면 잠시 뒤 목록을 손님으로 채우고, 늦은 답은 오는 대로 반영한다', async () => {
  await hanging(40, <><Sidebar /><HistoryPage /></>, async (v, finish) => {
    assert.deepEqual(reads(v, /\/api\/chat/), {}, '아직 기다린다');
    await v.until(() => v.text().includes('분기 보고서') && !v.text().includes(ko.history.loading), '손님으로 채움');
    assert.equal(useAppStore.getState().auth.currentUser, null);
    await finish();
    await v.until(() => reads(v, /\/api\/chat\/folders/)['chat/folders'] === 1, '내 폴더');
    assert.equal(useAppStore.getState().auth.currentUser?.id, 'u1');
  });
});

test('기다리는 시간이 지나도 권한과 로그인은 답이 온 뒤에 판정한다 — 관리자에게 권한 없음을, 로그인한 사람에게 로그인을 권하지 않는다', async () => {
  const { denied } = ko.admin.guard;
  await hanging(20, <><AdminGuard><p>관리 화면</p></AdminGuard><InstallPage /><ExtensionsWorkspace /></>, async (v, finish) => {
    await v.until(() => useAppStore.getState().authWaitOver, '기다림 끝');
    await v.settle(20);
    assert.equal(useAppStore.getState().authResolved, false);
    for (const text of [denied, '관리 화면', ko.install.signInFirst]) assert.ok(!v.text().includes(text), text);
    assert.ok(!v.window.document.querySelector('a[href*="/login"]'), '로그인 링크');
    await finish();
    await v.until(() => v.text().includes('관리 화면'), '관리자');
    assert.ok(!v.text().includes(denied));
  });
});

test('기다리는 시간이 0 이면 끈 것이다 — 답이 올 때까지 목록도 기다린다', async () => {
  assert.equal(CLIENT_TIMING.AUTH_SYNC_WAIT_MS, 5000, '정하지 않으면 5초');
  await hanging(0, <Sidebar />, async (v, finish) => {
    await v.settle(60);
    assert.deepEqual(reads(v, /\/api\/chat/), {});
    await finish();
    await v.until(() => v.text().includes('분기 보고서'), '최근 대화');
  });
});

test('설정의 모델 탭 — 로그인 확인과 함께 열려도 내 설정을 한 번만 받는다', async () => {
  const v = await opened(<SettingsPage />, 'tab=model', { 'GET /api/auth/me': () => ok({ user: { id: 'u1', email: USER.email, username: USER.name, role: 'user' } }) });
  try {
    await act(async () => { await syncAuthFromServer(); });
    await v.until(() => !!v.window.document.querySelector('#role-model-fallback:not([disabled])'), '모델 바꿈 설정');
    await v.settle(30);
    assert.deepEqual(reads(v, /preferences/), { 'users/me/preferences': 1 });
  } finally { await v.cleanup(); }
});

test('답변 모델이 실패했을 때의 설정 — 읽기 전에는 잠그고 기본값을 말하지 않는다', async () => {
  const v = await opened(<RoleModelFallbackRow />, '', { 'GET /api/users/me/preferences': () => ok({ preferences: {}, roleModelFallback: { default: 'never', orgMin: null } }) });
  const select = () => v.window.document.querySelector<HTMLSelectElement>('#role-model-fallback')!;
  const s = ko.modelSwitch.setting;
  try {
    assert.equal(select().disabled, true);
    assert.ok(!v.text().includes(s.default.replace('{mode}', s.ask)));
    await resolved(v, USER);
    await v.until(() => !select().disabled, '열림');
    assert.ok(v.text().includes(s.default.replace('{mode}', s.never)));
  } finally { await v.cleanup(); }
});

test('내 설정 — 가는 중인 읽기는 같은 사람끼리만 나누고, 저장한 뒤에는 새로 읽는다', async () => {
  const answers: Array<(r: Response) => void> = [];
  const v = await opened(<div />, '', {
    'GET /api/users/me/preferences': () => new Promise<Response>((done) => { answers.push(done); }),
    'PUT /api/users/me/preferences': () => ok({}),
  });
  const gets = () => reads(v, /preferences/)['users/me/preferences'] ?? 0;
  const body = (n: number) => ok({ preferences: { n } });
  try {
    const both = Promise.all([readMyPreferences('u1'), readMyPreferences('u1')]);
    const other = readMyPreferences('u2');
    const old = readMyPreferences('u2');
    await v.settle(5);
    assert.equal(gets(), 2);
    await saveMyPreferences({ n: 3 });
    const fresh = readMyPreferences('u2');
    await v.settle(5);
    assert.equal(gets(), 3, '저장하기 전에 떠난 읽기는 나눠 쓰지 않는다');
    answers.forEach((done, i) => done(body(i + 1)));
    assert.deepEqual((await both).map((x) => x?.preferences.n), [1, 1]);
    assert.deepEqual([(await other)?.preferences.n, (await old)?.preferences.n, (await fresh)?.preferences.n], [2, 2, 3]);
    const again = readMyPreferences('u2');
    await v.settle(5);
    assert.equal(gets(), 4, '답이 온 뒤에는 새로 읽는다');
    answers.at(-1)!(body(4));
    assert.equal((await again)?.preferences.n, 4);
  } finally { await v.cleanup(); }
});

test('내 설정 — 저장하기 전, 저장하는 동안, 저장한 뒤의 읽기는 서로 나눠 쓰지 않는다', async () => {
  const gets: Array<(r: Response) => void> = [];
  let saved: (r: Response) => void = () => {};
  const v = await opened(<div />, '', {
    'GET /api/users/me/preferences': () => new Promise<Response>((done) => { gets.push(done); }),
    'PUT /api/users/me/preferences': () => new Promise<Response>((done) => { saved = done; }),
  });
  try {
    const before = readMyPreferences('u1');
    const saving = saveMyPreferences({ n: 1 });
    const during = readMyPreferences('u1');
    await v.settle(5);
    assert.equal(gets.length, 2);
    saved(ok({}));
    await saving;
    const after = readMyPreferences('u1');
    await v.settle(5);
    gets.forEach((done, n) => done(ok({ preferences: { n } })));
    assert.deepEqual((await Promise.all([before, during, after])).map((x) => x?.preferences.n), [0, 1, 2]);
  } finally { await v.cleanup(); }
});
