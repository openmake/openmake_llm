// 아티팩트 뷰어의 markdown 종류 — 범위를 적은 물결표("3~5개 … 10~20분") 둘 사이가 취소선으로 그려지던 결함.
// marked 의 GFM 취소선이 `~한 개~` 도 받기 때문이다(웹은 #2213 에서 remark-gfm singleTilde:false 로 고쳤다).
// 운영 뷰어가 서빙하는 것과 같은 바이트(fetch-vendor.sh 가 판·sha256 으로 고정한 marked.min.js)와
// 저장소의 bootstrap.js 를 JSDOM 페이지에 <script src> 로 올려 `~~두 개~~` 만 취소선으로 그리는지 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, requestInterceptor } from 'jsdom';

const require = createRequire(import.meta.url);
const HERE = fileURLToPath(new URL('.', import.meta.url));
const BOOTSTRAP = join(HERE, 'vendor/bootstrap.js');
const FETCH_VENDOR = join(HERE, 'fetch-vendor.sh');
const MARKED = require.resolve('marked/marked.min.js');
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const pinned = (name) => readFileSync(FETCH_VENDOR, 'utf8').match(new RegExp(`^${name}="([^"]+)"$`, 'm'))?.[1];

// 백엔드(artifact-viewer-service.ts buildTemplatedKind)가 쓰는 모양 그대로 — 데이터 아일랜드 + /vendor/bootstrap.js.
// /vendor 는 뷰어 nginx 대신 저장소 파일로 답하고, 그 밖의 요청은 404 로 막는다(밖으로 나가지 않는다).
async function renderMarkdown(content) {
  const island = JSON.stringify({ kind: 'markdown', lang: null, content }).replace(/</g, '\\u003c');
  const files = { '/vendor/bootstrap.js': BOOTSTRAP, '/vendor/marked.min.js': MARKED };
  const dom = new JSDOM(`<!doctype html><html><head></head><body>
<div id="__av_root"></div>
<script type="application/json" id="__av_data">${island}</script>
<script src="/vendor/bootstrap.js?v=test"></script>
</body></html>`, {
    url: 'https://viewer.test/a/pub-1/',
    runScripts: 'dangerously',
    resources: {
      interceptors: [requestInterceptor((request) => {
        const file = files[new URL(request.url).pathname];
        return file
          ? new Response(readFileSync(file), { headers: { 'Content-Type': 'application/javascript' } })
          : new Response('', { status: 404 });
      })],
    },
  });
  try {
    const root = dom.window.document.getElementById('__av_root');
    for (let i = 0; i < 200 && !root.firstElementChild; i++) await new Promise((r) => setTimeout(r, 10));
    const out = root.querySelector('.av-md');
    assert.ok(out, `markdown 이 그려지지 않았다: ${root.innerHTML || '(빈 화면)'}`);
    return out.innerHTML;
  } finally {
    dom.window.close();
  }
}

test('범위를 적은 물결표는 취소선이 아니라 글자 그대로 보인다', async () => {
  const out = await renderMarkdown('하루 3~5개, 한 번에 10~20분 정도');
  assert.doesNotMatch(out, /<del/);
  assert.match(out, /하루 3~5개, 한 번에 10~20분 정도/);
});

test('물결표 한 개로 감싼 글도 취소선이 아니다', async () => {
  const out = await renderMarkdown('약 ~5분~ 걸린다');
  assert.doesNotMatch(out, /<del/);
  assert.match(out, /약 ~5분~ 걸린다/);
});

test('물결표 두 개로 감싼 글은 취소선으로 그린다', async () => {
  const out = await renderMarkdown('가격 ~~1만 원~~ 8천 원, 3~5일 배송');
  assert.match(out, /<del>1만 원<\/del>/);
  assert.match(out, /8천 원, 3~5일 배송/);
  assert.doesNotMatch(out, /~~/);
});

test('fetch-vendor.sh 가 받는 marked 판·sha256 은 시험한 판(루트 devDependencies.marked)과 같다', () => {
  const version = pinned('MARKED_VERSION');
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'MARKED_VERSION 은 정확한 판이어야 한다');
  const rootPkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(rootPkg.devDependencies.marked, version, '루트 devDependencies.marked 를 같은 판으로 고정한다');
  assert.equal(require('marked/package.json').version, version, '설치된 marked 가 고정한 판이 아니다 — npm ci');
  assert.equal(sha256(MARKED), pinned('MARKED_SHA256'), 'MARKED_SHA256 은 그 판 marked.min.js 의 sha256 이다');
});

// curl 대신 받은 주소를 적고 marked 는 FAKE_MARKED 내용을, 그 밖은 빈 스텁을 쓰는 가짜를 PATH 앞에 둔다.
function runFetchVendor(dataDir, fakeMarked) {
  const bin = mkdtempSync(join(tmpdir(), 'viewer-fake-curl-'));
  const log = join(bin, 'urls.log');
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; -*) ;; *) url="$1" ;; esac; shift; done
echo "$url" >> "$FAKE_CURL_LOG"
case "$url" in *marked*) cat "$FAKE_MARKED" > "$out" ;; *) printf 'stub' > "$out" ;; esac
`);
  chmodSync(join(bin, 'curl'), 0o755);
  try {
    const result = spawnSync('bash', [FETCH_VENDOR], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ARTIFACT_VIEWER_DATA_DIR: dataDir, FAKE_CURL_LOG: log, FAKE_MARKED: fakeMarked },
    });
    return { ...result, urls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

test('fetch-vendor.sh 는 고정한 판의 주소에서 받고, sha256 이 다르면 있던 파일을 덮지 않고 실패한다', () => {
  const data = mkdtempSync(join(tmpdir(), 'viewer-vendor-'));
  const vendor = join(data, 'vendor');
  try {
    const ok = runFetchVendor(data, MARKED);
    assert.equal(ok.status, 0, ok.stderr);
    assert.ok(ok.urls.includes(`https://cdn.jsdelivr.net/npm/marked@${pinned('MARKED_VERSION')}/marked.min.js`), ok.urls.join('\n'));
    assert.equal(sha256(join(vendor, 'marked.min.js')), sha256(MARKED));
    assert.equal(sha256(join(vendor, 'bootstrap.js')), sha256(BOOTSTRAP));

    const tampered = join(data, 'tampered.js');
    writeFileSync(tampered, 'window.marked = { parse: function () { return "바뀐 판"; } };');
    const bad = runFetchVendor(data, tampered);
    assert.notEqual(bad.status, 0, '내용이 다른 marked 를 받고도 성공했다');
    assert.match(bad.stderr, /sha256/);
    assert.equal(sha256(join(vendor, 'marked.min.js')), sha256(MARKED), '있던 marked.min.js 를 덮었다');
    assert.deepEqual(readdirSync(vendor).filter((f) => f.endsWith('.download')), [], '받다 만 파일이 남았다');
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});
