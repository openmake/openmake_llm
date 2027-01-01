/**
 * apps/web/proxy.ts — 앱 화면 CSP(보고 전용 단계).
 * ① 응답: Report-Only + Reporting-Endpoints 만, 강제 CSP 없음 ② 요청: 같은 정책을 Next 에 넘겨 Next 가 같은 nonce 를 읽는다
 *    (클라이언트가 보낸 CSP 요청 헤더는 지운다) ③ 요청마다 새 nonce, dev 에서만 unsafe-eval
 * ④ matcher(Next 의 실제 matcher 컴파일러로): 모든 화면 라우트는 잡고, 아티팩트 셸(JSON 상수)·generated·api·정적 자산·
 *    메타데이터 파일·public HTML 은 뺀다. prefetch 는 뺀다.
 * ⑥ 폰 화면(`/remote`)은 자기 강제 CSP(lib/remote-route)와 레이아웃의 표를 받고, 다른 화면은 그 표를 받지 않는다.
 * ⑤ 아티팩트 셸은 둘째 matcher 항목으로만 잡혀 셸 자기 CSP(강제, lib/artifact-frame-csp)만 받는다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextRequest } from 'next/server';
import { getMiddlewareRouteMatcher } from 'next/dist/shared/lib/router/utils/middleware-route-matcher';
import { getMiddlewareMatchers } from 'next/dist/build/analysis/get-page-static-info';
import { getScriptNonceFromHeaders } from 'next/dist/server/app-render/get-script-nonce-from-header';
import { CSP_REPORT } from '@openmake/config';
import { proxy, config } from '../../apps/web/proxy';
import { ARTIFACT_FRAME_SHELL } from '../../apps/web/lib/artifact-frame-shell';
import { CSP_HEADER, reportingEndpointsHeader } from '../../apps/web/lib/csp-policy';
import { isRemoteRequest, REMOTE_HEAD, REMOTE_ROUTE, remoteMark, TAKE_QR } from '../../apps/web/lib/remote-route';
import {
  ARTIFACT_FRAME_PERMISSIONS_POLICY,
  artifactFrameAppOrigins,
  artifactFrameTrustedCdns,
  buildArtifactFrameCsp,
} from '../../apps/web/lib/artifact-frame-csp';

const WEB = join(process.cwd(), 'apps/web');
const matchers = getMiddlewareMatchers(config.matcher, {});
/** 머리말 없이 온 요청을 잡나 */
const isMatched = (pathname: string) => matchers.some((m) => new RegExp(m.regexp).test(pathname));
/** 앱 정책(nonce·보고 전용)을 받는 첫 항목만 — 둘째 항목은 아티팩트 셸 전용이다. */
const isAppMatched = (pathname: string) => new RegExp(matchers[0].regexp).test(pathname);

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

test('matcher: 아티팩트 셸은 앱 정책 항목에서 빼고 셸 전용 항목(JSON PATH 와 같은 글자)으로만 잡는다', () => {
  const [appEntry, shellEntry] = config.matcher;
  assert.equal(typeof shellEntry === 'object' && shellEntry.source, ARTIFACT_FRAME_SHELL.PATH);
  assert.equal(matchers.length, 3);
  assert.equal(new RegExp(matchers[0].regexp).test(ARTIFACT_FRAME_SHELL.PATH), false, '앱 정책 항목은 셸을 잡지 않는다');
  assert.equal(new RegExp(matchers[1].regexp).test(ARTIFACT_FRAME_SHELL.PATH), true, '셸 전용 항목');
  for (const p of ['/', '/settings', `${ARTIFACT_FRAME_SHELL.PATH}x`, '/artifact-frame.htm']) assert.equal(new RegExp(matchers[2].regexp).test(p), false, p);
  assert.ok(appEntry.source.includes('artifact-frame\\.html$'));
});

test('셸 응답: 셸 자기 CSP(강제)만 — 요청 Host 의 런타임·생성 미디어 경로, 앱 nonce·보고 전용 정책은 없다', () => {
  const res = call(`https://chat.example.test${ARTIFACT_FRAME_SHELL.PATH}`);
  const policy = res.headers.get(CSP_HEADER.ENFORCE) ?? '';
  assert.equal(policy, buildArtifactFrameCsp({ trustedCdns: artifactFrameTrustedCdns(), appOrigins: artifactFrameAppOrigins('chat.example.test') }));
  assert.match(policy, /^sandbox allow-scripts allow-popups allow-modals; default-src 'none';/);
  assert.match(policy, /script-src [^;]*https:\/\/chat\.example\.test\/artifact-runtime\//);
  assert.match(policy, /img-src [^;]*https:\/\/chat\.example\.test\/generated\//);
  assert.equal(res.headers.get(CSP_HEADER.REPORT_ONLY), null);
  assert.equal(res.headers.get(CSP_HEADER.REPORTING_ENDPOINTS), null);
  assert.equal(res.headers.get('x-middleware-override-headers'), null, '요청 헤더(nonce)를 건드리지 않는다');
  assert.equal(res.headers.get('x-middleware-next'), '1');
  // Host 가 형식에 맞지 않으면 앱 경로 없이(나머지 제한은 그대로)
  const odd = proxy(new NextRequest(`https://chat.example.test${ARTIFACT_FRAME_SHELL.PATH}`, { headers: { host: 'evil.example; script-src *' } }));
  const oddPolicy = odd.headers.get(CSP_HEADER.ENFORCE) ?? '';
  assert.equal(oddPolicy, buildArtifactFrameCsp({ trustedCdns: artifactFrameTrustedCdns(), appOrigins: [] }));
  assert.ok(!oddPolicy.includes('evil.example'));
});

test('Permissions-Policy: 셸은 마이크·카메라·위치를 막고, 앱 화면은 헤더를 붙이지 않는다(받아쓰기 마이크는 기본값 self)', () => {
  const shell = call(`https://chat.example.test${ARTIFACT_FRAME_SHELL.PATH}`).headers.get('permissions-policy') ?? '';
  assert.equal(shell, ARTIFACT_FRAME_PERMISSIONS_POLICY);
  assert.match(shell, /(^|, )microphone=\(\)/);
  assert.equal(call('https://chat.example.test/').headers.get('permissions-policy'), null);
});

test('matcher: 앱 정책 항목은 아티팩트 셸(JSON 상수)·generated·api·_next·서비스 워커·artifact-runtime 을 뺀다', () => {
  for (const p of [
    ARTIFACT_FRAME_SHELL.PATH,
    CSP_REPORT.PATH, '/api', '/api/', '/api/chat/sessions',
    '/_next', '/_next/static/chunks/main.js', '/_next/image', '/_next/webpack-hmr',
    '/generated', '/generated/a.png', '/generated/reports/r.html',
    '/artifact-runtime', '/artifact-runtime/astryx-runtime.js',
    '/sw.js',
  ]) assert.equal(isAppMatched(p), false, p);
  // 셸 말고는 proxy 를 아예 거치지 않는다
  for (const p of ['/api/chat/sessions', '/_next/static/chunks/main.js', '/generated/a.png', '/artifact-runtime/astryx-runtime.js', '/sw.js']) assert.equal(isMatched(p), false, p);
  // 경계: 같은 접두의 다른 경로는 잡는다
  for (const p of [`${ARTIFACT_FRAME_SHELL.PATH}x`, '/apis', '/sw.jsx', '/generated-x', '/icons']) assert.equal(isAppMatched(p), true, p);
});

test('matcher: 메타데이터 아이콘·manifest(app 루트 파일)와 public 의 모든 파일은 뺀다', () => {
  const metadata = readdirSync(join(WEB, 'app')).filter((f) => /^(?:favicon|icon|apple-icon|manifest)\.[a-z]+$/.test(f));
  assert.ok(metadata.length >= 4, metadata.join(','));
  // public 은 정적 파일이라 nonce 를 받을 수 없다 — HTML 을 더하면 자기 CSP 를 주고 여기서 빼야 한다
  const publicFiles = walk(join(WEB, 'public')).map((f) => `/${relative(join(WEB, 'public'), f).split(sep).join('/')}`);
  assert.ok(publicFiles.includes(ARTIFACT_FRAME_SHELL.PATH) && publicFiles.includes('/sw.js'), publicFiles.join(','));
  for (const p of [...metadata.map((f) => `/${f}`), ...publicFiles]) assert.equal(isAppMatched(p), false, p);
  // 셸(자기 정책 항목) 말고는 proxy 를 거치지 않는다
  for (const p of [...metadata.map((f) => `/${f}`), ...publicFiles].filter((p) => p !== ARTIFACT_FRAME_SHELL.PATH)) assert.equal(isMatched(p), false, p);
});

test('matcher: next/link prefetch 요청은 뺀다(Next CSP 가이드의 missing 조건)', () => {
  const [entry] = config.matcher;
  assert.deepEqual(entry.missing, [
    { type: 'header', key: 'next-router-prefetch' },
    { type: 'header', key: 'purpose', value: 'prefetch' },
  ]);
  assert.deepEqual(matchers[0].missing, entry.missing);
});

const sha256 = (text: string) => createHash('sha256').update(text).digest('base64');

test('폰 화면: 자기 강제 CSP 와 표만 받고, 보고 전용 정책과 보고 주소는 없다. 클라이언트가 보낸 것은 덮는다', () => {
  const sent = { [CSP_HEADER.ENFORCE]: "script-src 'nonce-evil'", [CSP_HEADER.NONCE]: 'evil', [CSP_HEADER.REPORT_ONLY]: 'x' };
  const res = call('https://chat.example.test/remote', sent);
  const policy = res.headers.get(CSP_HEADER.ENFORCE) ?? '';
  const nonce = /'nonce-([^']+)'/.exec(policy)?.[1];
  assert.equal(policy, [
    "default-src 'none'", `script-src 'nonce-${nonce}' 'sha256-${sha256(TAKE_QR)}' 'strict-dynamic'`, "style-src 'self'", "img-src 'self'", "font-src 'self'",
    "manifest-src 'self'", "connect-src 'self' wss://chat.example.test", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '));
  assert.equal(res.headers.get(CSP_HEADER.REPORT_ONLY), null);
  assert.equal(res.headers.get(CSP_HEADER.REPORTING_ENDPOINTS), null);
  const asked = forwardedRequestHeaders(res);
  assert.equal(asked[CSP_HEADER.ENFORCE.toLowerCase()], policy);
  assert.equal(asked[REMOTE_ROUTE.HEADER], remoteMark());
  assert.match(remoteMark(), /^[0-9a-f-]{36}$/);
  assert.equal(asked[CSP_HEADER.NONCE], nonce);
  assert.equal(asked[CSP_HEADER.REPORT_ONLY.toLowerCase()], undefined);
  assert.notEqual(call('https://chat.example.test/remote').headers.get(CSP_HEADER.ENFORCE), policy);
  const local = call('http://localhost:3999/remote').headers.get(CSP_HEADER.ENFORCE) ?? '';
  assert.ok(local.includes("connect-src 'self' wss://localhost:3999 ws://localhost:3999;"));
});

test('폰 화면: 다른 화면은 표를 받지 않고(클라이언트가 보내도), 미리 받기로 온 폰 화면도 자기 항목이 잡는다', () => {
  for (const p of ['/', '/remotes', '/settings', '/remote/none', '/remote/a/b']) {
    const res = call(`https://chat.example.test${p}`, { [REMOTE_ROUTE.HEADER]: '1' });
    assert.equal(forwardedRequestHeaders(res)[REMOTE_ROUTE.HEADER], undefined, p);
    assert.equal(res.headers.get(CSP_HEADER.ENFORCE), null, p);
    assert.equal(new RegExp(matchers[2].regexp).test(p), false, p);
  }
  assert.equal(new RegExp(matchers[2].regexp).test(REMOTE_ROUTE.PATH), true);
  assert.equal(matchers[2].missing, undefined);
});

/** Next 가 하는 대로 — 잡히면 proxy 를 거치고, 아니면 온 머리말 그대로 레이아웃에 닿는다 */
function reaches(path: string, sent: Record<string, string>): { isProxied: boolean; headers: Headers } {
  const headers = { host: 'chat.example.test', ...sent };
  const isProxied = getMiddlewareRouteMatcher(matchers)(path, { headers } as never, {});
  return { isProxied, headers: new Headers(isProxied ? forwardedRequestHeaders(call(`https://chat.example.test${path}`, sent)) : headers) };
}

test('폰 화면: 앱의 틀이 빠지는 것은 경로가 정한다. 요청이 보낸 표로는 어느 경로에서도 빠지지 않는다', () => {
  const prefetches = [{}, { 'next-router-prefetch': '1' }, { purpose: 'prefetch' }, { 'next-router-prefetch': '1', rsc: '1', 'next-url': '/remote' }];
  const marks = ['1', '', '0', 'true', '1, 1'];
  for (const prefetch of prefetches) {
    for (const mark of marks) {
      const sent = { ...prefetch, [REMOTE_ROUTE.HEADER]: mark } as Record<string, string>;
      const said = JSON.stringify(sent);
      for (const p of ['/', '/settings', '/remotes', '/Remote', '/remote/없는-화면', '/없는-화면', '/a.png', '/_next/x', '/generated/x', '/api-keys']) {
        assert.equal(isRemoteRequest(reaches(encodeURI(p), sent).headers), false, `${p} ${said}`);
      }
      assert.equal(isRemoteRequest(reaches(REMOTE_ROUTE.PATH, sent).headers), true, said);
    }
    // 표를 싣지 않은 앱 화면의 미리 받기는 전처럼 proxy 를 거치지 않는다
    assert.equal(reaches('/settings', prefetch as Record<string, string>).isProxied, Object.keys(prefetch).length === 0);
    assert.equal(isRemoteRequest(reaches(REMOTE_ROUTE.PATH, prefetch as Record<string, string>).headers), true);
  }
});

test('폰 화면: next.config 가 붙이는 머리말도 이 화면 하나에만 간다', () => {
  const sources = [...readFileSync(join(process.cwd(), 'apps/web/next.config.ts'), 'utf8').matchAll(/source: "(\/remote[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(sources, [REMOTE_ROUTE.PATH]);
});

test('폰 화면: 표를 실어 와도 proxy 를 거치는 길이 늘지 않고, 거친 응답의 머리말도 표가 없을 때와 같다', () => {
  /** 부를 때마다 다른 nonce 만 지운다 */
  const answer = (p: string, sent: Record<string, string>) => {
    if (!reaches(p, sent).isProxied) return null;
    return Object.fromEntries([...call(`https://chat.example.test${p}`, sent).headers]
      .filter(([name]) => !name.startsWith('x-middleware-')).map(([name, value]) => [name, value.replace(/'nonce-[^']+'/g, 'nonce')]));
  };
  const paths = ['/', '/settings', '/remotes', '/remote/none', '/icons', '/sw.js', '/a.png', '/manifest.webmanifest', '/_next/static/chunks/main.js', '/generated/a.png', '/api/x', ARTIFACT_FRAME_SHELL.PATH];
  for (const prefetch of [{}, { 'next-router-prefetch': '1' }, { purpose: 'prefetch' }, { purpose: 'other' }] as Record<string, string>[]) {
    for (const p of paths) assert.deepEqual(answer(p, { ...prefetch, [REMOTE_ROUTE.HEADER]: '1' }), answer(p, prefetch), `${p} ${JSON.stringify(prefetch)}`);
  }
  // Next 는 미리 받기의 머리말을 떼고 proxy 를 부른다. 그래서 가르는 것은 matcher 뿐이고, 머리말로 잡는 항목은 두지 않는다
  assert.ok(matchers.every((m) => !m.has));
});

test('폰 화면: `<head>` 의 글은 스타일보다 앞에 적힌다', () => {
  const html = renderToStaticMarkup(createElement('html', null,
    createElement('head', { dangerouslySetInnerHTML: { __html: REMOTE_HEAD } }),
    createElement('body', null, createElement('link', { rel: 'stylesheet', href: '/a.css', precedence: 'next' }), '몸')));
  assert.ok(html.startsWith(`<html><head><script>${TAKE_QR}</script>`), html);
  assert.ok(html.indexOf('/a.css') > html.indexOf('</script>'), html);
  // 레이아웃이 그렇게 넣는다. 자식으로 두면 스타일 뒤로 간다
  assert.match(readFileSync(join(WEB, 'app/layout.tsx'), 'utf8'), /<head suppressHydrationWarning dangerouslySetInnerHTML=\{\{ __html: REMOTE_HEAD \}\} \/>/);
});

test('폰 화면: `<head>` 에서 QR 의 글을 메모리로 옮기고 주소에서 지운다', () => {
  const run = (hash: string) => {
    const went: unknown[][] = [];
    const window: Record<string, unknown> = {};
    const location = { hash, pathname: '/remote', search: '?a=1' };
    new Function('window', 'location', 'history', TAKE_QR)(window, location, { replaceState: (...a: unknown[]) => went.push(a) });
    return { window, went };
  };
  assert.deepEqual(run('#omk1.x'), { window: { [REMOTE_ROUTE.TAKEN]: 'omk1.x' }, went: [[null, '', '/remote?a=1']] });
  assert.deepEqual(run(''), { window: {}, went: [] });
  assert.ok(!/[<&]/.test(TAKE_QR.replaceAll('&&', ''))); // 스크립트 칸을 끊지 않는다
});
