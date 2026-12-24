/**
 * 설정 → 보안의 연결된 로그인 — 내 계정에 붙은 소셜 로그인을 보고 끊는다. 마지막 로그인 수단은 끊는 단추를 잠근다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../apps/web/messages/ko.json';
import { LinkedLogins } from '../../apps/web/components/settings/linked-logins';
import { PasswordForm } from '../../apps/web/components/settings/password-form';

const t = messages.settings.linkedLogins;
const PATH = '/api/auth/identities';

type Reply = { status: number; body: unknown };
type Login = { provider: string; connectedAt: string; canDisconnect: boolean };
const login = (provider: string, canDisconnect = true): Login => ({ provider, connectedAt: '2025-03-04T05:06:00Z', canDisconnect });
const listed = (...identities: Login[]): Reply => ({ status: 200, body: { success: true, data: { identities } } });
const fail = (status: number, code: string): Reply => ({ status, body: { success: false, error: { code, message: 'server text' } } });
const removed: Reply = { status: 200, body: { success: true, data: { provider: 'google' } } };

async function mount(lists: Reply[], dels: Reply[] = [], { confirm = true, withPassword = false } = {}) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings?tab=security' });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
  const asked: string[] = [];
  // 확인창 호스트가 없는 시험이라 브라우저 확인창으로 묻는다(lib/confirm-dialog)
  dom.window.confirm = (text?: string) => { asked.push(text ?? ''); return confirm; };
  const originalFetch = globalThis.fetch;
  const deleted: string[] = [];
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (init?.method === 'DELETE') {
      deleted.push(pathname);
      const reply = dels.shift()!;
      return Response.json(reply.body, { status: reply.status });
    }
    if (pathname === '/api/auth/password') {
      return Response.json({ success: true, data: init?.method === 'PUT' ? { success: true } : { currentPasswordRequired: false, recentOAuthLogin: true } });
    }
    if (pathname !== PATH) return Response.json({}, { status: 401 }); // 토큰 갱신 — 되살릴 세션이 없다
    const reply = lists.length > 1 ? lists.shift()! : lists[0];
    return Response.json(reply.body, { status: reply.status });
  };
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">
          {withPassword && <PasswordForm />}
          <LinkedLogins />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await flush();
  const button = (provider: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${t.disconnectAria.replace('{provider}', provider)}"]`);
  return {
    asked, deleted, button, flush,
    names: () => [...document.querySelectorAll('h4')].map((h) => h.textContent),
    text: () => document.body.textContent ?? '',
    click: async (provider: string) => { await act(async () => button(provider)!.click()); await flush(); },
    set: async (label: string, value: string) => {
      const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    cleanup: async () => { await act(async () => root.unmount()); globalThis.fetch = originalFetch; dom.window.close(); },
  };
}

test('연결된 제공자와 연결 시각을 보이고, 확인한 뒤에만 끊는다', async () => {
  const h = await mount([listed(login('google'), login('github')), listed(login('github'))], [removed]);
  try {
    assert.deepEqual(h.names(), ['Google', 'GitHub']);
    assert.ok(h.text().includes('2025년 3월 4일'), '연결 시각');
    await h.click('Google');
    assert.equal(h.asked[0], t.confirm.replaceAll('{provider}', 'Google'));
    assert.deepEqual(h.deleted, [`${PATH}/google`]);
    assert.deepEqual(h.names(), ['GitHub']);
    assert.equal(document.querySelector('[role="status"]')!.textContent, t.disconnected.replace('{provider}', 'Google'));
  } finally { await h.cleanup(); }
});

test('확인창에서 취소하면 아무것도 보내지 않는다', async () => {
  const h = await mount([listed(login('google'), login('github'))], [], { confirm: false });
  try {
    await h.click('Google');
    assert.equal(h.asked.length, 1);
    assert.deepEqual(h.deleted, []);
  } finally { await h.cleanup(); }
});

test('마지막 로그인 수단은 단추를 잠그고 까닭을 알린다', async () => {
  const h = await mount([listed(login('google', false))]);
  try {
    assert.equal(h.button('Google')!.disabled, true);
    assert.ok(h.text().includes(t.lastMethod));
  } finally { await h.cleanup(); }
});

test('그 사이 마지막 수단이 됐으면 거절을 화면 언어로 알리고 목록을 다시 읽어 단추를 잠근다', async () => {
  const h = await mount([listed(login('google'), login('github')), listed(login('google', false))], [fail(409, 'LAST_LOGIN_METHOD')]);
  try {
    await h.click('Google');
    assert.equal(document.querySelector('[role="alert"]')!.textContent, t.lastMethod);
    assert.equal(h.button('Google')!.disabled, true);
    assert.ok(h.button('GitHub') === null);
  } finally { await h.cleanup(); }
});

test('그 밖의 실패는 서버 문구가 아니라 화면 언어로 알리고 연결은 그대로 보인다', async () => {
  const h = await mount([listed(login('google'), login('github'))], [fail(500, 'INTERNAL_ERROR')]);
  try {
    await h.click('Google');
    assert.equal(document.querySelector('[role="alert"]')!.textContent, t.failed);
    assert.deepEqual(h.names(), ['Google', 'GitHub']);
  } finally { await h.cleanup(); }
});

test('연결이 없는 것과 불러오지 못한 것을 구분해 알린다', async () => {
  for (const [reply, expected] of [[listed(), t.empty], [fail(500, 'INTERNAL_ERROR'), t.loadFailed]] as const) {
    const h = await mount([reply]);
    try {
      assert.ok(h.text().includes(expected));
      assert.equal(document.querySelectorAll('button').length, 0);
    } finally { await h.cleanup(); }
  }
});

test('비밀번호를 정하면 목록을 다시 읽어, 잠겼던 끊기가 풀린다', async () => {
  const h = await mount([listed(login('google', false)), listed(login('google'))], [], { withPassword: true });
  try {
    assert.equal(h.button('Google')!.disabled, true);
    await h.set(messages.settings.password.new, 'Changed@456');
    await h.set(messages.settings.password.confirm, 'Changed@456');
    await act(async () => { [...document.querySelectorAll('button')].find((b) => b.textContent === messages.settings.password.set)!.click(); });
    await h.flush();
    assert.equal(h.button('Google')!.disabled, false);
  } finally { await h.cleanup(); }
});
