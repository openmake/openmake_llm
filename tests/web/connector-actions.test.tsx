/**
 * 커넥터 목록의 동작 — 꺼 둔 서버는 '사용' 으로만 켜고, 동작 뒤에는 화면이 짐작하지 않고 목록을 다시 읽는다.
 * 실패 알림은 알림창(window.alert)이 아니라 오류 토스트다(시안 v2) — 첫 줄은 무엇이 실패했는지, 둘째 줄은 원인.
 */
import { fail, mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';
import { ConnectorsSection } from '../../apps/web/addons/mcp-runtime/components/connectors-section';
import { connectToastHost, type ToastRequest } from '../../apps/web/lib/toast';

const m = ko.mcpServers;
const LIST = '/api/mcp/servers';

interface Row {
  id: string; name: string; transport_type: 'stdio'; connectionStatus: string; toolCount: number; enabled: boolean;
  auto_spawn: boolean; visibility: string; user_id: string | null; connectionErrorCode?: string | null; connectionError?: string | null; signInCode?: string | null;
  catalog_template_id?: string; env?: Record<string, string>;
}
const server = (over: Partial<Row> = {}): Row => ({
  id: 's1', name: 'notes', transport_type: 'stdio', connectionStatus: 'disconnected', toolCount: 0, enabled: true,
  auto_spawn: true, visibility: 'user_private', user_id: 'u1', ...over,
});
/** 서버가 아는 상태 — 요청이 바꾸면 다음 목록에 나온다 */
function connectors(start: Row, over: Routes = {}, locale?: { locale: string; messages: object }) {
  const state = { row: start };
  const set = (next: Partial<Row>) => { state.row = { ...state.row, ...next }; return ok({}); };
  const routes: Routes = {
    [`GET ${LIST}`]: () => ok({ servers: [state.row] }),
    [`PATCH ${LIST}/s1/enabled`]: (c) => set(c.body?.enabled ? { enabled: true } : { enabled: false, connectionStatus: 'disconnected', toolCount: 0 }),
    [`PATCH ${LIST}/s1/auto-spawn`]: (c) => set({ auto_spawn: c.body?.auto_spawn === true, connectionStatus: 'connected', toolCount: 4 }),
    [`POST ${LIST}/s1/connect`]: () => set({ connectionStatus: 'connected', toolCount: 4 }),
    [`POST ${LIST}/s1/disconnect`]: () => set({ connectionStatus: 'disconnected', toolCount: 0 }),
    ...over,
  };
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return { set, view: mount(<AppRouterContext.Provider value={router as never}><ConnectorsSection /></AppRouterContext.Provider>, routes, locale) };
}
const writes = (v: View) => v.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path.replace(LIST, '')}`);
const row = (v: View) => [...v.window.document.querySelectorAll('tbody tr')].find((tr) => tr.textContent?.includes('notes'))!;
const labels = (v: View) => [...row(v).querySelectorAll('button')].map((b) => b.getAttribute('aria-label') ?? b.textContent?.trim());
const press = (v: View, label: string) => v.click([...row(v).querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label)!);
/** 띄운 토스트 — 워크스페이스의 ToastHost 자리에서 받아 둔다 */
function captureToasts() {
  const toasts: ToastRequest[] = [];
  return { toasts, release: connectToastHost((request) => { toasts.push(request); }) };
}

test('꺼 둔 서버 — 연결 버튼 대신 사용, 켜면 자동 연결인 서버는 바로 붙고 도구 수까지 보인다', async () => {
  const v = await connectors(server({ enabled: false })).view;
  try {
    assert.match(row(v).textContent!, new RegExp(m.disabledLabel));
    assert.ok(labels(v).includes(m.enable));
    for (const hidden of [m.connect, m.disconnect, m.disable]) assert.ok(!labels(v).includes(hidden), hidden);
    await press(v, m.enable);
    await v.until(() => labels(v).includes(m.disconnect), '연결해제 버튼');
    assert.deepEqual(writes(v), ['PATCH /s1/enabled', 'POST /s1/connect']);
    assert.match(row(v).textContent!, new RegExp(`4.*${m.status.connected}`));
    assert.ok(labels(v).includes(m.disable));
  } finally { await v.cleanup(); }
});

test('자동 연결이 꺼진 서버는 켜기만 한다 — 연결은 직접', async () => {
  const v = await connectors(server({ enabled: false, auto_spawn: false })).view;
  try {
    await press(v, m.enable);
    await v.until(() => labels(v).includes(m.connect), '연결 버튼');
    assert.deepEqual(writes(v), ['PATCH /s1/enabled']);
  } finally { await v.cleanup(); }
});

test('전역 서버는 자동 연결 설정이 없어도 켜면 붙는다', async () => {
  const v = await connectors(server({ enabled: false, auto_spawn: false, visibility: 'global', user_id: null })).view;
  try {
    await press(v, m.enable);
    await v.until(() => labels(v).includes(m.disconnect), '연결해제 버튼');
    assert.deepEqual(writes(v), ['PATCH /s1/enabled', 'POST /s1/connect']);
  } finally { await v.cleanup(); }
});

test('연결에 실패하면 연결됨이라고 하지 않고 원인을 보인다', async () => {
  const c = connectors(server(), {
    [`POST ${LIST}/s1/connect`]: () => { c.set({ connectionErrorCode: 'unknown', connectionError: 'spawn npx ENOENT' }); return fail(500, 'INTERNAL_ERROR', 'x'); },
  });
  const v = await c.view;
  try {
    await press(v, m.connect);
    await v.until(() => /ENOENT/.test(row(v).textContent!), '실패 원인');
    assert.ok(labels(v).includes(m.connect));
    assert.ok(!row(v).textContent!.includes(m.status.connected));
  } finally { await v.cleanup(); }
});

test('켜는 요청이 거절되면 이유를 알리고 꺼진 채로 둔다', async () => {
  const v = await connectors(server({ enabled: false }), {
    [`PATCH ${LIST}/s1/enabled`]: () => fail(409, 'MCP_SERVER_NOT_APPROVED', '승인한 뒤 사용할 수 있습니다'),
  }).view;
  const { toasts, release } = captureToasts();
  try {
    await press(v, m.enable);
    await v.until(() => toasts.length > 0, '알림');
    assert.equal(toasts.length, 1);
    assert.equal(toasts[0].tone, 'error');
    assert.equal(toasts[0].message, m.toggleFailed);
    assert.match(toasts[0].detail ?? '', /승인한 뒤 사용할 수 있습니다/);
    assert.deepEqual(writes(v), ['PATCH /s1/enabled']);
    assert.ok(labels(v).includes(m.enable));
    assert.deepEqual(v.intlErrors, []);
  } finally { release(); await v.cleanup(); }
});

test('연결은 됐지만 도구 호출에 로그인이 필요한 서버 — 연결됨과 함께 사유와 로그인 버튼을 보인다', async () => {
  const v = await connectors(server({ connectionStatus: 'connected', toolCount: 14 })).view;
  try {
    assert.ok(!labels(v).includes(m.oauthLogin), '문제가 없으면 버튼도 없다');
  } finally { await v.cleanup(); }
  for (const code of ['auth_required', 'redirect_uri_not_allowed'] as const) {
    const w = await connectors(server({ connectionStatus: 'connected', toolCount: 14, signInCode: code }), {
      [`POST ${LIST}/s1/oauth/start`]: () => fail(424, 'MCP_SIGN_IN_REDIRECT_URI_NOT_ALLOWED', 'x'),
    }).view;
    const { toasts, release } = captureToasts();
    try {
      assert.ok(row(w).textContent!.includes(m.status.connected));
      assert.ok(row(w).textContent!.includes(ko.install.connection.reason[code]));
      await press(w, m.oauthLogin);
      await w.until(() => toasts.length > 0, '알림');
      assert.deepEqual(writes(w), ['POST /s1/oauth/start']);
      assert.equal(toasts[0].detail, ko.install.codes.MCP_SIGN_IN_REDIRECT_URI_NOT_ALLOWED);
    } finally { release(); await w.cleanup(); }
  }
});

test('로그인을 시작하지 못하면 화면 언어로 사유를 알린다 — 상대가 준 본문은 보이지 않는다', async () => {
  const answers = [
    [() => fail(424, 'MCP_SIGN_IN_UNSUPPORTED', '이 서버는 브라우저 로그인을 받지 않습니다.'), '이 서버는 브라우저 로그인을 받지 않습니다.', en.install.codes.MCP_SIGN_IN_UNSUPPORTED],
    [() => new Response('<html><body>502</body></html>', { status: 502 }), ko.install.requestFailed, en.install.requestFailed],
    [() => Response.json({ success: false, error: 'MCP_SERVER_NOT_APPROVED', message: '승인한 뒤 로그인할 수 있습니다' }, { status: 409 }), '승인한 뒤 로그인할 수 있습니다', null],
  ] as const;
  for (const [answer, inKorean, inEnglish] of answers) {
    for (const [locale, messages, shown] of [['ko', ko, inKorean], ['en', en, inEnglish]] as const) {
      if (!shown) continue;
      const v = await connectors(server({ connectionErrorCode: 'auth_required' }), { [`POST ${LIST}/s1/oauth/start`]: answer }, { locale, messages }).view;
      const { toasts, release } = captureToasts();
      try {
        await press(v, messages.mcpServers.oauthLogin);
        await v.until(() => toasts.length > 0, '알림');
        const [toast] = toasts;
        assert.equal(toast.tone, 'error');
        assert.equal(toast.message, messages.mcpServers.oauthStartFailed);
        assert.equal(toast.detail, shown);
        const shownText = `${toast.message}\n${toast.detail}`;
        assert.ok(!shownText.includes('<'), shownText);
        if (locale === 'en') assert.ok(!/[가-힣]/.test(shownText), shownText);
        assert.deepEqual(v.intlErrors, []);
      } finally { release(); await v.cleanup(); }
    }
  }
});

test('끄기·자동 연결·연결해제도 서버가 아는 상태로 다시 그린다', async () => {
  const v = await connectors(server({ connectionStatus: 'connected', toolCount: 2 })).view;
  try {
    await press(v, m.disconnect);
    await v.until(() => labels(v).includes(m.connect), '연결 버튼');
    await press(v, m.autoSpawnOn);
    await v.until(() => labels(v).includes(m.disconnect), '다시 연결됨');
    assert.match(row(v).textContent!, /4/);
    await press(v, m.disable);
    await v.until(() => labels(v).includes(m.enable), '사용 버튼');
    assert.deepEqual(writes(v), ['POST /s1/disconnect', 'PATCH /s1/auto-spawn', 'PATCH /s1/enabled']);
  } finally { await v.cleanup(); }
});


test('설치된 서버의 추가 자격증명 필드는 신규 설치 카탈로그 없이도 편집할 수 있다', async () => {
  const v = await connectors(server({ catalog_template_id: 'mcp-circleci', env: { TEST_TOKEN: '***' } }), {
    [`GET ${LIST}/s1/env`]: () => ok({ fields: [
      { key: 'TEST_TOKEN', secret: true }, { key: 'OPTIONAL_URL', secret: false },
    ] }),
  }).view;
  try {
    await press(v, m.envEdit);
    await v.until(() => !!v.window.document.querySelector('[role="dialog"]')?.textContent?.includes('OPTIONAL_URL'), '추가 필드');
    assert.ok(v.calls.some(c => c.method === 'GET' && c.path === `${LIST}/s1/env`));
    assert.ok(!v.calls.some(c => c.path === '/api/mcp/catalog'));
  } finally { await v.cleanup(); }
});
