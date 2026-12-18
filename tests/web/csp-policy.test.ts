/**
 * 앱 화면 CSP 정책(보고 전용 단계) — lib/csp-policy 의 순수 함수.
 * ① nonce: 요청마다 새 값, Next 가 정책에서 그대로 읽어낸다 ② script-src: 'unsafe-inline' 없음, 'unsafe-eval' 은 dev 만
 * ③ 보고 지시어(report-uri·report-to)와 Reporting-Endpoints, 'report-sample' 없음 ④ connect-src 의 WS 출처가 브라우저가
 * 실제로 붙을 주소(lib/ws-url 같은 규칙)와 맞는다 ⑤ Host 에 구분 문자가 있으면 정책에 싣지 않는다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { getScriptNonceFromHeaders } from 'next/dist/server/app-render/get-script-nonce-from-header';
import { CSP_REPORT } from '@openmake/config';
import {
  buildCspDirectives,
  buildCspPolicy,
  createCspNonce,
  cspWsSources,
  CSP_DIRECTIVE,
  CSP_NONCE_BYTES,
  CSP_REPORTING,
  CSP_SOURCE,
  reportingEndpointsHeader,
} from '../../apps/web/lib/csp-policy';
import { wsBaseUrlFor, type WsUrlSettings } from '../../apps/web/lib/ws-url';

const SETTINGS: WsUrlSettings = { webPort: '3000', wsPort: '52416' };

function directive(policy: string, name: string): string[] | undefined {
  const found = policy.split(';').map((d) => d.trim().split(/\s+/)).find(([n]) => n === name);
  return found?.slice(1);
}

test('nonce: 요청마다 새 128비트 base64 값이고, Next 가 Report-Only 정책에서 같은 값을 읽는다', () => {
  const a = createCspNonce();
  const b = createCspNonce();
  assert.notEqual(a, b);
  assert.equal(Buffer.from(a, 'base64').length, CSP_NONCE_BYTES);
  const policy = buildCspPolicy({ nonce: a, isDev: false, wsSources: [] });
  // Next 의 실제 추출기 — 요청 헤더에 강제 CSP 가 없으면 Report-Only 에서 nonce 를 읽는다
  assert.equal(getScriptNonceFromHeaders({ 'content-security-policy-report-only': policy }), a);
});

test('script-src: nonce + strict-dynamic, unsafe-inline 없음, unsafe-eval 은 dev 만', () => {
  const prod = directive(buildCspPolicy({ nonce: 'abc', isDev: false, wsSources: [] }), CSP_DIRECTIVE.SCRIPT_SRC) ?? [];
  const dev = directive(buildCspPolicy({ nonce: 'abc', isDev: true, wsSources: [] }), CSP_DIRECTIVE.SCRIPT_SRC) ?? [];
  assert.deepEqual(prod, ["'self'", "'nonce-abc'", "'strict-dynamic'"]);
  assert.deepEqual(dev, ["'self'", "'nonce-abc'", "'strict-dynamic'", "'unsafe-eval'"]);
  for (const sources of [prod, dev]) assert.equal(sources.includes(CSP_SOURCE.UNSAFE_INLINE), false);
});

test('정책 전문: GA 연결은 관찰한 DoubleClick 호스트까지 허용하고 보고 지시어를 유지한다', () => {
  const policy = buildCspPolicy({ nonce: 'N', isDev: false, wsSources: ['wss://chat.example.test'] });
  assert.equal(policy, [
    "default-src 'self'",
    "script-src 'self' 'nonce-N' 'strict-dynamic'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' wss://chat.example.test https://www.googletagmanager.com https://*.google-analytics.com https://*.google.com https://stats.g.doubleclick.net https://www.google.co.kr",
    "media-src 'self' blob: data:",
    "frame-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    `report-uri ${CSP_REPORT.PATH}`,
    `report-to ${CSP_REPORTING.GROUP}`,
  ].join('; '));
  assert.equal(policy.includes('report-sample'), false);
  // 지시어 이름은 겹치지 않는다(겹치면 브라우저가 뒤쪽을 무시한다)
  const names = buildCspDirectives({ nonce: 'N', isDev: true, wsSources: [] }).map(([n]) => n);
  assert.equal(new Set(names).size, names.length);
});

test('Reporting-Endpoints: report-to 그룹 → 같은 출처 보고 경로', () => {
  assert.equal(reportingEndpointsHeader(), `${CSP_REPORTING.GROUP}="${CSP_REPORT.PATH}"`);
  assert.ok(CSP_REPORT.PATH.startsWith('/api/'));
});

test('cspWsSources: 운영(프록시 경유 — 같은 호스트)은 wss 하나, http 같은 호스트 ws 는 self 가 덮는다', () => {
  assert.deepEqual(cspWsSources('chat.example.test', SETTINGS), ['wss://chat.example.test']);
  assert.deepEqual(cspWsSources('chat.example.test:33000', SETTINGS), ['wss://chat.example.test:33000']);
});

test('cspWsSources: Next 직접 서빙(웹 포트)이면 백엔드 WS 포트 — 페이지 scheme 을 몰라 ws·wss 둘 다', () => {
  assert.deepEqual(cspWsSources('localhost:3000', SETTINGS), ['wss://localhost:52416', 'ws://localhost:52416']);
  assert.deepEqual(cspWsSources('[::1]:3000', SETTINGS), ['wss://[::1]:52416', 'ws://[::1]:52416']);
});

test('cspWsSources: dev 의 NEXT_PUBLIC_WS_URL 은 그 출처 하나(경로·쿼리 없이)', () => {
  const env = { ...SETTINGS, envUrl: 'ws://localhost:52416/socket?x=1' };
  assert.deepEqual(cspWsSources('localhost:3000', env), ['ws://localhost:52416']);
  assert.deepEqual(cspWsSources(null, env), ['ws://localhost:52416']);
  assert.deepEqual(cspWsSources('x', { ...SETTINGS, envUrl: 'http://not-ws.example.test' }), []);
});

test('cspWsSources: 브라우저가 실제로 붙는 주소(wsBaseUrlFor)의 출처가 정책에 있거나 self 가 덮는다', () => {
  for (const page of ['https://chat.example.test/', 'http://chat.example.test:33000/x', 'http://localhost:3000/', 'https://192.168.0.5:3000/']) {
    const url = new URL(page);
    const target = new URL(wsBaseUrlFor(url, SETTINGS)).origin;
    const coveredBySelf = target === `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}`;
    assert.ok(coveredBySelf || cspWsSources(url.host, SETTINGS).includes(target), `${page} → ${target}`);
  }
});

test('cspWsSources: Host 가 없거나 구분 문자가 섞이면 싣지 않는다(정책 주입 방지)', () => {
  for (const host of [null, '', "evil.test; script-src *", 'a b', 'evil.test,x', 'user@evil.test', 'example.test:99999', '[:::]']) {
    assert.deepEqual(cspWsSources(host, SETTINGS), [], String(host));
  }
});
