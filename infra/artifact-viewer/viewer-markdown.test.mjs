// 아티팩트 뷰어의 markdown 종류 — 범위를 적은 물결표("3~5개 … 10~20분") 둘 사이가 취소선으로 그려지던 결함.
// marked 의 GFM 취소선이 `~한 개~` 도 받기 때문이다(웹은 #2213 에서 remark-gfm singleTilde:false 로 고쳤다).
// 운영 뷰어가 서빙하는 것과 같은 바이트(fetch-vendor.sh 가 판·sha256 으로 고정해 vendor 의 marked.min.js 로 두는 파일)와
// 저장소의 bootstrap.js 를 JSDOM 페이지에 <script src> 로 올려 `~~두 개~~` 만 취소선으로 그리는지 본다.
// fetch-vendor.sh 의 받기·확인 동작은 fetch-vendor.test.mjs 가 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, requestInterceptor } from 'jsdom';

const require = createRequire(import.meta.url);
const HERE = fileURLToPath(new URL('.', import.meta.url));
const BOOTSTRAP = join(HERE, 'vendor/bootstrap.js');
const FETCH_VENDOR = join(HERE, 'fetch-vendor.sh');
// fetch-vendor.sh 가 받는 패키지 안 경로 — 16 부터 루트 marked.min.js 가 없고, exports 가 lib/ 를 열지 않아 패키지 폴더에서 잇는다.
const MARKED_PATH = 'lib/marked.umd.js';
const MARKED = join(dirname(require.resolve('marked/package.json')), MARKED_PATH);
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

// 서버가 저장 전에 아티팩트의 인용을 푼 꼴(apps/api chat/artifact-citations — `[출처 1]` → `[\[1\]](주소)` + 끝 출처 목록)이
// 게시 뷰어에서도 `[1]` 글자의 링크로 보이는지(2026-12-05 운영 v1.162.9 라이브: 아티팩트 안의 `[출처 N]` 이 글자로 남았다).
test('인용을 푼 링크 `[\\[1\\]](주소)` 는 `[1]` 글자의 링크로, 끝 출처 목록은 제목 링크로 그린다', async () => {
  const out = await renderMarkdown([
    '관련 게시물 없음 [\\[1\\]](https://forum.cosmos.network/)',
    '',
    '---',
    '',
    '**출처**',
    '- **1.** [Cosmos Hub Forum](https://forum.cosmos.network/)',
  ].join('\n'));
  assert.match(out, /관련 게시물 없음 <a href="https:\/\/forum\.cosmos\.network\/">\[1\]<\/a>/);
  assert.match(out, /<strong>1\.<\/strong> <a href="https:\/\/forum\.cosmos\.network\/">Cosmos Hub Forum<\/a>/);
  assert.doesNotMatch(out, /\\\[/);
});

test('fetch-vendor.sh 가 받는 marked 판·sha256 은 시험한 판(루트 devDependencies.marked)과 같다', () => {
  const version = pinned('MARKED_VERSION');
  assert.match(version ?? '', /^\d+\.\d+\.\d+$/, 'MARKED_VERSION 은 정확한 판이어야 한다');
  const rootPkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  assert.equal(rootPkg.devDependencies.marked, version, '루트 devDependencies.marked 를 같은 판으로 고정한다');
  assert.equal(require('marked/package.json').version, version, '설치된 marked 가 고정한 판이 아니다 — npm ci');
  assert.equal(sha256(MARKED), pinned('MARKED_SHA256'), `MARKED_SHA256 은 그 판 ${MARKED_PATH} 의 sha256 이다`);
});

test('fetch-vendor.sh 는 시험한 파일(패키지 안 같은 경로)을 vendor 의 marked.min.js 로 받는다', () => {
  const url = readFileSync(FETCH_VENDOR, 'utf8').match(/^pinned\s+marked\.min\.js\s+"([^"]+)"/m)?.[1];
  assert.equal(url, `https://cdn.jsdelivr.net/npm/marked@$MARKED_VERSION/${MARKED_PATH}`);
});

// marked 17 이 목록 토큰을 바꿨다(이어지는 글 토큰·느슨한 목록의 paragraph·체크박스 토큰). 뷰어가 그리는 모양을 고정한다.
test('목록 — 촘촘한 목록·느슨한 목록·할 일 목록', async () => {
  assert.match(await renderMarkdown('- 하나\n- 둘'), /<ul>\s*<li>하나<\/li>\s*<li>둘<\/li>\s*<\/ul>/);
  assert.match(await renderMarkdown('- 하나\n\n- 둘'), /<li><p>하나<\/p>\s*<\/li>\s*<li><p>둘<\/p>/);
  assert.match(await renderMarkdown('- 첫 줄\n  이어지는 줄\n- 다음'), /<li>첫 줄\s+이어지는 줄<\/li>/);
  const tasks = await renderMarkdown('- [x] 끝남\n- [ ] 남음');
  assert.match(tasks, /<li><input checked="" disabled="" type="checkbox">\s*끝남<\/li>/);
  assert.match(tasks, /<li><input disabled="" type="checkbox">\s*남음<\/li>/);
});
