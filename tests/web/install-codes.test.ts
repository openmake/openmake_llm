/**
 * 설치 서버의 거절·안내 코드에 화면 문구가 있는가 — 없으면 다른 언어 화면에도 서버의 한국어 문장이 그대로 나온다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const ROOT = process.cwd(); // run-tests.mjs 가 저장소 루트를 cwd 로 준다
// 서버 파일은 저장소 경로를 그대로 적는다 — scripts/ci/web-tests-needed.mjs 가 이것을 보고, 그 파일을 바꾼 PR 에서 웹 시험을 돌린다
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return name.endsWith('.ts') ? [readFileSync(path, 'utf8')] : [];
  });
}

/** `const 이름 … = { CODE: …, }` 의 열쇠 */
function tableKeys(source: string, name: string): string[] {
  const body = new RegExp(`const ${name}\\b[^=]*=\\s*\\{([\\s\\S]*?)\\n\\}`).exec(source)?.[1];
  assert.ok(body, `${name} 표를 찾지 못함`);
  return [...body.matchAll(/^\s+([A-Z][A-Z0-9_]+):/gm)].map((m) => m[1]);
}

/** 계획을 끝내지 않는 코드 — 파일 하나를 건너뛰고 안내로 남거나, 주소 해석·게시 단계에서 먼저 걸린다 */
const NOT_A_FAILURE = /_FILE_(?:NOT_FOUND|TOO_LARGE)$|^INTERNAL_BUNDLE_(?:UNSUPPORTED|TOO_MANY_ENTRIES)$|^INVALID_OCI_REFERENCE$/;

const codes = new Set([
  ...tableKeys(read('apps/api/src/errors/install.error.ts'), 'INSTALL_ERROR_STATUS'),
  ...tableKeys(read('apps/api/src/config/install-address.ts'), 'ADDRESS_MESSAGES'),
  ...tableKeys(read('apps/api/src/addons/mcp-runtime/sign-in-error.ts'), 'SIGN_IN_MESSAGES'),
  'MCP_CONNECT_FAILED',
  ...[read('apps/api/src/errors/install.error.ts'), ...sources(join(ROOT, 'apps/api/src/install'))]
    .flatMap((s) => [...s.matchAll(/new InstallError\(\s*'([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1])),
  // 계획의 안내와 막힌 사유 — NOTICE 는 코드 없이 글로 남은 안내다
  ...sources(join(ROOT, 'apps/api/src/install')).flatMap((s) => [...s.matchAll(/\bcode: '([A-Z][A-Z0-9_]+)'/g)].map((m) => m[1])).filter((c) => c !== 'NOTICE'),
  // 원본을 읽는 계층은 `CODE: 사유` 문자열 오류를 던진다
  ...sources(join(ROOT, 'apps/api/src/agents/git-ingest'))
    .flatMap((s) => [...s.matchAll(/new Error\(\s*['`]([A-Z][A-Z0-9_]+):/g)].map((m) => m[1]))
    .filter((c) => !NOT_A_FAILURE.test(c)),
]);

for (const locale of ['ko', 'en', 'ja', 'zh', 'de']) {
  test(`거절·안내 코드의 문구 — ${locale}`, () => {
    const messages = JSON.parse(readFileSync(join(ROOT, `apps/web/messages/${locale}.json`), 'utf8')).install.codes;
    assert.ok(codes.size > 40, `코드를 너무 적게 찾음: ${codes.size}`);
    assert.deepEqual([...codes].filter((c) => !messages[c]), []);
  });
}

/** 연결 실패 사유 — 설치 결과와 커넥터 화면이 같은 문구를 쓴다 */
const reasons = [.../type McpConnectErrorCode =([\s\S]*?);/.exec(read('apps/api/src/config/mcp-connect-errors.ts'))![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

for (const locale of ['ko', 'en', 'ja', 'zh', 'de']) {
  test(`연결 실패 사유의 문구 — ${locale}`, () => {
    const messages = JSON.parse(readFileSync(join(ROOT, `apps/web/messages/${locale}.json`), 'utf8'));
    assert.ok(reasons.length > 5, `사유를 너무 적게 찾음: ${reasons.length}`);
    assert.deepEqual(Object.keys(messages.install.connection.reason ?? {}).sort(), [...reasons].sort());
  });
}
