/**
 * 확인하지 않은 보안 알림(보안 점검 H-2) — 서버가 적어 둔 값만 띄운다. 주소로는 띄울 수 없고, 닫으면 서버에서도 지운다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { createTranslator } from 'next-intl';
import { AccountProtectionNotice } from '../../apps/web/components/account-protection-notice';
import { ToastHost } from '../../apps/web/components/toast-host';
import { Providers } from '../../apps/web/app/providers';
import { accountProtectionDetail, parseAccountProtectionNotice } from '../../apps/web/lib/account-protection-notice';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { fail, mount, ok, type Routes, type View } from './install-harness';

const NOTICE = {
  at: '2026-12-24T00:00:00.000Z', revokedApiKeys: 2,
  closed: { schedules: 1, triggers: 2, approvals: 4, conversationShares: 1, taskShares: 2, conversationSharePreviews: 5 },
  review: { memories: 3, customInstructions: true, assignedSkills: 2, skills: 4, agents: 1, extensions: 1, taskTemplates: 0 },
};
const DISMISS = 'DELETE /api/users/me/account-protection-notice';

async function view({ url = 'http://localhost/', notice, signedIn = true, extra = {} }: { url?: string; notice?: unknown; signedIn?: boolean; extra?: Routes }): Promise<View> {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  useAppStore.setState({ auth: { currentUser: null, isGuestMode: true }, accountProtection: null });
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <Providers><ToastHost /><AccountProtectionNotice /></Providers>
    </AppRouterContext.Provider>,
    {
      'GET /api/auth/me': () => ok(signedIn ? { user: { id: 7, email: 'name@example.com', username: 'u', role: 'user' }, activeOrganization: null } : { user: null }),
      'GET /api/users/me/preferences': () => ok({ preferences: notice === undefined ? {} : { accountProtectionNotice: notice } }),
      [DISMISS]: () => ok({ dismissed: true }),
      ...extra,
    },
    {
      url,
      beforeRender: (w) => { (w as any).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }); },
    },
  );
}
const shown = (v: View) => [...v.window.document.querySelectorAll<HTMLElement>('[data-toast-tone]')].map((b) => [...b.querySelectorAll('span.block')].map((s) => s.textContent));
const dismissals = (v: View) => v.calls.filter((c) => `${c.method} ${c.path}` === DISMISS).length;
// JSDOM 은 닫힘 애니메이션을 끝내지 않아 토스트 요소가 남는다 — 닫혔는지는 요소가 아니라 알림 상태로 본다
const dismissButton = (v: View) => v.window.document.querySelector(`button[aria-label="${ko.toast.dismiss}"]`)!;

test('주소만으로는 보안 알림을 띄울 수 없다', async () => {
  for (const url of ['http://localhost/?auth=callback&account=reset', 'http://localhost/?account=reset']) {
    const v = await view({ url });
    try {
      await v.settle(50);
      assert.deepEqual(shown(v), [], url);
    } finally { await v.cleanup(); }
  }
});

test('서버가 적어 둔 알림은 어떤 경로로 들어와도 띄우고, 닫으면 서버에서 지운다', async () => {
  const v = await view({ notice: NOTICE });
  try {
    await v.until(() => shown(v).length === 1, '알림');
    assert.deepEqual(shown(v)[0], [
      ko.auth.accountProtection.message,
      '이전 비밀번호와 API 키 2개를 없앴어요. 끄거나 지운 것: 예약 1개, 트리거 2개, 공유 링크 3개. '
        + '대화에 자동으로 들어가니 모르는 내용이 없는지 먼저 확인하세요: 개인 스킬 2개, 맞춤 지침, 메모리 3개. 골라 쓰는 것도 확인하세요: 배정하지 않은 스킬 4개, 확장 1개, 에이전트 1개.',
    ]);
    assert.equal(dismissals(v), 0, '띄운 것만으로는 확인한 것이 아니다');
    await v.click(dismissButton(v));
    await v.until(() => dismissals(v) === 1, '서버에서 지우기');
    assert.equal(useAppStore.getState().accountProtection, null, '닫은 알림은 화면 상태에서도 사라진다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('지우지 못해도 화면은 조용히 닫히고, 다음에 열 때 다시 보인다', async () => {
  for (let i = 0; i < 2; i++) {
    const v = await view({ notice: NOTICE, extra: { [DISMISS]: () => fail(500, 'INTERNAL', 'x') } });
    try {
      await v.until(() => shown(v).length === 1, '알림');
      await v.click(dismissButton(v));
      await v.until(() => dismissals(v) >= 1 && useAppStore.getState().accountProtection === null, '닫힘');
    } finally { await v.cleanup(); }
  }
});

test('로그인하지 않았거나, 다른 계정으로 바뀌었거나, 값의 모양이 다르면 띄우지 않는다', async () => {
  for (const opts of [{ notice: NOTICE, signedIn: false }, { notice: 'x' }, { notice: { at: 1 } }, { notice: { at: 'x', closed: null, review: {} } }]) {
    const v = await view(opts);
    try {
      await v.settle(50);
      assert.deepEqual(shown(v), []);
    } finally { await v.cleanup(); }
  }
  const v = await view({});
  try {
    useAppStore.setState({ accountProtection: { userId: 'someone-else', notice: parseAccountProtectionNotice(NOTICE)! } });
    await v.settle(50);
    assert.deepEqual(shown(v), []);
  } finally { await v.cleanup(); }
});

test('다섯 언어 모두 수를 넣어 그려지고, 0 인 항목은 싣지 않는다', () => {
  const all = { ...NOTICE, closed: { schedules: 1, triggers: 1, tasks: 1, toolServers: 1, externalKeys: 1, conversationShares: 1, webPushSubscriptions: 1 }, review: { ...NOTICE.review, taskTemplates: 1 } };
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const errors: string[] = [];
    const t = createTranslator({ locale, messages, namespace: 'auth.accountProtection', onError: (e) => errors.push(e.message) }) as never;
    const full = accountProtectionDetail(all, t);
    assert.deepEqual(errors, [], locale);
    assert.doesNotMatch(full, /[{}#]|accountProtection/, locale);
    const bare = accountProtectionDetail({ at: '', revokedApiKeys: 0, closed: {}, review: { memories: 0, customInstructions: false, agents: 0 } }, t);
    assert.ok(bare.length > 0 && !/\d/.test(bare), `${locale}: ${bare}`);
  }
});
