import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Composer } from '../../apps/web/components/chat/composer';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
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

  assert.equal(await load, false);
  assert.equal(useAppStore.getState().currentSessionId, null);
  assert.deepEqual(useAppStore.getState().chatHistory, []);
});

test('reopening a conversation keeps the result of the newest request', async (t) => {
  const delayed = Promise.withResolvers<{ data: { messages: { role: string; content: string }[] } }>();
  const latest = { role: 'assistant', content: 'latest', id: 7, model: 'test-model' };
  const get = t.mock.method(ApiClient, 'get', async () => ({ data: { messages: [latest] } }));
  get.mock.mockImplementationOnce(() => delayed.promise);

  const first = openChatSession('saved');
  assert.equal(await openChatSession('saved'), true);
  delayed.resolve({ data: { messages: [{ role: 'assistant', content: 'outdated' }] } });

  assert.equal(await first, false);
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
          <QueryClientProvider client={client}><MobileSidebar /><Composer /></QueryClientProvider>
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

      assert.equal(drawer(), null);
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
