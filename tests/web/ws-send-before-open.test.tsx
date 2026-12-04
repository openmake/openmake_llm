/**
 * 소켓이 열리기 전에 보낸 채팅(2026-12-05 운영 관측) — 페이지를 연 직후(핸드셰이크 중)나 재연결 중에 보낸 첫 메시지가
 * "서버와 연결이 끊겼습니다" 안내만 남기고 버려졌다(입력창도 비워져 대화가 만들어지지 않았다).
 *  - 열리기 전에 보낸 메시지는 들고 있다가 소켓이 열리면 보낸다(안내 없음, 말풍선·생성 중 표시는 바로).
 *  - 재연결 대기 중(닫힘)에 보내면 백오프를 기다리지 않고 바로 다시 열어 보낸다.
 *  - 기다리는 시간(WS_SEND_WAIT_MS) 안에 열리지 않으면 말풍선을 걷고 본문을 입력창에 되돌린 뒤 안내한다.
 *  - 기다리는 중에 중단하면 보내지 않고, 시간 초과와 같게 말풍선을 걷어 입력창에 되돌린다(끊김 안내는 없다).
 *  - 기다리는 중에 대화를 지우면 그 메시지는 보내지 않는다(새 대화는 빈 입력창에서 시작한다 — 되돌리지 않는다).
 *  - 기다리는 중에 다른 대화로 전환하면 보내지 않고, 중단과 같게 말풍선을 걷어 입력창에 되돌린다.
 *  - 기다리는 중에 훅(컴포저)이 언마운트되면 보내지 않고 말풍선만 걷는다(되돌릴 입력창이 없다).
 *  - 재생성(failIfDisconnected)은 기다리지 않고 종전처럼 바로 실패한다(호출부가 대화를 원복한다).
 *  - 기다리는 중에 세션이 복원되면 생성 중이라 재핸드셰이크를 미룬다 — 보내지 않고 끝나면(중단·시간 초과·대화 지우기)
 *    미뤄 둔 재핸드셰이크를 바로 한다(다음 답변이 끝날 때까지 밀리면 다시 보낸 메시지가 옛 인증 소켓으로 나간다).
 *  - 생성 중에 끊겨 이어받을 답변이 있으면 기다리지 않는다 — resume 과 함께 나가면 서버가 그 답변을 끊고 화면이 섞인다.
 *    종전처럼 안내하고, 컴포저는 보내지 못한 입력을 그대로 둔다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { Composer } from '../../apps/web/components/chat/composer';
import { AUTH_RESTORED_EVENT } from '../../apps/web/lib/auth-sync';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useChatSocket } from '../../apps/web/lib/use-chat-socket';
import { useAppStore } from '../../apps/web/lib/store';
import { mount, ok } from './install-harness';

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeWebSocket[] = [];
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(readonly url: string) {
    FakeWebSocket.all.push(this);
  }
  send(data: string) {
    if (this.readyState !== 1) throw new Error('InvalidStateError');
    this.sent.push(JSON.parse(data));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.();
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  chats() {
    return this.sent.filter((m) => m.type === 'chat');
  }
}

type Hook = ReturnType<typeof useChatSocket>;
const DISCONNECTED = ko.chatSocket.disconnected;

async function mountHook() {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  FakeWebSocket.all = [];
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, location: dom.window.location,
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, WebSocket: FakeWebSocket, IS_REACT_ACT_ENVIRONMENT: true,
  });
  useAppStore.getState().clearChat();
  useAppStore.setState({ inputDraft: '', followupQueue: [] });
  const hook: { current: Hook | null } = { current: null };
  function Probe() {
    hook.current = useChatSocket();
    return null;
  }
  const root: Root = createRoot(document.getElementById('root')!);
  const queryClient = new QueryClient();
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><Probe /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  return {
    hook: () => hook.current!,
    advance: async (ms: number) => { await act(async () => { mock.timers.tick(ms); }); },
    run: async (fn: () => void) => { await act(async () => { fn(); }); },
    unmount: async () => { await act(async () => root.unmount()); },
    done: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      mock.timers.reset();
    },
  };
}

const history = () => useAppStore.getState().chatHistory;
const notices = () => history().filter((m) => m.role === 'system' && m.content === DISCONNECTED);

test('페이지를 연 직후(연결 중) 보낸 첫 메시지는 소켓이 열리면 보낸다', async () => {
  const h = await mountHook();
  try {
    const ws = FakeWebSocket.all[0];
    assert.equal(ws.readyState, 0, '아직 연결 중');
    let accepted = false;
    await h.run(() => { accepted = h.hook().sendChat('첫 질문'); });
    assert.equal(accepted, true, '보낸 것으로 받는다');
    assert.equal(notices().length, 0, '끊김 안내를 붙이지 않는다');
    assert.deepEqual(history().map((m) => [m.role, m.content]), [['user', '첫 질문']]);
    assert.equal(useAppStore.getState().isGenerating, true);
    assert.equal(ws.chats().length, 0);

    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 1, '열리자마자 보낸다');
    assert.equal(ws.chats()[0].message, '첫 질문');
    assert.equal(ws.sent.some((m) => m.type === 'resume'), false, '이어받기를 묻지 않는다');

    await h.advance(60_000);
    assert.equal(ws.chats().length, 1, '한 번만 보낸다');
    assert.equal(history().some((m) => m.role === 'user'), true, '기다림 시간이 지나도 말풍선은 그대로');
    assert.equal(useAppStore.getState().inputDraft, '');
  } finally {
    await h.done();
  }
});

test('재연결 대기 중에 보낸 메시지는 바로 다시 열어 보낸다', async () => {
  const h = await mountHook();
  try {
    const first = FakeWebSocket.all[0];
    await h.run(() => first.open());
    await h.run(() => first.close()); // 세션 복원 재핸드셰이크·네트워크 끊김 — 1초 뒤 재연결 예약
    assert.equal(FakeWebSocket.all.length, 1);

    await h.run(() => { h.hook().sendChat('끊긴 사이 질문'); });
    assert.equal(FakeWebSocket.all.length, 2, '백오프를 기다리지 않고 다시 연다');
    assert.equal(notices().length, 0);
    const second = FakeWebSocket.all[1];

    // 새 소켓도 열리기 전에 닫힌다 — 메시지를 버리지 않고 다음 연결을 기다린다
    await h.run(() => second.close());
    assert.equal(useAppStore.getState().isGenerating, true, '생성 중 표시를 유지한다');
    await h.advance(1_000);
    const third = FakeWebSocket.all[2];
    await h.run(() => third.open());
    assert.equal(third.chats().length, 1);
    assert.equal(third.chats()[0].message, '끊긴 사이 질문');
    assert.equal(third.sent.some((m) => m.type === 'resume'), false, '보내지 않은 요청을 이어받으려 하지 않는다');
  } finally {
    await h.done();
  }
});

test('기다리는 시간 안에 열리지 않으면 말풍선을 걷고 입력창에 되돌린 뒤 안내한다', async () => {
  const h = await mountHook();
  try {
    await h.run(() => { h.hook().sendChat('닿지 못한 질문'); });
    await h.advance(14_999);
    assert.equal(useAppStore.getState().isGenerating, true);
    await h.advance(1);
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.equal(history().some((m) => m.role === 'user'), false, '보내지 못한 말풍선을 남기지 않는다');
    assert.equal(notices().length, 1);
    assert.equal(useAppStore.getState().inputDraft, '닿지 못한 질문');

    // 그 뒤에 열려도 이미 되돌린 메시지는 보내지 않는다
    const ws = FakeWebSocket.all[0];
    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 0);
  } finally {
    await h.done();
  }
});

test('기다리는 중에 중단하면 보내지 않고, 말풍선을 걷어 입력창에 되돌린다', async () => {
  const h = await mountHook();
  try {
    const ws = FakeWebSocket.all[0];
    await h.run(() => { h.hook().sendChat('취소할 질문'); });
    await h.run(() => h.hook().abort());
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.equal(history().some((m) => m.role === 'user'), false, '보내지 않은 말풍선을 걷는다');
    assert.equal(useAppStore.getState().inputDraft, '취소할 질문', 'onUnsent 가 없으면 본문을 드래프트로 되돌린다');
    assert.equal(notices().length, 0, '사용자가 멈춘 것이라 끊김 안내는 붙이지 않는다');
    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 0);
    assert.equal(ws.sent.some((m) => m.type === 'abort'), false, '서버에 멈출 생성이 없다');
    await h.advance(60_000);
    assert.equal(notices().length, 0);
  } finally {
    await h.done();
  }
});

test('기다리는 중에 중단하면 호출부의 되돌리기(onUnsent)를 부른다 — 본문을 드래프트로 덮어쓰지 않는다', async () => {
  const h = await mountHook();
  try {
    let restored = 0;
    await h.run(() => { h.hook().sendChat('첨부와 함께', undefined, undefined, undefined, { onUnsent: () => { restored++; } }); });
    await h.run(() => h.hook().abort());
    assert.equal(restored, 1);
    assert.equal(useAppStore.getState().inputDraft, '');
    await h.advance(60_000);
    assert.equal(restored, 1, '기다림 시간이 지나도 한 번 더 부르지 않는다');
  } finally {
    await h.done();
  }
});

test('기다리는 중에 언마운트되면 보내지 않고 말풍선만 걷는다', async () => {
  const h = await mountHook();
  try {
    const ws = FakeWebSocket.all[0];
    let restored = 0;
    await h.run(() => { h.hook().sendChat('떠나며 남긴 질문', undefined, undefined, undefined, { onUnsent: () => { restored++; } }); });
    await h.unmount();
    assert.equal(useAppStore.getState().isGenerating, false, '생성 중 표시를 푼다');
    assert.equal(history().some((m) => m.role === 'user'), false, '대화에 보내지 않은 말풍선이 남지 않는다');
    assert.equal(restored, 0, '되돌릴 입력창이 없다');
    assert.equal(useAppStore.getState().inputDraft, '');
    await h.advance(60_000);
    assert.equal(notices().length, 0);
    assert.equal(restored, 0);
    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 0);
  } finally {
    await h.done();
  }
});

test('기다리는 중에 다른 대화로 전환하면 보내지 않고, 말풍선을 걷어 호출부의 되돌리기(onUnsent)를 부른다', async () => {
  const h = await mountHook();
  try {
    const ws = FakeWebSocket.all[0];
    let restored = 0;
    await h.run(() => useAppStore.getState().setCurrentSessionId('previous'));
    await h.run(() => { h.hook().sendChat('전환 전 질문', undefined, undefined, undefined, { onUnsent: () => { restored++; } }); });
    await h.run(() => useAppStore.getState().setCurrentSessionId('other'));
    assert.equal(restored, 1);
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.equal(history().some((m) => m.role === 'user'), false, '이전 대화에서 보내지 않은 말풍선을 걷는다');
    assert.equal(notices().length, 0);
    await h.advance(60_000);
    assert.equal(restored, 1, '기다림 시간이 지나도 한 번 더 부르지 않는다');
    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 0);
    assert.equal(ws.sent.some((m) => m.type === 'abort'), false, '서버에 멈출 생성이 없다');
  } finally {
    await h.done();
  }
});

test('기다리는 중에 대화를 지우면 보내지 않고, 다음 답변을 버리지도 않는다', async () => {
  const h = await mountHook();
  try {
    const ws = FakeWebSocket.all[0];
    await h.run(() => { h.hook().sendChat('지울 질문'); });
    await h.run(() => useAppStore.getState().clearChat());
    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 0);
    assert.deepEqual(history(), []);

    // 새 대화의 답변은 그대로 그려진다
    await h.run(() => { h.hook().sendChat('새 질문'); });
    assert.equal(ws.chats().length, 1);
    await h.run(() => ws.onmessage?.({ data: JSON.stringify({ type: 'token', token: '답', streamId: 's1', seq: 1 }) }));
    assert.equal(history().some((m) => m.role === 'assistant' && m.content === '답'), true);
    await h.advance(15_000); // 지운 메시지의 기다림 시간이 지나도 안내·되돌리기가 없다
    assert.equal(notices().length, 0);
    assert.equal(useAppStore.getState().inputDraft, '');
  } finally {
    await h.done();
  }
});

for (const end of ['중단', '시간 초과', '대화 지우기', '대화 전환'] as const) {
  test(`기다리는 중에 미뤄 둔 재핸드셰이크(세션 복원)는 보내지 않고 끝나면(${end}) 바로 한다`, async () => {
    const h = await mountHook();
    try {
      const handshake = FakeWebSocket.all[0]; // 세션이 복원되기 전에 연 핸드셰이크
      await h.run(() => { h.hook().sendChat('세션 복원 중 질문'); });
      await h.run(() => { window.dispatchEvent(new window.Event(AUTH_RESTORED_EVENT)); });
      assert.equal(handshake.readyState, 0, '생성 중이라 재핸드셰이크를 미룬다');

      if (end === '중단') await h.run(() => h.hook().abort());
      else if (end === '시간 초과') await h.advance(CLIENT_TIMING.WS_SEND_WAIT_MS);
      else if (end === '대화 지우기') await h.run(() => useAppStore.getState().clearChat());
      else await h.run(() => useAppStore.getState().setCurrentSessionId('other'));
      assert.equal(handshake.readyState, 3, '보내지 않았으니 끊을 답변이 없다 — 미뤄 둔 재핸드셰이크를 지금 한다');
      await h.advance(CLIENT_TIMING.WS_RECONNECT_BASE_MS);
      assert.equal(FakeWebSocket.all.length, 2, '새 핸드셰이크를 연다');
      const fresh = FakeWebSocket.all[1];
      await h.run(() => fresh.open());
      assert.equal(fresh.chats().length, 0, '거둔 메시지는 보내지 않는다');
    } finally {
      await h.done();
    }
  });
}

test('재생성(failIfDisconnected)은 기다리지 않고 바로 실패한다', async () => {
  const h = await mountHook();
  try {
    const ws = FakeWebSocket.all[0];
    let accepted = true;
    await h.run(() => { accepted = h.hook().sendChat('다시', undefined, undefined, undefined, { failIfDisconnected: true }); });
    assert.equal(accepted, false);
    assert.equal(notices().length, 1);
    assert.equal(history().some((m) => m.role === 'user'), false);
    assert.equal(useAppStore.getState().isGenerating, false);
    await h.run(() => ws.open());
    assert.equal(ws.chats().length, 0);
  } finally {
    await h.done();
  }
});

const OLD_TOKEN = JSON.stringify({ type: 'token', token: '옛 답', streamId: 's-old', seq: 1 });

test('생성 중에 끊겨 이어받을 답변이 있으면 새 질문을 기다리지 않고 종전처럼 안내한다', async () => {
  const h = await mountHook();
  try {
    // 답변이 흐르는 중에 끊긴다 — 서버는 유예 동안 계속 생성하고, 재연결 뒤 이어받는다
    const first = FakeWebSocket.all[0];
    await h.run(() => first.open());
    await h.run(() => { h.hook().sendChat('옛 질문'); });
    await h.run(() => first.onmessage?.({ data: OLD_TOKEN }));
    await h.run(() => first.close());
    assert.equal(useAppStore.getState().isGenerating, false);
    let accepted = true;
    await h.run(() => { accepted = h.hook().sendChat('새 질문'); });
    assert.equal(accepted, false, '보내지 않는다');
    assert.equal(notices().length, 1);
    assert.equal(history().some((m) => m.role === 'user' && m.content === '새 질문'), false, '말풍선을 남기지 않는다');
    assert.equal(useAppStore.getState().isGenerating, false);

    const second = FakeWebSocket.all[FakeWebSocket.all.length - 1];
    assert.notEqual(second, FakeWebSocket.all[0], '바로 다시 연다');
    await h.run(() => second.open());
    assert.equal(second.sent.some((m) => m.type === 'resume'), true, '끊긴 답변은 그대로 이어받는다');
    assert.equal(second.chats().length, 0, '새 질문을 이어받기와 함께 보내지 않는다 — 서버가 옛 답변을 끊고 화면이 섞인다');
    await h.advance(60_000);
    assert.equal(useAppStore.getState().inputDraft, '');
  } finally {
    await h.done();
  }
});

test('컴포저 — 보내지 못한 메시지는 입력창에 남는다', async () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  FakeWebSocket.all = [];
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/'), configurable: true });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  useAppStore.getState().clearChat();
  useAppStore.setState({ inputDraft: '', followupQueue: [] });
  try {
    const view = await mount(
      <AppRouterContext.Provider value={router as never}>
        <PathnameContext.Provider value="/">
          <QueryClientProvider client={client}><Composer /></QueryClientProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }) },
    );
    try {
      const composer = view.window.document.querySelector('textarea')!;
      const submit = async (text: string) => {
        await view.type(composer, text);
        await view.press(composer, 'Enter');
      };
      const first = FakeWebSocket.all[0];
      await act(async () => first.open());
      await submit('옛 질문');
      assert.equal(first.chats().length, 1);
      assert.equal(composer.value, '');
      await act(async () => first.onmessage?.({ data: OLD_TOKEN }));
      await act(async () => first.close()); // 답변 중 끊김 — 재연결 뒤 이어받을 답변이 있다

      await submit('새 질문');
      assert.equal(composer.value, '새 질문', '보내지 못한 입력을 비우지 않는다');
      assert.equal(notices().length, 1);
      assert.equal(FakeWebSocket.all.flatMap((ws) => ws.chats()).length, 1, '새 질문은 나가지 않았다');
    } finally {
      await view.cleanup();
    }
  } finally {
    client.clear();
    globalThis.WebSocket = originalWebSocket;
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else Reflect.deleteProperty(globalThis, 'location');
  }
});
