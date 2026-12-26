/**
 * 소셜 첫 가입 확인 화면 — 나이와 약관 동의를 받아야 계정이 된다. 화면이 보내는 것은 생년월일과 동의뿐이고, 마치면 서버가 준 주소로 간다.
 */
import { fail, mount, ok, type Call, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import SocialSignupPage from '../../apps/web/app/register/social/page';
import { rememberReturnPath, takeReturnPath } from '../../apps/web/lib/login-return';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(join(process.cwd(), `apps/web/messages/${l}.json`), 'utf8'))]));
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, bfcacheId: 'social' };
const API = '/api/auth/oauth/signup';
const PENDING = { id: 'pending-1', provider: 'google', email: 'new@example.com' };

const open = (routes: Routes, locale: (typeof LOCALES)[number] = 'ko', query = ''): Promise<View> => mount(
  <AppRouterContext.Provider value={router as never}>
    <QueryClientProvider client={new QueryClient()}><SocialSignupPage /></QueryClientProvider>
  </AppRouterContext.Provider>,
  { [`GET ${API}`]: () => ok(PENDING), ...routes },
  { locale, messages: messages[locale], url: `http://localhost/register/social${query}` },
);
const settle = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); });
const text = (v: View) => v.window.document.body.textContent ?? '';

async function fill(v: View, { date = '1990-01-01', agree = 2 } = {}) {
  const doc = v.window.document;
  await act(async () => {
    const input = doc.querySelector<HTMLInputElement>('input[type="date"]')!;
    Object.getOwnPropertyDescriptor((v.window as unknown as typeof globalThis).HTMLInputElement.prototype, 'value')!.set!.call(input, date);
    input.dispatchEvent(new (v.window as unknown as typeof globalThis).Event('input', { bubbles: true }));
    [...doc.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].slice(0, agree).forEach((box) => box.click());
  });
  await act(async () => { doc.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(); });
  await settle();
}

for (const locale of LOCALES) {
  test(`${locale}: 어느 계정으로 가입하는지 보이고, 동의 두 칸은 비어 있다`, async () => {
    const v = await open({}, locale);
    try {
      await settle();
      const { title, subtitle } = messages[locale].auth.socialSignup;
      assert.ok(text(v).includes(title));
      assert.ok(text(v).includes(subtitle.replace('{provider}', 'Google')));
      assert.ok(text(v).includes(PENDING.email));
      const boxes = [...v.window.document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
      assert.deepEqual(boxes.map((b) => b.checked), [false, false]);
    } finally { await v.cleanup(); }
  });
}

test('가입하면 생년월일·동의·화면 언어만 보내고 서버가 준 주소로 간다', async () => {
  const sent: Call[] = [];
  const v = await open({ [`POST ${API}`]: (call) => { sent.push(call); return ok({ next: 'http://localhost/register/social#next' }); } }, 'de');
  try {
    await settle();
    await fill(v);
    assert.deepEqual(sent.map((c) => c.body), [{ id: 'pending-1', birthDate: '1990-01-01', agreedToTerms: true, agreedToPrivacy: true, consentLocale: 'de' }]);
    assert.equal(v.window.location.hash, '#next');
  } finally { await v.cleanup(); }
});

test('하나라도 동의하지 않으면 보내지 않고 알린다', async () => {
  const sent: Call[] = [];
  const v = await open({ [`POST ${API}`]: (call) => { sent.push(call); return ok({ next: '#' }); } });
  try {
    await settle();
    await fill(v, { agree: 1 });
    assert.equal(sent.length, 0);
    assert.ok(text(v).includes(messages.ko.auth.register.agreementRequired));
  } finally { await v.cleanup(); }
});

test('나이 때문에 거절되면 생년월일 칸에 까닭이 나오고 고쳐 다시 낼 수 있다', async () => {
  const v = await open({ [`POST ${API}`]: () => fail(400, 'BAD_REQUEST', '거절', { reason: 'MINIMUM_AGE_REQUIRED', minAge: 14 }) }, 'en');
  try {
    await settle();
    await fill(v, { date: '2020-01-01' });
    const input = v.window.document.querySelector('input[type="date"]')!;
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.match(text(v), /14 or older/);
    assert.equal(v.window.document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, false);
  } finally { await v.cleanup(); }
});

test('회원번호로만 온 카카오 계정은 이메일 줄이 없다', async () => {
  const v = await open({ [`GET ${API}`]: () => ok({ id: 'k', provider: 'kakao', email: null }) });
  try {
    await settle();
    assert.ok(text(v).includes('Kakao'));
    assert.equal(text(v).includes('@'), false);
  } finally { await v.cleanup(); }
});

for (const [name, status, message] of [
  ['같은 서비스의 다른 로그인이 이미 있으면', 409, messages.de.auth.login.oauthAccountConflict],
  ['서버 오류면', 500, messages.de.auth.register.registerFailed],
] as Array<[string, number, string]>) {
  test(`${name} 화면 언어로 알리고 다시 낼 수 있다`, async () => {
    const v = await open({ [`POST ${API}`]: () => fail(status, 'X', '서버의 한국어 글') }, 'de');
    try {
      await settle();
      await fill(v);
      assert.ok(text(v).includes(message));
      assert.equal(text(v).includes('서버의 한국어 글'), false);
      assert.equal(v.window.document.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled, false);
    } finally { await v.cleanup(); }
  });
}

test('읽지 못한 것을 만료라고 하지 않는다', async () => {
  const v = await open({ [`GET ${API}`]: () => fail(500, 'X', 'x') });
  try {
    await settle();
    assert.ok(text(v).includes(messages.ko.auth.socialSignup.loadFailed));
    assert.equal(text(v).includes(messages.ko.auth.socialSignup.expired), false);
  } finally { await v.cleanup(); }
});

test('로그인으로 돌아갈 때 시작한 곳을 잃지 않는다 — 앱에서는 창을 닫으면 되므로 링크가 없다', async () => {
  for (const [query, hrefs] of [['', ['/login']], ['?client=bench', ['/login?client=bench']], ['?client=ios', []], ['?client=//evil', ['/login']]] as Array<[string, string[]]>) {
    const v = await open({}, 'ko', query);
    try {
      await settle();
      assert.deepEqual([...v.window.document.querySelectorAll('a[href^="/login"]')].map((a) => a.getAttribute('href')), hrefs, query);
    } finally { await v.cleanup(); }
  }
});

test('가입 확인 화면을 거쳐도 돌아갈 화면을 잃지 않는다', async () => {
  const v = await open({});
  try {
    rememberReturnPath('/api-access');
    assert.equal(takeReturnPath(), null);
    v.window.history.replaceState(null, '', '/?auth=callback');
    assert.equal(takeReturnPath(), '/api-access');
    assert.equal(takeReturnPath(), null);
  } finally { await v.cleanup(); }
});

for (const [name, routes] of [
  ['열 때 이미 지났으면', { [`GET ${API}`]: () => fail(404, 'NOT_FOUND', '없음') }],
  ['내는 사이에 지났으면', { [`POST ${API}`]: () => fail(404, 'NOT_FOUND', '없음') }],
] as Array<[string, Routes]>) {
  test(`가입 확인 시간이 ${name} 다시 로그인하도록 안내한다`, async () => {
    const v = await open(routes);
    try {
      await settle();
      if (v.window.document.querySelector('form')) await fill(v);
      assert.ok(text(v).includes(messages.ko.auth.socialSignup.expired));
      assert.ok(v.window.document.querySelector('form') === null);
      assert.equal(v.window.document.querySelector('a[href="/login"]')?.textContent, messages.ko.auth.socialSignup.backToLogin);
    } finally { await v.cleanup(); }
  });
}
