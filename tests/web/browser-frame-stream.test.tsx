/**
 * 공유 브라우저 실시간 화면(SSE) — 넘겨받은 조작 화면과 실시간 작업 화면이 흐름으로 화면을 받고, 흐름이 열려 있는 동안은
 * 스크린샷 조회를 쉬며(실시간 작업 화면은 화면 없이 browser=0 으로만 묻는다), 흐름이 끝나면 이유에 따라 조회로 돌아가거나
 * 다시 연다. EventSource 는 가짜다(jsdom 에는 없다).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { act } from 'react';
import { BrowserTakeover } from '../../apps/web/components/agent-tasks/browser-takeover';
import { LiveView } from '../../apps/web/components/agent-tasks/live-view';
import {
  browserStreamUrl, nextStreamStep, parseStreamEnd, parseStreamFrame, parseStreamState,
} from '../../apps/web/lib/browser-frame-stream';
import {
  BROWSER_STREAM_CONNECT_TIMEOUT_MS, BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS, BROWSER_STREAM_RETRY_MS, BROWSER_TAKEOVER_POLL_MS, LIVE_VIEW_POLL_MS,
  LIVE_VIEW_STREAM_ALIVE_MS,
} from '../../apps/web/lib/constants/ui-limits';
import { SESSION, advance, byText, click, dialog, lv, screenshot, settle, setup, status, tk, useFakeClock, type Call } from './browser-takeover-test-helpers';

type Listener = (e: { data: string }) => void;
class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readonly url: string;
  readonly withCredentials: boolean;
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private readonly listeners = new Map<string, Listener[]>();
  constructor(url: string, init?: { withCredentials?: boolean }) {
    this.url = url;
    this.withCredentials = !!init?.withCredentials;
    FakeEventSource.instances.push(this);
  }
  addEventListener(name: string, fn: Listener) { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
  close() { this.closed = true; }
  open() { this.onopen?.(); }
  fail() { this.onerror?.(); }
  emit(name: string, data: unknown) { for (const fn of this.listeners.get(name) ?? []) fn({ data: JSON.stringify(data) }); }
}
const latest = () => FakeEventSource.instances.at(-1)!;
const live = () => FakeEventSource.instances.filter((e) => !e.closed);

function withFakeEventSource() {
  FakeEventSource.instances = [];
  (globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
  return () => { delete (globalThis as { EventSource?: unknown }).EventSource; };
}

/** 흐름 이벤트를 React 바깥에서 보내고 렌더를 흘린다 */
async function streamEmit(es: FakeEventSource, name: string, data: unknown) {
  await act(async () => { es.emit(name, data); });
  await settle();
}
async function streamDo(fn: () => void) {
  await act(async () => { fn(); });
  await settle();
}

test('흐름 주소·끝난 이유별 다음 행동·이벤트 해석', () => {
  assert.equal(browserStreamUrl('t1', 'takeover', 3), '/api/agent-tasks/t1/browser-session/stream?view=takeover&epoch=3');
  assert.equal(browserStreamUrl('t 1', 'live', 3), '/api/agent-tasks/t%201/browser-session/stream?view=live');
  assert.deepEqual(nextStreamStep('expired'), { kind: 'reopen' });
  assert.deepEqual(nextStreamStep('control'), { kind: 'stop' });
  assert.deepEqual(nextStreamStep('revoked'), { kind: 'stop' });
  assert.deepEqual(nextStreamStep('unsupported'), { kind: 'disable' });
  for (const r of ['unavailable', 'busy', 'error'] as const) assert.deepEqual(nextStreamStep(r), { kind: 'retry', afterMs: BROWSER_STREAM_RETRY_MS });
  assert.deepEqual(parseStreamFrame(JSON.stringify({ image: 'aGk=', url: 'u', title: 't', epoch: 1, at: 2 })), { image: 'aGk=', url: 'u', title: 't', epoch: 1, at: 2 });
  assert.equal(parseStreamFrame(JSON.stringify({ image: '', epoch: 1, at: 2 })), null);
  assert.equal(parseStreamFrame('not json'), null);
  assert.deepEqual(parseStreamState(JSON.stringify({ control: 'user', epoch: 3 })), { control: 'user', epoch: 3 });
  assert.equal(parseStreamState(JSON.stringify({ control: 'user' })), null);
  assert.equal(parseStreamEnd(JSON.stringify({ reason: 'expired' })), 'expired');
  assert.equal(parseStreamEnd(JSON.stringify({ reason: 'weird' })), 'error');
});

function userSession(epoch: number) {
  const state = { status: status('user', epoch) };
  const env = setup((c: Call) => {
    if (c.pathname === SESSION && c.method === 'GET') return state.status;
    if (c.pathname === SESSION && c.method === 'POST') return Response.json({ success: true, data: state.status }, { status: 201 });
    if (c.pathname === `${SESSION}/screenshot`) return screenshot(epoch);
    return {};
  });
  const shots = () => env.calls.filter((c) => c.pathname === `${SESSION}/screenshot`).length;
  const gets = () => env.calls.filter((c) => c.pathname === SESSION && c.method === 'GET').length;
  const open = async () => {
    await env.render(<BrowserTakeover taskId="t1" status="running" />);
    await settle();
    await click(byText(tk.reopen) ?? byText(tk.start));
    assert.equal(dialog()?.dataset.takeoverPhase, 'user');
  };
  return { env, state, shots, gets, open };
}
const screenImg = () => document.querySelector<HTMLImageElement>('[role="application"] img');

test('넘겨받은 화면 — 흐름이 열려 있으면 조회를 쉬고 흐름의 화면을 그린다, 끊기면 조회로 돌아갔다가 다시 연다', async () => {
  const restore = useFakeClock();
  const restoreEs = withFakeEventSource();
  const s = userSession(3);
  try {
    await s.open();
    const es = latest();
    assert.equal(es.url, '/api/agent-tasks/t1/browser-session/stream?view=takeover&epoch=3');
    assert.equal(es.withCredentials, true);
    await streamDo(() => es.open());
    const before = s.shots();
    await advance(BROWSER_TAKEOVER_POLL_MS * 3);
    assert.equal(s.shots(), before, '흐름이 열려 있는 동안 스크린샷을 묻지 않는다');

    await streamEmit(es, 'frame', { image: 'c3RyZWFt', url: 'https://example.com/streamed', title: '흐름', epoch: 3, at: 5 });
    assert.match(screenImg()?.getAttribute('src') ?? '', /c3RyZWFt$/);
    // 다른 세대의 화면은 그리지 않는다
    await streamEmit(es, 'frame', { image: 'b2xk', url: 'https://example.com/old', title: '옛', epoch: 2, at: 6 });
    assert.match(screenImg()?.getAttribute('src') ?? '', /c3RyZWFt$/);

    await streamEmit(es, 'end', { reason: 'unavailable' });
    assert.equal(es.closed, true);
    await advance(BROWSER_TAKEOVER_POLL_MS);
    assert.ok(s.shots() > before, '흐름이 끝나면 조회로 돌아간다');
    assert.equal(live().length, 0, '조회하는 동안 흐름은 열려 있지 않다');
    await advance(BROWSER_STREAM_RETRY_MS);
    assert.equal(live().length, 1, '잠시 뒤 흐름을 다시 연다');
  } finally {
    await s.env.cleanup();
    restoreEs();
    restore();
  }
});

test('넘겨받은 화면 — 흐름의 state 가 제어·세대 어긋남을 알리면 창이 상태를 다시 묻는다', async () => {
  const restore = useFakeClock();
  const restoreEs = withFakeEventSource();
  const s = userSession(3);
  try {
    await s.open();
    const es = latest();
    await streamDo(() => es.open());
    const before = s.gets();
    s.state.status = status('agent', 3);
    await streamEmit(es, 'state', { control: 'agent', epoch: 3 });
    await streamEmit(es, 'end', { reason: 'control' });
    assert.ok(s.gets() > before, '상태를 다시 묻는다');
    await advance(BROWSER_STREAM_RETRY_MS * 2);
    assert.equal(FakeEventSource.instances.filter((e) => e.url.includes('epoch=3') && !e.closed).length, 0, '같은 세대로 다시 열지 않는다');
  } finally {
    await s.env.cleanup();
    restoreEs();
    restore();
  }
});

test('넘겨받은 화면 — 옛 데몬(unsupported)이면 다시 열지 않고, 만료(expired)면 바로 다시 연다, 연결이 늦으면 조회로', async () => {
  const restore = useFakeClock();
  const restoreEs = withFakeEventSource();
  const s = userSession(3);
  try {
    await s.open();
    await streamDo(() => latest().open());
    await streamEmit(latest(), 'end', { reason: 'expired' });
    await settle();
    assert.equal(FakeEventSource.instances.length, 2, '만료면 다시 연다');
    await streamDo(() => latest().open());
    await streamEmit(latest(), 'end', { reason: 'unsupported' });
    await advance(BROWSER_STREAM_RETRY_MS * 2);
    assert.equal(FakeEventSource.instances.length, 2, '옛 데몬이면 이 화면에서는 다시 열지 않는다');
    assert.equal(live().length, 0);
  } finally {
    await s.env.cleanup();
    restoreEs();
    restore();
  }

  const restore2 = useFakeClock();
  const restoreEs2 = withFakeEventSource();
  const s2 = userSession(3);
  try {
    await s2.open();
    const before = s2.shots();
    await advance(BROWSER_STREAM_CONNECT_TIMEOUT_MS);
    assert.equal(FakeEventSource.instances[0].closed, true, '열리지 않은 흐름은 닫는다');
    await advance(BROWSER_TAKEOVER_POLL_MS);
    assert.ok(s2.shots() > before, '조회로 돌아간다');
  } finally {
    await s2.env.cleanup();
    restoreEs2();
    restore2();
  }
});

test('실시간 작업 화면 — 에이전트가 쥐고 있으면 흐름을 열고, 열린 동안 조회는 browser=0 으로 화면 없이 묻는다', async () => {
  const restore = useFakeClock();
  const restoreEs = withFakeEventSource();
  const LIVE = '/api/agent-tasks/t1/live';
  const frame = { image: 'cG9sbA==', url: 'https://example.com/poll', title: 'Poll', at: 100 };
  let reply: Record<string, unknown> = { eligible: true, status: 'running', browser: frame, terminal: null, browserControl: 'agent' };
  const env = setup((c) => (c.pathname === LIVE ? reply : {}), { visible: true });
  const lives = () => env.calls.filter((c) => c.pathname === LIVE);
  const img = () => document.querySelector('section img');
  try {
    await env.render(<LiveView taskId="t1" status="running" />);
    await settle();
    assert.match(img()?.getAttribute('src') ?? '', /cG9sbA==$/);
    const es = latest();
    assert.equal(es.url, '/api/agent-tasks/t1/browser-session/stream?view=live');
    await streamDo(() => es.open());
    await streamEmit(es, 'state', { control: 'agent', epoch: 3 });
    await streamEmit(es, 'frame', { image: 'bGl2ZQ==', url: 'https://example.com/live', title: 'Live', epoch: 3, at: 200 });
    assert.match(img()?.getAttribute('src') ?? '', /bGl2ZQ==$/);

    reply = { eligible: true, status: 'running', browser: null, terminal: null, browserControl: 'agent' };
    await advance(LIVE_VIEW_POLL_MS);
    assert.equal(lives().at(-1)?.search, '?browser=0', '흐름이 열린 동안은 화면 없이 묻는다');
    assert.match(img()?.getAttribute('src') ?? '', /bGl2ZQ==$/, '흐름이 준 화면을 그대로 둔다');

    // 사용자가 넘겨받으면 화면을 치우고 흐름은 끝난다
    await streamEmit(es, 'state', { control: 'handing_over', epoch: 3 });
    await streamEmit(es, 'end', { reason: 'control' });
    assert.ok(!img(), '넘겨받은 동안 화면을 치운다');
    reply = { eligible: true, status: 'running', browser: null, terminal: null, browserControl: 'user' };
    await advance(LIVE_VIEW_POLL_MS);
    assert.notEqual(lives().at(-1)?.search, '?browser=0', '흐름이 닫히면 종전처럼 묻는다');
    assert.equal(live().length, 0);
  } finally {
    await env.cleanup();
    restoreEs();
    restore();
  }
});

test('실시간 작업 화면 — 흐름이 열렸는데 제어 상태만 오고 화면이 한 장도 오지 않으면 닫고 조회로 화면을 받는다, 잠시 뒤 다시 연다', async () => {
  assert.deepEqual(nextStreamStep('stalled'), { kind: 'retry', afterMs: BROWSER_STREAM_RETRY_MS });
  assert.equal(parseStreamEnd(JSON.stringify({ reason: 'stalled' })), 'error', 'stalled 는 화면이 정한다 — 서버가 보낸 값은 받지 않는다');
  const restore = useFakeClock();
  const restoreEs = withFakeEventSource();
  const LIVE = '/api/agent-tasks/t1/live';
  const polled = { image: 'cG9sbA==', url: 'https://example.com/poll', title: 'Poll', at: 100 };
  let reply: Record<string, unknown> = { eligible: true, status: 'paused', browser: polled, terminal: null, browserControl: 'agent' };
  const env = setup((c) => (c.pathname === LIVE ? reply : {}), { visible: true });
  const lives = () => env.calls.filter((c) => c.pathname === LIVE);
  const img = () => document.querySelector('section img');
  try {
    await env.render(<LiveView taskId="t1" status="paused" />);
    await settle();
    const es = latest();
    await streamDo(() => es.open());
    await streamEmit(es, 'state', { control: 'agent', epoch: 2 });
    reply = { eligible: true, status: 'paused', browser: null, terminal: null, browserControl: 'agent' };
    await advance(BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS - LIVE_VIEW_POLL_MS);
    assert.equal(es.closed, false, '첫 화면을 기다리는 동안은 흐름을 둔다');
    assert.equal(lives().at(-1)?.search, '?browser=0');

    const fresh = { image: 'ZnJlc2g=', url: 'https://example.com/fresh', title: 'Fresh', at: 300 };
    reply = { eligible: true, status: 'paused', browser: fresh, terminal: null, browserControl: 'agent' };
    await advance(LIVE_VIEW_POLL_MS);
    assert.equal(es.closed, true, '화면이 오지 않은 흐름은 닫는다');
    await advance(LIVE_VIEW_POLL_MS);
    assert.notEqual(lives().at(-1)?.search, '?browser=0', '조회가 다시 화면을 받는다');
    assert.match(img()?.getAttribute('src') ?? '', /ZnJlc2g=$/, '얼어 있던 화면 대신 조회한 화면을 그린다');
    assert.equal(live().length, 0);
    await advance(BROWSER_STREAM_RETRY_MS);
    assert.equal(live().length, 1, '잠시 뒤 흐름을 다시 연다');

    // 다시 연 흐름이 화면을 주면 기다림이 지나도 닫지 않는다
    const again = latest();
    await streamDo(() => again.open());
    await streamEmit(again, 'state', { control: 'agent', epoch: 2 });
    await streamEmit(again, 'frame', { image: 'YWdhaW4=', url: 'https://example.com/again', title: 'Again', epoch: 2, at: 400 });
    await advance(BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS * 2);
    assert.equal(again.closed, false);
    assert.match(img()?.getAttribute('src') ?? '', /YWdhaW4=$/);
  } finally {
    await env.cleanup();
    restoreEs();
    restore();
  }
});

test('넘겨받은 화면 — 흐름이 열렸는데 화면이 한 장도 오지 않으면 닫고 스크린샷 조회로 돌아간다', async () => {
  const restore = useFakeClock();
  const restoreEs = withFakeEventSource();
  const s = userSession(3);
  try {
    await s.open();
    const es = latest();
    await streamDo(() => es.open());
    await streamEmit(es, 'state', { control: 'user', epoch: 3 });
    const before = s.shots();
    await advance(BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS - BROWSER_TAKEOVER_POLL_MS);
    assert.equal(s.shots(), before, '첫 화면을 기다리는 동안은 조회를 쉰다');
    await advance(BROWSER_TAKEOVER_POLL_MS);
    assert.equal(es.closed, true, '화면이 오지 않은 흐름은 닫는다');
    await advance(BROWSER_TAKEOVER_POLL_MS);
    assert.ok(s.shots() > before, '스크린샷 조회로 돌아간다');
    assert.ok(screenImg(), '조회한 화면을 그린다');
  } finally {
    await s.env.cleanup();
    restoreEs();
    restore();
  }
});

test('실시간 작업 화면 — 흐름이 살아 있는 동안에는 화면이 그대로여도 "N초 전 화면"을 띄우지 않는다, 신호가 끊기거나 조회로 돌아가면 띄운다', async () => {
  // 화면 낡음은 Date.now() 로 센다 — 시계(Date)까지 가짜로 돌린다
  const t0 = 1_700_000_000_000;
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: t0 });
  const restoreEs = withFakeEventSource();
  const LIVE = '/api/agent-tasks/t1/live';
  // 조회 화면은 흐름을 열기 전의 것 — 시각은 처음 그대로(조회로 돌아가면 낡은 화면이다)
  const polled = { image: 'cG9sbA==', url: 'https://example.com/poll', title: 'Poll', at: t0 };
  let reply: Record<string, unknown> = { eligible: true, status: 'running', browser: polled, terminal: null, browserControl: 'agent' };
  const env = setup((c) => (c.pathname === LIVE ? reply : {}), { visible: true });
  const lives = () => env.calls.filter((c) => c.pathname === LIVE);
  const agePattern =new RegExp(`^${lv.frameAge.replace('{seconds}', '(\\d+)')}$`);
  const ageText = () => [...document.querySelectorAll('section p')].map((p) => p.textContent ?? '').find((s) => agePattern.test(s)) ?? null;
  /** 1초 조회를 n 번 돌린다(조회는 응답 뒤에 다음 조회를 잡아 한 번에 건너뛸 수 없다) */
  const polls = async (n: number, each?: (i: number) => Promise<void>) => {
    for (let i = 1; i <= n; i++) {
      await advance(LIVE_VIEW_POLL_MS);
      await each?.(i);
    }
  };
  try {
    await env.render(<LiveView taskId="t1" status="running" />);
    await settle();
    const es = latest();
    await streamDo(() => es.open());
    await streamEmit(es, 'state', { control: 'agent', epoch: 1 });
    await streamEmit(es, 'frame', { image: 'bGl2ZQ==', url: 'https://example.com/live', title: 'Live', epoch: 1, at: Date.now() });
    reply = { eligible: true, status: 'running', browser: null, terminal: null, browserControl: 'agent' };

    // 화면이 그대로라 프레임은 더 오지 않고, 서버는 데몬 신호(5초)마다 제어 상태를 다시 보낸다
    const ping = async (i: number) => { if (i % 5 === 0) await streamEmit(es, 'state', { control: 'agent', epoch: 1 }); };
    await polls(30, ping);
    assert.equal(es.closed, false);
    assert.equal(ageText(), null, '흐름이 살아 있으면 멈춘 화면을 낡았다고 하지 않는다');

    // 연결은 열려 있지만 신호가 끊겼다 — 살아 있는지 모르니 종전처럼 프레임 시각으로 센다
    await polls(Math.ceil(LIVE_VIEW_STREAM_ALIVE_MS / LIVE_VIEW_POLL_MS) + 1);
    assert.match(ageText() ?? '', agePattern, '신호가 끊긴 흐름의 화면은 낡음을 띄운다');
    // 신호가 다시 오면 다시 숨긴다
    await streamEmit(es, 'state', { control: 'agent', epoch: 1 });
    await polls(1);
    assert.equal(ageText(), null, '신호가 다시 오면 낡음을 숨긴다');

    // 흐름이 끊겨 조회로 돌아가면 조회한 화면의 시각으로 센다(종전 그대로)
    reply = { eligible: true, status: 'running', browser: polled, terminal: null, browserControl: 'agent' };
    await streamDo(() => es.fail());
    await polls(2);
    assert.notEqual(lives().at(-1)?.search, '?browser=0', '조회가 화면을 받는다');
    assert.match(document.querySelector('section img')?.getAttribute('src') ?? '', /cG9sbA==$/);
    assert.match(ageText() ?? '', agePattern, '조회로만 받는 화면은 종전처럼 낡음을 띄운다');
  } finally {
    await env.cleanup();
    restoreEs();
    mock.timers.reset();
  }
});
