/**
 * apps/web/proxy.ts — 앱 화면 CSP(보고 전용 단계).
 * ① 응답: Report-Only + Reporting-Endpoints 만, 강제 CSP 없음 ② 요청: 같은 정책을 Next 에 넘겨 Next 가 같은 nonce 를 읽는다
 *    (클라이언트가 보낸 CSP 요청 헤더는 지운다) ③ 요청마다 새 nonce, dev 에서만 unsafe-eval
 * ④ matcher(Next 의 실제 matcher 컴파일러로): 모든 화면 라우트는 잡고, 아티팩트 셸(JSON 상수)·generated·api·정적 자산·
 *    메타데이터 파일·public HTML 은 뺀다. prefetch 는 뺀다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { NextRequest } from 'next/server';
import { getMiddlewareMatchers } from 'next/dist/build/analysis/get-page-static-info';
import { getScriptNonceFromHeaders } from 'next/dist/server/app-render/get-script-nonce-from-header';
import { CSP_REPORT } from '@openmake/config';
import { proxy, config } from '../../apps/web/proxy';
import { ARTIFACT_FRAME_SHELL } from '../../apps/web/lib/artifact-frame-shell';
import { CSP_HEADER, reportingEndpointsHeader } from '../../apps/web/lib/csp-policy';

const WEB = join(process.cwd(), 'apps/web');
const matchers = getMiddlewareMatchers(config.matcher, {});
const isMatched = (pathname: string) => matchers.some((m) => new RegExp(m.regexp).test(pathname));

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]));
}

/** app 라우터의 화면 경로 — 라우트 그룹 `(x)` 는 지우고 동적 조각은 예시 값으로 */
function pageRoutes(): string[] {
  const appDir = join(WEB, 'app');
  return walk(appDir)
    .filter((f) => /[/\\]page\.tsx$/.test(f))
    .map((f) => relative(appDir, f).split(sep).slice(0, -1)
      .filter((seg) => !/^\(.*\)$/.test(seg))
      .map((seg) => (/^\[\.\.\..+\]$/.test(seg) ? 'addon/page' : /^\[.+\]$/.test(seg) ? '3f2b8c1e-9d4a-4f6b-8e2c-1a2b3c4d5e6f' : seg)))
    .map((segs) => `/${segs.join('/')}`);
}

function call(url: string, headers: Record<string, string> = {}) {
  const host = new URL(url).host;
  return proxy(new NextRequest(url, { headers: { host, ...headers } }));
}

/** proxy 가 Next 에 넘기는 요청 헤더(x-middleware-override-headers 목록 + x-middleware-request-*) */
function forwardedRequestHeaders(res: Response): Record<string, string> {
  const names = (res.headers.get('x-middleware-override-headers') ?? '').split(',').filter(Boolean);
  return Object.fromEntries(names.map((n) => [n, res.headers.get(`x-middleware-request-${n}`) ?? '']));
}

test('응답: Report-Only 정책과 Reporting-Endpoints 를 붙이고 강제 CSP 는 만들지 않는다', () => {
  const res = call('https://chat.example.test/settings');
  const policy = res.headers.get(CSP_HEADER.REPORT_ONLY) ?? '';
  assert.match(policy, /script-src 'self' 'nonce-[A-Za-z0-9+/]+=*' 'strict-dynamic'/);
  assert.match(policy, new RegExp(`report-uri ${CSP_REPORT.PATH}`));
  assert.match(policy, /connect-src 'self' wss:\/\/chat\.example\.test /);
  assert.equal(res.headers.get(CSP_HEADER.REPORTING_ENDPOINTS), reportingEndpointsHeader());
  assert.equal(res.headers.get(CSP_HEADER.ENFORCE), null);
  assert.equal(res.headers.get('x-middleware-next'), '1');
});

test('요청: 같은 정책을 Next 에 넘기고 Next 가 같은 nonce 를 읽는다 — 클라이언트가 보낸 CSP 요청 헤더는 지운다', () => {
  const res = call('https://chat.example.test/', { 'content-security-policy': "script-src 'nonce-attacker'", cookie: 'a=b' });
  const forwarded = forwardedRequestHeaders(res);
  const policy = res.headers.get(CSP_HEADER.REPORT_ONLY) ?? '';
  assert.equal(forwarded['content-security-policy-report-only'], policy);
  assert.equal('content-security-policy' in forwarded, false);
  assert.equal(forwarded.cookie, 'a=b'); // 다른 요청 헤더는 그대로 넘긴다
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  assert.ok(nonce);
  assert.equal(getScriptNonceFromHeaders(forwarded), nonce);
});

test('앱 스크립트용 요청 nonce는 클라이언트 값을 덮고 Next 스크립트 nonce와 일치한다', () => {
  const res = call('https://chat.example.test/', { [CSP_HEADER.NONCE]: 'client-value' });
  const forwarded = forwardedRequestHeaders(res);
  const nonce = getScriptNonceFromHeaders(forwarded);
  assert.ok(nonce);
  assert.equal(forwarded[CSP_HEADER.NONCE], nonce);
  assert.equal(res.headers.has(CSP_HEADER.NONCE), false);
});

test('요청마다 새 nonce, unsafe-eval 은 dev 에서만', () => {
  const nonceOf = (res: Response) => /'nonce-([^']+)'/.exec(res.headers.get(CSP_HEADER.REPORT_ONLY) ?? '')?.[1];
  assert.notEqual(nonceOf(call('https://chat.example.test/')), nonceOf(call('https://chat.example.test/')));
  const saved = process.env.NODE_ENV;
  try {
    (process.env as Record<string, string>).NODE_ENV = 'production';
    assert.equal(call('https://chat.example.test/').headers.get(CSP_HEADER.REPORT_ONLY)?.includes("'unsafe-eval'"), false);
    (process.env as Record<string, string>).NODE_ENV = 'development';
    assert.equal(call('http://localhost:3000/').headers.get(CSP_HEADER.REPORT_ONLY)?.includes("'unsafe-eval'"), true);
  } finally {
    (process.env as Record<string, string | undefined>).NODE_ENV = saved;
  }
});

test('matcher: 앱 라우터의 모든 화면을 잡는다(`/api-keys`·`/api-access` 포함)', () => {
  const routes = pageRoutes();
  assert.ok(routes.length > 20, `화면 라우트 ${routes.length}개`);
  for (const p of ['/', '/login', '/settings', '/usage', '/extensions', '/api-keys', '/api-access']) assert.ok(routes.includes(p), p);
  for (const p of routes) assert.equal(isMatched(p), true, p);
});

test('matcher: 아티팩트 셸(JSON 상수)·generated·api·_next·서비스 워커·artifact-runtime 은 뺀다', () => {
  for (const p of [
    ARTIFACT_FRAME_SHELL.PATH,
    CSP_REPORT.PATH, '/api', '/api/', '/api/chat/sessions',
    '/_next', '/_next/static/chunks/main.js', '/_next/image', '/_next/webpack-hmr',
    '/generated', '/generated/a.png', '/generated/reports/r.html',
    '/artifact-runtime', '/artifact-runtime/astryx-runtime.js',
    '/sw.js',
  ]) assert.equal(isMatched(p), false, p);
  // 경계: 같은 접두의 다른 경로는 잡는다
  for (const p of [`${ARTIFACT_FRAME_SHELL.PATH}x`, '/apis', '/sw.jsx', '/generated-x', '/icons']) assert.equal(isMatched(p), true, p);
});

test('matcher: 메타데이터 아이콘·manifest(app 루트 파일)와 public 의 모든 파일은 뺀다', () => {
  const metadata = readdirSync(join(WEB, 'app')).filter((f) => /^(?:favicon|icon|apple-icon|manifest)\.[a-z]+$/.test(f));
  assert.ok(metadata.length >= 4, metadata.join(','));
  // public 은 정적 파일이라 nonce 를 받을 수 없다 — HTML 을 더하면 자기 CSP 를 주고 여기서 빼야 한다
  const publicFiles = walk(join(WEB, 'public')).map((f) => `/${relative(join(WEB, 'public'), f).split(sep).join('/')}`);
  assert.ok(publicFiles.includes(ARTIFACT_FRAME_SHELL.PATH) && publicFiles.includes('/sw.js'), publicFiles.join(','));
  for (const p of [...metadata.map((f) => `/${f}`), ...publicFiles]) assert.equal(isMatched(p), false, p);
});

test('matcher: next/link prefetch 요청은 뺀다(Next CSP 가이드의 missing 조건)', () => {
  const [entry] = config.matcher;
  assert.deepEqual(entry.missing, [
    { type: 'header', key: 'next-router-prefetch' },
    { type: 'header', key: 'purpose', value: 'prefetch' },
  ]);
  assert.deepEqual(matchers[0].missing, entry.missing);
});
