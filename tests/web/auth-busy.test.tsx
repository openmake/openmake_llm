/**
 * 로그인 확인(`/api/auth/me`)이 429 를 받으면 손님인지 로그인한 사람인지 모르는 것이다 — 손님이라거나 권한이 없다고 말하지 않고,
 * 서버가 알려 준 시간 뒤에 다시 물어 그대로 이어 간다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type View } from './install-harness';
import { frame } from './rsi-fixtures';
import SettingsScreen from '../../apps/web/app/(workspace)/settings/settings-screen';
import { AdminGuard } from '../../apps/web/components/admin-guard';
import { Composer } from '../../apps/web/components/chat/composer';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { InstallPage } from '../../apps/web/components/install/install-page';
import { AccountMenu } from '../../apps/web/components/sidebar/account-menu';
import { syncAuthFromServer } from '../../apps/web/lib/auth-sync';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { useAppStore } from '../../apps/web/lib/store';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const ME = 'GET /api/auth/me';
const ADMIN = { id: '7', email: 'name@example.com', username: 'a', role: 'admin' };
const busy = (retryAfter?: number) => fail(429, 'RATE_LIMITED', '요청이 너무 많습니다.', { reason: 'TOO_MANY_REQUESTS', ...(retryAfter === undefined ? {} : { retryAfter }) });
const Menu = ({ compact = false }: { compact?: boolean }) => <AccountMenu user={useAppStore((s) => s.auth.currentUser)} size="rail" compact={compact} onLogout={() => {}} />;
const Admin = () => <AdminGuard><p>관리자 화면</p></AdminGuard>;

/** 다시 묻기로 한 것을 붙잡는다 — 몇 ms 뒤인지 보고, 때가 된 것으로 친다. 다른 타이머는 그대로 둔다 */
async function holdingRetry(run: (retry: { ms: () => number | undefined; fire: () => Promise<void> }) => Promise<void>) {
  const timing = CLIENT_TIMING as { AUTH_SYNC_RETRY_BASE_MS: number; AUTH_SYNC_RETRY_MAX_MS: number };
  const before = { base: timing.AUTH_SYNC_RETRY_BASE_MS, max: timing.AUTH_SYNC_RETRY_MAX_MS };
  // 시험의 다른 기다림과 섞이지 않는 값
  timing.AUTH_SYNC_RETRY_BASE_MS = 70_001;
  timing.AUTH_SYNC_RETRY_MAX_MS = 70_001;
  const real = globalThis.setTimeout;
  let held: { ms: number; run: () => void } | null = null;
  globalThis.setTimeout = ((f: () => void, ms = 0, ...rest: unknown[]) => (ms > 60_000 ? (held = { ms, run: f }, 0) : (real as (...a: unknown[]) => unknown)(f, ms, ...rest))) as typeof setTimeout;
  try {
    await run({ ms: () => held?.ms, fire: async () => { const go = held!; held = null; await act(async () => { go.run(); }); } });
  } finally {
    globalThis.setTimeout = real;
    timing.AUTH_SYNC_RETRY_BASE_MS = before.base;
    timing.AUTH_SYNC_RETRY_MAX_MS = before.max;
  }
}
const unknown = () => useAppStore.setState({ auth: { currentUser: null, isGuestMode: true }, authBusy: false });
const sync = () => act(async () => { await syncAuthFromServer(); });
/** 모듈에 남은 횟수와 예약을 처음으로 — 서버가 답하면 그렇게 된다 */
const settle = async (answer: { me: () => Response }) => { answer.me = () => ok({ user: null }); await sync(); assert.equal(useAppStore.getState().authBusy, false); };

test('429 면 손님이라거나 권한이 없다고 하지 않고, 서버가 알려 준 시간 뒤에 다시 물어 관리자 화면으로 이어 간다', async () => {
  await holdingRetry(async (retry) => {
    unknown();
    const answer = { me: () => busy(120) };
    const v = await mount(frame(<><Menu /><Admin /></>), { [ME]: () => answer.me() });
    const asked = () => v.calls.filter((c) => c.path === '/api/auth/me').length;
    try {
      assert.ok(v.text().includes(ko.admin.guard.denied), '묻기 전 — 손님');
      await sync();
      assert.ok(v.text().includes(ko.authBusy.title) && v.text().includes(ko.authBusy.note), v.text());
      for (const wrong of [ko.sidebar.guest, ko.sidebar.notLoggedIn, ko.admin.guard.denied]) assert.ok(!v.text().includes(wrong), wrong);
      assert.equal(retry.ms(), 120_000);
      assert.equal(asked(), 1);
      // 아직 막혀 있으면 새로 알려 준 만큼 또 기다린다
      answer.me = () => busy(90);
      await retry.fire();
      await v.until(() => asked() === 2 && retry.ms() === 90_000, '두 번째');
      assert.ok(v.text().includes(ko.authBusy.note));
      answer.me = () => ok({ user: ADMIN });
      await retry.fire();
      await v.until(() => v.text().includes('관리자 화면'), '이어 감');
      assert.ok(!v.text().includes(ko.authBusy.note));
      assert.equal(retry.ms(), undefined, '더 묻지 않는다');
    } finally { unknown(); await settle(answer); await v.cleanup(); }
  });
});

test('이미 아는 사람은 429 를 받아도 그대로다. 그 뒤 로그아웃하면 확인 중이 아니라 손님이다', async () => {
  await holdingRetry(async (retry) => {
    unknown();
    const answer = { me: () => ok({ user: ADMIN }) };
    const v = await mount(frame(<><Menu /><Admin /></>), { [ME]: () => answer.me() });
    try {
      await sync();
      answer.me = () => busy(120);
      await sync();
      assert.ok(v.text().includes('관리자 화면') && !v.text().includes(ko.authBusy.note));
      assert.equal(useAppStore.getState().auth.currentUser?.id, '7');
      assert.equal(retry.ms(), 120_000);
      await act(async () => { useAppStore.getState().setAuth({ currentUser: null, isGuestMode: true }); });
      assert.ok(v.text().includes(ko.sidebar.notLoggedIn) && !v.text().includes(ko.authBusy.note));
    } finally { unknown(); await settle(answer); await v.cleanup(); }
  });
});

test('다시 묻는 때: 알려 준 시간이 너무 길면 상한까지, 없으면 종전 간격으로. 더 묻지 않기로 하면 확인한다고 하지 않는다', async () => {
  await holdingRetry(async (retry) => {
    unknown();
    const answer = { me: () => busy(10_000_000) };
    const v = await mount(frame(<Menu />), { [ME]: () => answer.me() });
    const timing = CLIENT_TIMING as { AUTH_SYNC_RETRY_LIMIT: number };
    const limit = timing.AUTH_SYNC_RETRY_LIMIT;
    try {
      await sync();
      assert.equal(retry.ms(), CLIENT_TIMING.AUTH_SYNC_BUSY_MAX_MS);
      answer.me = () => busy();
      await sync();
      assert.equal(retry.ms(), 70_001);
      // 확인을 기다리는 동안의 서버 오류는 여전히 모르는 것이다
      answer.me = () => fail(503, 'INTERNAL', 'x');
      await sync();
      assert.ok(v.text().includes(ko.authBusy.note));
      timing.AUTH_SYNC_RETRY_LIMIT = 0;
      await sync();
      assert.ok(v.text().includes(ko.sidebar.notLoggedIn), '횟수를 다 썼다');
      answer.me = () => busy();
      await sync();
      assert.ok(v.text().includes(ko.sidebar.notLoggedIn), '알려 준 시간도 없다');
      answer.me = () => busy(120);
      await sync();
      assert.ok(v.text().includes(ko.authBusy.note), '알려 준 시간이 있으면 횟수와 관계없이 다시 묻는다');
      answer.me = () => ok({ user: null });
      await sync();
      assert.ok(v.text().includes(ko.sidebar.notLoggedIn), '손님이라고 답했다');
      answer.me = () => busy(120);
      await sync();
      answer.me = () => fail(401, 'UNAUTHORIZED', 'x');
      await sync();
      assert.ok(v.text().includes(ko.sidebar.notLoggedIn), '401 은 손님이라는 답이다');
    } finally { timing.AUTH_SYNC_RETRY_LIMIT = limit; unknown(); await settle(answer); await v.cleanup(); }
  });
});

test('손님이라고 말하던 자리마다 다섯 언어로 확인 중이라고 한다 — 접은 옆줄은 이름표로', async () => {
  const places: Array<[string, React.ReactNode, (m: typeof ko) => string]> = [
    ['옆줄', <Menu key="m" />, (m) => m.sidebar.notLoggedIn],
    ['관리자', <Admin key="a" />, (m) => m.admin.guard.denied],
    ['설치', <InstallPage key="i" />, (m) => m.install.signInFirst],
    ['확장', <ExtensionsWorkspace key="e" />, (m) => m.extensionWorkspace.signIn],
    ['입력창', <Composer key="c" />, (m) => m.settings.guestModelNotice],
    ['설정', <SettingsScreen key="s" />, (m) => m.settings.guestModelNotice],
  ];
  // 설정 화면은 주소를 전역 location 에서 읽는다
  Object.defineProperty(globalThis, 'location', { value: new URL('http://localhost/settings?tab=model'), configurable: true });
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) for (const [name, ui, wrong] of places) {
    const m = messages as unknown as typeof ko;
    unknown();
    const v: View = await mount(frame(ui, { search: 'tab=model' }), { 'GET /api/models': () => ok({ models: [] }), 'GET /api/addons': () => ok({ addons: [] }) }, { locale: locale as 'ko', messages });
    try {
      await v.until(() => v.text().includes(wrong(m)), `${locale} ${name}: 손님`);
      await act(async () => { useAppStore.getState().setAuthBusy(true); });
      assert.ok(v.text().includes(m.authBusy.note) && !v.text().includes(wrong(m)), `${locale} ${name}: ${v.text().slice(0, 200)}`);
      assert.deepEqual(v.intlErrors, []);
    } finally { unknown(); await v.cleanup(); }
  }
  const v = await mount(frame(<Menu compact />));
  try {
    await act(async () => { useAppStore.getState().setAuthBusy(true); });
    const link = v.window.document.querySelector('a')!;
    assert.equal(link.getAttribute('aria-label'), `${ko.authBusy.title} · ${ko.authBusy.note}`);
    assert.equal(link.getAttribute('href'), '/login', '로그인으로 가는 길은 남는다');
  } finally { unknown(); await v.cleanup(); }
});

test('앞단 프록시의 429 는 본문이 없다 — 머리말의 시간(초·날짜) 뒤에 다시 묻는다', async () => {
  const proxy = (after: string) => new Response('<html>429</html>', { status: 429, headers: { 'Retry-After': after } });
  await holdingRetry(async (retry) => {
    unknown();
    const answer: { me: () => Response } = { me: () => proxy('120') };
    const v = await mount(frame(<Menu />), { [ME]: () => answer.me() });
    try {
      await sync();
      assert.equal(retry.ms(), 120_000);
      assert.ok(v.text().includes(ko.authBusy.note));
      answer.me = () => proxy(new Date(Date.now() + 180_000).toUTCString());
      await sync();
      assert.ok(Math.abs(retry.ms()! - 180_000) < 3_000, String(retry.ms()));
      // 지난 때이거나 읽을 수 없으면 종전 간격
      for (const bad of [new Date(Date.now() - 60_000).toUTCString(), 'soon', '0']) {
        answer.me = () => proxy(bad);
        await sync();
        assert.equal(retry.ms(), 70_001, bad);
      }
      // 본문이 알려 준 것이 먼저다
      answer.me = () => { const r = busy(90); r.headers.set('Retry-After', '300'); return r; };
      await sync();
      assert.equal(retry.ms(), 90_000);
    } finally { unknown(); await settle(answer); await v.cleanup(); }
  });
});

test('429 와 서버 오류는 따로 센다 — 오래 막혀 있던 뒤의 서버 오류도, 서버 오류 뒤의 429 도 다시 묻는다', async () => {
  await holdingRetry(async (retry) => {
    const answer: { me: () => Response } = { me: () => busy(120) };
    const v = await mount(frame(<Menu />), { [ME]: () => answer.me() });
    const down = () => fail(502, 'BAD_GATEWAY', 'x');
    const asks = async (me: () => Response) => { answer.me = me; await retry.fire(); await v.settle(5); return retry.ms(); };
    try {
      unknown();
      await sync();
      for (let i = 0; i <= CLIENT_TIMING.AUTH_SYNC_RETRY_LIMIT; i++) assert.equal(await asks(() => busy(120)), 120_000, `429 ${i}`);
      for (let i = 0; i < CLIENT_TIMING.AUTH_SYNC_RETRY_LIMIT; i++) assert.equal(await asks(down), 70_001, `서버 오류 ${i}`);
      assert.equal(await asks(down), undefined, '서버 오류의 횟수는 그대로 있다');
      answer.me = () => ok({ user: null });
      await sync();
      answer.me = down;
      await sync();
      assert.equal(retry.ms(), 70_001, '답이 온 뒤에는 처음부터');
      for (let i = 1; i < CLIENT_TIMING.AUTH_SYNC_RETRY_LIMIT; i++) await asks(down);
      assert.equal(await asks(() => busy()), 70_001, '서버 오류 뒤의 429');
    } finally { unknown(); await settle(answer); await v.cleanup(); }
  });
});
