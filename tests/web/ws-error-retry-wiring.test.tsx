/**
 * WS error 이벤트의 retryAfter 꼬리말이 실제 훅에서 화면 언어로 나오는지 — 채팅(useChatSocket)과 비교 레인(useCompareLane)
 * 두 호출부가 next-intl `chatSocket.withRetryAfter` 를 쓰는지 본다(키는 타입으로 묶여 있지 않아 이름이 어긋나면 런타임에만 드러난다).
 * 사용량 한도 초과(quota_exceeded)는 서버 문구에 시점이 이미 있어 꼬리말을 붙이지 않는다.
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
import { useChatSocket } from '../../apps/web/lib/use-chat-socket';
import { useAppStore } from '../../apps/web/lib/store';
import { chatOf, connected, lastAssistant } from './compare-lane-harness';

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
}

const messagesOf = { ko, en, ja };

/** 실제 useChatSocket 을 주어진 화면 언어로 띄우고 소켓을 연다 */
async function mountChat(locale: keyof typeof messagesOf) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 0 });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  FakeWebSocket.all = [];
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, location: dom.window.location,
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, WebSocket: FakeWebSocket, IS_REACT_ACT_ENVIRONMENT: true,
  });
  useAppStore.getState().clearChat();
  function Probe() {
    useChatSocket();
    return null;
  }
  const root: Root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale={locale} messages={messagesOf[locale]} timeZone="Asia/Seoul"><Probe /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  const ws = FakeWebSocket.all[0];
  await act(async () => { ws.open(); });
  return {
    serverSays: async (event: Record<string, unknown>) => { await act(async () => { ws.onmessage?.({ data: JSON.stringify(event) }); }); },
    done: async () => {
      await act(async () => root.unmount());
      dom.window.close();
      mock.timers.reset();
    },
  };
}

const notices = () => useAppStore.getState().chatHistory.filter((m) => m.role === 'system').map((m) => m.content);

test('채팅: retryAfter 꼬리말은 화면 언어(영어·일본어)로 붙는다', async () => {
  const cases = [
    ['en', 'Error: Quota store unavailable. (you can try again in about 30 seconds)'],
    ['ja', 'エラー: Quota store unavailable.（約30秒後に再試行できます）'],
  ] as const;
  for (const [locale, expected] of cases) {
    const h = await mountChat(locale);
    try {
      await h.serverSays({ type: 'error', message: 'Quota store unavailable.', errorType: 'quota_unavailable', retryAfter: 30 });
      assert.deepEqual(notices(), [expected], locale);
    } finally {
      await h.done();
    }
  }
});

test('채팅: 사용량 한도 초과는 서버 문구의 시점만 — 꼬리말을 붙이지 않는다', async () => {
  const h = await mountChat('en');
  try {
    const message = '⚠️ You have exceeded your hourly token limit (1,200 / 1,000 tokens). You can try again in about 1 hour.';
    await h.serverSays({ type: 'error', message, errorType: 'quota_exceeded', retryAfter: 3600 });
    assert.deepEqual(notices(), [`Error: ${message}`]);
  } finally {
    await h.done();
  }
});

test('비교 레인: retryAfter 꼬리말은 화면 언어(한국어) 키로 붙는다', async () => {
  const h = await connected();
  await h.run(() => h.a().send('질문', 'm-a'));
  const streamId = chatOf(h.last('a')).streamId as string;
  await h.run(() => h.last('a').emit({ type: 'error', streamId, message: '저장소 장애', errorType: 'quota_unavailable', retryAfter: 30 }));
  const answer = lastAssistant(h.a());
  assert.equal(answer?.error, true);
  assert.equal(answer?.content, '오류: 저장소 장애 (약 30초 후 다시 시도할 수 있습니다)');
  await h.done();
});
