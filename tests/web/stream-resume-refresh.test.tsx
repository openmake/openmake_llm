/**
 * 답변 중 새로고침 → 그 대화를 다시 열고 답변을 이어받는다(하네스 P2-S).
 *
 * 종전: 생성 중 상태가 메모리에만 있어 새로고침하면 새 대화가 열렸다. 서버는 유예(5분) 동안 답변을 이어 가는데
 * 화면은 그걸 몰라 최근 대화에서 직접 골라야 보였다. 이제 떠날 때(pagehide) 생성 중이면 탭 저장소에 표식을 적고,
 * 다시 열리면 인증 확정 뒤 그 대화를 열어 `resume{streamId, afterSeq:0}` 을 보낸다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ko from '../../apps/web/messages/ko.json';
import { useChatSocket } from '../../apps/web/lib/use-chat-socket';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useAppStore } from '../../apps/web/lib/store';
import { canResumeInto, saveStreamResumeMarker, takeStreamResumeMarker } from '../../apps/web/lib/stream-resume-marker';

const KEY = 'omk.streamResume.v1';
const OPEN_KEY = 'omk.openChat.v1';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeWebSocket[] = [];
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev?: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    if (this.readyState !== 1) throw new Error('InvalidStateError');
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closedByServer();
  }
  closedByServer(ev?: { code: number; reason: string }) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.(ev);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  resumes() {
    return this.sent.filter((m) => m.type === 'resume');
  }
}

class MemoryStorage {
  map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

type Msg = { role: string; content: string };

async function mountSocket(opts: { marker?: Record<string, unknown>; openMarker?: Record<string, unknown>; navigation?: string; status?: number; before?: () => void; messages?: Msg[]; holdMessages?: Promise<void> } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  FakeWebSocket.all = [];
  if (opts.marker) dom.window.sessionStorage.setItem(KEY, JSON.stringify(opts.marker));
  if (opts.openMarker) dom.window.sessionStorage.setItem(OPEN_KEY, JSON.stringify(opts.openMarker));
  const entries = performance.getEntriesByType;
  performance.getEntriesByType = ((type: string) => (type === 'navigation' ? [{ type: opts.navigation ?? 'navigate' }] : [])) as typeof entries;
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, location: dom.window.location,
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, WebSocket: FakeWebSocket, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const fetched: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    fetched.push(path);
    if (/^\/api\/chat\/sessions\/[^/]+\/messages$/.test(path)) {
      if (opts.holdMessages) await opts.holdMessages;
      if (opts.status) return Response.json({ success: false, error: { message: 'x' } }, { status: opts.status });
      return Response.json({ success: true, data: { messages: opts.messages ?? [] } });
    }
    return Response.json({ success: true, data: {} });
  }) as typeof fetch;
  useAppStore.getState().clearChat();
  useAppStore.setState({ authResolved: true, isGenerating: false });
  opts.before?.();
  let chat!: ReturnType<typeof useChatSocket>;
  function Probe() {
    chat = useChatSocket();
    return null;
  }
  const root: Root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><Probe /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  await settle(10);
  return {
    dom, fetched, settle,
    chat: () => chat,
    ws: () => FakeWebSocket.all[FakeWebSocket.all.length - 1],
    serverSays: async (ev: Record<string, unknown>) => {
      const ws = FakeWebSocket.all[FakeWebSocket.all.length - 1];
      await act(async () => { ws.onmessage?.({ data: JSON.stringify(ev) }); });
    },
    cleanup: async () => {
      await act(async () => root.unmount());
      globalThis.fetch = originalFetch;
      performance.getEntriesByType = entries;
    },
  };
}

const history: Msg[] = [
  { role: 'user', content: '첫 질문' },
  { role: 'assistant', content: '첫 답' },
  { role: 'user', content: '두 번째 질문' },
];

test('표식은 한 번만 꺼낸다 — 형식이 틀렸거나 유효 시간이 지났으면 버린다', () => {
  const s = new MemoryStorage();
  saveStreamResumeMarker(s, { sessionId: 's1', streamId: 'st1', at: 1_000 });
  assert.deepEqual(takeStreamResumeMarker(s, 2_000, 60_000), { sessionId: 's1', streamId: 'st1', at: 1_000 });
  assert.equal(takeStreamResumeMarker(s, 2_000, 60_000), null, '두 번째는 없다(새로고침이 되풀이돼도 한 번)');
  saveStreamResumeMarker(s, { sessionId: 's1', streamId: null, at: 1_000 });
  assert.equal(takeStreamResumeMarker(s, 1_000 + 60_001, 60_000), null, '유효 시간 지남');
  assert.equal(s.getItem(KEY), null, '지난 표식도 지운다');
  s.setItem(KEY, '{not json');
  assert.equal(takeStreamResumeMarker(s, 0, 60_000), null);
  s.setItem(KEY, JSON.stringify({ streamId: 'x', at: 0 }));
  assert.equal(takeStreamResumeMarker(s, 0, 60_000), null, '대화 id 없음');
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() {} };
  assert.doesNotThrow(() => saveStreamResumeMarker(broken, { sessionId: 's', streamId: null, at: 0 }));
  assert.equal(takeStreamResumeMarker(broken, 0, 60_000), null, '저장소가 막혀도 종전 동작');
  assert.equal(takeStreamResumeMarker(null, 0, 60_000), null);
});

test('이어받을 자리는 마지막이 사용자 메시지일 때만 — 지난 답을 덮어쓰지 않는다', () => {
  assert.equal(canResumeInto(history), true);
  assert.equal(canResumeInto(history.slice(0, 2)), false);
  assert.equal(canResumeInto([]), false);
});

test('표식이 있으면 그 대화를 열고, 소켓이 열릴 때 resume{streamId, afterSeq:0} 을 보내 답변을 잇는다', async () => {
  const h = await mountSocket({ marker: { sessionId: 's1', streamId: 'st-1', lane: 'tab_1', at: Date.now() }, messages: history });
  try {
    assert.ok(h.fetched.includes('/api/chat/sessions/s1/messages'), '그 대화를 연다');
    assert.equal(useAppStore.getState().currentSessionId, 's1');
    assert.equal(useAppStore.getState().chatHistory.length, 3);
    await act(async () => h.ws().open());
    assert.deepEqual(h.ws().resumes().map((m) => [m.streamId, m.afterSeq]), [['st-1', 0]]);
    assert.equal(h.ws().resumes()[0].lane, 'tab_1');
    await h.serverSays({ type: 'stream_resume', streamId: 'st-1', seq: 4, sessionId: 's1', content: '이어지는 답' });
    const last = useAppStore.getState().chatHistory.at(-1)!;
    assert.equal(last.role, 'assistant');
    assert.equal(last.content, '이어지는 답');
    assert.equal(useAppStore.getState().chatHistory.length, 4, '두 번째 질문 뒤에 붙고 첫 답은 그대로');
    assert.equal(useAppStore.getState().chatHistory[1].content, '첫 답');
    assert.equal(useAppStore.getState().isGenerating, true);
    assert.equal(h.dom.window.sessionStorage.getItem(KEY), null, '표식은 썼으면 지운다');
  } finally {
    await h.cleanup();
  }
});

test('만드는 중에 소켓이 안내 없이 닫히면 실패로 보이지 않고, 새 소켓이 이어받기를 보낸다', async () => {
  const v = await mountSocket({});
  try {
    const first = v.ws();
    await act(async () => { first.open(); });
    useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] as never });
    await act(async () => { useAppStore.getState().setStreaming(true); });
    await v.serverSays({ type: 'token', token: '앞부분', streamId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', seq: 1 });
    await act(async () => { first.close(); });
    for (let i = 0; i < 40 && v.ws() === first; i++) await v.settle(50);
    await act(async () => { v.ws().open(); });
    assert.deepEqual(v.ws().resumes().map((m) => m.streamId), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
    assert.deepEqual(useAppStore.getState().chatHistory.map((m) => m.role), ['user', 'assistant']);
    await v.serverSays({ type: 'stream_resume', content: '앞부분과 뒷부분', thinking: '', streamId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', seq: 2 });
    assert.equal(useAppStore.getState().isGenerating, true);
    assert.equal(useAppStore.getState().chatHistory.at(-1)?.content, '앞부분과 뒷부분');
  } finally { await v.cleanup(); }
});

/** 로그인한 사용자가 답을 받는 중에 접속 토큰이 만료돼 닫힌다. refresh 와 auth/me 의 답은 시험이 정한다 */
async function expireWhileStreaming(opts: { refresh: () => Promise<number>; account: string | null | (() => string | null); code?: number; reason?: string; idle?: boolean }) {
  const calls: string[] = [];
  const v = await mountSocket({});
  const base = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    if (path === '/api/auth/refresh') {
      calls.push('refresh');
      const status = await opts.refresh();
      return Response.json({ success: status === 200 }, { status });
    }
    if (path === '/api/auth/me') {
      calls.push('me');
      const account = typeof opts.account === 'function' ? opts.account() : opts.account;
      return Response.json({ success: true, data: { user: account === null ? null : { id: account, role: 'user' } } });
    }
    return base(input, init);
  }) as typeof fetch;
  const first = v.ws();
  await act(async () => { first.open(); });
  useAppStore.setState({
    auth: { currentUser: { id: 'u1' } as never, isGuestMode: false },
    chatHistory: [{ role: 'user', content: '질문' }] as never,
  });
  if (!opts.idle) await act(async () => { useAppStore.getState().setStreaming(true); });
  if (!opts.idle) await v.serverSays({ type: 'token', token: '앞부분', streamId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', seq: 1 });
  await act(async () => { first.closedByServer({ code: opts.code ?? 1008, reason: opts.reason ?? 'token_expired' }); });
  const next = async () => {
    for (let i = 0; i < 40 && v.ws() === first; i++) await v.settle(50);
    assert.notEqual(v.ws(), first, '새 소켓이 없다');
    await act(async () => { v.ws().open(); });
    return v.ws();
  };
  /** 갱신 요청이 나갈 때까지 */
  const asked = async () => {
    for (let i = 0; i < 40 && !calls.includes('refresh'); i++) await v.settle(5);
  };
  const cleanup = async () => {
    useAppStore.setState({ auth: { currentUser: null, isGuestMode: true } });
    await v.cleanup();
  };
  return { v, first, calls, next, asked, cleanup };
}

test('접속 토큰이 만료돼 닫히면 갱신과 계정 확인이 끝난 뒤에만 다시 붙어 이어받는다', async () => {
  let renewed!: (status: number) => void;
  const h = await expireWhileStreaming({ refresh: () => new Promise((r) => { renewed = r; }), account: 'u1' });
  try {
    await act(async () => { h.v.dom.window.dispatchEvent(new h.v.dom.window.Event('online')); }); // 네트워크가 돌아왔다는 알림도 서둘러 붙게 한다
    await h.v.settle(1500); // 보통의 재연결이면 벌써 붙었을 시간
    assert.equal(h.v.ws(), h.first, '갱신하는 동안 붙지 않는다');
    renewed(200);
    const ws = await h.next();
    assert.deepEqual(h.calls, ['refresh', 'me']);
    assert.deepEqual(ws.resumes().map((m) => m.streamId), ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']);
  } finally { await h.cleanup(); }
});

for (const [name, status, account] of [
  ['갱신하지 못하면', 401, 'u1'], ['다른 계정이 되었으면', 200, 'u2'], ['로그인이 풀렸으면', 200, null],
] as const) {
  test(`접속 토큰이 만료돼 닫힌 뒤 ${name} 이어받지 않고 끝낸다`, async () => {
    const h = await expireWhileStreaming({ refresh: async () => status, account });
    try {
      const ws = await h.next();
      await h.v.settle(50);
      assert.deepEqual(ws.resumes(), []);
      assert.equal(useAppStore.getState().isGenerating, false);
      assert.equal(useAppStore.getState().chatHistory.at(-1)?.role, 'system', '끊겼다고 알린다');
    } finally { await h.cleanup(); }
  });
}

const STREAM_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const chatsOf = (ws: FakeWebSocket) => ws.sent.filter((m) => m.type === 'chat');
const files = [{ name: 'a.txt', content: 'x' }] as never;

test('갱신을 기다리는 동안 온 새 질문은 받지 않는다 — 같은 계정으로 확인된 뒤에 보낼 수 있다', async () => {
  let renewed!: (status: number) => void;
  const h = await expireWhileStreaming({ refresh: () => new Promise((r) => { renewed = r; }), account: 'u1', idle: true });
  try {
    await h.asked();
    let accepted = true;
    await act(async () => { accepted = h.v.chat().sendChat('새 질문', undefined, files); });
    assert.equal(accepted, false, '입력창이 글과 첨부를 그대로 둔다');
    assert.equal(useAppStore.getState().chatHistory.filter((m) => m.content === '새 질문').length, 0);
    renewed(200);
    const ws = await h.next();
    assert.equal(chatsOf(ws).length, 0, '받지 않은 질문은 나중에도 나가지 않는다');
    await act(async () => { accepted = h.v.chat().sendChat('새 질문', undefined, files); });
    assert.deepEqual([accepted, chatsOf(ws).length], [true, 1]);
  } finally { await h.cleanup(); }
});

test('계정이 바뀌었으면 화면의 로그인 상태를 맞춘 뒤에 붙는다', async () => {
  const h = await expireWhileStreaming({ refresh: async () => 200, account: 'u2', idle: true });
  try {
    await h.next();
    assert.equal(useAppStore.getState().auth.currentUser?.id, 'u2');
  } finally { await h.cleanup(); }
});

test('확인하지 못하면 붙지도 보내지도 않고, 다시 확인한 뒤에 붙는다', async () => {
  let down = true;
  const h = await expireWhileStreaming({
    refresh: async () => (down ? 503 : 200), account: () => { if (down) throw new TypeError('network'); return 'u1'; }, idle: true,
  });
  try {
    await h.v.settle(300);
    assert.equal(h.v.ws(), h.first);
    let accepted = true;
    await act(async () => { accepted = h.v.chat().sendChat('새 질문'); });
    assert.equal(accepted, false);
    down = false;
    await h.next();
    assert.equal(useAppStore.getState().auth.currentUser?.id, 'u1');
  } finally { await h.cleanup(); }
});

for (const [name, leave] of [
  ['다른 대화로 바꾸면', () => useAppStore.setState({ currentSessionId: 's-b', chatHistory: [{ role: 'user', content: 'B' }] as never })],
  ['대화를 지우면', () => useAppStore.getState().clearChat()],
] as const) {
  test(`갱신을 기다리는 동안 ${name} 이어받지 않는다 — 늦게 온 옛 답도 그리지 않는다`, async () => {
    let renewed!: (status: number) => void;
    const h = await expireWhileStreaming({ refresh: () => new Promise((r) => { renewed = r; }), account: 'u1' });
    try {
      await h.asked();
      await act(async () => { leave(); });
      const shown = JSON.stringify(useAppStore.getState().chatHistory);
      renewed(200);
      const ws = await h.next();
      assert.equal(ws.resumes().length, 0);
      await h.v.serverSays({ type: 'stream_resume', content: '옛 답', thinking: '', streamId: STREAM_A, seq: 2, sessionId: 's-a' });
      assert.equal(JSON.stringify(useAppStore.getState().chatHistory), shown);
      assert.equal(useAppStore.getState().isGenerating, false);
    } finally { await h.cleanup(); }
  });

  test(`이어받기를 청한 뒤 스냅샷이 오기 전에 ${name} 그 답을 멈추고 그리지 않는다`, async () => {
    const h = await expireWhileStreaming({ refresh: async () => 200, account: 'u1' });
    try {
      const ws = await h.next();
      assert.deepEqual(ws.resumes().map((m) => [m.streamId, m.exact]), [[STREAM_A, true]]);
      await act(async () => { leave(); });
      const shown = JSON.stringify(useAppStore.getState().chatHistory);
      assert.ok(ws.sent.some((m) => m.type === 'abort'));
      await h.v.serverSays({ type: 'stream_resume', content: '옛 답', thinking: '', streamId: STREAM_A, seq: 2, sessionId: 's-a' });
      assert.equal(JSON.stringify(useAppStore.getState().chatHistory), shown);
    } finally { await h.cleanup(); }
  });
}

test('기다리기를 그만둔 뒤 늦게 끝난 갱신은 이어받기를 되살리지 않는다', async () => {
  const wait = CLIENT_TIMING.WS_RENEW_WAIT_MS;
  Object.assign(CLIENT_TIMING, { WS_RENEW_WAIT_MS: 100 });
  let renewed!: (status: number) => void;
  const h = await expireWhileStreaming({ refresh: () => new Promise((r) => { renewed = r; }), account: 'u1' });
  try {
    await h.asked();
    const ws = await h.next();
    renewed(200);
    await h.v.settle(100);
    assert.equal(h.v.ws(), ws, '다시 붙지 않는다');
    assert.equal(ws.resumes().length, 0);
  } finally { Object.assign(CLIENT_TIMING, { WS_RENEW_WAIT_MS: wait }); await h.cleanup(); }
});

test('다른 까닭으로 닫힌 1008 은 토큰을 갱신하지 않는다', async () => {
  const h = await expireWhileStreaming({ refresh: async () => 200, account: 'u1', reason: 'user_mismatch' });
  try {
    await h.next();
    assert.deepEqual(h.calls, []);
  } finally { await h.cleanup(); }
});

test('소켓이 먼저 열려 있으면 대화를 연 뒤 바로 resume 을 보낸다', async () => {
  let release!: () => void;
  const hold = new Promise<void>((r) => { release = r; });
  const h = await mountSocket({ marker: { sessionId: 's1', streamId: 'st-2', at: Date.now() }, messages: history, holdMessages: hold });
  try {
    await act(async () => h.ws().open());
    assert.equal(h.ws().resumes().length, 0, '대화를 열기 전엔 보내지 않는다');
    release();
    await h.settle(10);
    assert.deepEqual(h.ws().resumes().map((m) => [m.streamId, m.afterSeq]), [['st-2', 0]]);
  } finally {
    await h.cleanup();
  }
});

test('연 대화의 마지막이 답변이면(그 사이 끝나 저장됨) 이어받지 않는다', async () => {
  const h = await mountSocket({ marker: { sessionId: 's1', streamId: 'st-3', at: Date.now() }, messages: history.slice(0, 2) });
  try {
    await act(async () => h.ws().open());
    assert.equal(h.ws().resumes().length, 0);
    assert.equal(useAppStore.getState().chatHistory.at(-1)!.content, '첫 답', '저장된 답이 그대로 보인다');
  } finally {
    await h.cleanup();
  }
});

test('표식이 없거나 유효 시간이 지났으면 종전대로 — 대화를 열지 않고 resume 도 없다', async () => {
  for (const marker of [undefined, { sessionId: 's1', streamId: 'st-4', at: Date.now() - 10 * 60_000 }]) {
    const h = await mountSocket({ marker, messages: history });
    try {
      await act(async () => h.ws().open());
      assert.equal(h.fetched.filter((p) => p.startsWith('/api/chat/sessions/')).length, 0);
      assert.equal(h.ws().resumes().length, 0);
      assert.equal(useAppStore.getState().currentSessionId, null);
    } finally {
      await h.cleanup();
    }
  }
});

test('생성 중에 페이지를 떠나면 표식을 적고, 생성 중이 아니거나 뒤로 가기 캐시면 적지 않는다', async () => {
  const h = await mountSocket();
  try {
    await act(async () => h.ws().open());
    const hide = (persisted: boolean) => {
      const ev = new h.dom.window.Event('pagehide');
      Object.defineProperty(ev, 'persisted', { value: persisted });
      h.dom.window.dispatchEvent(ev);
    };
    hide(false);
    assert.equal(h.dom.window.sessionStorage.getItem(KEY), null, '생성 중이 아니면 적지 않는다');
    useAppStore.setState({ isGenerating: true, currentSessionId: 's9' });
    await h.serverSays({ type: 'token', token: '부분', streamId: 'st-9', seq: 1 });
    hide(true);
    assert.equal(h.dom.window.sessionStorage.getItem(KEY), null, '뒤로 가기 캐시는 그대로 돌아온다');
    hide(false);
    const saved = JSON.parse(h.dom.window.sessionStorage.getItem(KEY)!);
    assert.equal(saved.sessionId, 's9');
    assert.equal(saved.streamId, 'st-9');
    assert.equal(typeof saved.at, 'number');
  } finally {
    useAppStore.setState({ isGenerating: false });
    await h.cleanup();
  }
});

test('생성 중이 아닐 때 새로고침하면 보던 대화를 다시 연다 — resume 은 보내지 않고 표식은 한 번만 쓴다', async () => {
  const h = await mountSocket({ openMarker: { sessionId: 's5', at: Date.now() }, navigation: 'reload', messages: history });
  try {
    await act(async () => h.ws().open());
    await h.settle(10);
    assert.equal(useAppStore.getState().currentSessionId, 's5');
    assert.equal(useAppStore.getState().chatHistory.length, history.length);
    assert.equal(h.ws().resumes().length, 0);
    assert.equal(h.dom.window.sessionStorage.getItem(OPEN_KEY), null);
  } finally {
    await h.cleanup();
  }
});

test('새로고침이 아니거나 표식이 낡았거나 이미 다른 대화가 열려 있으면 보던 대화를 열지 않는다', async () => {
  const fresh = { sessionId: 's5', at: Date.now() };
  for (const opts of [
    { openMarker: fresh, navigation: 'navigate' },
    { openMarker: fresh, navigation: 'back_forward' },
    { openMarker: { ...fresh, at: Date.now() - 10 * 60_000 }, navigation: 'reload' },
    { openMarker: fresh, navigation: 'reload', before: () => useAppStore.setState({ currentSessionId: 'other' }) },
    { openMarker: fresh, navigation: 'reload', before: () => useAppStore.setState({ chatHistory: [{ role: 'user', content: '방금 보낸 질문' }] }) },
  ]) {
    const h = await mountSocket({ ...opts, messages: history });
    try {
      await act(async () => h.ws().open());
      await h.settle(10);
      assert.equal(h.fetched.filter((p) => p.startsWith('/api/chat/sessions/s5')).length, 0, JSON.stringify(opts));
      assert.equal(h.dom.window.sessionStorage.getItem(OPEN_KEY), null, '쓰지 않아도 지운다');
    } finally {
      await h.cleanup();
    }
  }
});

test('보던 대화를 열지 못하면(지운 대화 · 다른 계정) 새 대화로 남는다', async () => {
  const h = await mountSocket({ openMarker: { sessionId: 's5', at: Date.now() }, navigation: 'reload', status: 404 });
  try {
    await act(async () => h.ws().open());
    await h.settle(10);
    assert.equal(useAppStore.getState().currentSessionId, null);
    assert.equal(useAppStore.getState().chatHistory.length, 0);
  } finally {
    await h.cleanup();
  }
});

test('생성 중이 아닐 때 떠나면 보던 대화만 적고, 새 대화면 아무것도 적지 않는다', async () => {
  const h = await mountSocket();
  try {
    await act(async () => h.ws().open());
    const hide = () => {
      const ev = new h.dom.window.Event('pagehide');
      Object.defineProperty(ev, 'persisted', { value: false });
      h.dom.window.dispatchEvent(ev);
    };
    hide();
    assert.equal(h.dom.window.sessionStorage.getItem(OPEN_KEY), null);
    useAppStore.setState({ currentSessionId: 's7' });
    hide();
    assert.equal(JSON.parse(h.dom.window.sessionStorage.getItem(OPEN_KEY)!).sessionId, 's7');
    assert.equal(h.dom.window.sessionStorage.getItem(KEY), null);
  } finally {
    await h.cleanup();
  }
});
test('로그인 확인의 답이 오기 전에는 기다리는 시간이 지나도 표식을 쓰지 않는다 — 손님으로 열려다 잃지 않는다', async () => {
  const h = await mountSocket({
    marker: { sessionId: 's1', streamId: 'st-1', lane: 'tab_1', at: Date.now() }, messages: history,
    before: () => useAppStore.setState({ authResolved: false, authWaitOver: true }),
  });
  try {
    assert.ok(!h.fetched.some((path) => path.includes('/sessions/s1/')), '아직 열지 않는다');
    assert.ok(h.dom.window.sessionStorage.getItem(KEY), '표식이 남아 있다');
    await act(async () => useAppStore.setState({ authResolved: true }));
    await h.settle(10);
    assert.equal(useAppStore.getState().currentSessionId, 's1');
  } finally { useAppStore.setState({ authWaitOver: false }); await h.cleanup(); }
});
