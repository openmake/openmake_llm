/**
 * 가입 화면의 동의 문구 — 운영자가 약관·개인정보 처리방침 주소를 설정했으면 동의하기 전에 그 자리에서 읽을 수 있어야 한다.
 */
import { mount, ok, type View } from './install-harness';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { afterEach } from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import RegisterPage from '../../apps/web/app/register/page';
import { EXTERNAL_LINKS, policyUrl } from '../../apps/web/lib/external-links';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
type Locale = (typeof LOCALES)[number];
const messages = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(join(process.cwd(), `apps/web/messages/${l}.json`), 'utf8'))]));
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, bfcacheId: 'policy' };
const links = EXTERNAL_LINKS as { terms: string; privacy: string };
const plain = (rich: string) => rich.replace(/<\/?b>/g, '');

afterEach(() => { links.terms = ''; links.privacy = ''; });

const register = (locale: Locale): Promise<View> => mount(
  <AppRouterContext.Provider value={router as never}>
    <QueryClientProvider client={new QueryClient()}><RegisterPage /></QueryClientProvider>
  </AppRouterContext.Provider>,
  { 'GET /api/auth/providers': () => ok({ providers: [] }) },
  { locale, messages: messages[locale], url: 'http://localhost/register' },
);
const consentLabels = (v: View) => [...v.window.document.querySelectorAll('label')].filter((l) => l.querySelector('input[type="checkbox"]'));

for (const locale of LOCALES) {
  test(`${locale}: 주소가 있으면 동의 문구에서 화면 언어의 약관과 처리방침을 새 탭으로 연다`, async () => {
    links.terms = 'https://policy.example/{locale}/terms/';
    links.privacy = 'https://policy.example/{locale}/privacy/';
    const v = await register(locale);
    try {
      const labels = consentLabels(v);
      const anchors = labels.map((l) => l.querySelector('a'));
      assert.deepEqual(anchors.map((a) => a?.getAttribute('href')), [`https://policy.example/${locale}/terms/`, `https://policy.example/${locale}/privacy/`]);
      for (const a of anchors) {
        assert.equal(a?.getAttribute('target'), '_blank');
        assert.equal(a?.getAttribute('rel'), 'noopener noreferrer');
      }
      const { agreeTerms, agreePrivacy } = messages[locale].auth.register;
      [agreeTerms, agreePrivacy].forEach((text: string, i) => assert.ok(labels[i].textContent?.includes(plain(text)), labels[i].textContent ?? ''));
    } finally { await v.cleanup(); }
  });
}

test('주소가 없으면 링크 없이 지금처럼 문구만 보인다', async () => {
  const v = await register('ko');
  try {
    const labels = consentLabels(v);
    assert.equal(labels.length, 2);
    assert.equal(labels.some((l) => l.querySelector('a')), false);
  } finally { await v.cleanup(); }
});

test('웹 주소가 아닌 설정은 링크로 만들지 않는다', () => {
  assert.equal(policyUrl('https://policy.example/terms', 'de'), 'https://policy.example/terms');
  for (const bad of ['', '  ', 'javascript:alert(1)', 'policy.example/terms', '/terms']) assert.equal(policyUrl(bad, 'ko'), null, bad);
});
