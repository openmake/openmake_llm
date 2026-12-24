/**
 * API 키 화면의 "키 보기" — 비밀번호 확인 → 가린 값 → 보기·복사, 닫으면 지움.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../apps/web/messages/ko.json';
import { ViewKeyDialog } from '../../apps/web/components/api-access/view-key-dialog';
import { safeReturnPath } from '../../apps/web/lib/login-return';

const t = messages.apiAccess;
// 마크업이 섞인 값 — 글자로만 그려지는지 함께 본다
const KEY = 'omk_live_<img src=x>secret';

type Reply = { status: number; body: unknown };
const ok: Reply = { status: 200, body: { success: true, data: { key: KEY } } };
const fail = (status: number, code: string): Reply => ({ status, body: { success: false, error: { code, message: 'server text' } } });

async function mount(replies: Reply[]) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/api-access' });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  const sent: Array<{ path: string; body: unknown }> = [];
  globalThis.fetch = async (input, init) => {
    sent.push({ path: new URL(String(input), 'http://localhost').pathname, body: JSON.parse(String(init?.body)) });
    const reply = replies.shift()!;
    return Response.json(reply.body, { status: reply.status });
  };
  const copied: string[] = [];
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 10; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  function Host() {
    const [open, setOpen] = React.useState(true);
    return open ? <ViewKeyDialog keyId="k1" name="my-app" copied={false} onCopy={(v) => copied.push(v)} onClose={() => setOpen(false)} /> : null;
  }
  await act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul"><Host /></NextIntlClientProvider>);
  });
  const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement;
  return {
    sent, copied, button,
    click: async (label: string) => { await act(async () => button(label).click()); await flush(); },
    type: async (value: string) => {
      const input = document.querySelector('input[type="password"]') as HTMLInputElement;
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input, value);
        input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    submit: async () => {
      await act(async () => { document.querySelector('form')!.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); });
      await flush();
    },
    cleanup: async () => { await act(async () => root.unmount()); globalThis.fetch = originalFetch; dom.window.close(); },
  };
}

test('비밀번호를 확인하면 값을 가린 채 보이고, 보기·복사 뒤 닫으면 화면에서 지운다', async () => {
  const h = await mount([ok]);
  try {
    assert.equal(h.button(t.view.submit).disabled, true, '비밀번호가 비면 보낼 수 없다');
    await h.type('pw');
    await h.submit();
    assert.deepEqual(h.sent, [{ path: '/api/api-keys/k1/reveal', body: { password: 'pw' } }]);
    const value = () => document.querySelector('[data-testid="api-key-value"]')!;
    assert.ok(!document.body.innerHTML.includes('secret'), '처음에는 가린다');
    await h.click(t.view.show);
    assert.equal(value().textContent, KEY);
    assert.ok(document.querySelector('img') === null, '값은 글자로만 넣는다');
    await h.click(t.reveal.copyKey);
    assert.deepEqual(h.copied, [KEY]);
    await h.click(t.reveal.dismiss);
    assert.ok(!document.body.textContent!.includes('secret'));
  } finally { await h.cleanup(); }
});

test('틀린 비밀번호는 안내를 띄우고 칸을 비우며, 한 번만 보낸다', async () => {
  const h = await mount([fail(403, 'REAUTH_FAILED')]);
  try {
    await h.type('bad');
    await h.submit();
    assert.equal(document.querySelector('[role="alert"]')!.textContent, t.view.error.REAUTH_FAILED);
    assert.equal((document.querySelector('input[type="password"]') as HTMLInputElement).value, '');
    assert.equal(h.sent.length, 1);
  } finally { await h.cleanup(); }
});

test('비밀번호 없이 확인은 빈 본문으로 보내고, 오류는 서버 문구가 아니라 화면 언어로 알린다', async () => {
  const h = await mount([fail(403, 'REAUTH_REQUIRED'), fail(403, 'PASSWORD_REQUIRED'), fail(429, 'RATE_LIMITED'), fail(409, 'KEY_EXPIRED'), fail(500, 'INTERNAL_ERROR'), ok]);
  try {
    for (const expected of [t.view.error.REAUTH_REQUIRED, t.view.error.PASSWORD_REQUIRED, t.view.error.rateLimited, t.view.error.notRevealable, t.view.error.failed]) {
      await h.click(t.view.withoutPassword);
      assert.equal(document.querySelector('[role="alert"]')!.textContent, expected);
    }
    await h.click(t.view.withoutPassword);
    assert.ok(document.querySelector('[data-testid="api-key-value"]'));
    assert.deepEqual(h.sent.at(-1)!.body, {});
  } finally { await h.cleanup(); }
});

test('다시 로그인은 API 키 화면으로 돌아온다', async () => {
  const h = await mount([]);
  try {
    const href = [...document.querySelectorAll('a')].find((a) => a.textContent === t.view.signInAgain)!.getAttribute('href');
    assert.equal(href, '/login?next=%2Fapi-access');
    assert.equal(safeReturnPath('/api-access'), '/api-access');
    assert.equal(safeReturnPath('/api-access?x=1'), null);
  } finally { await h.cleanup(); }
});
