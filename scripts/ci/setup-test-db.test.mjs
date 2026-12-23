import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const script = readFileSync(new URL('../setup-test-db.sh', import.meta.url), 'utf8');

// 설정은 NODE_ENV 가 비면 운영으로 보고 시크릿을 요구한다(apps/api/src/config/secure-defaults) —
// 값이 없는 로컬에서도 준비가 끝나도록 마이그레이션 CLI 를 부르기 전에 test 를 준다.
test('시험 DB 준비 — 마이그레이션 CLI 를 부르기 전에 NODE_ENV 기본값을 test 로 준다', () => {
  const setsDefault = script.indexOf('export NODE_ENV="${NODE_ENV:-test}"');
  const firstCli = script.indexOf('npx ts-node src/data/migrations/cli.ts');
  assert.ok(setsDefault >= 0 && setsDefault < firstCli);
});
