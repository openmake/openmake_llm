#!/usr/bin/env node
/**
 * 아티팩트 디자인 시스템 런타임을 묶는다 — React 19 + @astryxdesign/core + neutral 테마(JS 한 파일)와
 * 서체·reset·컴포넌트·테마 CSS(CSS 한 파일, 서체는 data: 로 넣는다 — iframe 이 null origin 이라 별도 서체 요청은
 * CORS 에 막히고, 공유 뷰어 CSP 는 font-src 'self' data: 다).
 *
 *   node infra/artifact-runtime/build.mjs --out <dir>     # <dir>/astryx-runtime.js · astryx-runtime.css
 *
 * 판은 설치된 node_modules(package-lock)를 따른다 — 같은 설치면 같은 바이트가 나온다(공유 뷰어가 sha256 으로 캐시 키를
 * 만든다). 웹은 apps/web 의 prebuild·predev 가, 공유 뷰어는 infra/artifact-viewer/fetch-vendor.sh 가 부른다.
 * 파일은 임시 이름으로 쓴 뒤 바꿔 넣는다(서빙 중인 파일이 반쯤 쓰인 채 읽히지 않게).
 */
import { build } from 'esbuild';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isEntrypoint } from '../../scripts/ci/entrypoint.mjs';
import { WEB_DIR, webPackageVersion, webRequire } from './web-dependencies.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ENTRY = join(HERE, 'entry.js');
const BARE_IMPORT = /^[^./]/;

/** 출력 파일 이름 — @openmake/config ARTIFACT_DESIGN_RUNTIME 과 같다(runtime.test.mjs 가 맞춰 본다). */
export const RUNTIME_FILES = { js: 'astryx-runtime.js', css: 'astryx-runtime.css' };
/** 런타임이 iframe 전역에 두는 이름 — entry.js 와 같다. */
export const RUNTIME_GLOBAL = 'OMK_ARTIFACT_RUNTIME';

const PACKAGES = ['react', 'react-dom', '@astryxdesign/core', '@astryxdesign/theme-neutral', '@stylexjs/stylex'];

/** 묶는 패키지의 판 — 파일 머리와 런타임 `versions` 에 싣는다. */
export function runtimeVersions() {
  return Object.fromEntries(PACKAGES.map((name) => [name, webPackageVersion(name)]));
}

/** theme 의 fonts.css — 같은 패키지의 woff2 를 data: 로 넣는다. */
function inlineFonts(cssPath) {
  const base = dirname(cssPath);
  return readFileSync(cssPath, 'utf8').replace(/url\((['"]?)(\.\/[^'")]+\.woff2)\1\)/g, (_, _q, rel) => {
    const data = readFileSync(resolve(base, rel)).toString('base64');
    return `url(data:font/woff2;base64,${data})`;
  });
}

/** CSS 한 파일 — README 의 순서(fonts → reset → astryx → theme) 그대로, 마지막에 문서 서체. */
export function buildRuntimeCss(versions = runtimeVersions()) {
  const parts = [
    inlineFonts(webRequire.resolve('@astryxdesign/theme-neutral/fonts.css')),
    readFileSync(webRequire.resolve('@astryxdesign/core/reset.css'), 'utf8'),
    readFileSync(webRequire.resolve('@astryxdesign/core/astryx.css'), 'utf8'),
    readFileSync(webRequire.resolve('@astryxdesign/theme-neutral/theme.css'), 'utf8'),
    // 테마는 문서 서체를 정하지 않는다(컴포넌트는 font: inherit) — 없으면 브라우저 기본(Times)으로 보인다.
    'body{font-family:var(--font-family-body);color:var(--color-text-primary);background:var(--color-background-body)}\n',
  ];
  return `${banner(versions)}\n${parts.join('\n')}`;
}

function banner(versions) {
  const list = Object.entries(versions).map(([n, v]) => `${n}@${v}`).join(' ');
  return `/* OpenMake 아티팩트 디자인 시스템 런타임 — ${list} (infra/artifact-runtime/build.mjs 가 만든다. 고치지 말 것) */`;
}

/** JS 한 파일 — IIFE, 운영 React. */
export async function buildRuntimeJs(versions = runtimeVersions()) {
  const result = await build({
    entryPoints: [ENTRY],
    plugins: [{
      name: 'web-workspace-dependencies',
      setup(build) {
        // 진입점의 패키지 import 를 웹에서 찾되, esbuild 의 브라우저 exports 조건을 유지한다.
        build.onResolve({ filter: BARE_IMPORT }, (args) => {
          if (args.importer !== ENTRY) return;
          return build.resolve(args.path, { kind: args.kind, resolveDir: WEB_DIR });
        });
      },
    }],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    write: false,
    legalComments: 'eof',
    logLevel: 'error',
    define: {
      'process.env.NODE_ENV': '"production"',
      __OMK_RUNTIME_VERSIONS__: JSON.stringify(versions),
    },
    banner: { js: banner(versions) },
  });
  return result.outputFiles[0].text;
}

function writeAtomic(path, text) {
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  renameSync(tmp, path);
}

/** <outDir> 에 두 파일을 쓴다. */
export async function buildArtifactRuntime(outDir) {
  const versions = runtimeVersions();
  const [js, css] = [await buildRuntimeJs(versions), buildRuntimeCss(versions)];
  mkdirSync(outDir, { recursive: true });
  writeAtomic(join(outDir, RUNTIME_FILES.js), js);
  writeAtomic(join(outDir, RUNTIME_FILES.css), css);
  return { versions, files: [RUNTIME_FILES.js, RUNTIME_FILES.css] };
}

if (isEntrypoint(import.meta.url)) {
  const i = process.argv.indexOf('--out');
  const out = i > 0 ? process.argv[i + 1] : undefined;
  if (!out) {
    console.error('사용법: node infra/artifact-runtime/build.mjs --out <dir>');
    process.exit(2);
  }
  buildArtifactRuntime(resolve(out)).then(
    ({ versions, files }) => console.log(`아티팩트 디자인 시스템 런타임 → ${resolve(out)} (${files.join(', ')}; core@${versions['@astryxdesign/core']})`),
    (e) => { console.error(`아티팩트 디자인 시스템 런타임을 만들지 못했습니다: ${e && e.message ? e.message : e}`); process.exit(1); },
  );
}
