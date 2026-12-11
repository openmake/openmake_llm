/**
 * 사이드바 로고(홈)는 지금 대화를 유지하고, "새 대화"만 초기화한다 — 의도된 동작(2026-12-05 사용자 결정).
 * 로고(`<Link href="/">`, 2026-06-23 "로고→홈")는 메뉴 "채팅"과 같이 지금 대화로 돌아가는 링크다.
 * clearChat 을 넣으면 바로 아래 "새 대화"와 같아지고, 흐르던 답변도 끊긴다(chatEpoch).
 * v1.162.0 라이브 테스트가 `a[href="/"] >> nth=0` 로 "새 대화" 대신 로고를 눌러 대화가 이어진 것이 계기다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { Sidebar } from '../../apps/web/components/sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok } from './install-harness';

async function view(pathname: string) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setCurrentSessionId('saved');
  store.setChatHistory(() => [
    { role: 'user', content: 'previous question' },
    { role: 'assistant', content: 'previous answer' },
  ]);
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <QueryClientProvider client={client}><Sidebar /><main><MessageList /></main></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    { 'GET /api/addons': () => ok({ addons: [] }) },
  );
}

// `/settings` 경우는 MessageList 를 같이 띄워 둔 단순화다 — 실제로는 `/` 로 옮겨 다시 그려지지만 같은 store 를 읽는다.
for (const pathname of ['/', '/settings']) {
  test(`${pathname} 에서 로고를 눌러도 화면과 세션 id 는 지금 대화 그대로`, async () => {
    const v = await view(pathname);
    try {
      const doc = v.window.document;
      const logo = doc.querySelector('aside a svg[role="img"][aria-label="OpenMake"]')!.closest('a')!;
      assert.equal(logo.getAttribute('href'), '/');
      assert.match(doc.querySelector('main')!.textContent!, /previous question/);

      await v.click(logo);

      const s = useAppStore.getState();
      assert.equal(s.currentSessionId, 'saved');
      assert.deepEqual(s.chatHistory.map((m) => m.content), ['previous question', 'previous answer']);
      assert.match(doc.querySelector('main')!.textContent!, /previous question/);
    } finally {
      await v.cleanup();
    }
  });
}

test('"새 대화"는 화면과 세션 id 를 함께 비운다', async () => {
  const v = await view('/');
  try {
    const doc = v.window.document;
    await v.click(v.byText<HTMLAnchorElement>('aside a', ko.sidebar.newChat)!);

    const s = useAppStore.getState();
    assert.equal(s.currentSessionId, null);
    assert.deepEqual(s.chatHistory, []);
    assert.doesNotMatch(doc.querySelector('main')!.textContent!, /previous question/);
  } finally {
    await v.cleanup();
  }
});
