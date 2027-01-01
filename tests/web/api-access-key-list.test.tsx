/**
 * API 키 목록의 눈 아이콘 — 볼 수 있는 키는 "키 보기" 창, 값이 저장되지 않은 옛 키는 재발급(순환) 안내로 이어진다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

import messages from '../../apps/web/messages/ko.json';
import ApiAccessPage from '../../apps/web/app/(workspace)/api-access/page';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { answerConfirm, confirmDialogOf } from './confirm-test-helpers';

const t = messages.apiAccess;
const row = (name: string, patch: object) => ({
  id: name, name, key_prefix: 'omk_live_', last_4: '0000', scopes: ['*'], is_active: true, revealable: false,
  created_at: '2026-12-01T00:00:00.000Z', last_used_at: null, expires_at: null, total_requests: 0, ...patch,
});
const ROWS = [
  row('new-key', { revealable: true }),
  row('old-key', {}),
  row('bridge-key', { scopes: ['bridge'] }),
  row('inactive-key', { is_active: false }),
  row('expired-key', { expires_at: '2020-01-01T00:00:00.000Z' }),
];

async function mount(remoteView?: boolean) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/api-access', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, location: dom.window.location,
    HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const originalFetch = globalThis.fetch;
  const posted: string[] = [];
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (init?.method === 'POST') {
      posted.push(pathname);
      return Response.json({ success: true, data: { key: 'omk_live_rotated', api_key: { revealable: true } } });
    }
    if (pathname === '/api/api-keys') return Response.json({ success: true, data: { api_keys: ROWS, ...(remoteView && { remote_view: true }) } });
    return Response.json({ success: true, data: { addons: [] } });
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const router = { push() {}, replace() {}, prefetch() {}, back() {}, forward() {}, refresh() {} };
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">
        <AppRouterContext.Provider value={router as never}>
          <PathnameContext.Provider value="/api-access">
            <QueryClientProvider client={client}><ApiAccessPage /><ConfirmHost /></QueryClientProvider>
          </PathnameContext.Provider>
        </AppRouterContext.Provider>
      </NextIntlClientProvider>,
    );
  });
  await flush();
  const icon = (name: string, label: string) => {
    const tr = [...document.querySelectorAll('tr')].find((r) => r.textContent!.includes(name));
    assert.ok(tr, `${name} 행이 있다`);
    return tr.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  };
  return {
    win: dom.window as unknown as Parameters<typeof answerConfirm>[0], posted, icon, flush,
    click: async (el: HTMLButtonElement | null) => { assert.ok(el); await act(async () => el.click()); await flush(); },
    cleanup: async () => { await act(async () => root.unmount()); client.clear(); globalThis.fetch = originalFetch; dom.window.close(); },
  };
}

test('눈 아이콘은 키 상태를 따른다 — 볼 수 있는 키·옛 키만 있고, 비활성·만료 키에는 없다', async () => {
  const h = await mount();
  try {
    const shown = (name: string) => [!!h.icon(name, t.action.view), !!h.icon(name, t.action.viewUnavailable)];
    assert.deepEqual(shown('new-key'), [true, false]);
    assert.deepEqual(shown('old-key'), [false, true]);
    assert.deepEqual(shown('inactive-key'), [false, false]);
    assert.deepEqual(shown('expired-key'), [false, false]);
  } finally { await h.cleanup(); }
});

test('볼 수 있는 키의 눈 아이콘은 그 키의 비밀번호 창을 연다', async () => {
  const h = await mount();
  try {
    assert.ok(document.querySelector('input[type="password"]') === null);
    await h.click(h.icon('new-key', t.action.view));
    assert.ok(document.querySelector('input[type="password"]'));
    assert.ok(document.body.textContent!.includes(t.view.title.replace('{name}', 'new-key')));
    assert.deepEqual(h.posted, [], '여는 것만으로는 아무것도 보내지 않는다');
  } finally { await h.cleanup(); }
});

test('옛 키의 눈 아이콘은 볼 수 없음을 알리고, 취소하면 그대로 두고 확인하면 재발급해 새 값을 보인다', async () => {
  const h = await mount();
  try {
    await h.click(h.icon('old-key', t.action.viewUnavailable));
    const asked = await answerConfirm(h.win, false);
    assert.equal(asked.message, t.viewUnavailableConfirm.replaceAll("''", "'").replace('{name}', 'old-key'));
    assert.equal(asked.confirmLabel, t.action.rotate);
    await h.flush();
    assert.deepEqual(h.posted, []);
    assert.ok(confirmDialogOf(h.win) === null);

    await h.click(h.icon('old-key', t.action.viewUnavailable));
    await answerConfirm(h.win, true);
    await h.flush();
    assert.deepEqual(h.posted, ['/api/api-keys/old-key/rotate']);
    assert.ok(document.body.textContent!.includes('omk_live_rotated'));
    assert.ok(document.body.textContent!.includes(t.reveal.viewLater));
  } finally { await h.cleanup(); }
});

test('연결 전용 키를 받으면 앱과 CLI 를 받는 화면을 새 탭으로 잇는다 — 이 화면을 떠나면 키를 다시 볼 수 없을 수 있다', async () => {
  const h = await mount();
  try {
    await h.click(h.icon('bridge-key', t.action.viewUnavailable));
    await answerConfirm(h.win, true);
    await h.flush();
    const link = document.querySelector<HTMLAnchorElement>('p a[href="/desktop-app"]');
    assert.ok(link, '받는 화면 링크');
    assert.equal(link.target, '_blank');
    assert.ok(link.closest('p')!.textContent!.includes('openmake-code login'));
  } finally { await h.cleanup(); }
});

test('폰에서 PC 보기 안내는 서버가 알릴 때만 보이고, 폰 화면으로 통째로 연다', async () => {
  for (const on of [false, true]) {
    const view = await mount(on);
    try {
      const link = document.querySelector<HTMLAnchorElement>('a[href="/remote"]');
      assert.equal(document.body.textContent?.includes(t.remoteView.title), on);
      assert.equal(link?.textContent ?? null, on ? t.remoteView.open : null);
    } finally {
      await view.cleanup();
    }
  }
});
