// PR 이 웹 시험(npm run test:web)의 결과를 바꿀 수 있는가 — ci.yml 이 묻고, 그럴 때만 돌린다.
//   node scripts/ci/web-tests-needed.mjs <기준> <대상>   → `web_tests=true|false`(GITHUB_OUTPUT 꼴)
// 웹 시험은 서버의 규칙과 표도 가져오거나 읽어 화면과 견준다. 서버만 고친 PR 이 그것을 바꾸면 병합된 dev 에서야 드러났다(#2966).
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { isEntrypoint } from './entrypoint.mjs';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const TESTS = 'tests/web';
/** 늘 돌리는 자리 — 화면, 그 시험, 화면이 쓰는 패키지와 의존성, 도구의 판, 이 판정과 그것을 부르는 곳 */
const ALWAYS = [
  'apps/web/', `${TESTS}/`, 'packages/', 'package.json', 'package-lock.json', '.node-version', '.npm-version',
  'scripts/ci/web-tests-needed.mjs', 'scripts/ci/entrypoint.mjs', '.github/workflows/ci.yml',
];
/** 시험 코드가 따옴표 안에 적은 저장소 경로 — 가져오는 모듈(`../../apps/api/…`)과 읽는 파일·폴더 */
const QUOTED_PATH = /(['"`])(?:\.\.?\/)*([\w.@()[\]-]+(?:\/[\w.@()[\]-]+)+)\/?\1/g;

const testSources = (root) => readdirSync(resolve(root, TESTS)).filter((name) => /\.(?:tsx?|mjs)$/.test(name));

/** 시험이 적어 둔 경로. 온전히 적지 않고 읽으면 tests/web/outside-read-guard.mjs 가 실패시킨다 */
export const quotedPaths = (root = repoRoot) =>
  [...new Set(testSources(root).flatMap((name) => [...readFileSync(resolve(root, TESTS, name), 'utf8').matchAll(QUOTED_PATH)].map((m) => m[2])))];

/** 웹 시험이 닿는 파일: 묶을 때 들어가는 것 전부(건너 가져온 것까지)와, 시험이 적어 둔 경로 */
export function webTestInputs(root = repoRoot) {
  const { metafile } = buildSync({
    absWorkingDir: root, entryPoints: testSources(root).filter((name) => /\.test\.tsx?$/.test(name)).map((name) => `${TESTS}/${name}`),
    bundle: true, write: false, metafile: true, outdir: 'unused', platform: 'node', format: 'cjs', packages: 'external', tsconfig: 'apps/web/tsconfig.json', logLevel: 'silent',
  });
  return { bundled: new Set(Object.keys(metafile.inputs)), quoted: quotedPaths(root) };
}

/** PURE: 웹 시험을 돌려야 하는 첫 파일. 없으면 undefined */
export const reachesWebTests = (changed, { bundled, quoted }) => changed.find((file) =>
  ALWAYS.some((path) => (path.endsWith('/') ? file.startsWith(path) : file === path))
  || bundled.has(file)
  // 폴더를 적었으면 그 안의 것, 확장자 없이 적었으면 그 모듈
  || quoted.some((path) => file === path || file.startsWith(`${path}/`) || file.startsWith(`${path}.`)));

export function webTestsNeeded(changed, root = repoRoot) {
  try {
    return reachesWebTests(changed, webTestInputs(root));
  } catch (error) {
    // 묶이지 않으면(지운 모듈을 시험이 아직 가져온다 등) 돌려서 드러낸다
    return `묶지 못함: ${error instanceof Error ? error.message.split('\n')[0] : error}`;
  }
}

if (isEntrypoint(import.meta.url)) {
  const [base, head] = process.argv.slice(2);
  if (!base || !head) throw new Error('사용: node scripts/ci/web-tests-needed.mjs <기준> <대상>');
  const changed = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', base, head], { cwd: repoRoot, encoding: 'utf8' }).split('\0').filter(Boolean);
  const reason = webTestsNeeded(changed);
  console.error(reason ? `웹 시험을 돌린다 — ${reason}` : `웹 시험에 닿는 변경이 없다(파일 ${changed.length}개)`);
  console.log(`web_tests=${Boolean(reason)}`);
}
