import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { createJSONStorage } from 'zustand/middleware';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok } from './install-harness';

test('도구 메뉴에서 답변 검증을 제거하고 기존 설정이 켜져 있어도 채팅으로 보내지 않는다', async (t) => {
  // dom-before-react 의 opaque origin 에서는 localStorage 에 접근할 수 없다.
  Object.defineProperty(window, 'localStorage', { value: { getItem: () => null, setItem() {}, removeItem() {} } });
  const { Composer } = await import('../../apps/web/components/chat/composer');
  const { useAppStore } = await import('../../apps/web/lib/store');
  const sent: Array<Record<string, unknown>> = [];
  class OpenWebSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    readonly readyState = OpenWebSocket.OPEN;
    onclose: (() => void) | null = null;
    send(data: string) { sent.push(JSON.parse(data)); }
    close() { this.onclose?.(); }
  }
  t.mock.property(globalThis, 'WebSocket', OpenWebSocket as unknown as typeof WebSocket);
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/'), configurable: true });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const previousOptions = useAppStore.persist.getOptions();
  try {
    const view = await mount(
      <AppRouterContext.Provider value={router as never}>
        <QueryClientProvider client={client}><Composer /></QueryClientProvider>
      </AppRouterContext.Provider>,
      { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }) },
    );
    try {
      const storage = view.window.localStorage;
      storage.setItem('openmake-prefs', JSON.stringify({ state: { answerVerification: true, thinkingLevel: 'high' }, version: 0 }));
      useAppStore.persist.setOptions({ storage: createJSONStorage(() => storage) });
      await act(async () => { await useAppStore.persist.rehydrate(); });
      assert.equal(useAppStore.getState().thinkingLevel, 'high', '다른 저장된 설정은 유지한다');

      const doc = view.window.document;
      const modeSelect = doc.querySelector<HTMLButtonElement>(`button[aria-label="${ko.composer.modeSelect}"]`)!;
      await view.click(modeSelect);
      assert.equal(modeSelect.getAttribute('aria-expanded'), 'true');
      assert.ok(view.byText('button', ko.composer.toggle.thinking));
      assert.ok(view.byText('button', ko.composer.toggle.agent));
      const verificationMenu = Boolean(view.byText('button', '답변 검증'));
      const verificationChip = Boolean(doc.querySelector('button[title="답변 검증 끄기"]'));

      await view.type(doc.querySelector('textarea')!, '일반 채팅');
      await view.click(doc.querySelector(`button[aria-label="${ko.composer.send}"]`)!);
      const chat = sent.find((packet) => packet.type === 'chat');
      assert.equal(chat?.message, '일반 채팅', '일반 채팅은 계속 전송된다');
      assert.deepEqual({ verificationMenu, verificationChip, verificationRequested: Object.hasOwn(chat!, 'verifyAnswer') },
        { verificationMenu: false, verificationChip: false, verificationRequested: false });
    } finally {
      useAppStore.persist.setOptions(previousOptions);
      await view.cleanup();
    }
  } finally {
    client.clear();
    if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation);
    else Reflect.deleteProperty(globalThis, 'location');
  }
});
