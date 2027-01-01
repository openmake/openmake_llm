// 진짜 PC(openmake_code)와 잇는 시험의 폰·중계 쪽. 손으로 돌린다 — `npm run test:web` 과 CI 는 줍지 않는다.
//   OMK_CROSS_DIR=/private/tmp/omk-cross node tests/web/remote-cross.manual.mjs          폰과 중계
//   OMK_CROSS_DIR=/private/tmp/omk-cross node tests/web/remote-cross.manual.mjs desk     가짜 PC(진짜 PC 없이 볼 때)
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
process.chdir(root);
const entry = resolve(root, 'tests/web', process.argv[2] === 'desk' ? 'remote-cross-desk.ts' : 'remote-cross-phone.ts');
const { outputFiles } = buildSync({
  entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs', packages: 'external',
  tsconfig: resolve(root, 'apps/web/tsconfig.json'), logLevel: 'warning',
});
new Function('require', outputFiles[0].text)(createRequire(entry));
