/**
 * 토큰 갱신이 잠시 막힌 것(429·5xx)은 로그아웃이 아니다(보안 점검 후속) — 갱신 토큰은 살아 있다.
 * 종전엔 갱신 실패를 모두 세션 종료로 보아, 429 한 번에 로그인 화면으로 가고 로그인 흔적까지 지워 다시 시도하지도 않았다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';

const KEY = 'omk_had_session';
const dom = new JSDOM('', { url: 'http://localhost/chat' });
/** 화면 이동은 jsdom 이 하지 않으므로 넣은 값만 받아 둔다 */
const location = { pathname: '/chat', href: '' };
const fakeWindow = new Proxy(dom.window, {
  get: (target, key) => {
    if (key === 'location') return location;
    const value = Reflect.get(target, key) as unknown;
    return typeof value === 'function' ? value.bind(target) : value;
  },
});
Object.assign(globalThis, { window: fakeWindow, document: dom.window.document, localStorage: dom.window.localStorage });

/** 갱신은 refresh 상태(와 머리말)로, /api/auth/me 는 me 상태로 답한다 */
function serve(refresh: number, me: number, headers: Record<string, string> = {}): string[] {
  const calls: string[] = [];
  location.href = '';
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/csrf')) return Response.json({});
    calls.push(url);
    if (url === '/api/auth/refresh') return Response.json({ success: false, error: { message: '갱신 거절' } }, { status: refresh, headers });
    if (url === '/api/auth/me' && me === 200) return Response.json({ success: true, data: { user: null } });
    return Response.json({ success: false, error: { message: '만료' } }, { status: 401 });
  }) as typeof fetch;
  return calls;
}

test('갱신이 429·503 이면 로그인 화면으로 보내지 않고 그 오류를 알린다', async () => {
  const { ApiClient } = await import('../../packages/api-client/src/index');
  for (const status of [429, 503]) {
    serve(status, 401);
    await assert.rejects(ApiClient.get('/api/agent-tasks'), { status, message: '갱신 거절' });
    assert.equal(location.href, '');
    // 기다릴 시간을 머리말로만 알려 주기도 한다
    serve(status, 401, { 'Retry-After': '240' });
    await assert.rejects(ApiClient.get('/api/agent-tasks'), { status, retryAfterMs: 240_000 });
    await assert.rejects(ApiClient.get('/api/auth/refresh', { redirectOnUnauthorized: false }), { status, retryAfterMs: 240_000 });
  }
});

test('`Retry-After` 는 초이거나 날짜다 — 지났거나 읽을 수 없으면 없는 것으로 본다', async () => {
  const { responseError } = await import('../../packages/api-client/src/index');
  const wait = (value?: string) => responseError(429, null, new Headers(value === undefined ? {} : { 'Retry-After': value })).retryAfterMs;
  assert.equal(wait('120'), 120_000);
  assert.ok(Math.abs(wait(new Date(Date.now() + 180_000).toUTCString())! - 180_000) < 2_000);
  for (const none of [undefined, '', '0', '-5', 'soon', new Date(Date.now() - 60_000).toUTCString()]) assert.equal(wait(none), undefined, String(none));
  assert.equal(responseError(429, null).retryAfterMs, undefined);
});

test('갱신이 401 이면 종전대로 로그인 화면으로 보낸다', async () => {
  const { ApiClient } = await import('../../packages/api-client/src/index');
  serve(401, 401);
  await assert.rejects(ApiClient.get('/api/agent-tasks'), { status: 401 });
  assert.equal(location.href, '/login?next=%2Fchat');
});

test('화면을 열 때 갱신이 429 면 로그인 흔적을 남겨 다시 시도하고, 401 이면 지운다', async (t) => {
  const { syncAuthFromServer } = await import('../../apps/web/lib/auth-sync');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  localStorage.setItem(KEY, '1');
  for (const me of [200, 401]) {
    const calls = serve(429, me);
    assert.equal(await syncAuthFromServer(), false);
    assert.equal(localStorage.getItem(KEY), '1', `me ${me}`);
    assert.equal(calls.filter((u) => u === '/api/auth/refresh').length, 1);
  }
  const retried = serve(401, 200);
  t.mock.timers.tick(60_000);
  t.mock.timers.reset();
  for (let i = 0; i < 50 && localStorage.getItem(KEY); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(retried.includes('/api/auth/refresh'), '잠시 뒤 스스로 다시 묻는다');
  assert.equal(localStorage.getItem(KEY), null);
});
