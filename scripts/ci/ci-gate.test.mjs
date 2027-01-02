import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';

const { jobs } = yaml.load(readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8'));
// 이름으로 적는다 — 워크플로에서 읽으면 작업이 지워져도 시험이 통과한다
const others = ['checks', 'db', 'jest'];
const gate = jobs.ci.steps[0];

// 모으는 작업의 실제 스크립트를 주어진 작업 결과로 돌린다
const passes = (results) => spawnSync('bash', ['-e', '-c', gate.run], {
  encoding: 'utf8',
  env: { PATH: process.env.PATH, ...Object.fromEntries(Object.entries(results).map(([job, result]) => [job.toUpperCase(), result])) },
}).status === 0;

test('브랜치 보호가 요구하는 이름의 작업이 나머지 작업을 모두 기다려 늘 돈다', () => {
  assert.equal(jobs.ci.name, 'CI Gate (Test → Build → Size → Lint)');
  assert.equal(jobs.ci.if, 'always()');
  assert.deepEqual(Object.keys(jobs).sort(), [...others, 'ci'].sort());
  assert.deepEqual([...jobs.ci.needs].sort(), others);
  for (const id of others) assert.equal(gate.env[id.toUpperCase()], `\${{ needs.${id}.result }}`);
  // 나머지는 조건 없이 돌고, 실패를 감추지 않는다
  for (const id of others) assert.deepEqual([jobs[id].if, jobs[id]['continue-on-error']], [undefined, undefined], id);
});

test('모든 작업이 성공했을 때만 통과한다', () => {
  const success = Object.fromEntries(others.map((id) => [id, 'success']));
  assert.equal(passes(success), true);
  for (const job of others) {
    for (const result of ['failure', 'cancelled', 'skipped', '']) assert.equal(passes({ ...success, [job]: result }), false, `${job}=${result}`);
  }
});
