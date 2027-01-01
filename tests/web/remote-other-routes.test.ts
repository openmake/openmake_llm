/**
 * 폰 화면(`/remote`)을 더하기 전의 코드와 견준다 — 다른 경로가 받는 응답 머리말이 글자까지 같은가.
 *
 * `remote-other-routes.json` 은 그 화면이 없던 코드로 적은 것이다. 화면을 만드는 쪽의 머리말은 여기 없다(실제 서버로 따로 본다) —
 * next.config 의 headers 와 proxy 가 붙이는 것 전부를, Next 가 짝짓는 방식 그대로 모은다.
 * 머리말의 정책을 일부러 바꿨으면 `RECORD_OTHER_ROUTES=1` 로 이 시험을 돌려 다시 적고, 바뀐 줄이 뜻한 것뿐인지 본다.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { getMiddlewareMatchers } from 'next/dist/build/analysis/get-page-static-info';
import { FLIGHT_HEADERS } from 'next/dist/client/components/app-router-headers';
import { getMiddlewareRouteMatcher } from 'next/dist/shared/lib/router/utils/middleware-route-matcher';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import { NextRequest } from 'next/server';
import { config, proxy } from '../../apps/web/proxy';

const ROOT = process.cwd();
const SAVED = join(ROOT, 'tests/web/remote-other-routes.json');
const PATHS = [
  '/Remote', '/REMOTE', '/rEmote', '/remote/', '/Remote/', '/remote/none', '/REMOTE/none', '/remote/a/b', '/%72emote', '/remote%2F', '/remote.txt', '//remote',
  '/remotes', '/remot', '/x/remote', '/', '/settings', '/api-keys', '/none', '/share/abc', '/sw.js', '/favicon.ico', '/manifest.webmanifest',
  '/artifact-frame.html', '/generated/reports/a.html', '/_next/static/chunks/a.js', '/api/remote/ws', '/icons/a.png',
];
const REQUESTS: Record<string, Record<string, string>> = {
  plain: {}, prefetch: { 'next-router-prefetch': '1' }, purpose: { purpose: 'prefetch' }, rsc: { rsc: '1', 'next-url': '/remote' },
};

type Rule = { source: string; headers: { key: string; value: string }[]; has?: unknown; missing?: unknown };
/** next.config 가 읽는 화면 밖의 파일. 이것만 바뀐 PR 에서도 이 시험이 돌게 적어 둔다(outside-read-guard) */
const CONFIG_READS = ['scripts/resolve-ports.cjs'];

async function rules(): Promise<Rule[]> {
  for (const path of CONFIG_READS) assert.ok(existsSync(join(ROOT, path)), path);
  const file = join(ROOT, 'apps/web/next.config.ts');
  const made = await build({
    entryPoints: [file], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'warning',
    define: { 'import.meta.url': JSON.stringify(pathToFileURL(file).href) },
  });
  process.chdir(join(ROOT, 'apps/web')); // next-intl 이 i18n/request.ts 를 여기서 찾는다
  try {
    const module = { exports: {} as { default: { headers: () => Promise<Rule[]> } } };
    new Function('require', 'module', 'exports', made.outputFiles[0].text)(createRequire(file), module, module.exports);
    return await module.exports.default.headers();
  } finally {
    process.chdir(ROOT);
  }
}

const STRIPPED: readonly string[] = FLIGHT_HEADERS;
/** Next 는 온 그대로의 경로나 푼 경로가 맞으면 proxy 를 부른다 */
function unescaped(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/** 같은 머리말을 받는 요청끼리 묶는다 */
async function collect(): Promise<{ headers: string[]; requests: string[] }[]> {
  const all = (await rules()).map((rule) => {
    assert.ok(!rule.has && !rule.missing, '조건이 붙은 규칙은 이 시험이 아직 모른다');
    return { ...rule, match: getPathMatch(rule.source, { strict: true, removeUnnamedParams: true }) };
  });
  const reaches = getMiddlewareRouteMatcher(getMiddlewareMatchers(config.matcher, {}));
  const got = new Map<string, { headers: string[]; requests: string[] }>();
  for (const path of PATHS) {
    for (const [name, sent] of Object.entries(REQUESTS)) {
      const lines = all.filter((r) => r.match(path)).flatMap((r) => r.headers.map(({ key, value }) => `config ${key}: ${value}`));
      if ([path, unescaped(path)].some((p) => reaches(p, { headers: sent } as never, {}))) {
        // Next 는 이 머리말들을 지우고 proxy 를 부른다
        const given = Object.fromEntries(Object.entries(sent).filter(([key]) => !STRIPPED.includes(key)));
        const res = proxy(new NextRequest(`https://chat.example.test${path}`, { headers: { host: 'chat.example.test', ...given } }));
        // 요청을 고쳐 넘기는 것(x-middleware-*)은 응답으로 나가지 않는다. nonce 는 요청마다 다르다
        for (const [key, value] of res.headers) if (!key.startsWith('x-middleware-')) lines.push(`proxy ${key}: ${value.replace(/'nonce-[^']+'/g, "'nonce-'")}`);
      }
      const key = JSON.stringify(lines);
      if (!got.has(key)) got.set(key, { headers: lines, requests: [] });
      got.get(key)!.requests.push(`${path} ${name}`);
    }
  }
  return [...got.values()];
}

/**
 * 승인된 예외(이 화면의 범위로 정함). 하나뿐이다. 풀면 `/remote` 가 되는 다른 글자의 주소를 앱의 라우터가 미리 받을 때, 머리말 없는 404 에 보고 전용 정책이 붙는다
 * (그 주소를 보통으로 부를 때와 같아진다). Next 가 푼 경로로 고르고 그 머리말을 지워, matcher 로도 proxy 로도 가를 수 없다.
 */
const EXCEPT = '/%72emote prefetch';

const byRequest = (groups: { headers: string[]; requests: string[] }[]) => Object.fromEntries(groups.flatMap((g) => g.requests.map((r) => [r, g.headers])));

test('폰 화면을 더하기 전과 다른 경로의 응답 머리말이 글자까지 같다', async () => {
  const groups = await collect();
  if (process.env.RECORD_OTHER_ROUTES) writeFileSync(SAVED, `${JSON.stringify(groups, null, 1)}\n`);
  const { [EXCEPT]: gotExcept, ...got } = byRequest(groups);
  const { [EXCEPT]: wasExcept, ...was } = byRequest(JSON.parse(readFileSync(SAVED, 'utf8')));
  assert.equal(Object.keys(was).length, PATHS.length * Object.keys(REQUESTS).length - 1);
  assert.deepEqual(got, was);
  // 더해진 것은 둘뿐이고 나머지는 글자까지 같다
  const isAllowed = (line: string) => ['proxy content-security-policy-report-only', 'proxy reporting-endpoints'].includes(line.split(':')[0]);
  assert.ok(!wasExcept.some(isAllowed));
  assert.deepEqual(gotExcept.filter((line) => !isAllowed(line)), wasExcept);
});
