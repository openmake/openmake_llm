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

test('게시 문서는 인가를 거치고, 라이브러리와 게시 문서가 아닌 주소는 내지 않는다', () => {
  assert.match(location(DOCUMENT), /auth_request \/_authz;/);
  const heads = [...conf.matchAll(/location ([^{]+) \{/g)].map((m) => m[1]);
  assert.deepEqual(heads.sort(), ['/', '/vendor/', '= /_authz', DOCUMENT].sort());
  assert.match(conf, /location \/ \{ return 404; \}/);
});
