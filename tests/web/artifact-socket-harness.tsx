/**
 * 아티팩트 스트림 시험 도구 — 실제 useChatSocket 을 가짜 소켓으로 띄우고 서버 이벤트를 스트림 순번과 함께 넣는다.
 * ui 를 켜면 메시지 목록 · 아티팩트 패널도 함께 그린다(서버 조회는 빈 응답). 시험 파일이 아니다(러너는 *.test.ts(x) 만 돈다).
 * 쓰는 시험 파일은 맨 위에서 './dom-before-react' 를 먼저 가져온다.
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useChatSocket } from '../../apps/web/lib/use-chat-socket';
import { useAppStore } from '../../apps/web/lib/store';

export class FakeWebSocket {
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

export const STREAM = 'stream-1';

export async function mountChatSocket({ ui = false, sessionId = null as string | null } = {}) {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  FakeWebSocket.all = [];
  const savedFetch = globalThis.fetch;
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, location: dom.window.location,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, sessionStorage: dom.window.sessionStorage, WebSocket: FakeWebSocket, IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} });
  // 패널의 저장본 · 버전 · 댓글 조회 — 이 시험의 아티팩트는 서버에 없다(빈 응답)
  globalThis.fetch = (async () => Response.json({ success: true, data: {} })) as typeof fetch;
  useAppStore.getState().clearChat();
  if (sessionId) useAppStore.getState().setCurrentSessionId(sessionId);
  function Probe() {
    useChatSocket();
    return null;
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const root: Root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
          <Probe />
          {ui && <MessageList />}
          {ui && <ArtifactPanel />}
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await act(async () => FakeWebSocket.all[0].open());
  let seq = 0;
  const latest = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];
  return {
    dom,
    ws: latest,
    /** 서버 이벤트 — 스트림 순번을 붙인다(이어받기 커서와 같은 꼴) */
    send: async (ev: Record<string, unknown>) => {
      await act(async () => latest().onmessage?.({ data: JSON.stringify({ streamId: STREAM, seq: ++seq, ...ev }) }));
    },
    /** 보낸 채팅의 생성 시작(sendChat 의 setStreaming(true)) */
    beginTurn: async () => {
      await act(async () => useAppStore.getState().setStreaming(true));
    },
    artifact: (id: string) => useAppStore.getState().artifacts.find((a) => a.id === id)!,
    /** 소켓이 끊긴다(재연결 전) */
    drop: async () => {
      await act(async () => latest().close());
    },
    /** 재연결(백오프) → 새 소켓이 열린다 */
    reconnect: async () => {
      const before = FakeWebSocket.all.length;
      await act(async () => { mock.timers.tick(CLIENT_TIMING.WS_RECONNECT_MAX_MS); });
      assert.ok(FakeWebSocket.all.length > before, '다시 연결했다');
      await act(async () => latest().open());
    },
    run: (fn: () => void) => act(async () => fn()),
    done: async () => {
      await act(async () => root.unmount());
      queryClient.clear();
      dom.window.close();
      globalThis.fetch = savedFetch;
      mock.timers.reset();
    },
  };
}
