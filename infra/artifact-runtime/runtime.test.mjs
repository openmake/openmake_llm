// 아티팩트 디자인 시스템 런타임 — 실행부(runtime-core.js)의 모듈 해석·평가, 실제 묶음(build.mjs)이 JSDOM 에서 Astryx 를
// 그리는지, 그리고 이름(파일·전역·판정 정규식)이 @openmake/config · 뷰어 bootstrap.js · fetch-vendor.sh 와 같은지 본다.
// 시험은 Babel standalone 대신 같은 일을 하는 esbuild 변환을 쓴다(브라우저에선 페이지가 Babel 을 싣는다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createModuleResolver, evaluateArtifact, transformArtifact, BARE_REACT_NAMES } from './runtime-core.js';
import { buildArtifactRuntime, RUNTIME_FILES, RUNTIME_GLOBAL } from './build.mjs';
import { WEB_PACKAGE } from './web-dependencies.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..');
const require = createRequire(import.meta.url);
const { transformSync } = require('esbuild');
const { JSDOM } = require('jsdom');

/** Babel standalone 자리 — TSX·JSX(classic) 를 풀고 import/export 를 CommonJS 로. */
const FakeBabel = {
  transform: (code) => ({ code: transformSync(code, { loader: 'tsx', format: 'cjs', jsx: 'transform' }).code }),
};

const fakeReact = Object.fromEntries(BARE_REACT_NAMES.map((n) => [n, () => n]));

test('모듈 해석: CSS 는 빈 객체, 정확한 이름·접두는 묶은 모듈, 그 밖은 이름을 알리는 오류', () => {
  const core = { Button: 'B' };
  const resolve = createModuleResolver({ exact: { react: fakeReact, '@astryxdesign/core': core }, prefixes: [['@astryxdesign/core/', core]], allowed: 'react, @astryxdesign/core' });
  assert.deepEqual(resolve('@astryxdesign/core/astryx.css'), {});
  assert.equal(resolve('react'), fakeReact);
  assert.equal(resolve('@astryxdesign/core'), core);
  assert.equal(resolve('@astryxdesign/core/Button'), core);
  assert.throws(() => resolve('recharts'), /쓸 수 없는 모듈입니다: recharts — 쓸 수 있는 모듈: react, @astryxdesign\/core/);
  assert.throws(() => resolve('constructor'), /쓸 수 없는 모듈입니다: constructor/, 'Object 원형의 이름을 모듈로 내줬다');
});

test('변환: classic JSX · TS · CommonJS 로 Babel 을 부른다', () => {
  let seen;
  const out = transformArtifact('const a = 1', { transform: (code, opts) => { seen = { code, opts }; return { code: 'compiled' }; } });
  assert.equal(out, 'compiled');
  assert.equal(seen.code, 'const a = 1');
  assert.deepEqual(seen.opts.presets, [['react', { runtime: 'classic' }], 'typescript']);
  assert.deepEqual(seen.opts.plugins, ['transform-modules-commonjs']);
  assert.equal(seen.opts.filename, 'artifact.tsx');
  assert.throws(() => transformArtifact('x', undefined), /Babel 을 불러오지 못했습니다/);
});

test('평가: export default 가 먼저, 없으면 최상위 App, 훅 이름 재선언도 된다, 둘 다 없으면 오류', () => {
  const resolve = createModuleResolver({ exact: { react: fakeReact }, prefixes: [], allowed: 'react' });
  const run = (code) => evaluateArtifact(transformArtifact(code, FakeBabel), fakeReact, resolve);

  const Def = run('import { useState } from "react";\nfunction App(){ return null }\nexport default function Main(){ useState(0); return null }');
  assert.equal(Def.name, 'Main');
  assert.equal(run('function App(){ return null }').name, 'App');
  assert.equal(run('const { useState, useEffect } = React;\nexport default function App(){ return null }').name, 'App');
  assert.throws(() => run('const x = 1;'), /컴포넌트를 찾을 수 없음/);

  // ambient: import 목록에 빠뜨린 디자인 시스템 컴포넌트도 찾는다 — 사용자 선언·import 가 먼저다.
  const ambient = { Center: 'ambient-Center', Card: 'ambient-Card', useToast: 'hook', Fragment: 'ds-fragment' };
  const runA = (code) => evaluateArtifact(transformArtifact(code, FakeBabel), fakeReact, resolve, ambient);
  assert.equal(runA('export default function App(){ return Center }')(), 'ambient-Center');
  assert.equal(runA('const Card = "mine";\nexport default function App(){ return Card }')(), 'mine');
  assert.equal(runA('export default function App(){ return Fragment() }')(), 'Fragment', 'React 이름을 디자인 시스템 것이 가렸다');
  assert.equal(runA('export default function App(){ return typeof useToast }')(), 'undefined', '소문자 이름까지 바깥에 뒀다');
  // TS 변환은 쓰지 않는 import 를 지운다(형식 import 일 수 있어서) — 쓰는 import 여야 해석한다.
  assert.throws(() => run('import x from "lodash"; export default () => x;'), /쓸 수 없는 모듈입니다: lodash/);
});

test('이름이 서로 맞다: @openmake/config · build.mjs · entry.js · 뷰어 bootstrap.js · fetch-vendor.sh', () => {
  const config = readFileSync(join(ROOT, 'packages/config/src/artifact-design-system.ts'), 'utf8');
  assert.match(config, new RegExp(`JS_FILE: "${RUNTIME_FILES.js}"`));
  assert.match(config, new RegExp(`CSS_FILE: "${RUNTIME_FILES.css}"`));
  assert.match(config, new RegExp(`GLOBAL: "${RUNTIME_GLOBAL}"`));
  const configRegex = config.match(/ARTIFACT_DESIGN_SYSTEM_IMPORT = (\/.+\/);/)[1];

  assert.match(readFileSync(join(HERE, 'entry.js'), 'utf8'), new RegExp(`globalThis\\.${RUNTIME_GLOBAL} =`));

  const bootstrap = readFileSync(join(ROOT, 'infra/artifact-viewer/vendor/bootstrap.js'), 'utf8');
  assert.ok(bootstrap.includes(`window.${RUNTIME_GLOBAL}`), 'bootstrap.js 가 런타임 전역을 다른 이름으로 찾는다');
  assert.ok(bootstrap.includes(`if (${configRegex}.test(content))`), 'bootstrap.js 의 디자인 시스템 판정이 @openmake/config 와 다르다');

  const fetchVendor = readFileSync(join(ROOT, 'infra/artifact-viewer/fetch-vendor.sh'), 'utf8');
  assert.ok(fetchVendor.includes(`RUNTIME_FILES=(${RUNTIME_FILES.js} ${RUNTIME_FILES.css})`), 'fetch-vendor.sh 의 런타임 파일 이름이 다르다');
});

test('실제 묶음: 같은 설치면 같은 바이트, JSDOM 에서 Astryx 컴포넌트를 테마 안에 그리고, 오류는 글자로 보인다', async () => {
  const out1 = mkdtempSync(join(tmpdir(), 'artifact-runtime-'));
  const out2 = mkdtempSync(join(tmpdir(), 'artifact-runtime-'));
  try {
    const { versions } = await buildArtifactRuntime(out1);
    await buildArtifactRuntime(out2);
    const js = readFileSync(join(out1, RUNTIME_FILES.js), 'utf8');
    const css = readFileSync(join(out1, RUNTIME_FILES.css), 'utf8');
    assert.equal(js, readFileSync(join(out2, RUNTIME_FILES.js), 'utf8'), 'JS 가 실행마다 다르다(뷰어 캐시 키가 흔들린다)');
    assert.equal(css, readFileSync(join(out2, RUNTIME_FILES.css), 'utf8'), 'CSS 가 실행마다 다르다');

    // 판은 웹 앱이 고정한 것과 같다.
    const webPkg = JSON.parse(readFileSync(WEB_PACKAGE, 'utf8'));
    for (const name of ['@astryxdesign/core', '@astryxdesign/theme-neutral', 'react']) {
      assert.equal(versions[name], webPkg.dependencies[name], name);
    }
    assert.ok(js.startsWith('/* OpenMake 아티팩트 디자인 시스템 런타임'), '머리말이 없다');

    // CSS: 서체는 data: 로(iframe 이 null origin), 테마 변수와 문서 서체.
    assert.doesNotMatch(css, /url\((['"]?)\.\//, '상대 경로 서체가 남았다');
    assert.match(css, /url\(data:font\/woff2;base64,/);
    assert.match(css, /--color-background-body/);
    assert.match(css, /body\{font-family:var\(--font-family-body\)/);

    const dom = new JSDOM('<!doctype html><html><body><div id="ok"></div><div id="bad"></div><div id="boom"></div></body></html>', { runScripts: 'outside-only', pretendToBeVisual: true });
    const { window } = dom;
    window.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} });
    window.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
    const errors = [];
    window.console.error = (...a) => errors.push(a.join(' '));
    window.eval(js);
    const rt = window[RUNTIME_GLOBAL];
    assert.ok(rt && typeof rt.render === 'function', '런타임 전역이 없다');
    assert.equal(rt.versions['@astryxdesign/core'], versions['@astryxdesign/core']);

    const doc = window.document;
    const ok = rt.render(`import { useState } from "react";
import { VStack, Heading, Button } from "@astryxdesign/core";
import "@astryxdesign/core/astryx.css";
export default function App() {
  const [n, setN] = useState(0);
  return <VStack gap={2}><Heading level={1}>합계 {n}</Heading><Button label="더하기" onClick={() => setN(n + 1)} /></VStack>;
}`, doc.getElementById('ok'), FakeBabel);
    assert.equal(ok, true);
    const until = async (fn, what) => {
      for (let i = 0; i < 100; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); }
      assert.fail(`기다렸지만 ${what}`);
    };
    const button = await until(() => [...doc.querySelectorAll('#ok button')].find((b) => b.textContent.includes('더하기')), 'Astryx Button 이 그려지지 않았다');
    assert.equal(doc.querySelector('#ok h1').textContent, '합계 0');
    assert.ok(doc.querySelector('#ok .astryx-heading'), 'Astryx 클래스가 없다');
    assert.equal(doc.documentElement.getAttribute('data-astryx-theme'), 'neutral', '테마가 적용되지 않았다');
    button.click();
    await until(() => doc.querySelector('#ok h1').textContent === '합계 1', '클릭이 상태를 바꾸지 않았다');

    // 모델 가이드의 예시(apps/api/src/prompts/design-system-guide.ts)가 그대로 그려진다 — 표·탭·버튼.
    const guideSrc = readFileSync(join(ROOT, 'apps/api/src/prompts/design-system-guide.ts'), 'utf8');
    const example = guideSrc.match(/export const ASTRYX_ARTIFACT_EXAMPLE = `([\s\S]*?)`;/)[1];
    const exampleRoot = doc.createElement('div');
    doc.body.appendChild(exampleRoot);
    assert.equal(rt.render(example, exampleRoot, FakeBabel), true);
    await until(() => exampleRoot.querySelector('table'), '가이드 예시의 표가 그려지지 않았다');
    assert.equal(exampleRoot.querySelector('[data-artifact-error]'), null);
    assert.equal(exampleRoot.querySelector('h1').textContent, 'Q1 revenue');
    assert.equal(exampleRoot.querySelectorAll('tbody tr').length, 3);
    [...exampleRoot.querySelectorAll('button')].find((b) => b.textContent.includes('Show bars')).click();
    await until(() => exampleRoot.querySelectorAll('[role="progressbar"]').length === 3, '예시의 버튼이 막대 탭으로 바꾸지 않았다');

    // import 목록에 빠뜨린 컴포넌트(로컬 모델이 자주 그런다)도 그려진다.
    const forgot = doc.createElement('div');
    doc.body.appendChild(forgot);
    assert.equal(rt.render('import { VStack } from "@astryxdesign/core";\nexport default function App(){ return <VStack><Badge label="빠뜨림" /></VStack> }', forgot, FakeBabel), true);
    await until(() => forgot.querySelector('.astryx-badge'), 'import 하지 않은 Badge 가 그려지지 않았다');
    assert.equal(forgot.querySelector('[data-artifact-error]'), null);

    // 묶지 않은 모듈 — 이름을 알리는 오류(글자 그대로, HTML 로 해석하지 않는다).
    assert.equal(rt.render('import { LineChart } from "recharts";\nexport default () => <LineChart/>;', doc.getElementById('bad'), FakeBabel), false);
    assert.match(doc.querySelector('#bad [data-artifact-error]').textContent, /렌더 오류: 아티팩트에서 쓸 수 없는 모듈입니다: recharts/);

    // 그리는 도중의 오류 — 빈 화면이 아니라 문구.
    rt.render('export default function App(){ throw new Error("<b>터짐</b>"); }', doc.getElementById('boom'), FakeBabel);
    const boom = await until(() => doc.querySelector('#boom [data-artifact-error]'), '렌더 중 오류가 보이지 않았다');
    assert.equal(boom.textContent, '렌더 오류: <b>터짐</b>');
    assert.equal(doc.querySelector('#boom b'), null, '오류 문구를 HTML 로 해석했다');
    window.close();
  } finally {
    rmSync(out1, { recursive: true, force: true });
    rmSync(out2, { recursive: true, force: true });
  }
});

test('모델용 컴포넌트 참조(astryx-reference.generated.ts)가 설치된 디자인 시스템 판의 문서와 같다', () => {
  const r = spawnSync(process.execPath, [join(HERE, 'gen-reference.mjs'), '--check'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
});
