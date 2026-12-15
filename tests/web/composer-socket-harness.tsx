/**
 * 실제 컴포저(Composer)를 JSDOM 에 그리고 가짜 소켓으로 채팅 전송을 보는 시험 도구 — 소켓이 열리기를 기다리다
 * 보내지 못한 메시지를 입력창에 되돌리는 시험들(composer-unsent-*.test.tsx)이 함께 쓴다. 시험 파일이 아니다(러너는 *.test.ts(x) 만 돈다).
 * 쓰는 시험 파일은 맨 위에서 './dom-before-react' 를 먼저 가져온다(react-dom 이 input 이벤트를 onChange 로 듣게).
 */
import assert from 'node:assert/strict';
import type { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Composer } from '../../apps/web/components/chat/composer';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { ToastHost } from '../../apps/web/components/toast-host';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes, type View } from './install-harness';

export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static all: FakeWebSocket[] = [];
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

/** 기다리는 시간을 짧게 — 기본값(15초)으로는 시험이 너무 오래 걸린다. 기다리는 사이에 글을 쓰고 첨부를 붙일 만큼은 둔다 */
export const WAIT_MS = 300;
export const DISCONNECTED = ko.chatSocket.disconnected;
export const removeLabel = (name: string) => ko.composer.removeAttachment.replace('{name}', name);

export interface Harness {
  view: View;
  ws: () => FakeWebSocket;
  textarea: () => HTMLTextAreaElement;
  chips: () => string[];
  attach: (...files: File[]) => Promise<void>;
  type: (value: string) => Promise<void>;
  send: () => Promise<void>;
  stop: () => Promise<void>;
  queue: () => Promise<void>;
  /** 컴포저를 화면에서 내린다(페이지 이동) / 다시 올린다 */
  leave: () => Promise<void>;
  comeBack: () => Promise<void>;
  serverSays: (event: Record<string, unknown>) => Promise<void>;
  waitPastSendWait: () => Promise<void>;
  file: (name: string, body: string, type: string) => File;
}

/**
 * 실제 컴포저를 가짜 소켓과 함께 그린다 — routes 로 그 시험에 필요한 REST 응답을 더한다.
 * withMessages 면 메시지 목록(MessageList)도 컴포저 위에 함께 그린다(카드의 버튼 → 컴포저가 처리하는 흐름).
 * withHosts 면 토스트·확인 대화상자 호스트도 그린다. beforeRender 는 처음 그리기 전에 창(브라우저 API 흉내)을 고친다.
 */
export async function withComposer(
  fn: (h: Harness) => Promise<void>,
  routes: Routes = {},
  { withMessages = false, withHosts = false, beforeRender }: { withMessages?: boolean; withHosts?: boolean; beforeRender?: (w: JSDOM['window']) => void } = {},
) {
  const originalWebSocket = globalThis.WebSocket;
  const originalFileReader = (globalThis as { FileReader?: unknown }).FileReader;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  const timing = CLIENT_TIMING as { WS_SEND_WAIT_MS: number };
  const originalWait = timing.WS_SEND_WAIT_MS;
  FakeWebSocket.all = [];
  globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/'), configurable: true });
  timing.WS_SEND_WAIT_MS = WAIT_MS;
  const store = useAppStore.getState();
  store.clearChat();
  useAppStore.setState({ inputDraft: '', followupQueue: [], agentTaskMode: false, activeChatMode: null });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const tree = (withComposer: boolean) => (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}>
          {withMessages ? <MessageList /> : null}
          {withComposer ? <Composer /> : null}
          {withHosts ? <><ToastHost /><ConfirmHost /></> : null}
        </QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  try {
    const view = await mount(
      tree(true),
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }), ...routes },
      { beforeRender },
    );
    // 컴포저가 첨부를 FileReader 로 읽는다 — JSDOM 의 것(JSDOM 의 File 만 읽는다)
    Object.assign(globalThis, { FileReader: view.window.FileReader });
    // 메시지 목록은 새 내용을 따라 굴린다 — JSDOM 에는 없다
    view.window.HTMLElement.prototype.scrollIntoView ??= () => {};
    const doc = view.window.document;
    const textarea = () => doc.querySelector('textarea')!;
    const chips = () => [...doc.querySelectorAll<HTMLButtonElement>('button[aria-label$=" 첨부 제거"]')].map((b) => b.getAttribute('aria-label')!);
    const button = (label: string) => doc.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    try {
      await fn({
        view,
        ws: () => FakeWebSocket.all[FakeWebSocket.all.length - 1],
        textarea,
        chips,
        attach: async (...files) => {
          const before = chips().length;
          const input = doc.querySelector<HTMLInputElement>('input[type="file"]')!;
          Object.defineProperty(input, 'files', { value: files, configurable: true });
          await act(async () => { input.dispatchEvent(new view.window.Event('change', { bubbles: true })); });
          await view.until(() => chips().length === before + files.length, '첨부가 붙는다');
        },
        type: (value) => view.type(textarea(), value),
        send: async () => {
          const el = button(ko.composer.send);
          assert.ok(el && !el.disabled, '전송 버튼이 눌린다');
          await view.click(el);
        },
        stop: async () => {
          const el = button(ko.composer.stop);
          assert.ok(el, '생성 중이라 중단 버튼이 있다');
          await view.click(el);
        },
        leave: () => view.rerender(tree(false)),
        comeBack: () => view.rerender(tree(true)),
        queue: async () => {
          const el = button(ko.composer.followupQueue.add);
          assert.ok(el, '대기열 버튼이 있다');
          await view.click(el);
        },
        serverSays: async (event) => {
          const ws = FakeWebSocket.all[FakeWebSocket.all.length - 1];
          await act(async () => { ws.onmessage?.({ data: JSON.stringify(event) }); });
          await view.settle();
        },
        waitPastSendWait: () => view.settle(WAIT_MS * 2),
        file: (name, body, type) => new view.window.File([body], name, { type }),
      });
    } finally {
      await view.cleanup();
    }
  } finally {
    client.clear();
    timing.WS_SEND_WAIT_MS = originalWait;
    globalThis.WebSocket = originalWebSocket;
    Object.assign(globalThis, { FileReader: originalFileReader });
    if (originalLocation) Object.defineProperty(globalThis, 'location', originalLocation);
    else Reflect.deleteProperty(globalThis, 'location');
  }
}

export const history = () => useAppStore.getState().chatHistory;
export const notices = () => history().filter((m) => m.role === 'system' && m.content === DISCONNECTED);
