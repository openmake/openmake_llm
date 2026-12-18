/**
 * 계정 메뉴 링크의 미리 불러오기 규칙 — `/api/` 주소(bench SSO 시작)는 미리 불러오지 않는다.
 * GET 한 번이 곧 일회성 교환 코드 발급이라, 메뉴를 열 때마다 코드가 생기고 CSP connect-src 위반이 보고됐다(2026-12-11~18).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { EXTERNAL_LINKS, isNoPrefetchHref } from '../../apps/web/lib/external-links';

test('bench SSO 시작 주소와 다른 /api/ 주소는 미리 불러오지 않는다', () => {
  assert.equal(isNoPrefetchHref(EXTERNAL_LINKS.benchSso), true);
  assert.equal(isNoPrefetchHref('/api/auth/sso/authorize?client=other'), true);
});

test('화면 주소·다른 출처·문자열이 아닌 값은 Next 기본값을 따른다', () => {
  for (const href of ['/settings', '/usage', '/developer', 'https://homepage.example.com/', '/apiary']) {
    assert.equal(isNoPrefetchHref(href), false, href);
  }
  assert.equal(isNoPrefetchHref({ pathname: '/api/x' }), false);
  assert.equal(isNoPrefetchHref(undefined), false);
});
