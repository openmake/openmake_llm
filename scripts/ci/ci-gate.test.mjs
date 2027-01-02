import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

const { jobs } = yaml.load(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'));
const SUITE = ['jest', 'db', 'checks'];
const gate = jobs.ci.steps[0];

// 모으는 작업의 실제 스크립트를 주어진 작업 결과로 돌린다
const passes = (results, releaseOnly) => spawnSync('bash', ['-e', '-c', gate.run], {
  encoding: 'utf8',
  env: { PATH: process.env.PATH, RELEASE_ONLY: releaseOnly, ...Object.fromEntries(Object.entries(results).map(([job, result]) => [job.toUpperCase(), result])) },
}).status === 0;
const normal = { scope: 'success', jest: 'success', db: 'success', checks: 'success', release: 'skipped' };
const releasePr = { scope: 'success', jest: 'skipped', db: 'skipped', checks: 'skipped', release: 'success' };

test('브랜치 보호가 요구하는 이름의 작업이 나머지 작업을 모두 기다려 늘 돈다', () => {
  assert.equal(jobs.ci.name, 'CI Gate (Test → Build → Size → Lint)');
  assert.equal(jobs.ci.if, 'always()');
  const others = Object.keys(jobs).filter((id) => id !== 'ci');
  assert.deepEqual([...jobs.ci.needs].sort(), others.sort());
  for (const id of others) assert.equal(gate.env[id.toUpperCase()], `\${{ needs.${id}.result }}`);
  for (const id of others) assert.equal(jobs[id]['continue-on-error'], undefined);
});

test('시험 묶음은 출시 PR 이라고 분명히 답한 때만 건너뛴다', () => {
  for (const id of SUITE) assert.deepEqual([jobs[id].needs, jobs[id].if], ['scope', "needs.scope.outputs.release_only != 'true'"]);
  assert.deepEqual([jobs.release.needs, jobs.release.if], ['scope', "needs.scope.outputs.release_only == 'true'"]);
});

test('기대한 결과일 때만 통과한다', () => {
  assert.equal(passes(normal, 'false'), true);
  assert.equal(passes(normal, ''), true);
  assert.equal(passes(releasePr, 'true'), true);
  for (const [expected, flag] of [[normal, 'false'], [releasePr, 'true']]) {
    for (const job of Object.keys(expected)) {
      for (const result of ['success', 'failure', 'cancelled', 'skipped', ''].filter((value) => value !== expected[job])) {
        assert.equal(passes({ ...expected, [job]: result }, flag), false, `${job}=${result} release_only=${flag}`);
      }
    }
  }
  // 판별 없이 모두 건너뛴 것은 통과가 아니다
  assert.equal(passes(releasePr, ''), false);
});
