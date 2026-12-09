// fetch-vendor.sh — 뷰어 라이브러리를 판·sha256 으로 고정해 data/vendor 에 받는다. 'omk env update' 가 배포마다 부르므로
// ① 이미 고정 판이면 받지 않고 ② 받지 못하거나 내용이 다르면 그 파일은 있던 것을 두고 ③ bootstrap.js 는 그래도 저장소에
// 맞추고(라이브러리 캐시 키 ?v= 를 채워서) ④ --check 는 받지도 쓰지도 않는다. 네트워크는 쓰지 않는다 — curl 은 PATH 앞에 둔 가짜다.
// 고정 sha256 은 실제 라이브러리 바이트 없이는 맞출 수 없으므로, 동작 시험은 스크립트 사본의 *_SHA256 값만 가짜 내용의
// sha256 으로 바꿔 돌린다(그 밖의 줄은 원본 그대로). 실제 고정 값으로는 받는 주소와 실패 경로를 본다.
// 디자인 시스템 런타임(astryx-runtime.*)은 받지 않고 빌드한다 — 시험은 ARTIFACT_RUNTIME_BUILD 로 가짜 빌더를 준다
// (실제 빌드는 infra/artifact-runtime/runtime.test.mjs 가 본다).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, requestInterceptor } from 'jsdom';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SCRIPT = readFileSync(join(HERE, 'fetch-vendor.sh'), 'utf8');
const BOOTSTRAP = join(HERE, 'vendor/bootstrap.js');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

// 스크립트의 고정 값(NAME="…")과 받는 줄(pinned <파일> "<주소>" "$<SHA 변수>")을 읽는다.
const VARS = Object.fromEntries([...SCRIPT.matchAll(/^([A-Z_]+_(?:VERSION|SHA256))="([^"]*)"/gm)].map((m) => [m[1], m[2]]));
const PINS = [...SCRIPT.matchAll(/^pinned\s+(\S+)\s+"([^"]+)"\s+"\$([A-Z0-9_]+)"\s*$/gm)].map(([, file, template, shaVar]) => ({
  file,
  template,
  shaVar,
  url: template.replace(/\$([A-Z0-9_]+)/g, (_, name) => VARS[name] ?? `<${name} 없음>`),
}));
const fake = (url) => `fake:${url}`;

// vendor 에 있어야 할 bootstrap.js — 저장소 파일의 /*@vendor-v@*/ 자리에 "파일":"sha256 앞 12자" 를 고정 목록 순서로 채운 것.
// shas: 파일 → 그 파일 내용의 sha256 (vendor 에 없는 파일은 빼고 넘긴다)
const VKEY_LEN = 12;
const PLACEHOLDER = '/*@vendor-v@*/';
function renderedBootstrap(shas) {
  const keys = PINS.filter((p) => shas[p.file]).map((p) => `"${p.file}":"${shas[p.file].slice(0, VKEY_LEN)}"`).join(',');
  return readFileSync(BOOTSTRAP, 'utf8').replace(PLACEHOLDER, keys);
}
const fakeShas = () => Object.fromEntries(PINS.map((p) => [p.file, sha256(fake(p.url))]));

// curl 대신: 받은 주소를 적고, FAKE_FAIL 이 든 주소는 exit 22, FAKE_WRONG 이 든 주소는 다른 내용, 그 밖은 "fake:<주소>".
function fakeCurlDir() {
  const bin = mkdtempSync(join(tmpdir(), 'viewer-fake-curl-'));
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; http*) url="$1" ;; esac; shift; done
echo "$url" >> "$FAKE_CURL_LOG"
if [ -n "\${FAKE_FAIL:-}" ] && [[ "$url" == *"$FAKE_FAIL"* ]]; then exit 22; fi
if [ -n "\${FAKE_WRONG:-}" ] && [[ "$url" == *"$FAKE_WRONG"* ]]; then printf 'wrong' > "$out"; exit 0; fi
printf 'fake:%s' "$url" > "$out"
`);
  chmodSync(join(bin, 'curl'), 0o755);
  return bin;
}

// 가짜 런타임 빌더 — --out <dir> 에 "runtime:<FAKE_RUNTIME_V>:<파일>" 을 쓴다. FAKE_RUNTIME_FAIL 이면 쓰지 않고 exit 1.
const RUNTIME_FILES = ['astryx-runtime.js', 'astryx-runtime.css'];
const fakeRuntime = (file, v = '1') => `runtime:${v}:${file}`;
const FAKE_BUILDER = join(mkdtempSync(join(tmpdir(), 'viewer-fake-runtime-')), 'build.mjs');
writeFileSync(FAKE_BUILDER, `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.env.FAKE_RUNTIME_FAIL) { console.error('fake build failed'); process.exit(1); }
const out = process.argv[process.argv.indexOf('--out') + 1];
for (const f of ${JSON.stringify(RUNTIME_FILES)}) writeFileSync(join(out, f), 'runtime:' + (process.env.FAKE_RUNTIME_V || '1') + ':' + f);
`);
process.on('exit', () => rmSync(dirname(FAKE_BUILDER), { recursive: true, force: true }));

// 스크립트(원본 또는 sha256 을 바꾼 사본)를 가짜 curl·가짜 런타임 빌더로 돌린다.
function run(scriptPath, dataDir, { args = [], env = {} } = {}) {
  const bin = fakeCurlDir();
  const log = join(bin, 'urls.log');
  try {
    const result = spawnSync('bash', [scriptPath, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ARTIFACT_VIEWER_DATA_DIR: dataDir, FAKE_CURL_LOG: log, ARTIFACT_RUNTIME_BUILD: FAKE_BUILDER, ...env },
    });
    return { ...result, urls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [] };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

// sha256 만 "fake:<주소>" 의 것으로 바꾼 사본 — bootstrap.js 는 사본 옆 vendor/ 에 둔다(스크립트가 $HERE/vendor 에서 읽는다).
function fakePinnedCopy(dir) {
  const shas = Object.fromEntries(PINS.map((p) => [p.shaVar, sha256(fake(p.url))]));
  const text = SCRIPT.replace(/^([A-Z_]+_SHA256)="[0-9a-f]{64}"/gm, (m, name) => (shas[name] ? `${name}="${shas[name]}"` : m));
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  writeFileSync(join(dir, 'fetch-vendor.sh'), text);
  copyFileSync(BOOTSTRAP, join(dir, 'vendor/bootstrap.js'));
  return join(dir, 'fetch-vendor.sh');
}

const snapshot = (dir) => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const leftovers = (dir) => readdirSync(dir).filter((f) => f.endsWith('.download'));

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-vendor-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
async function withTmpAsync(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-vendor-'));
  try {
    return await fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('bootstrap.js 가 부르는 라이브러리는 전부 정확한 판·sha256 으로 고정돼 있다', () => {
  const loaded = [...readFileSync(BOOTSTRAP, 'utf8').matchAll(/load\("\/vendor\/([^"]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual([...PINS.map((p) => p.file)].sort(), [...new Set(loaded)].sort(), 'bootstrap.js 가 부르는 파일과 고정 목록이 다르다');
  for (const [name, value] of Object.entries(VARS)) {
    assert.match(value, name.endsWith('_VERSION') ? /^\d+\.\d+\.\d+$/ : /^[0-9a-f]{64}$/, `${name}="${value}"`);
  }
  for (const pin of PINS) {
    assert.ok(VARS[pin.shaVar], `${pin.file}: ${pin.shaVar} 가 없다`);
    assert.match(pin.template, /@\$[A-Z_]+_VERSION\//, `${pin.file}: 주소에 고정 판 변수가 없다 — ${pin.template}`);
    assert.match(pin.url, /@\d+\.\d+\.\d+\//, `${pin.file}: ${pin.url}`);
  }
  assert.equal(new Set(PINS.map((p) => p.shaVar)).size, PINS.length, '파일마다 sha256 이 따로 있어야 한다');
  const react = PINS.find((p) => p.file === 'react.production.min.js').url.match(/@(\d+\.\d+\.\d+)\//)[1];
  const reactDom = PINS.find((p) => p.file === 'react-dom.production.min.js').url.match(/@(\d+\.\d+\.\d+)\//)[1];
  assert.equal(reactDom, react, 'react·react-dom 은 같은 판이어야 한다');
  // 확인 없이 받는 길이 없어야 한다 — curl 은 pinned() 안의 한 곳뿐이다.
  const curls = SCRIPT.split('\n').filter((line) => !/^\s*#/.test(line) && /\bcurl\s/.test(line));
  assert.equal(curls.length, 1, curls.join('\n'));
  // 캐시 키 자리는 하나 — fetch-vendor.sh 가 채우는 곳이다. 키 길이는 스크립트와 시험이 같다.
  assert.equal(readFileSync(BOOTSTRAP, 'utf8').split(PLACEHOLDER).length - 1, 1, `bootstrap.js 에 ${PLACEHOLDER} 가 꼭 하나 있어야 한다`);
  assert.match(SCRIPT, new RegExp(`^VKEY_LEN=${VKEY_LEN}$`, 'm'));
});

test('실제 고정 값: 고정한 주소에서만 받고, 내용이 다르면 있던 파일을 두고 실패하되 bootstrap.js 는 맞춘다', () => withTmp((data) => {
  const vendor = join(data, 'vendor');
  mkdirSync(vendor);
  writeFileSync(join(vendor, 'mermaid.min.js'), 'old mermaid');
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');

  const r = run(join(HERE, 'fetch-vendor.sh'), data);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(r.urls, PINS.map((p) => p.url));
  for (const pin of PINS) assert.match(r.stderr, new RegExp(`${pin.file.replace(/\./g, '\\.')} 의 sha256 이 다릅니다`));
  assert.match(r.stderr, /vendor 준비 실패/);
  assert.equal(readFileSync(join(vendor, 'mermaid.min.js'), 'utf8'), 'old mermaid', '있던 mermaid.min.js 를 덮었다');
  // 캐시 키는 실제로 남은 파일의 것 — 받지 못한 고정 판의 sha256 을 쓰면 옛 내용이 새 키로 브라우저에 캐시된다. 없는 파일은 키도 없다.
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), renderedBootstrap({ 'mermaid.min.js': sha256('old mermaid') }),
    '라이브러리 실패로 bootstrap.js 를 맞추지 않았거나, 남은 파일과 다른 캐시 키를 적었다');
  assert.deepEqual(readdirSync(vendor).sort(), ['astryx-runtime.css', 'astryx-runtime.js', 'bootstrap.js', 'mermaid.min.js'],
    '확인하지 못한 파일이 생겼다(런타임은 빌드한 것이라 받기 실패와 무관하게 들어온다)');
}));

test('이미 고정 판이면 받지 않고, --check 는 받지도 쓰지도 않는다', () => withTmp((dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  const vendor = join(data, 'vendor');

  const first = run(script, data);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(first.urls, PINS.map((p) => p.url));
  for (const pin of PINS) assert.equal(readFileSync(join(vendor, pin.file), 'utf8'), fake(pin.url));
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), renderedBootstrap(fakeShas()));
  assert.match(first.stdout, new RegExp(`받음 ${PINS.length} · 그대로 0`));

  const second = run(script, data);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(second.urls, [], '고정 판이 그대로인데 다시 받았다');
  assert.match(second.stdout, new RegExp(`받음 0 · 그대로 ${PINS.length}`));
  assert.match(second.stdout, /= bootstrap\.js/, '같은 판인데 bootstrap.js 를 다시 썼다');

  const before = snapshot(vendor);
  const check = run(script, data, { args: ['--check'] });
  assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(check.urls, []);
  assert.deepEqual(snapshot(vendor), before);

  // 한 파일이 바뀌었으면 --check 는 알리기만 하고, 그냥 돌리면 그 파일만 다시 받는다.
  const babel = PINS.find((p) => p.file === 'babel.min.js');
  writeFileSync(join(vendor, 'babel.min.js'), 'tampered');
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');
  const drift = run(script, data, { args: ['--check'] });
  assert.equal(drift.status, 1);
  assert.deepEqual(drift.urls, []);
  assert.match(drift.stderr, /babel\.min\.js 이 고정 판이 아닙니다/);
  assert.match(drift.stderr, /bootstrap\.js 가 저장소의 것과 다릅니다/);
  assert.equal(readFileSync(join(vendor, 'babel.min.js'), 'utf8'), 'tampered', '--check 가 파일을 고쳤다');
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), 'old bootstrap', '--check 가 bootstrap.js 를 고쳤다');

  const repair = run(script, data);
  assert.equal(repair.status, 0, repair.stderr);
  assert.deepEqual(repair.urls, [babel.url]);
  assert.equal(readFileSync(join(vendor, 'babel.min.js'), 'utf8'), fake(babel.url));
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), renderedBootstrap(fakeShas()));

  // 저장소 그대로(캐시 키를 채우지 않은) bootstrap.js 는 고정 판과 다른 것으로 본다.
  copyFileSync(BOOTSTRAP, join(vendor, 'bootstrap.js'));
  const raw = run(script, data, { args: ['--check'] });
  assert.equal(raw.status, 1);
  assert.match(raw.stderr, /bootstrap\.js 가 저장소의 것과 다릅니다/);
}));

test('라이브러리 판을 올리면 저장소 bootstrap.js 가 그대로여도 vendor 의 bootstrap.js(캐시 키)가 바뀐다', () => withTmp((dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  const vendor = join(data, 'vendor');
  assert.equal(run(script, data).status, 0);
  const before = readFileSync(join(vendor, 'bootstrap.js'), 'utf8');

  // mermaid 판만 올린 사본 — 주소가 바뀌어 가짜 내용(과 그 sha256)도 바뀐다. bootstrap.js 는 같은 저장소 파일이다.
  const mermaid = PINS.find((p) => p.file === 'mermaid.min.js');
  const nextUrl = mermaid.url.replace(`@${VARS.MERMAID_VERSION}/`, '@99.0.0/');
  const text = readFileSync(script, 'utf8')
    .replace(/^MERMAID_VERSION="[^"]*"/m, 'MERMAID_VERSION="99.0.0"')
    .replace(/^MERMAID_SHA256="[0-9a-f]{64}"/m, `MERMAID_SHA256="${sha256(fake(nextUrl))}"`);
  writeFileSync(script, text);

  const bumped = run(script, data);
  assert.equal(bumped.status, 0, bumped.stderr);
  assert.deepEqual(bumped.urls, [nextUrl], '올린 판만 받아야 한다');
  assert.match(bumped.stdout, /→ bootstrap\.js/);
  const after = readFileSync(join(vendor, 'bootstrap.js'), 'utf8');
  assert.notEqual(after, before, '라이브러리 판이 바뀌었는데 bootstrap.js 가 그대로다 — 브라우저가 옛 판을 7일 캐시한다');
  assert.equal(after, renderedBootstrap({ ...fakeShas(), 'mermaid.min.js': sha256(fake(nextUrl)) }));
}));

// 브라우저에서: vendor 의 bootstrap.js 는 라이브러리를 ?v=<그 파일 sha256 앞 12자> 로 부르고, 저장소 그대로면 ?v= 없이 부른다.
// /vendor 는 nginx 대신 파일로 답하고 그 밖의 요청은 404(밖으로 나가지 않는다). marked 는 받은 주소만 보면 되므로 작은 대역이다.
async function requestedLibraryUrls(bootstrapFile) {
  const requested = [];
  const island = JSON.stringify({ kind: 'markdown', lang: null, content: '# 제목' });
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
<div id="__av_root"></div>
<script type="application/json" id="__av_data">${island}</script>
<script src="/vendor/bootstrap.js?v=test"></script>
</body></html>`, {
    url: 'https://viewer.test/a/pub-1/',
    runScripts: 'dangerously',
    resources: {
      interceptors: [requestInterceptor((request) => {
        const url = new URL(request.url);
        if (url.pathname === '/vendor/bootstrap.js') {
          return new Response(readFileSync(bootstrapFile), { headers: { 'Content-Type': 'application/javascript' } });
        }
        if (url.pathname.startsWith('/vendor/')) {
          requested.push(`${url.pathname}${url.search}`);
          return new Response('window.marked = { parse: function (s) { return "<p>" + s + "</p>"; } };',
            { headers: { 'Content-Type': 'application/javascript' } });
        }
        return new Response('', { status: 404 });
      })],
    },
  });
  try {
    const root = dom.window.document.getElementById('__av_root');
    for (let i = 0; i < 200 && !root.querySelector('.av-md'); i++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(root.querySelector('.av-md'), `markdown 이 그려지지 않았다: ${root.innerHTML || '(빈 화면)'}`);
    return requested;
  } finally {
    dom.window.close();
  }
}

test('브라우저는 vendor 의 bootstrap.js 가 채운 캐시 키로 라이브러리를 부른다', () => withTmpAsync(async (dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  assert.equal(run(script, data).status, 0);
  const marked = PINS.find((p) => p.file === 'marked.min.js');
  assert.deepEqual(await requestedLibraryUrls(join(data, 'vendor', 'bootstrap.js')),
    [`/vendor/marked.min.js?v=${sha256(fake(marked.url)).slice(0, VKEY_LEN)}`]);
  assert.deepEqual(await requestedLibraryUrls(BOOTSTRAP), ['/vendor/marked.min.js'], '캐시 키가 없으면 ?v= 없이 불러야 한다');
}));

test('받지 못하거나 내용이 다른 파일만 있던 것을 두고, 나머지와 bootstrap.js 는 맞춘 뒤 실패한다', () => withTmp((dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  const vendor = join(data, 'vendor');
  mkdirSync(vendor, { recursive: true });
  for (const pin of PINS) writeFileSync(join(vendor, pin.file), `old:${pin.file}`);
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');

  const r = run(script, data, { env: { FAKE_FAIL: '@babel/standalone@', FAKE_WRONG: 'mermaid@' } });
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(r.urls, PINS.map((p) => p.url), '한 파일이 실패해도 나머지를 계속 받아야 한다');
  assert.match(r.stderr, /babel\.min\.js 을 받지 못했습니다/);
  assert.match(r.stderr, /mermaid\.min\.js 의 sha256 이 다릅니다/);
  assert.match(r.stderr, /vendor 준비 실패: mermaid\.min\.js babel\.min\.js/);
  for (const pin of PINS) {
    const kept = pin.file === 'babel.min.js' || pin.file === 'mermaid.min.js';
    assert.equal(readFileSync(join(vendor, pin.file), 'utf8'), kept ? `old:${pin.file}` : fake(pin.url), pin.file);
  }
  // 있던 것을 둔 두 파일은 그 파일의 sha256 으로, 나머지는 받은 고정 판의 sha256 으로 캐시 키를 채운다.
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), renderedBootstrap({
    ...fakeShas(),
    'babel.min.js': sha256('old:babel.min.js'),
    'mermaid.min.js': sha256('old:mermaid.min.js'),
  }));
  assert.deepEqual(leftovers(vendor), [], '받다 만 파일이 남았다');
}));

test('디자인 시스템 런타임: 빌드해 넣고, 같으면 두고, --check 는 알리기만 하고, 빌드 실패는 있던 파일을 둔다', () => withTmp((dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  const vendor = join(data, 'vendor');
  const runtime = () => Object.fromEntries(RUNTIME_FILES.map((f) => [f, readFileSync(join(vendor, f), 'utf8')]));
  const expected = (v) => Object.fromEntries(RUNTIME_FILES.map((f) => [f, fakeRuntime(f, v)]));

  const first = run(script, data);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(runtime(), expected('1'));
  assert.match(first.stdout, /→ astryx-runtime\.js \(빌드\)/);
  assert.match(first.stdout, /런타임 빌드 2/);
  // 런타임은 bootstrap.js 의 고정 판 캐시 키에 들지 않는다(뷰어 서비스가 서빙 중인 파일로 ?v= 를 붙인다).
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), renderedBootstrap(fakeShas()));

  const same = run(script, data);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /= astryx-runtime\.js \(빌드 결과와 같음\)/);
  assert.match(same.stdout, /런타임 빌드 0/);

  // 설치가 바뀌어 빌드 결과가 달라졌다 — --check 는 알리기만 한다.
  const before = snapshot(vendor);
  const drift = run(script, data, { args: ['--check'], env: { FAKE_RUNTIME_V: '2' } });
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /astryx-runtime\.js 이 지금 설치로 빌드한 것과 다릅니다/);
  assert.deepEqual(snapshot(vendor), before, '--check 가 vendor 를 바꿨다');

  const rebuilt = run(script, data, { env: { FAKE_RUNTIME_V: '2' } });
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.deepEqual(runtime(), expected('2'));

  // 빌드하지 못하면 있던 파일을 두고 실패로 끝나되, bootstrap.js 는 맞춘다.
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');
  const failed = run(script, data, { env: { FAKE_RUNTIME_FAIL: '1', FAKE_RUNTIME_V: '3' } });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /디자인 시스템 런타임을 빌드하지 못했습니다/);
  assert.match(failed.stderr, /vendor 준비 실패: astryx-runtime\.js astryx-runtime\.css/);
  assert.deepEqual(runtime(), expected('2'), '빌드 실패에 있던 런타임을 지웠거나 바꿨다');
  assert.equal(readFileSync(join(vendor, 'bootstrap.js'), 'utf8'), renderedBootstrap(fakeShas()));
  assert.deepEqual(readdirSync(vendor).filter((f) => f.startsWith('.')), [], '빌드 임시 폴더가 남았다');
}));
