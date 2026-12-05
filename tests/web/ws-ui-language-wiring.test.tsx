/**
 * WS chat 요청에 화면 언어(uiLanguage)가 실리는지 — 채팅(useChatSocket)과 비교 레인(useCompareLane) 두 호출부.
 * 서버는 이 값으로 오류 안내(error 이벤트 message)의 언어만 정한다. 답변 언어 설정(language)은 웹이 싣지 않는다(종전대로 메시지로 감지).
 * 연결 주소에도 같은 값을 쿼리(?uiLanguage=)로 싣는다 — chat 보다 먼저 나가는 연결 단계 오류 안내용(2026-12-05).
 * 웹이 직접 그리는 debug_retained(오류 본문 임시 보관) 안내도 화면 언어다 — 종전엔 한국어·영어를 함께 박은 문구.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import { resolveWsUrl, useChatSocket } from '../../apps/web/lib/use-chat-socket';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useAppStore } from '../../apps/web/lib/store';
import { FakeWebSocket, chatOf, connected } from './compare-lane-harness';

const messagesOf = { ko, en, ja };
/** 연결 주소의 화면 언어 쿼리 */
const uiOf = (url: string) => new URL(url).searchParams.get('uiLanguage');
type Locale = keyof typeof messagesOf;
type Hook = ReturnType<typeof useChatSocket>;

/** 실제 useChatSocket 을 주어진 화면 언어로 띄우고 소켓을 연다. setLocale 로 같은 훅을 다른 화면 언어로 다시 그린다 */
async function mountChat(locale: Locale) {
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
  const render = async (l: Locale) => {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <NextIntlClientProvider locale={l} messages={messagesOf[l]} timeZone="Asia/Seoul"><Probe /></NextIntlClientProvider>
        </QueryClientProvider>,
      );
    });
  };
  await render(locale);
  const ws = FakeWebSocket.all[0];
  await act(async () => { ws.open(); });
  const chats = () => ws.out.filter((m) => m.type === 'chat');
  return {
    chats,
    send: async (text: string) => {
      let accepted = false;
      await act(async () => { accepted = hook.current!.sendChat(text); });
      assert.equal(accepted, true, '보낸 것으로 받는다');
      return chats()[chats().length - 1];
    },
    serverSays: async (event: Record<string, unknown>) => { await act(async () => { ws.emit(event); }); },
    setLocale: render,
    done: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      mock.timers.reset();
    },
  };
}

test('채팅: chat 요청에 화면 언어를 싣는다 — 답변 언어 설정(language)은 싣지 않는다', async () => {
  for (const locale of ['en', 'ja', 'ko'] as const) {
    const h = await mountChat(locale);
    try {
      const chat = await h.send('오늘 서울 날씨 어때?');
      assert.equal(chat.uiLanguage, locale, locale);
      assert.equal('language' in chat, false, `${locale}: 답변 언어는 종전대로 메시지로 감지`);
    } finally {
      await h.done();
    }
  }
});

test('채팅: 화면 언어를 바꾸면 다음 요청부터 바뀐 언어를 싣는다', async () => {
  const h = await mountChat('en');
  try {
    assert.equal((await h.send('첫 질문')).uiLanguage, 'en');
    await h.serverSays({ type: 'error', message: 'An error occurred while processing. Please try again later.' }); // 생성을 끝낸다
    assert.equal(useAppStore.getState().isGenerating, false);
    await h.setLocale('ja');
    assert.equal((await h.send('두 번째 질문')).uiLanguage, 'ja');
    assert.equal(h.chats().length, 2);
  } finally {
    await h.done();
  }
});

test('비교 레인: 두 레인 모두 chat 요청에 화면 언어를 싣는다', async () => {
  const h = await connected('en');
  await h.run(() => {
    h.a().send('질문', 'm-a');
    h.b().send('질문', 'm-b');
  });
  for (const lane of ['a', 'b'] as const) {
    const chat = chatOf(h.last(lane));
    assert.equal(chat.lane, lane);
    assert.equal(chat.uiLanguage, 'en', lane);
    assert.equal('language' in chat, false, lane);
  }
  await h.done();
});

test('연결 주소: 화면 언어를 쿼리로 싣는다 — 주지 않으면 종전 주소 그대로, 설정 주소의 경로·쿼리는 지킨다', () => {
  const dom = new JSDOM('', { url: 'https://chat.example.test/' });
  const saved = { location: (globalThis as { location?: unknown }).location, env: process.env.NEXT_PUBLIC_WS_URL };
  Object.assign(globalThis, { location: dom.window.location });
  delete process.env.NEXT_PUBLIC_WS_URL;
  try {
    assert.equal(resolveWsUrl(), 'wss://chat.example.test');
    assert.equal(resolveWsUrl('en'), 'wss://chat.example.test/?uiLanguage=en');
    process.env.NEXT_PUBLIC_WS_URL = 'ws://127.0.0.1:52416';
    assert.equal(resolveWsUrl('ja'), 'ws://127.0.0.1:52416/?uiLanguage=ja');
    process.env.NEXT_PUBLIC_WS_URL = 'wss://ws.example.test/socket?v=2';
    assert.equal(resolveWsUrl('de'), 'wss://ws.example.test/socket?v=2&uiLanguage=de');
  } finally {
    if (saved.env === undefined) delete process.env.NEXT_PUBLIC_WS_URL;
    else process.env.NEXT_PUBLIC_WS_URL = saved.env;
    Object.assign(globalThis, { location: saved.location });
    dom.window.close();
  }
});

test('채팅: 연결 주소에 화면 언어를 싣고, 화면 언어를 바꾼 뒤 다시 연결하면 바뀐 언어를 싣는다', async () => {
  const h = await mountChat('en');
  try {
    assert.equal(uiOf(FakeWebSocket.all[0].url), 'en');
    await h.setLocale('ja');
    await act(async () => { FakeWebSocket.all[0].close(); });
    await act(async () => { mock.timers.tick(CLIENT_TIMING.WS_RECONNECT_MAX_MS); });
    assert.ok(FakeWebSocket.all.length >= 2, '다시 연결했다');
    assert.equal(uiOf(FakeWebSocket.all[FakeWebSocket.all.length - 1].url), 'ja');
  } finally {
    await h.done();
  }
});

test('비교 레인: 두 레인의 연결 주소에 화면 언어를 싣는다', async () => {
  const h = await connected('en');
  for (const lane of ['a', 'b'] as const) assert.equal(uiOf(h.sockets(lane)[0].url), 'en', lane);
  await h.done();
});

test('채팅: debug_retained(오류 본문 임시 보관) 안내를 화면 언어로 그린다 — 두 언어를 섞지 않는다', async () => {
  const cases = [
    ['ko', 24, '대화 오류가 디버깅을 위해 약 24시간 보관됩니다.'],
    ['en', 24, 'Error details are retained for about 24 hours for debugging.'],
    ['en', 1, 'Error details are retained for about 1 hour for debugging.'],
    ['ja', 24, '会話のエラー内容はデバッグのため約24時間保管されます。'],
  ] as const;
  for (const [locale, ttlHours, expected] of cases) {
    const h = await mountChat(locale);
    try {
      await h.serverSays({ type: 'debug_retained', captureId: 'cap-1', expiresAt: '2026-12-06T00:00:00.000Z', ttlHours });
      const last = useAppStore.getState().chatHistory.at(-1);
      assert.equal(last?.role, 'system', locale);
      assert.equal(last?.content, expected, `${locale} ${ttlHours}`);
    } finally {
      await h.done();
    }
  }
});
