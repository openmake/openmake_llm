// 뷰어 nginx 설정의 보안 규칙 — 인가를 묻는 경로와 파일을 찾는 경로가 갈라지지 않는지 본다.
// 설정 글자만 보는 시험이다 — nginx 를 바꿀 때는 컨테이너를 띄워 실제 응답도 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const conf = readFileSync(new URL('./nginx.conf', import.meta.url), 'utf8')
  .split('\n').filter((line) => !line.trim().startsWith('#')).join('\n');

/** `location <머리> { … }` 의 본문 — 안에 중괄호가 없는 블록만 쓴다 */
function location(head) {
  const at = conf.indexOf(`location ${head} {`);
  assert.notEqual(at, -1, `location ${head} 가 없다`);
  const start = conf.indexOf('{', at) + 1;
  return conf.slice(start, conf.indexOf('\n    }', start) === -1 ? conf.indexOf('}', start) : conf.indexOf('\n    }', start));
}
const DOCUMENT = '~ ^/a/[A-Za-z0-9-]+/(?:index\\.html)?\\z';

test('인가에는 원문 주소가 아니라 파일을 찾는 정규화된 주소를 넘긴다', () => {
  assert.doesNotMatch(conf, /\$request_uri/);
  assert.match(location(DOCUMENT), /set \$viewer_document \$uri\$is_args\$args;/);
  assert.match(location('= /_authz'), /proxy_set_header X-Original-URI \$viewer_document;/);
});

/** 블록 안의 `add_header <이름> "<값>" always;` 값 */
function header(block, name) {
  return new RegExp(`add_header ${name} "([^"]*)" always;`).exec(block)?.[1];
}

test('게시 문서는 불투명 출처로 샌드박스한다 — allow-same-origin 이 없고 COOP 를 함께 보내지 않는다', () => {
  const csp = header(location(DOCUMENT), 'Content-Security-Policy').split('; ');
  assert.deepEqual(csp.find((d) => d.startsWith('sandbox')).split(' '),
    ['sandbox', 'allow-scripts', 'allow-popups', 'allow-modals', 'allow-downloads', 'allow-forms']);
  assert.ok(csp.includes("frame-ancestors 'none'"));
  assert.equal(header(location(DOCUMENT), 'Cross-Origin-Opener-Policy'), undefined);
});

test('헤더에 함께 둔 지시문은 게시 문서의 <meta> CSP 와 값이 같다 — <meta> 가 무시되는 둘은 헤더에만 있다', () => {
  const service = readFileSync(new URL('../../apps/api/src/services/artifact-viewer-service.ts', import.meta.url), 'utf8');
  for (const directive of header(location(DOCUMENT), 'Content-Security-Policy').split('; ')) {
    const headerOnly = /^(?:sandbox|frame-ancestors) /.test(directive);
    assert.equal(service.includes(`"${directive}"`), !headerOnly, `cspContent 와 어긋난 지시문: ${directive}`);
  }
});

test('게시 문서는 앞단이 고치지 못하게 보내고, 아이콘 요청에는 샌드박스 문서가 받을 수 있는 빈 답을 준다', () => {
  assert.equal(header(location(DOCUMENT), 'Cache-Control'), 'no-store, no-transform');
  assert.match(location(DOCUMENT), /gzip on;/);
  assert.match(location('= /favicon.ico'), /return 204;/);
  assert.equal(header(location('= /favicon.ico'), 'Cross-Origin-Resource-Policy'), 'cross-origin');
});

test('라이브러리는 샌드박스 문서(교차 출처)가 받을 수 있게 연다', () => {
  assert.equal(header(location('/vendor/'), 'Cross-Origin-Resource-Policy'), 'cross-origin');
  assert.equal(header(location('/vendor/'), 'Access-Control-Allow-Origin'), '*');
  assert.equal(header(location('/vendor/'), 'X-Content-Type-Options'), 'nosniff');
});

test('게시 문서는 인가를 거치고, 라이브러리와 게시 문서가 아닌 주소는 내지 않는다', () => {
  assert.match(location(DOCUMENT), /auth_request \/_authz;/);
  const heads = [...conf.matchAll(/location ([^{]+) \{/g)].map((m) => m[1]);
  assert.deepEqual(heads.sort(), ['/', '/vendor/', '= /_authz', '= /favicon.ico', DOCUMENT].sort());
  assert.match(conf, /location \/ \{ return 404; \}/);
});
