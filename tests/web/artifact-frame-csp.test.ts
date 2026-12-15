/**
 * 아티팩트 셸 CSP(lib/artifact-frame-csp, 시안 AR11) — 셸 안 아티팩트가 아무 곳에나 요청하지 못하게.
 * ① sandbox(allow-same-origin 없음)·default-src 'none'·'self' 없음(frame-ancestors 만) ② 신뢰 CDN 은 script·style·img·font·connect,
 *    인라인·eval 은 script(style 은 인라인) ③ 앱 출처는 런타임(script·style)·생성 미디어(img·media) 경로만, connect 는 막는다
 * ④ Host 가 형식에 맞지 않으면 앱 경로를 열지 않는다 ⑤ 신뢰 CDN 목록 — 단일 출처(@openmake/config)·env 덮어쓰기·구분 문자 거름
 * ⑥ 앱이 만드는 미리보기 문서(buildArtifactSrcDoc)의 외부 스크립트·스타일이 모두 정책 안에 있다
 * (실제 브라우저에서 막히는지·그려지는지는 Chromium·WebKit 실측 — PR 본문 표.)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ARTIFACT_DESIGN_RUNTIME, ARTIFACT_TRUSTED_CDNS, parseArtifactTrustedCdns } from '@openmake/config';
import {
  ARTIFACT_FRAME_APP_PATHS,
  ARTIFACT_FRAME_SANDBOX,
  artifactFrameAppOrigins,
  artifactFrameTrustedCdns,
  buildArtifactFrameCsp,
} from '../../apps/web/lib/artifact-frame-csp';
import { buildArtifactSrcDoc } from '../../apps/web/lib/artifact-render';

const CDNS = [...ARTIFACT_TRUSTED_CDNS.DEFAULTS];
const ORIGINS = artifactFrameAppOrigins('chat.example.test');

/** 정책 문자열 → 지시어별 출처 목록. */
function directives(policy: string): Map<string, string[]> {
  return new Map(policy.split(';').map((d) => d.trim().split(/\s+/)).map(([name, ...sources]) => [name, sources]));
}

test('기본 틀: sandbox(allow-same-origin 없음)·default-src none·self 는 frame-ancestors 에만·object/base/form 막음', () => {
  const d = directives(buildArtifactFrameCsp({ trustedCdns: CDNS, appOrigins: ORIGINS }));
  assert.deepEqual(d.get('sandbox'), ARTIFACT_FRAME_SANDBOX.split(' '));
  assert.ok(!ARTIFACT_FRAME_SANDBOX.includes('allow-same-origin'));
  assert.deepEqual(d.get('default-src'), ["'none'"]);
  assert.deepEqual(d.get('object-src'), ["'none'"]);
  assert.deepEqual(d.get('base-uri'), ["'none'"]);
  assert.deepEqual(d.get('form-action'), ["'none'"]);
  assert.deepEqual(d.get('frame-ancestors'), ["'self'"]);
  for (const [name, sources] of d) {
    if (name !== 'frame-ancestors') assert.ok(!sources.includes("'self'"), `${name} 에 'self' 가 없다`);
    assert.ok(!sources.includes('https:') && !sources.includes('http:') && !sources.includes('*'), `${name} 에 scheme·와일드카드 출처가 없다`);
  }
});

test('신뢰 CDN·인라인·eval: script 는 인라인+eval+CDN, style 은 인라인+CDN, img·font 는 data·blob+CDN, connect 는 CDN 만', () => {
  const d = directives(buildArtifactFrameCsp({ trustedCdns: CDNS, appOrigins: [] }));
  assert.deepEqual(d.get('script-src'), ["'unsafe-inline'", "'unsafe-eval'", ...CDNS]);
  assert.deepEqual(d.get('style-src'), ["'unsafe-inline'", ...CDNS]);
  assert.deepEqual(d.get('img-src'), ['data:', 'blob:', ...CDNS]);
  assert.deepEqual(d.get('font-src'), ['data:', 'blob:', ...CDNS]);
  assert.deepEqual(d.get('media-src'), ['data:', 'blob:']);
  assert.deepEqual(d.get('connect-src'), CDNS);
});

test('신뢰 CDN 이 없으면 connect-src 는 none(빈 지시어가 아니라 글자로)', () => {
  const d = directives(buildArtifactFrameCsp({ trustedCdns: [], appOrigins: [] }));
  assert.deepEqual(d.get('connect-src'), ["'none'"]);
});

test('앱 출처: 런타임 경로는 script·style, 생성 미디어 경로는 img·media 에만 — connect·font 와 그 밖의 경로는 열지 않는다', () => {
  assert.deepEqual(ORIGINS, ['https://chat.example.test', 'http://chat.example.test']);
  const d = directives(buildArtifactFrameCsp({ trustedCdns: CDNS, appOrigins: ORIGINS }));
  const runtime = ORIGINS.map((o) => `${o}${ARTIFACT_DESIGN_RUNTIME.WEB_BASE_PATH}/`);
  const generated = ORIGINS.map((o) => `${o}/generated/`);
  assert.deepEqual(d.get('script-src')?.slice(-2), runtime);
  assert.deepEqual(d.get('style-src')?.slice(-2), runtime);
  assert.deepEqual(d.get('img-src')?.slice(-2), generated);
  assert.deepEqual(d.get('media-src')?.slice(-2), generated);
  assert.deepEqual(d.get('connect-src'), CDNS);
  assert.deepEqual(d.get('font-src'), ['data:', 'blob:', ...CDNS]);
  // 앱 출처는 언제나 경로와 함께 — 출처만(=앱 전체) 열린 곳이 없다
  for (const [name, sources] of d) {
    for (const s of sources) if (s.includes('chat.example.test')) assert.ok(s.endsWith(ARTIFACT_FRAME_APP_PATHS.RUNTIME) || s.endsWith(ARTIFACT_FRAME_APP_PATHS.GENERATED), `${name}: ${s}`);
  }
});

test('Host 가 형식에 맞지 않으면 앱 경로를 열지 않는다(정책에 구분 문자를 끼워 넣지 못한다)', () => {
  for (const host of [null, '', 'evil.example; script-src *', 'a.example, b', 'a b', "a'b", 'a.example/x', 'a.example:99999999']) {
    assert.deepEqual(artifactFrameAppOrigins(host), [], String(host));
  }
  assert.deepEqual(artifactFrameAppOrigins('localhost:3000'), ['https://localhost:3000', 'http://localhost:3000']);
  assert.deepEqual(artifactFrameAppOrigins('[::1]:3000'), ['https://[::1]:3000', 'http://[::1]:3000']);
});

test('신뢰 CDN 목록: 단일 출처 기본값·env(공백 구분) 덮어쓰기·정책 구분 문자가 든 항목은 버린다', () => {
  assert.deepEqual(parseArtifactTrustedCdns(undefined), CDNS);
  assert.deepEqual(parseArtifactTrustedCdns('   '), CDNS);
  assert.deepEqual(parseArtifactTrustedCdns(' https://a.example\nhttps://b.example '), ['https://a.example', 'https://b.example']);
  assert.deepEqual(parseArtifactTrustedCdns("https://a.example https://b.example;script-src 'unsafe-hashes' https://c.example,x \u0007bad"), ['https://a.example']);
  const saved = process.env.ARTIFACT_VIEWER_TRUSTED_CDNS;
  try {
    process.env.ARTIFACT_VIEWER_TRUSTED_CDNS = 'https://only.example';
    assert.deepEqual(artifactFrameTrustedCdns(), ['https://only.example']);
    delete process.env.ARTIFACT_VIEWER_TRUSTED_CDNS;
    assert.deepEqual(artifactFrameTrustedCdns(), CDNS);
  } finally {
    if (saved === undefined) delete process.env.ARTIFACT_VIEWER_TRUSTED_CDNS;
    else process.env.ARTIFACT_VIEWER_TRUSTED_CDNS = saved;
  }
});

test('env 이름은 단일 출처와 같고, next.config 가 같은 이름을 빌드 env 로 넘긴다(proxy 가 글자 그대로 읽는다)', () => {
  assert.equal(ARTIFACT_TRUSTED_CDNS.ENV, 'ARTIFACT_VIEWER_TRUSTED_CDNS');
  const nextConfig = readFileSync(join(process.cwd(), 'apps/web/next.config.ts'), 'utf8');
  assert.match(nextConfig, /ARTIFACT_VIEWER_TRUSTED_CDNS: publicSetting\("ARTIFACT_VIEWER_TRUSTED_CDNS"\)/);
  const csp = readFileSync(join(process.cwd(), 'apps/web/lib/artifact-frame-csp.ts'), 'utf8');
  assert.match(csp, /process\.env\.ARTIFACT_VIEWER_TRUSTED_CDNS\b/);
});

/** CSP host-source(경로 포함) 일치 — 이 시험에 필요한 만큼만(scheme·host·경로 접두). */
function allowedBy(url: string, sources: readonly string[]): boolean {
  const u = new URL(url);
  return sources.some((s) => {
    if (!/^https?:\/\//.test(s)) return false;
    const src = new URL(s);
    if (src.host !== u.host) return false;
    if (src.protocol !== u.protocol && !(src.protocol === 'http:' && u.protocol === 'https:')) return false;
    const path = src.pathname;
    return path === '/' || (path.endsWith('/') ? u.pathname.startsWith(path) : u.pathname === path);
  });
}

test('앱이 만드는 미리보기 문서(mermaid·chart·react·디자인 시스템 react)의 외부 스크립트·스타일이 모두 정책 안에 있다', () => {
  const origin = 'https://chat.example.test';
  const d = directives(buildArtifactFrameCsp({ trustedCdns: CDNS, appOrigins: artifactFrameAppOrigins(new URL(origin).host) }));
  const docs = [
    buildArtifactSrcDoc('mermaid', 'graph TD; A-->B'),
    buildArtifactSrcDoc('chart', '{"type":"bar","data":{"labels":["a"],"datasets":[{"data":[1]}]}}'),
    buildArtifactSrcDoc('react', 'export default function App(){return <p>hi</p>}'),
    buildArtifactSrcDoc('react', "import { Button } from '@astryxdesign/core';\nexport default function App(){return <Button>hi</Button>}", { assetOrigin: origin }),
  ];
  let checked = 0;
  for (const doc of docs) {
    for (const [, url] of doc.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)) {
      assert.ok(allowedBy(url, d.get('script-src')!), `script ${url}`);
      checked++;
    }
    for (const [, url] of doc.matchAll(/<link[^>]*\bhref="([^"]+)"/g)) {
      assert.ok(allowedBy(url, d.get('style-src')!), `style ${url}`);
      checked++;
    }
  }
  assert.ok(checked >= 7, `외부 자원 ${checked}개 확인`);
});
