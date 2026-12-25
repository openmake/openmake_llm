/**
 * 설정 → 보안의 비밀번호 칸 — 비밀번호가 폐기됐거나 소셜 로그인으로 가입한 사람이 새 비밀번호를 정하는 길.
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
import { PasswordForm } from '../../apps/web/components/settings/password-form';
import { PASSWORD_SYMBOLS } from '../../apps/web/lib/password-rules';

const t = messages.settings.password;
const CHANGE = messages.settings.passwordChange.title;
const NEW = 'Changed@456';

type Reply = { status: number; body: unknown };
const options = (currentPasswordRequired: boolean, recentOAuthLogin = false): Reply =>
  ({ status: 200, body: { success: true, data: { currentPasswordRequired, recentOAuthLogin } } });
const saved: Reply = { status: 200, body: { success: true, data: { success: true } } };
const fail = (status: number, code: string, message = 'server text'): Reply => ({ status, body: { success: false, error: { code, message } } });

async function mount(get: Reply, puts: Reply[] = []) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings?tab=security' });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  const sent: unknown[] = [];
  let gets = 0;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    if (pathname !== '/api/auth/password') return Response.json({}, { status: 401 }); // 토큰 갱신 — 되살릴 세션이 없다
    let reply = get;
    if (init?.method === 'PUT') {
      sent.push(JSON.parse(String(init.body)));
      reply = puts.shift()!;
    } else gets += 1;
    return Response.json(reply.body, { status: reply.status });
  };
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 12; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul"><PasswordForm /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await flush();
  const button = (label: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === label);
  const input = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  return {
    sent, button, input,
    gets: () => gets,
    link: (label: string) => [...document.querySelectorAll('a')].find((a) => a.textContent === label),
    text: () => document.body.textContent ?? '',
    /** 칸에 묶인 설명 — 화면 낭독기가 읽는 차례대로 */
    described: (label: string) => (input(label)!.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => document.getElementById(id)!.textContent).join(' | '),
    alert: () => document.querySelector('[role="alert"]')?.textContent,
    click: async (label: string) => { await act(async () => button(label)!.click()); await flush(); },
    type: async (label: string, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(input(label)!, value);
        input(label)!.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    cleanup: async () => { await act(async () => root.unmount()); globalThis.fetch = originalFetch; dom.window.close(); },
  };
}

test('비밀번호가 있는 계정은 종전대로 현재 비밀번호를 묻는다', async () => {
  const h = await mount(options(true), [saved]);
  try {
    // 서버가 저장할 때 보는 규칙과 특수문자로 세는 글자를 모두 미리 알리고, 화면 낭독기에는 새 비밀번호 칸의 설명으로 읽힌다
    for (const rule of ['8자 이상', '대문자', '소문자', '숫자', '특수문자', PASSWORD_SYMBOLS]) assert.ok(h.described(t.new).includes(rule), rule);
    assert.ok(h.link(t.verify) === undefined);
    await h.type(t.new, NEW);
    await h.type(t.confirm, NEW);
    assert.equal(h.button(CHANGE)!.disabled, true, '현재 비밀번호가 비면 보낼 수 없다');
    await h.type(t.current, 'Old@12345');
    await h.click(CHANGE);
    assert.deepEqual(h.sent, [{ currentPassword: 'Old@12345', newPassword: NEW }]);
    assert.equal(document.querySelector('[role="status"]')!.textContent, t.changed);
    assert.equal(h.input(t.new)!.value, '');
  } finally { await h.cleanup(); }
});

test('비밀번호가 확인되지 않으면 소셜 로그인으로 보내고, 끝나면 이 화면으로 돌아온다', async () => {
  const h = await mount(options(false));
  try {
    assert.equal(document.querySelectorAll('input').length, 0, '확인하기 전에는 입력 칸이 없다');
    assert.ok(h.text().includes(t.verifyHint));
    assert.equal(h.link(t.verify)!.getAttribute('href'), `/login?next=${encodeURIComponent('/settings?tab=security')}`);
  } finally { await h.cleanup(); }
});

test('확인되지 않을 뿐 비밀번호를 아는 사람은 현재 비밀번호로 바꿀 수 있다', async () => {
  const h = await mount(options(false), [saved]);
  try {
    await h.click(t.useCurrent);
    await h.type(t.current, 'Old@12345');
    await h.type(t.new, NEW);
    await h.type(t.confirm, NEW);
    await h.click(CHANGE);
    assert.deepEqual(h.sent, [{ currentPassword: 'Old@12345', newPassword: NEW }]);
  } finally { await h.cleanup(); }
});

test('방금 소셜 로그인했으면 새 비밀번호만 묻고, 정한 뒤에는 현재 비밀번호를 묻는 화면이 된다', async () => {
  const h = await mount(options(false, true), [saved]);
  try {
    assert.ok(h.input(t.current) === null);
    assert.ok(h.text().includes(t.verified));
    await h.type(t.new, NEW);
    await h.type(t.confirm, `${NEW}x`);
    await h.click(t.set);
    assert.deepEqual([h.alert(), h.sent.length], [t.mismatch, 0]);
    await h.type(t.confirm, NEW);
    await h.click(t.set);
    assert.deepEqual(h.sent, [{ newPassword: NEW }], '현재 비밀번호 칸을 보내지 않는다');
    assert.equal(document.querySelector('[role="status"]')!.textContent, t.changed);
    assert.ok(h.input(t.current));
    assert.equal(h.gets(), 1);
  } finally { await h.cleanup(); }
});

test('저장할 때 확인이 만료됐으면 다시 확인하게 하고, 비밀번호가 생겼으면 현재 비밀번호를 묻는다', async () => {
  for (const [code, message, after] of [
    ['REAUTH_REQUIRED', t.verifyExpired, (h: Awaited<ReturnType<typeof mount>>) => h.link(t.verify)],
    ['PASSWORD_REQUIRED', t.currentRequired, (h: Awaited<ReturnType<typeof mount>>) => h.input(t.current)],
  ] as const) {
    const h = await mount(options(false, true), [fail(403, code)]);
    try {
      await h.type(t.new, NEW);
      await h.type(t.confirm, NEW);
      await h.click(t.set);
      assert.equal(h.alert(), message, code);
      assert.ok(after(h), code);
    } finally { await h.cleanup(); }
  }
});

test('수단을 알아내지 못하면 종전 화면이다 — 다른 거절은 서버 문구를 보인다', async () => {
  const h = await mount(fail(500, 'INTERNAL_ERROR'), [fail(400, 'BAD_REQUEST', '최근에 쓴 비밀번호입니다')]);
  try {
    assert.ok(h.input(t.current));
    await h.type(t.current, 'Old@12345');
    await h.type(t.new, NEW);
    await h.type(t.confirm, NEW);
    await h.click(CHANGE);
    assert.equal(h.alert(), '최근에 쓴 비밀번호입니다');
  } finally { await h.cleanup(); }
});

test('규칙에 어긋난 새 비밀번호는 보내지 않고, 무엇이 모자란지 칸 옆에 알린다', async () => {
  const h = await mount(options(true), [saved]);
  const submit = async (password: string) => {
    await h.type(t.new, password);
    await h.type(t.confirm, password);
    await h.click(CHANGE);
  };
  try {
    await h.type(t.current, 'Old@12345');
    for (const [password, needs] of [
      ['Abcdefg1~', '특수문자'], ['Abcdefg1€', '특수문자'], ['Äbcdefg1!', '대문자'], ['abc', '8자 이상, 대문자, 숫자 및 특수문자'],
    ]) {
      await submit(password);
      const said = `비밀번호에 필요한 것: ${needs}.`;
      assert.equal(h.alert(), said, password);
      // 오류를 먼저, 도움말을 그다음에 읽는다
      assert.ok(h.described(t.new).startsWith(`${said} | 8자 이상`), h.described(t.new));
      assert.equal(h.input(t.new)!.getAttribute('aria-invalid'), 'true');
    }
    assert.deepEqual(h.sent, []);

    await h.type(t.new, NEW);
    assert.equal(h.alert(), undefined);
    await submit(NEW);
    assert.deepEqual(h.sent, [{ currentPassword: 'Old@12345', newPassword: NEW }]);
    assert.ok(h.text().includes(t.changed));
  } finally { await h.cleanup(); }
});
