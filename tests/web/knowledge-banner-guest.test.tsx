/**
 * Knowledge 대화 배너 — 게스트 첫 질문이 로그인 화면으로 튕기던 결함(운영 1.173.5, 4/4 재현).
 *
 * 흐름: 새 대화가 생기면 배너가 GET /api/knowledge/bindings/:sessionId 를 보냈다 → 게스트는 401(requireAuth)
 * → ApiClient 가 /api/auth/refresh 를 시도해 다시 401 → goToLogin() 으로 화면 이동 → 채팅 소켓이 끊겼다.
 * 배너는 표시일 뿐 권한 근거가 아니므로 ① 게스트(로그인 사용자 없음)는 조회하지 않고 ② 회원이어도
 * 배너 조회 실패가 화면을 옮기지 않는다(보호 API 자체의 401·회원 만료 안내는 다른 호출이 그대로 맡는다).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import messages from '../../apps/web/messages/ko.json';
import { useAppStore } from '../../apps/web/lib/store';
import { KnowledgeChatBanner } from '../../apps/web/addons/knowledge/components/chat-banner';

type Reply = (path: string) => Response;

async function mount(opts: { user: boolean; reply: Reply }) {
  let navigations = 0;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) navigations++; });
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', virtualConsole });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const calls: string[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    calls.push(path);
    return opts.reply(path);
  }) as typeof fetch;
  useAppStore.setState({
    authResolved: true,
    auth: opts.user
      ? { currentUser: { id: '7', email: 'name@example.com', name: 'n', role: 'user' }, isGuestMode: false }
      : { currentUser: null, isGuestMode: true },
  });
  const root = createRoot(document.getElementById('root')!);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">
          <KnowledgeChatBanner sessionId="11111111-1111-4111-8111-111111111111" />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  return {
    calls,
    navigations: () => navigations,
    text: () => document.body.textContent ?? '',
    cleanup: async () => {
      await act(async () => root.unmount());
      globalThis.fetch = originalFetch;
      dom.window.close();
    },
  };
}

const unauthorized: Reply = () => Response.json({ success: false, error: { message: '인증이 필요합니다' } }, { status: 401 });

test('게스트는 배너 연결 조회를 보내지 않는다 — 401·refresh·로그인 이동이 생기지 않는다', async () => {
  const v = await mount({ user: false, reply: unauthorized });
  try {
    assert.deepEqual(v.calls.filter((p) => p.startsWith('/api/knowledge/')), []);
    assert.deepEqual(v.calls.filter((p) => p === '/api/auth/refresh'), []);
    assert.equal(v.navigations(), 0);
  } finally { await v.cleanup(); }
});

test('회원의 배너 조회가 401 이고 refresh 도 실패해도 배너는 로그인 화면으로 보내지 않는다', async () => {
  const v = await mount({ user: true, reply: unauthorized });
  try {
    assert.ok(v.calls.some((p) => p.startsWith('/api/knowledge/bindings/')), '회원은 배너 연결을 조회한다');
    assert.ok(v.calls.includes('/api/auth/refresh'), '만료 토큰이면 refresh 는 여전히 시도한다');
    assert.equal(v.navigations(), 0);
  } finally { await v.cleanup(); }
});

test('회원 대화가 Space 에 연결돼 있으면 배너를 그린다', async () => {
  const v = await mount({
    user: true,
    reply: (path) => path.startsWith('/api/knowledge/bindings/')
      ? Response.json({ success: true, data: { space: { id: 's1', name: '연구 자료', icon: '📘' } } })
      : Response.json({}, { status: 404 }),
  });
  try {
    assert.match(v.text(), /연구 자료/);
    assert.equal(v.navigations(), 0);
  } finally { await v.cleanup(); }
});
