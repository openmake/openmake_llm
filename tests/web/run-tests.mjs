import { buildSync } from 'esbuild';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, resolve, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const web = resolve(root, 'apps/web');
const temp = mkdtempSync(join(tmpdir(), 'openmake-web-tests-'));
try {
  // tests/web/*.test.ts(x) 전부 — 파일을 하나씩 번들해 node:test 로 돈다
  const dir = resolve(root, 'tests/web');
  const files = readdirSync(dir).filter((f) => /\.test\.tsx?$/.test(f)).sort();
  const outputs = files.map((f) => join(temp, f.replace(/\.tsx?$/, '.cjs')));
  files.forEach((f, i) => buildSync({
    entryPoints: [join(dir, f)],
    outfile: outputs[i],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    packages: 'external',
    tsconfig: resolve(web, 'tsconfig.json'),
    logLevel: 'warning',
  }));
  // 힙 상한은 새는 시험 하나가 장비를 다 쓰지 않게, dom-assert-guard 는 힙 밖에서 느는 요소 출력을 막으려고 건다.
  // 덧붙인 인자는 node 에 그대로 넘긴다: npm run test:web -- --test-concurrency=2
  // outside-read-guard 는 화면 밖의 파일을 CI 가 모르게 읽는 시험을 막는다.
  const guards = ['dom-assert-guard', 'outside-read-guard'].flatMap((name) => ['--import', new URL(`./${name}.mjs`, import.meta.url).href]);
  const result = spawnSync(process.execPath, ['--max-old-space-size=1024', ...guards, '--test', ...process.argv.slice(2), ...outputs], {
    cwd: root,
    stdio: 'inherit',
    // 임시 디렉터리의 번들도 웹 워크스페이스와 같은 순서로 패키지를 찾는다.
    env: { ...process.env, NODE_PATH: [resolve(web, 'node_modules'), resolve(root, 'node_modules')].join(delimiter) },
  });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(temp, { recursive: true, force: true });
}
