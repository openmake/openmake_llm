import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Composer } from '../../apps/web/components/chat/composer';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { MobileMenuButton } from '../../apps/web/components/chat/mobile-chat-header';
import { ApiClient } from '../../apps/web/lib/api-client';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok } from './install-harness';

test('a saved conversation cannot overwrite a new chat after its response arrives', async (t) => {
  const delayed = Promise.withResolvers<{ data: { messages: { role: string; content: string }[] } }>();
  t.mock.method(ApiClient, 'get', () => delayed.promise);

  const load = openChatSession('saved');
  assert.equal(useAppStore.getState().currentSessionId, 'saved');
  useAppStore.getState().clearChat();
  delayed.resolve({ data: { messages: [{ role: 'user', content: 'old conversation' }] } });

  assert.equal(await load, 'superseded');
  assert.equal(useAppStore.getState().currentSessionId, null);
  assert.deepEqual(useAppStore.getState().chatHistory, []);
});

test('a failed lookup puts the previous conversation back so its history is not sent under the new session', async (t) => {
  t.mock.method(ApiClient, 'get', async () => { throw new Error('offline'); });
  const store = useAppStore.getState();
  store.clearChat();
  store.setCurrentSessionId('previous');
  store.setChatHistory(() => [{ role: 'user', content: 'previous conversation' }]);
  store.setArtifacts([{ id: 'a1', kind: 'document', title: 'Doc', lang: null, content: 'x' }]);
  store.setContextRef('notes', { id: 'n1', title: 'Notes' });

  assert.equal(await openChatSession('saved'), 'failed');

  const after = useAppStore.getState();
  assert.equal(after.currentSessionId, 'previous');
  assert.deepEqual(after.chatHistory.map((m) => m.content), ['previous conversation']);
  assert.deepEqual(after.artifacts.map((a) => a.id), ['a1']);
  assert.equal(after.activeArtifactId, 'a1');
  assert.deepEqual(after.contextRefs, { notes: { id: 'n1', title: 'Notes' } });
});

test('a failed lookup after New Chat leaves the new chat alone', async (t) => {
  const delayed = Promise.withResolvers<never>();
  t.mock.method(ApiClient, 'get', () => delayed.promise);
  useAppStore.getState().clearChat();
  useAppStore.getState().setCurrentSessionId('previous');

  const load = openChatSession('saved');
  useAppStore.getState().clearChat();
  delayed.reject(new Error('offline'));

  assert.equal(await load, 'superseded');
  assert.equal(useAppStore.getState().currentSessionId, null);
});

test('reopening a conversation keeps the result of the newest request', async (t) => {
  const delayed = Promise.withResolvers<{ data: { messages: { role: string; content: string }[] } }>();
  const latest = { role: 'assistant', content: 'latest', id: 7, model: 'test-model' };
  const get = t.mock.method(ApiClient, 'get', async () => ({ data: { messages: [latest] } }));
  get.mock.mockImplementationOnce(() => delayed.promise);

  const first = openChatSession('saved');
  assert.equal(await openChatSession('saved'), 'opened');
  delayed.resolve({ data: { messages: [{ role: 'assistant', content: 'outdated' }] } });

  assert.equal(await first, 'superseded');
  const [message] = useAppStore.getState().chatHistory;
  assert.equal(message.content, latest.content);
  assert.equal(message.dbId, '7');
  assert.equal(message.servedModel, latest.model);
});

test('New Chat closes the mobile drawer and clears an unsent message on the same route', async () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  class ConnectingWebSocket {
    static readonly CONNECTING = 0;
    readonly readyState = ConnectingWebSocket.CONNECTING;
  }
  globalThis.WebSocket = ConnectingWebSocket as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/'), configurable: true });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  useAppStore.getState().clearChat();
  useAppStore.getState().setCurrentSessionId('saved');

  try {
    const view = await mount(
      <AppRouterContext.Provider value={router as never}>
        <PathnameContext.Provider value="/">
          {/* 채팅(`/`)은 하단 탭바가 없어 머리줄 ☰ 로 드로어를 연다 */}
          <QueryClientProvider client={client}><MobileMenuButton /><MobileSidebar /><Composer /></QueryClientProvider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }) },
    );
    try {
      const composer = view.window.document.querySelector('textarea')!;
      await view.type(composer, 'unsent text');
      assert.equal(composer.value, 'unsent text');

      await view.click(view.window.document.querySelector(`button[aria-label="${ko.mobileNav.openMenu}"]`)!);
      const drawer = () => view.window.document.querySelector('[role="dialog"]');
      assert.ok(drawer());
      const newChat = view.byText<HTMLAnchorElement>('[role="dialog"] a', ko.sidebar.newChat)!;
      assert.ok(newChat);
      await view.click(newChat);

      assert.ok(drawer() === null);
      assert.equal(composer.value, '');
      assert.equal(useAppStore.getState().currentSessionId, null);
      assert.equal(useAppStore.getState().inputDraft, '');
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
