import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import yaml from 'js-yaml';
import { reachesWebTests, webTestInputs, webTestsNeeded } from './web-tests-needed.mjs';

const inputs = webTestInputs();

test('화면·그 시험·패키지·의존성·이 판정이 바뀌면 웹 시험을 돌린다', () => {
  for (const file of ['apps/web/lib/rsi-admin.ts', 'apps/web/messages/ko.json', 'tests/web/run-tests.mjs', 'packages/shared-types/src/anything.ts', 'package-lock.json', '.node-version', '.npm-version', 'scripts/ci/web-tests-needed.mjs', 'scripts/ci/entrypoint.mjs', '.github/workflows/ci.yml']) {
    assert.equal(reachesWebTests(['README.md', file], inputs), file);
  }
});

test('웹 시험이 견주는 서버 파일만 바꿔도 돌린다 — #2966 이 병합된 dev 를 깨뜨린 길', () => {
  for (const file of [
    'apps/api/src/config/model-slots.ts', // 가져온다
    'apps/api/src/config/rsi.ts', // 글로 읽는다
    'apps/api/src/install/any-new-file.ts', // 폴더를 훑는다
    'tests/fixtures/artifact-tag-code-cases.json',
  ]) assert.equal(reachesWebTests([file], inputs), file);
});

test('웹 시험에 닿지 않는 변경이면 돌리지 않는다', () => {
  for (const file of ['apps/api/src/server.ts', 'apps/api/src/config/model-slots-other.ts', 'apps/api/src/config/__tests__/model-slots.test.ts', 'docs/rsi/runbook.md', 'apps/web-other/a.ts', 'apps/api/package.json']) {
    assert.equal(reachesWebTests([file], inputs), undefined, file);
  }
  assert.equal(reachesWebTests([], inputs), undefined);
});

test('건너 가져온 파일도 센다', () => {
  assert.equal(reachesWebTests(['apps/api/src/deep.ts'], { bundled: new Set(['apps/api/src/deep.ts']), quoted: [] }), 'apps/api/src/deep.ts');
  assert.ok(inputs.bundled.has('apps/api/src/config/model-slots.ts') && inputs.bundled.has('packages/api-client/src/index.ts'));
});

test('확장자 없이 적은 모듈도 센다 — 타입만 가져온 것은 묶을 때 빠진다', () => {
  const only = { bundled: new Set(), quoted: ['apps/api/src/types/plan'] };
  assert.equal(reachesWebTests(['apps/api/src/types/plan.ts'], only), 'apps/api/src/types/plan.ts');
  assert.equal(reachesWebTests(['apps/api/src/types/planner.ts'], only), undefined);
});

test('시험을 묶지 못하면 돌려서 드러낸다', () => {
  assert.match(webTestsNeeded(['README.md'], '/nonexistent-root/'), /^묶지 못함: /);
});

test('ci.yml 은 빌드 뒤에, PR 의 머지 커밋을 기준 브랜치의 끝과 견줘 부른다', () => {
  const { steps } = yaml.load(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8')).jobs.checks;
  const at = (name) => steps.findIndex((step) => step.name === name);
  const [build, ask, run] = ['Gate 2: TypeScript Build', 'PR: web tests needed?', 'PR: web tests'].map(at);
  assert.ok(build >= 0 && build < ask && ask < run);
  assert.equal(steps[ask].run, 'node scripts/ci/web-tests-needed.mjs HEAD^1 HEAD >> "$GITHUB_OUTPUT"');
  assert.equal(steps[run].run, 'npm run test:web');
  assert.equal(steps[run].if, `github.event_name == 'pull_request' && steps.${steps[ask].id}.outputs.web_tests != 'false'`); // 답이 비면 돌린다
  // 첫 부모까지 받아 온 체크아웃이라야 견줄 수 있다
  assert.equal(steps.find((step) => step.uses?.startsWith('actions/checkout@')).with['fetch-depth'], 0);
});
