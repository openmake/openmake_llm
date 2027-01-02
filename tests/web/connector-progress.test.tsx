/**
 * 커넥터 목록이 오래 걸리는 연결을 끝까지 따라간다 — 시작 중이면 목록을 다시 읽고, 끝나거나 화면을 떠나면 멈춘다.
 */
import { fail, mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { ConnectorsSection } from '../../apps/web/addons/mcp-runtime/components/connectors-section';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { connectToastHost, type ToastRequest } from '../../apps/web/lib/toast';

const m = ko.mcpServers;
const progress = ko.install.connection;
const LIST = '/api/mcp/servers';
const timing = CLIENT_TIMING as unknown as { INSTALL_POLL_MS: number; INSTALL_POLL_LIMIT: number };
timing.INSTALL_POLL_MS = 15;
timing.INSTALL_POLL_LIMIT = 400;

const STARTED = '2027-01-02T10:00:00.000Z';
const rest = { connectionStatus: 'disconnected', connecting: null as { phase: string; startedAt: string } | null, toolCount: 0, connectionErrorCode: null as string | null, connectionError: null as string | null };
const starting = (phase = 'starting') => ({ connectionStatus: 'connecting', connecting: { phase, startedAt: STARTED } });
const wait = (ms: number) => new Promise<void>((r) => { setTimeout(r, ms); });

/** `row` 는 서버가 아는 상태 — 다음 목록에 나온다 */
function connectors(first: Partial<typeof rest> = {}, over: Routes = {}) {
  const row = { id: 's1', name: 'notes', transport_type: 'stdio', enabled: true, auto_spawn: true, visibility: 'user_private', user_id: 'u1', ...rest, ...first };
  const toasts: ToastRequest[] = [];
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const view = mount(<AppRouterContext.Provider value={router as never}><ConnectorsSection /></AppRouterContext.Provider>, {
    [`GET ${LIST}`]: () => ok({ servers: [{ ...row }] }),
    [`POST ${LIST}/s1/connect`]: () => { Object.assign(row, starting()); return Response.json({ success: true, data: {} }, { status: 202 }); },
    ...over,
  });
  return { row, toasts, view, release: connectToastHost((t) => toasts.push(t)) };
}
const line = (v: View) => [...v.window.document.querySelectorAll('tbody tr')].find((tr) => tr.textContent?.includes('notes'))!.textContent!;
const button = (v: View, text: string) => [...v.window.document.querySelectorAll('tbody button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const reads = (v: View) => v.calls.filter((c) => c.method === 'GET' && c.path === LIST).length;
/** 더 읽지 않는다 */
async function stopped(v: View) {
  await wait(40);
  const n = reads(v);
  await wait(90);
  assert.equal(reads(v), n);
}

test('202 를 받으면 단계를 보이며 다시 읽고, 연결되면 멈춘다', async () => {
  const c = connectors();
  const v = await c.view;
  try {
    await v.click(button(v, m.connect)!);
    await v.until(() => line(v).includes(m.status.connecting), '연결 중');
    assert.equal(button(v, m.connect)!.disabled, true);
    Object.assign(c.row, starting('waiting_install'));
    await v.until(() => line(v).includes(m.startPhase.waiting_install), '차례를 기다림');
    Object.assign(c.row, starting('installing'));
    await v.until(() => line(v).includes(m.startPhase.installing), '설치 중');
    Object.assign(c.row, rest, { connectionStatus: 'connected', toolCount: 4 });
    await v.until(() => line(v).includes(m.status.connected), '연결됨');
    await stopped(v);
    assert.deepEqual([c.toasts, v.intlErrors], [[], []]);
  } finally { c.release(); await v.cleanup(); }
});

test('새로 연 화면도 시작 중인 서버를 이어서 따라가고, 실패하면 까닭을 보이고 멈춘다', async () => {
  const c = connectors({ ...starting(), connectionErrorCode: 'timeout', connectionError: 'too slow' });
  const v = await c.view;
  try {
    assert.ok(line(v).includes(`${m.previousFailure} ${progress.reason.timeout}`), '시작 중에도 직전 실패가 보인다');
    Object.assign(c.row, rest, { connectionErrorCode: 'unknown', connectionError: 'spawn npx ENOENT' });
    await v.until(() => line(v).includes('ENOENT'), '실패 원인');
    assert.ok(!line(v).includes(m.previousFailure));
    assert.equal(button(v, m.connect)!.disabled, false);
    await stopped(v);
  } finally { c.release(); await v.cleanup(); }
});

test('쉬는 서버만 있으면 다시 읽지 않고, 한 번 못 읽어도 이어서 읽으며, 화면을 떠나면 멈춘다', async () => {
  const idle = connectors();
  const w = await idle.view;
  try { await stopped(w); } finally { idle.release(); await w.cleanup(); }

  let n = 0;
  const c = connectors(starting(), { [`GET ${LIST}`]: () => (++n === 2 ? fail(500, 'INTERNAL_ERROR', 'x') : ok({ servers: [{ ...c.row }] })) });
  const v = await c.view;
  await v.until(() => n >= 4, '이어서 읽음');
  assert.ok(line(v).includes(m.status.connecting), '목록은 그대로다');
  c.release(); await v.cleanup();
  const left = n;
  await wait(90);
  assert.equal(n, left);
});

test('연결 요청의 답을 기다리는 동안에도 단계를 보인다', async () => {
  let answer = () => {};
  const c = connectors({}, {
    [`POST ${LIST}/s1/connect`]: async () => {
      Object.assign(c.row, starting('installing'));
      await new Promise<void>((r) => { answer = r; });
      Object.assign(c.row, rest, { connectionStatus: 'connected' });
      return ok({});
    },
  });
  const v = await c.view;
  try {
    await v.click(button(v, m.connect)!);
    await v.until(() => line(v).includes(m.startPhase.installing), '설치 중');
    assert.ok(line(v).includes(m.status.connecting));
    answer();
    await v.until(() => line(v).includes(m.status.connected), '연결됨');
    await stopped(v);
  } finally { answer(); c.release(); await v.cleanup(); }
});

test('늦게 온 앞의 목록이 새 상태를 덮지 않는다', async () => {
  let release = () => {};
  let hold = false;
  const c = connectors(starting(), {
    [`GET ${LIST}`]: async () => {
      const servers = [{ ...c.row }, { ...c.row, id: 's2', name: 'other', ...rest }];
      if (hold) { hold = false; await new Promise<void>((r) => { release = r; }); }
      return ok({ servers });
    },
    [`POST ${LIST}/s2/connect`]: () => { Object.assign(c.row, rest, { connectionStatus: 'connected' }); return ok({}); },
  });
  const v = await c.view;
  try {
    hold = true;
    await v.until(() => !hold, '앞의 목록을 기다리는 중');
    await v.click([...v.window.document.querySelectorAll<HTMLButtonElement>('tbody button')].find((b) => b.textContent?.trim() === m.connect && !b.disabled)!);
    await v.until(() => line(v).includes(m.status.connected), '연결됨');
    timing.INSTALL_POLL_MS = 5_000; // 잘못 덮인 상태를 다음 읽기가 고쳐 놓지 못하게
    release();
    await wait(40);
    assert.ok(line(v).includes(m.status.connected), '앞의 답은 버린다');
  } finally { timing.INSTALL_POLL_MS = 15; release(); c.release(); await v.cleanup(); }
});

test('상한을 넘으면 멈추고, 상태 다시 확인을 누르면 다시 읽는다', async () => {
  timing.INSTALL_POLL_LIMIT = 3;
  const c = connectors(starting('installing'));
  const v = await c.view;
  try {
    await v.until(() => line(v).includes(progress.stalled), '아직 연결 중');
    assert.ok(!line(v).includes(m.startPhase.installing));
    await stopped(v);
    Object.assign(c.row, rest, { connectionStatus: 'connected' });
    await v.click(button(v, progress.checkAgain)!);
    await v.until(() => line(v).includes(m.status.connected), '연결됨');
  } finally { timing.INSTALL_POLL_LIMIT = 400; c.release(); await v.cleanup(); }
});

test('연결이 거절되면 까닭을 알린다', async () => {
  const c = connectors({}, { [`POST ${LIST}/s1/connect`]: () => fail(424, 'MCP_CONNECT_FAILED', 'spawn npx ENOENT') });
  const v = await c.view;
  try {
    await v.click(button(v, m.connect)!);
    await v.until(() => c.toasts.length > 0, '알림');
    assert.deepEqual([c.toasts.length, c.toasts[0].tone, c.toasts[0].message], [1, 'error', m.connectFailed]);
    assert.ok(c.toasts[0].detail);
  } finally { c.release(); await v.cleanup(); }
});

test('원인 코드만 온 거절은 화면 언어의 글로 알린다', async () => {
  const c = connectors({}, { [`POST ${LIST}/s1/connect`]: () => Response.json(
    { success: false, error: { code: 'MCP_CONNECT_FAILED', message: 'MCP 서버에 연결하지 못했습니다', details: { connectCode: 'process_exited' } } }, { status: 502 }) });
  const v = await c.view;
  try {
    await v.click(button(v, m.connect)!);
    await v.until(() => c.toasts.length > 0, '알림');
    assert.deepEqual([c.toasts[0].message, c.toasts[0].detail], [m.connectFailed, progress.reason.process_exited]);
  } finally { c.release(); await v.cleanup(); }
});

for (const [name, cut] of [
  ['요청이 끊기면', () => { throw new TypeError('Failed to fetch'); }],
  ['중간 프록시가 대신 답하면', () => new Response('<html>', { status: 504, headers: { 'content-type': 'text/html' } })],
] as const) {
  test(`${name} 실패로 단정하지 않고 실제 상태를 따라간다`, async () => {
    const c = connectors({}, { [`POST ${LIST}/s1/connect`]: () => { Object.assign(c.row, starting()); return cut(); } });
    const v = await c.view;
    try {
      await v.click(button(v, m.connect)!);
      await v.until(() => line(v).includes(m.status.connecting), '연결 중');
      assert.deepEqual(c.toasts.map((t) => [t.tone, t.message]), [['info', m.connectInterrupted]]);
      Object.assign(c.row, rest, { connectionStatus: 'connected' });
      await v.until(() => line(v).includes(m.status.connected), '연결됨');
    } finally { c.release(); await v.cleanup(); }
  });
}
