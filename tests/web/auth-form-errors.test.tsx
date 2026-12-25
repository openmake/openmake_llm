/**
 * 로그인 · 가입 · 첫 실행 설정 · 비밀번호 변경이 거절됐을 때 — 까닭을 화면 언어로, 칸 하나의 일이면 그 칸 옆에 적는다.
 */
import { fail, mount, ok, type View } from './install-harness';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import LoginPage from '../../apps/web/app/login/page';
import RegisterPage from '../../apps/web/app/register/page';
import { PASSWORD_SYMBOLS } from '../../apps/web/lib/password-rules';
import SetupPage from '../../apps/web/app/setup/page';
import { PasswordForm } from '../../apps/web/components/settings/password-form';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
type Locale = (typeof LOCALES)[number];
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(join(process.cwd(), `apps/web/messages/${l}.json`), 'utf8'))]));
const HANGUL = /[가-힣]/;
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, bfcacheId: 'auth' };

const SCREENS = {
  login: { page: <LoginPage />, post: 'POST /api/auth/login', inputs: ['email', 'password'] },
  register: { page: <RegisterPage />, post: 'POST /api/auth/register', inputs: ['username', 'email', 'password', 'birthDate'] },
  setup: { page: <SetupPage />, post: 'POST /api/setup', inputs: ['adminEmail', 'adminPassword', 'confirm', 'llmBaseUrl', 'llmApiKey'] },
  password: { page: <PasswordForm />, post: 'PUT /api/auth/password', inputs: ['currentPassword', 'newPassword', 'confirm'] },
} as const satisfies Record<string, { page: ReactNode; post: string; inputs: readonly string[] }>;
type Screen = keyof typeof SCREENS;

/** 화면의 입력을 채워 보내고, 거절된 뒤의 글을 읽는다. `edited` 를 주면 그 칸을 고친 뒤에 읽는다 */
async function refusedOn(screen: Screen, locale: Locale, refusal: () => Response, edited?: string) {
  const { page, post, inputs } = SCREENS[screen];
  const v: View = await mount(
    <AppRouterContext.Provider value={router as never}>
      <QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>
    </AppRouterContext.Provider>,
    {
      'GET /api/setup/status': () => ok({ setupNeeded: screen === 'setup' }),
      'GET /api/auth/providers': () => ok({ providers: [] }),
      'GET /api/auth/password': () => ok({ currentPasswordRequired: true, recentOAuthLogin: false }),
      [post]: refusal,
    },
    { locale, messages: messages[locale], url: `http://localhost/${screen}` },
  );
  try {
    const doc = v.window.document;
    await v.until(() => doc.querySelector('input') !== null, '입력 칸');
    const elements = [...doc.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"])')];
    assert.equal(elements.length, inputs.length);
    const values: Record<string, string> = { text: 'x', email: 'u@example.com', password: 'pw-1234A', date: '2000-01-01', url: '' };
    for (const el of elements) await v.type(el, values[el.type]!);
    for (const box of doc.querySelectorAll('input[type="checkbox"]')) await v.click(box);
    const submit = doc.querySelector('button[type="submit"]') ?? [...doc.querySelectorAll('button')].at(-1)!;
    await v.click(submit);
    await v.until(() => doc.querySelector('[role="alert"]') !== null, '거절 안내');
    if (edited) await v.type(elements[(inputs as readonly string[]).indexOf(edited)]!, 'u2@example.com');
    assert.deepEqual(v.intlErrors, []);

    const beside: Record<string, string> = {};
    for (const [i, el] of elements.entries()) {
      const notes = (el.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean).map((id) => doc.getElementById(id)!);
      const error = notes.find((n) => n.getAttribute('role') === 'alert');
      assert.equal(el.getAttribute('aria-invalid'), error ? 'true' : null, `${inputs[i]} 의 aria-invalid`);
      if (error) beside[inputs[i]!] = error.textContent!;
    }
    const placed = new Set(Object.values(beside));
    const above = [...doc.querySelectorAll('[role="alert"]')].map((n) => n.textContent!).filter((x) => !placed.has(x));
    return { above, beside };
  } finally {
    await v.cleanup();
  }
}

const because = (status: number, code: string, message: string, reason: string, details: object = {}) => () => fail(status, code, message, { reason, ...details });
const invalid = (...fields: object[]) => because(400, 'BAD_REQUEST', 'password: 새 비밀번호는 8자 이상이어야 합니다', 'INVALID_FIELDS', { fields });

test('틀린 이메일이나 비밀번호는 양식 위에 적는다 — 한국어 화면은 서버의 글이다', async () => {
  const wrong = because(401, 'UNAUTHORIZED', '이메일 또는 비밀번호가 올바르지 않습니다', 'INVALID_CREDENTIALS');
  assert.deepEqual(await refusedOn('login', 'en', wrong), { above: ['The email or password is incorrect.'], beside: {} });
  assert.deepEqual(await refusedOn('login', 'ko', wrong), { above: ['이메일 또는 비밀번호가 올바르지 않습니다'], beside: {} });
});

test('너무 자주 시도했으면 남은 시간을 화면 언어로 붙인다', async () => {
  const often = (retryAfter?: number) => because(429, 'RATE_LIMITED', '로그인 시도가 너무 많습니다.', 'TOO_MANY_REQUESTS', { retryAfter });
  const above = async (locale: Locale, seconds?: number) => (await refusedOn('login', locale, often(seconds))).above[0];
  const said = 'There were too many requests in a short time.';
  assert.equal(await above('en', 1), `${said} (You can try again in about 1 second.)`);
  assert.equal(await above('en', 60), `${said} (You can try again in about 1 minute.)`);
  assert.equal(await above('en', 61), `${said} (You can try again in about 2 minutes.)`);
  assert.equal(await above('en', 5400), `${said} (You can try again in about 90 minutes.)`);
  assert.equal(await above('en', 20 * 3600), `${said} (You can try again in about 20 hours.)`);
  assert.equal(await above('en', 12 * 86_400), `${said} (You can try again in about 12 days.)`);
  assert.equal(await above('en'), said);
  assert.equal(await above('ko', 180), '로그인 시도가 너무 많습니다. (약 3분 뒤에 다시 시도할 수 있어요)');
});

test('가입: 비밀번호 칸은 새 비밀번호라고 알려 비밀번호 관리자가 저장된 것을 채우지 않게 한다', async () => {
  const v = await mount(
    <AppRouterContext.Provider value={router as never}><QueryClientProvider client={new QueryClient()}><RegisterPage /></QueryClientProvider></AppRouterContext.Provider>,
    { 'GET /api/setup/status': () => ok({ setupNeeded: false }), 'GET /api/auth/providers': () => ok({ providers: [] }) },
  );
  try { assert.equal(v.window.document.querySelector('input[type="password"]')!.getAttribute('autocomplete'), 'new-password'); } finally { await v.cleanup(); }
});

test('가입: 칸 하나의 일은 그 칸 옆에 적고 위에는 적지 않는다', async () => {
  const taken = because(409, 'CONFLICT', '이미 등록된 이메일입니다', 'EMAIL_ALREADY_REGISTERED');
  assert.deepEqual(await refusedOn('register', 'en', taken), { above: [], beside: { email: 'An account with this email already exists. Sign in or use a different email.' } });
  assert.deepEqual(await refusedOn('register', 'ko', taken), { above: [], beside: { email: '이미 등록된 이메일입니다' } });
  const weak = because(400, 'BAD_REQUEST', '대문자를 1개 이상 포함해야 합니다, 숫자를 1개 이상 포함해야 합니다', 'PASSWORD_POLICY', { rules: ['uppercase', 'digit', 'later'], minLength: 8 });
  assert.deepEqual(await refusedOn('register', 'en', weak), { above: [], beside: { password: 'The password needs an uppercase letter and a number.' } });
  const young = because(400, 'BAD_REQUEST', '14세 미만 가입 시 법정대리인 이메일이 필요합니다', 'GUARDIAN_EMAIL_REQUIRED', { minAge: 14 });
  assert.deepEqual(await refusedOn('register', 'en', young), { above: [], beside: { birthDate: "If you're under 14, you need a parent or guardian's email to sign up." } });
});

test('가입: 형식이 틀린 값은 저마다 제 칸 옆에, 양식에 없는 값은 위에 적는다', async () => {
  const several = invalid(
    { field: 'username', issue: 'too_small', minimum: 3 }, { field: 'email', issue: 'invalid_format' },
    { field: 'password', issue: 'too_small', minimum: 8 }, { field: 'password', issue: 'invalid_format' }, { field: 'birthDate', issue: 'invalid_format' },
  );
  assert.deepEqual(await refusedOn('register', 'en', several), { above: [], beside: {
    username: 'Use at least 3 characters.', email: 'Enter a valid email address.', password: 'Use at least 8 characters.', birthDate: 'Choose the date again.',
  } });
  // 서버의 글은 값들의 지적을 이어 붙인 한 줄이라, 칸 옆의 글은 한국어도 웹의 문구다
  assert.equal((await refusedOn('register', 'ko', several)).beside.password, '8자 이상 입력해 주세요.');
  assert.deepEqual(
    await refusedOn('register', 'en', invalid({ field: 'username', issue: 'custom' }, { field: 'consentLocale', issue: 'too_big', maximum: 10 })),
    { above: ['Check these values: name and other values.'], beside: { username: "This value can't be used. Enter something else." } },
  );
  // 모르는 이름은 서버가 부르는 이름이라 사람이 읽을 말이 아니다
  assert.deepEqual(await refusedOn('register', 'de', invalid({ field: 'consentLocale', issue: 'too_big', maximum: 10 })), { above: [messages.de.serverErrors.codes.INVALID_FIELDS.match(/none \{([^}]*)\}/)![1]], beside: {} });
  assert.deepEqual(await refusedOn('register', 'en', invalid()), { above: ["Some of the values you entered aren't valid."], beside: {} });
});

test('서버만 까닭을 아는 지적이면 칸 옆의 글로 뭉뚱그리지 않고 서버의 글도 위에 남긴다', async () => {
  const said = 'username: 사용자명에 HTML 태그 형태의 입력은 허용되지 않습니다';
  const refusal = (...fields: object[]) => because(400, 'BAD_REQUEST', said, 'INVALID_FIELDS', { fields });
  const custom = { field: 'username', issue: 'custom' };
  const { text } = messages.ko.serverErrors.field.format;
  assert.deepEqual(await refusedOn('register', 'ko', refusal(custom)), { above: [said], beside: { username: text } });
  // 아는 지적과 섞여 와도 남긴다. 한 칸에 둘이면 칸 옆에는 고칠 수 있는 말을 적는다
  assert.deepEqual(await refusedOn('register', 'ko', refusal({ field: 'email', issue: 'invalid_format' }, custom)), { above: [said], beside: { username: text, email: '올바른 이메일 주소를 입력해 주세요.' } });
  assert.deepEqual(await refusedOn('register', 'ko', refusal(custom, { field: 'username', issue: 'too_small', minimum: 3 })), { above: [said], beside: { username: '3자 이상 입력해 주세요.' } });
  // 갈래가 없는 칸의 형식과, 한계를 알려 주지 않은 길이도 칸 옆의 글로는 다 말하지 못한다
  for (const vague of [{ field: 'username', issue: 'invalid_format' }, { field: 'username', issue: 'too_small' }, { field: 'username', issue: 'too_big' }]) {
    assert.deepEqual(await refusedOn('register', 'ko', refusal(vague)), { above: [said], beside: { username: text } }, vague.issue);
  }
});

test('틀린 값이 다른 까닭과 함께 오면 그 까닭을 위에 남긴다', async () => {
  const fields = [{ field: 'email', issue: 'invalid_format' }];
  const beside = { email: 'Enter a valid email address.' };
  assert.deepEqual(await refusedOn('register', 'en', because(400, 'BAD_REQUEST', '원문', 'CURRENT_PASSWORD_INCORRECT', { fields })), { above: ['The current password is incorrect.'], beside });
  assert.deepEqual(await refusedOn('register', 'en', because(400, 'BAD_REQUEST', '서버의 글입니다', 'LATER_REASON', { fields })), { above: ['서버의 글입니다'], beside });
});

test('칸의 오류는 그 칸을 고치면 사라지고 다른 칸의 것은 남는다', async () => {
  const both = (...names: string[]) => invalid(...names.map((field) => ({ field, issue: 'too_small', minimum: 1 })));
  for (const [screen, ...names] of [['login', 'email', 'password'], ['register', 'username', 'email', 'password', 'birthDate'], ['setup', 'adminEmail', 'adminPassword', 'llmBaseUrl', 'llmApiKey'], ['password', 'currentPassword', 'newPassword']] as const) {
    for (const edited of names) {
      const { above, beside } = await refusedOn(screen, 'en', both(...names), edited);
      assert.deepEqual([above, Object.keys(beside)], [[], names.filter((n) => n !== edited)], `${screen} ${edited}`);
    }
  }
});

test('첫 실행 설정과 비밀번호 변경도 같은 길이다', async () => {
  assert.deepEqual(
    await refusedOn('setup', 'en', invalid({ field: 'adminEmail', issue: 'invalid_format' }, { field: 'adminPassword', issue: 'invalid_format' }, { field: 'llmApiKey', issue: 'too_big', maximum: 2000 })),
    { above: [], beside: { adminEmail: 'Enter a valid email address.', adminPassword: 'Use at least one uppercase letter, one number, and one symbol.', llmApiKey: 'Use no more than 2,000 characters.' } },
  );
  const old = because(401, 'UNAUTHORIZED', '현재 비밀번호가 올바르지 않습니다', 'CURRENT_PASSWORD_INCORRECT');
  assert.deepEqual(await refusedOn('password', 'en', old), { above: [], beside: { currentPassword: 'The current password is incorrect.' } });
  const weak = because(400, 'BAD_REQUEST', '특수문자를 1개 이상 포함해야 합니다', 'PASSWORD_POLICY', { rules: ['length', 'special'], minLength: 8 });
  assert.deepEqual(await refusedOn('password', 'en', weak), { above: [], beside: { newPassword: 'The password needs at least 8 characters and a symbol.' } });
  assert.deepEqual(await refusedOn('password', 'en', invalid({ field: 'newPassword', issue: 'too_small', minimum: 1 })), { above: [], beside: { newPassword: 'Fill in this field.' } });
});

test('까닭을 주지 않는 서버와 모르는 까닭이면 서버의 글을 양식 위에 보인다', async () => {
  for (const refusal of [() => fail(400, 'BAD_REQUEST', '서버의 글입니다'), because(400, 'BAD_REQUEST', '서버의 글입니다', 'LATER_REASON'), () => fail(400, 'BAD_REQUEST', '서버의 글입니다', ['x'])]) {
    for (const screen of ['login', 'register', 'setup', 'password'] as const) assert.deepEqual(await refusedOn(screen, 'en', refusal), { above: ['서버의 글입니다'], beside: {} }, screen);
  }
});

test('다섯 언어 모두 — 한국어 아닌 화면에 한국어가 남지 않는다', async () => {
  for (const locale of LOCALES) {
    for (const refusal of [
      because(400, 'BAD_REQUEST', '대문자를 1개 이상 포함해야 합니다', 'PASSWORD_POLICY', { rules: ['length', 'uppercase', 'lowercase', 'digit', 'special'], minLength: 8 }),
      invalid({ field: 'username', issue: 'too_big', maximum: 50 }, { field: 'email', issue: 'invalid_format' }, { field: 'password', issue: 'too_small', minimum: 8 }, { field: 'birthDate', issue: 'invalid_format' }),
    ]) {
      const { above, beside } = await refusedOn('register', locale, refusal);
      assert.deepEqual(above, []);
      for (const [field, text] of Object.entries(beside)) assert.equal(HANGUL.test(text), locale === 'ko', `${locale} ${field}: ${text}`);
    }
  }
});

test('가입: 비밀번호의 규칙을 미리 알리고, 어긋나면 보내지 않고 칸 옆에 알린다', async () => {
  for (const [locale, said] of [['ko', '비밀번호에 필요한 것: 특수문자.'], ['en', 'The password needs a symbol.'], ['ja', 'パスワードには記号が必要です。'], ['zh', '密码需要特殊字符。'], ['de', 'Das Passwort braucht ein Sonderzeichen.']] as const) {
    const v: View = await mount(
      <AppRouterContext.Provider value={router as never}><RegisterPage /></AppRouterContext.Provider>,
      { 'POST /api/auth/register': () => ok({}) },
      { locale, messages: messages[locale], url: 'http://localhost/register' },
    );
    try {
      const doc = v.window.document;
      const field = (type: string) => doc.querySelector<HTMLInputElement>(`input[type="${type}"]`)!;
      const notes = () => field('password').getAttribute('aria-describedby')!.split(' ').map((id) => doc.getElementById(id)!.textContent!);
      const sent = () => v.calls.filter((c) => c.path === '/api/auth/register').length;
      const hint = messages[locale].settings.password.newHint.replace('{symbols}', PASSWORD_SYMBOLS);
      assert.deepEqual(notes(), [hint]);

      for (const [type, value] of [['text', 'mina'], ['email', 'u@example.com'], ['password', 'Abcdefg1~'], ['date', '2000-01-01']] as const) await v.type(field(type), value);
      for (const box of doc.querySelectorAll('input[type="checkbox"]')) await v.click(box);
      await v.click(doc.querySelector('button[type="submit"]')!);
      await v.until(() => doc.querySelector('[role="alert"]') !== null, '칸 옆의 글');
      assert.deepEqual([notes(), sent()], [[said, hint], 0], locale);

      await v.type(field('password'), 'Abcdefg1?');
      assert.deepEqual(notes(), [hint]);
      await v.click(doc.querySelector('button[type="submit"]')!);
      await v.until(() => sent() === 1, '규칙에 맞으면 보낸다');
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});
