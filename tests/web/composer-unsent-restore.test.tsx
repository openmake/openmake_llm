/**
 * 소켓이 열리기를 기다리다 보내지 못한 메시지를 입력창에 되돌릴 때(use-chat-socket WS_SEND_WAIT_MS) — 실제 컴포저로 본다.
 *  - 본문만이 아니라 첨부(파일·이미지)도 입력창에 돌아오고, 다시 보내면 그 첨부가 그대로 간다.
 *  - 기다리는 동안 입력창에 새로 쓴 글·붙인 첨부는 지우지 않는다 — 되돌린 것(먼저 쓴 것)이 앞, 새 것이 뒤.
 *  - 시간 초과만이 아니라 기다리는 중에 중단(Stop)해도 같다 — 말풍선을 걷고 입력창에 되돌린다(끊김 안내는 없다).
 *  - 기다리는 중에 컴포저가 사라지면(페이지 이동) 보내지 않은 말풍선만 걷는다 — 되돌릴 입력창이 없다.
 *  - 이미지만 붙인 메시지도 보낸다(종전엔 전송 버튼은 켜졌는데 나가지 않았다) — 끝내 열리지 않으면 이미지가 돌아온다.
 *  - 바꾼 전송 흐름이 일반 전송·후속 대기열·재생성·새 대화를 바꾸지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Composer } from '../../apps/web/components/chat/composer';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type View } from './install-harness';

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
const WAIT_MS = 300;
const DISCONNECTED = ko.chatSocket.disconnected;
const removeLabel = (name: string) => ko.composer.removeAttachment.replace('{name}', name);

interface Harness {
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

async function withComposer(fn: (h: Harness) => Promise<void>) {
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
        <QueryClientProvider client={client}>{withComposer ? <Composer /> : null}</QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
  try {
    const view = await mount(
      tree(true),
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }) },
    );
    // 컴포저가 첨부를 FileReader 로 읽는다 — JSDOM 의 것(JSDOM 의 File 만 읽는다)
    Object.assign(globalThis, { FileReader: view.window.FileReader });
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

const history = () => useAppStore.getState().chatHistory;
const notices = () => history().filter((m) => m.role === 'system' && m.content === DISCONNECTED);

test('끝내 열리지 않으면 본문·파일·이미지가 입력창에 돌아오고, 다시 보내면 첨부가 그대로 간다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'), h.file('photo.png', 'png-bytes', 'image/png'));
    await h.type('첨부 내용 요약해줘');
    await h.send();
    assert.equal(h.textarea().value, '', '보낸 순간에는 입력창을 비운다');
    assert.deepEqual(h.chips(), []);
    assert.equal(useAppStore.getState().isGenerating, true, '열리기를 기다린다');

    await h.view.until(() => notices().length === 1, '끊김 안내');
    assert.equal(h.textarea().value, '첨부 내용 요약해줘', '본문이 돌아온다');
    assert.deepEqual(h.chips(), [removeLabel('photo.png'), removeLabel('notes.txt')], '파일·이미지가 돌아온다');
    assert.equal(history().some((m) => m.role === 'user'), false, '보내지 못한 말풍선은 걷는다');
    assert.equal(useAppStore.getState().inputDraft, '', '입력창 드래프트로 덮어쓰지 않는다');
    assert.equal(useAppStore.getState().isGenerating, false);

    // 연결되면 되돌아온 그대로 다시 보낼 수 있다
    await act(async () => h.ws().open());
    await h.send();
    const [chat] = h.ws().chats();
    assert.equal(chat.message, '첨부 내용 요약해줘');
    assert.deepEqual((chat.files as Array<{ name: string; content?: string }>).map((f) => [f.name, f.content]), [['notes.txt', '첨부 본문']]);
    assert.equal((chat.images as string[]).length, 1);
    assert.match((chat.images as string[])[0], /^data:image\/png;base64,/);
    assert.equal(h.textarea().value, '');
    assert.deepEqual(h.chips(), []);
  });
});

test('기다리는 동안 새로 쓴 글·붙인 첨부는 지우지 않는다 — 되돌린 것이 앞, 새 것이 뒤', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('first.txt', '1', 'text/plain'));
    await h.type('첫 질문');
    await h.send();

    // 열리기를 기다리는 사이 다음 글을 쓰고 첨부를 붙인다
    await h.type('이어서 쓰던 글');
    await h.attach(h.file('second.txt', '2', 'text/plain'));

    await h.view.until(() => notices().length === 1, '끊김 안내');
    assert.equal(h.textarea().value, '첫 질문\n\n이어서 쓰던 글');
    assert.deepEqual(h.chips(), [removeLabel('first.txt'), removeLabel('second.txt')]);
  });
});

test('일반 전송 — 열린 소켓이면 바로 보내고 입력을 비우며, 기다림 시간이 지나도 되돌리지 않는다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'));
    await h.type('바로 가는 질문');
    await h.send();
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['바로 가는 질문']);
    assert.equal((h.ws().chats()[0].files as unknown[]).length, 1);

    await h.type('다음 글');
    await h.waitPastSendWait();
    assert.equal(h.textarea().value, '다음 글');
    assert.deepEqual(h.chips(), []);
    assert.equal(notices().length, 0);
  });
});

test('열리기를 기다리다 열리면 보내고, 그 뒤 기다림 시간이 지나도 되돌리지 않는다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'));
    await h.type('조금 늦게 가는 질문');
    await h.send();
    await act(async () => h.ws().open());
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['조금 늦게 가는 질문']);

    await h.waitPastSendWait();
    assert.equal(h.textarea().value, '');
    assert.deepEqual(h.chips(), []);
    assert.equal(notices().length, 0);
  });
});

test('후속 대기열 — 답변 중에 쓴 글은 대기열에 들어갔다가 답변이 끝나면 나간다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.type('첫 질문');
    await h.send();
    await h.type('이어지는 질문');
    await h.queue();
    assert.equal(h.textarea().value, '', '대기열에 넣으면 입력창을 비운다');
    assert.deepEqual(useAppStore.getState().followupQueue.map((q) => q.text), ['이어지는 질문']);
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['첫 질문']);

    await h.serverSays({ type: 'token', token: '답', streamId: 's1', seq: 1 });
    await h.serverSays({ type: 'done', messageId: 'm1', streamId: 's1', seq: 2 });
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['첫 질문', '이어지는 질문']);
    assert.deepEqual(useAppStore.getState().followupQueue, []);

    await h.waitPastSendWait();
    assert.equal(h.textarea().value, '');
    assert.equal(notices().length, 0);
  });
});

test('재생성 — 소켓이 열려 있지 않으면 바로 실패해 대화를 원복하고, 입력창의 글은 건드리지 않는다', async () => {
  await withComposer(async (h) => {
    await act(async () => useAppStore.getState().setChatHistory(() => [
      { role: 'user', content: '원래 질문' },
      { role: 'assistant', content: '원래 답' },
    ]));
    await h.type('쓰던 글');
    await act(async () => useAppStore.getState().requestResend({ fromIndex: 0, content: '원래 질문' }));
    await h.view.settle();
    assert.deepEqual(history().map((m) => m.content), ['원래 질문', '원래 답', DISCONNECTED], '되감은 대화를 원복한다');
    assert.equal(useAppStore.getState().isGenerating, false);

    await h.waitPastSendWait();
    assert.equal(h.textarea().value, '쓰던 글');
    assert.equal(notices().length, 1);

    // 열려 있으면 그대로 다시 보낸다
    await act(async () => h.ws().open());
    await act(async () => useAppStore.getState().requestResend({ fromIndex: 0, content: '원래 질문' }));
    await h.view.settle();
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['원래 질문']);
    assert.equal(h.textarea().value, '쓰던 글');
  });
});

test('기다리는 중에 새 대화를 열면 보내지도, 이전 입력을 되돌리지도 않는다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'));
    await h.type('버릴 질문');
    await h.send();
    await act(async () => useAppStore.getState().clearChat());

    await h.waitPastSendWait();
    await act(async () => h.ws().open());
    assert.equal(h.ws().chats().length, 0);
    assert.equal(h.textarea().value, '');
    assert.deepEqual(h.chips(), []);
    assert.equal(notices().length, 0);
  });
});

test('기다리는 중에 중단하면 보내지 않고, 말풍선을 걷어 본문·파일·이미지를 입력창에 되돌린다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'), h.file('photo.png', 'png-bytes', 'image/png'));
    await h.type('멈출 질문');
    await h.send();
    assert.equal(history().some((m) => m.role === 'user'), true, '보낸 것처럼 말풍선을 띄운다');

    await h.stop();
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.equal(history().some((m) => m.role === 'user'), false, '보내지 않은 말풍선을 걷는다');
    assert.equal(h.textarea().value, '멈출 질문', '본문이 돌아온다');
    assert.deepEqual(h.chips(), [removeLabel('photo.png'), removeLabel('notes.txt')], '파일·이미지가 돌아온다');
    assert.equal(useAppStore.getState().inputDraft, '', '입력창 드래프트로 덮어쓰지 않는다');
    assert.equal(notices().length, 0, '사용자가 멈춘 것이라 끊김 안내는 붙이지 않는다');

    // 기다림 시간이 지나도 한 번 더 되돌리지 않고, 그 뒤 열려도 멈춘 메시지는 보내지 않는다
    await h.waitPastSendWait();
    assert.equal(h.textarea().value, '멈출 질문');
    assert.equal(h.chips().length, 2);
    assert.equal(notices().length, 0);
    await act(async () => h.ws().open());
    assert.equal(h.ws().chats().length, 0);
    assert.equal(h.ws().sent.some((m) => m.type === 'abort'), false, '서버에 멈출 생성이 없다');

    // 되돌아온 그대로 다시 보낼 수 있다
    await h.send();
    const [chat] = h.ws().chats();
    assert.equal(chat.message, '멈출 질문');
    assert.deepEqual((chat.files as Array<{ name: string }>).map((f) => f.name), ['notes.txt']);
    assert.equal((chat.images as string[]).length, 1);
  });
});

test('기다리는 중에 중단 — 그 사이 새로 쓴 글·붙인 첨부는 남기고, 되돌린 것을 앞에 둔다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('first.txt', '1', 'text/plain'));
    await h.type('첫 질문');
    await h.send();
    await h.type('이어서 쓰던 글');
    await h.attach(h.file('second.txt', '2', 'text/plain'));

    await h.stop();
    assert.equal(h.textarea().value, '첫 질문\n\n이어서 쓰던 글');
    assert.deepEqual(h.chips(), [removeLabel('first.txt'), removeLabel('second.txt')]);
    assert.equal(history().some((m) => m.role === 'user'), false);
  });
});

test('기다리는 중에 컴포저가 사라지면(페이지 이동) 보내지 않은 말풍선만 걷는다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('notes.txt', '첨부 본문', 'text/plain'));
    await h.type('떠나며 남긴 질문');
    await h.send();
    const waiting = h.ws();
    assert.equal(history().some((m) => m.role === 'user'), true);

    await h.leave();
    assert.equal(useAppStore.getState().isGenerating, false, '생성 중 표시를 푼다');
    assert.equal(history().some((m) => m.role === 'user'), false, '대화에 보내지 않은 말풍선이 남지 않는다');
    assert.equal(useAppStore.getState().inputDraft, '', '되돌릴 입력창이 없다 — 드래프트에도 넣지 않는다');

    // 기다림 시간이 지나도 안내·되돌리기가 없고, 그 소켓이 늦게 열려도 보내지 않는다
    await h.waitPastSendWait();
    assert.equal(notices().length, 0);
    await act(async () => waiting.open());
    assert.equal(waiting.chats().length, 0);

    // 돌아오면 빈 입력창에서 시작한다
    await h.comeBack();
    assert.equal(h.textarea().value, '');
    assert.deepEqual(h.chips(), []);
    assert.deepEqual(history(), []);
  });
});

test('이미지만 붙여도 보낸다 — 끝내 열리지 않으면 이미지가 입력창에 돌아오고, 열리면 그대로 나간다', async () => {
  await withComposer(async (h) => {
    await h.attach(h.file('photo.png', 'png-bytes', 'image/png'));
    await h.send();
    assert.equal(useAppStore.getState().isGenerating, true, '본문 없이 이미지만으로도 보낸다(열리기를 기다린다)');
    assert.deepEqual(h.chips(), [], '보낸 순간에는 입력을 비운다');

    await h.view.until(() => notices().length === 1, '끊김 안내');
    assert.deepEqual(h.chips(), [removeLabel('photo.png')], '이미지가 돌아온다');
    assert.equal(h.textarea().value, '');

    await act(async () => h.ws().open());
    await h.send();
    const [chat] = h.ws().chats();
    assert.equal(chat.message, '');
    assert.equal((chat.images as string[]).length, 1);
    assert.match((chat.images as string[])[0], /^data:image\/png;base64,/);
    assert.deepEqual(h.chips(), []);
    const sentBubble = history().find((m) => m.role === 'user');
    assert.equal(sentBubble?.images?.length, 1, '보낸 메시지에 이미지가 실린다');
  });
});
