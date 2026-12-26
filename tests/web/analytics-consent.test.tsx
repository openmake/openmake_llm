/**
 * 방문 통계 동의 — 유럽 방문자에게는 허용하기 전까지 스크립트·쿠키·이벤트가 하나도 없어야 하고, 거부하면 새로고침 없이 멈춘다.
 */
import { mount, type View } from './install-harness';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { beforeEach } from 'node:test';
import React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { AnalyticsConsent } from '../../apps/web/components/analytics-consent';
import { GoogleAnalytics } from '../../apps/web/components/google-analytics';
import { AnalyticsSetting } from '../../apps/web/components/settings/analytics-setting';
import { flushOAuthLoginPending, GA_EVENTS, GA_MEASUREMENT_IDS, gaEvent, gaSetVisitor, markOAuthLoginPending } from '../../apps/web/lib/analytics';
import { ANALYTICS_CONSENT_KEY, analyticsState, gaCookieDeletions, mustAskForAnalytics } from '../../apps/web/lib/analytics-consent';
import { EXTERNAL_LINKS } from '../../apps/web/lib/external-links';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
type Locale = (typeof LOCALES)[number];
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(join(process.cwd(), `apps/web/messages/${l}.json`), 'utf8'))]));
const ids = GA_MEASUREMENT_IDS as string[];
type GaWindow = Window & { dataLayer?: ArrayLike<unknown>[]; gtag?: unknown; [disable: `ga-disable-${string}`]: boolean };
const ga = (v: View) => v.window as unknown as GaWindow;
const commands = (v: View) => (ga(v).dataLayer ?? []).map((c) => Array.from(c));
const events = (v: View, name: string) => commands(v).filter((c) => c[0] === 'event' && c[1] === name).map((c) => c[2] as Record<string, unknown>);
const script = (v: View) => v.window.document.querySelectorAll('script[src*="googletagmanager"]').length;
const box = (v: View, locale: Locale = 'de') => v.window.document.querySelector(`section[aria-label="${messages[locale].settings.analytics.title}"]`);
const press = (v: View, choice: 'allow' | 'deny', locale: Locale = 'de') => v.click([...box(v, locale)!.querySelectorAll('button')].find((b) => b.textContent === messages[locale].analyticsConsent[choice])!);
const App = ({ path = '/', query = '' }: { path?: string; query?: string }) => (
  <PathnameContext.Provider value={path}>
    <SearchParamsContext.Provider value={new URLSearchParams(query)}>
      <GoogleAnalytics /><AnalyticsConsent /><AnalyticsSetting />
    </SearchParamsContext.Provider>
  </PathnameContext.Provider>
);
const German = () => <NextIntlClientProvider locale="de" messages={messages.de} timeZone="Asia/Seoul"><App /></NextIntlClientProvider>;
const off = (i: number) => `ga-disable-${ids[i]}` as const;
const BLOCKED = (w: View['window']) => Object.defineProperty(w, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });

let visits = 0;
const realOptions = Intl.DateTimeFormat.prototype.resolvedOptions;
/**
 * 화면 하나를 열어 본다. 상태는 모듈에 남으므로, 닫기 전에 독일어 화면으로 바꾸고 다른 탭이 저장소를 비운 것처럼 알려 다음 시험이 꺼진 채로 시작하게 한다.
 * 그 길(followOtherTabs)이 막히면 뒤의 시험들이 실패한다.
 */
async function visit(
  { zone, locale = 'en', path, query, before }: { zone: string; locale?: Locale; path?: string; query?: string; before?: (w: View['window']) => void },
  body: (v: View) => Promise<void>,
): Promise<void> {
  // next/script 는 같은 주소를 문서가 바뀌어도 한 번만 넣는다 — 화면마다 다른 ID 를 쓴다
  if (ids.length > 0) ids[0] = `G-VISIT${++visits}`;
  Intl.DateTimeFormat.prototype.resolvedOptions = function () { return { ...realOptions.call(this), timeZone: zone }; };
  const v = await mount(<App path={path} query={query} />, {}, { locale, messages: messages[locale], url: 'https://chat.example.com/', beforeRender: before });
  try {
    await v.settle();
    await body(v);
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.rerender(<German />);
    try { v.window.localStorage.clear(); } catch { /* 막힌 저장소 */ }
    v.window.dispatchEvent(new v.window.StorageEvent('storage', { key: null }));
    await v.settle();
    Intl.DateTimeFormat.prototype.resolvedOptions = realOptions;
    await v.cleanup();
  }
}
const BERLIN = 'Europe/Berlin';
const SEOUL = 'Asia/Seoul';

beforeEach(() => { ids.splice(0, ids.length, 'G-FIRST', 'G-SECOND'); });

test('독일어 화면과 유럽 시간대에만 먼저 묻는다', () => {
  for (const zone of ['Europe/Berlin', 'Atlantic/Canary', 'America/Cayenne', 'Arctic/Longyearbyen']) assert.equal(mustAskForAnalytics('en', zone), true, zone);
  for (const zone of ['Asia/Seoul', 'America/New_York', undefined]) assert.equal(mustAskForAnalytics('ko', zone), false, String(zone));
  assert.equal(mustAskForAnalytics('de', 'Asia/Seoul'), true);
});

test('고른 것이 지역보다 앞선다', () => {
  assert.deepEqual(analyticsState(null, true), { running: false, asking: true });
  assert.deepEqual(analyticsState(null, false), { running: true, asking: false });
  for (const mustAsk of [true, false]) {
    assert.deepEqual(analyticsState('granted', mustAsk), { running: true, asking: false });
    assert.deepEqual(analyticsState('denied', mustAsk), { running: false, asking: false });
  }
});

test('_ga 쿠키만, 이 호스트와 위 도메인에서 지운다', () => {
  assert.deepEqual(gaCookieDeletions('a=1; _ga=x; _ga_ABC=y=z', 'chat.example.com'), [
    '_ga=; max-age=0; path=/', '_ga=; max-age=0; path=/; domain=.chat.example.com', '_ga=; max-age=0; path=/; domain=.example.com',
    '_ga_ABC=; max-age=0; path=/', '_ga_ABC=; max-age=0; path=/; domain=.chat.example.com', '_ga_ABC=; max-age=0; path=/; domain=.example.com',
  ]);
});

// 모듈이 아직 아무것도 정하지 않은 상태여야 하므로 화면을 여는 시험 가운데 맨 앞에 둔다
test('통계 ID 가 없는 서버에서는 묻지도 않고 설정에도 없다', async () => {
  ids.length = 0;
  await visit({ zone: BERLIN }, async (v) => {
    assert.equal(v.window.document.body.textContent?.trim(), '');
    assert.equal(script(v), 0);
  });
});

for (const locale of LOCALES) {
  test(`${locale}: 묻는 상자에 문구·같은 모양의 두 단추·처리방침 링크가 있다`, async () => {
    const links = EXTERNAL_LINKS as { privacy: string };
    const saved = links.privacy;
    links.privacy = 'https://policy.example/{locale}/privacy/';
    try {
      await visit({ zone: BERLIN, locale }, async (v) => {
        const { text, allow, deny } = messages[locale].analyticsConsent;
        const section = box(v, locale)!;
        assert.ok(section.textContent?.includes(text));
        const buttons = [...section.querySelectorAll('button')];
        assert.deepEqual(buttons.map((b) => b.textContent), [allow, deny]);
        assert.equal(buttons[0].className, buttons[1].className);
        assert.equal(section.querySelector('a')?.getAttribute('href'), `https://policy.example/${locale}/privacy/`);
      });
    } finally { links.privacy = saved; }
  });
}

test('유럽 밖에서는 묻지 않고 종전처럼 바로 잰다 — 광고에 쓰이는 신호는 끈다', async () => {
  await visit({ zone: SEOUL, locale: 'ko', path: '/history' }, async (v) => {
    assert.ok(box(v, 'ko') === null);
    assert.equal(script(v), 1);
    assert.equal(ga(v)[off(0)], false);
    const config = { send_page_view: false, allow_google_signals: false, allow_ad_personalization_signals: false };
    assert.deepEqual(commands(v).slice(1, 3), [['config', ids[0], config], ['config', ids[1], config]]);
    assert.deepEqual(events(v, 'page_view').map((e) => e.page_path), ['/history']);
    markOAuthLoginPending('kakao');
    flushOAuthLoginPending();
    assert.deepEqual(events(v, GA_EVENTS.login), [{ method: 'kakao' }]);
  });
});

test('유럽에서는 허용하기 전에 스크립트·이벤트·쿠키·저장이 없고, 허용하면 그때부터의 일만 보낸다', async () => {
  await visit({ zone: BERLIN, before: (w) => { w.document.cookie = '_ga=old; path=/'; } }, async (v) => {
    gaSetVisitor('7', 'user');
    gaEvent(GA_EVENTS.login, { method: 'password' });
    markOAuthLoginPending('google');
    assert.equal(script(v), 0);
    assert.equal(ga(v).gtag, undefined);
    assert.equal(ga(v)[off(1)], true);
    assert.equal(v.window.document.cookie, '', '이 화면이 생기기 전에 심은 쿠키도 지운다');
    assert.equal(v.window.sessionStorage.length, 0);

    await press(v, 'allow', 'en');
    assert.ok(box(v, 'en') === null);
    assert.equal(v.window.localStorage.getItem(ANALYTICS_CONSENT_KEY), 'granted');
    assert.equal(script(v), 1);
    assert.equal(ga(v)[off(1)], false);
    assert.deepEqual(commands(v).map((c) => c.slice(0, 2).map((x) => (x instanceof Date ? 'now' : x))), [
      ['js', 'now'], ['config', ids[0]], ['config', ids[1]], ['set', { user_id: '7' }], ['set', 'user_properties'],
      ['set', { page_location: 'https://chat.example.com/', page_referrer: '' }], ['event', 'page_view'],
    ]);
  });
});

test('거부하면 멈추고 쿠키를 지우며, 새로 열어도 묻지 않고 켜지 않는다 — 설정에서 다시 켤 수 있다', async () => {
  await visit({ zone: BERLIN }, async (v) => {
    await press(v, 'allow', 'en');
    v.window.document.cookie = '_ga=x; path=/';
    v.window.document.cookie = 'keep=1; path=/';
    const toggle = () => v.window.document.querySelector<HTMLInputElement>('[role="switch"]')!;
    await v.click(toggle());
    assert.equal(v.window.localStorage.getItem(ANALYTICS_CONSENT_KEY), 'denied');
    assert.equal(ga(v)[off(0)], true);
    assert.equal(v.window.document.cookie, 'keep=1');
    const sent = commands(v).length;
    gaEvent(GA_EVENTS.login, { method: 'password' });
    gaSetVisitor('8', 'user');
    assert.equal(commands(v).length, sent);
    await v.click(toggle());
    assert.equal(ga(v)[off(0)], false);
    assert.equal(events(v, 'page_view').length, 2);
  });
  await visit({ zone: SEOUL, before: (w) => { w.localStorage.setItem(ANALYTICS_CONSENT_KEY, 'denied'); w.document.cookie = '_ga=x; path=/'; } }, async (v) => {
    assert.ok(box(v, 'en') === null);
    assert.equal(script(v), 0);
    assert.equal(v.window.document.cookie, '');
  });
  await visit({ zone: BERLIN, before: (w) => w.localStorage.setItem(ANALYTICS_CONSENT_KEY, 'granted') }, async (v) => {
    assert.ok(box(v, 'en') === null);
    assert.equal(script(v), 1);
  });
});

test('주소에 든 비밀은 어느 이벤트에도 싣지 않는다', async () => {
  await visit({ zone: SEOUL, path: '/install', query: 'address=http://10.0.0.5&tab=ios' }, async (v) => {
    const location = 'https://chat.example.com/install?tab=ios';
    assert.deepEqual(commands(v).filter((c) => c[0] === 'set').map((c) => (c[1] as { page_location?: string }).page_location).filter(Boolean), [location]);
    assert.deepEqual(events(v, 'page_view').map((e) => e.page_location), [location]);
    assert.ok(!JSON.stringify(commands(v)).includes('10.0.0.5'));
    await v.rerender(<App path="/history" />);
    assert.deepEqual(commands(v).filter((c) => c[0] === 'set').at(-1)![1], { page_location: 'https://chat.example.com/history', page_referrer: location });
  });
});

test('끄기 전에 누른 소셜 로그인은 다시 켜도 보내지 않는다', async () => {
  await visit({ zone: SEOUL }, async (v) => {
    markOAuthLoginPending('google');
    const toggle = () => v.window.document.querySelector<HTMLInputElement>('[role="switch"]')!;
    await v.click(toggle());
    await v.click(toggle());
    flushOAuthLoginPending();
    assert.deepEqual(events(v, GA_EVENTS.login), []);
  });
});

test('다른 탭에서 거부하면 이 탭도 멈춘다', async () => {
  await visit({ zone: BERLIN }, async (v) => {
    await press(v, 'allow', 'en');
    v.window.document.cookie = '_ga=x; path=/';
    v.window.localStorage.setItem(ANALYTICS_CONSENT_KEY, 'denied');
    v.window.dispatchEvent(new v.window.StorageEvent('storage', { key: ANALYTICS_CONSENT_KEY }));
    await v.settle();
    assert.equal(ga(v)[off(0)], true);
    assert.equal(v.window.document.cookie, '');
    const sent = commands(v).length;
    gaEvent(GA_EVENTS.login, { method: 'password' });
    assert.equal(commands(v).length, sent);
  });
});

test('저장소가 막혀도 고른 대로 하고, 다시 묻지 않는다', async () => {
  await visit({ zone: BERLIN, before: BLOCKED }, async (v) => {
    await press(v, 'deny', 'en');
    await v.rerender(<App path="/history" />);
    assert.ok(box(v, 'en') === null);
    assert.equal(script(v), 0);
  });
});

test('화면 언어를 독일어로 바꾸면 아직 고르지 않은 사람에게 묻고 그동안 멈춘다', async () => {
  await visit({ zone: SEOUL, locale: 'ko' }, async (v) => {
    assert.equal(ga(v)[off(0)], false);
    await v.rerender(<German />);
    await v.settle();
    assert.ok(box(v, 'de') !== null);
    assert.equal(ga(v)[off(0)], true);
  });
});
