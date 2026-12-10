// Shell-command confirm choices of the built CLI (dist/cli-common.js; run `npm run build --workspace=@openmake/cli` first).
// "a = allow everything for this task" is offered and accepted only where the bridge core accepts bulk approval —
// the exec sandbox is on (macOS sandbox-exec). Elsewhere (Linux, OMK_BRIDGE_SANDBOX=0) the core would downgrade it to
// "this command only", so the prompt must not offer it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { DIST } from './fake-server.mjs';

const require = createRequire(import.meta.url);
const COMMON = join(DIST, 'cli-common.js');
const common = () => require(COMMON);

test('a is offered only with a task and when bulk approval is accepted', () => {
  const { execConfirmChoices } = common();
  assert.deepEqual(execConfirmChoices('task-1', false, true), { allowAll: true, line: 'y=실행 / a=이 작업 동안 모두 / n=거부' });
  assert.deepEqual(execConfirmChoices('task-1', false, false), { allowAll: false, line: 'y=실행 / n=거부' });
  assert.deepEqual(execConfirmChoices(undefined, false, true), { allowAll: false, line: 'y=실행 / n=거부' });
  assert.deepEqual(execConfirmChoices('task-1', true, false), { allowAll: false, line: 'y=실행 / n=거부 / v=전체 보기' });
});

test('a is not taken as bulk approval when it was not offered', () => {
  const { execConfirmAnswer } = common();
  assert.equal(execConfirmAnswer('a', false), 'no');
  assert.equal(execConfirmAnswer('a', true), 'all');
  assert.equal(execConfirmAnswer('A', true), 'all');
  assert.equal(execConfirmAnswer('y', false), 'yes');
  assert.equal(execConfirmAnswer('yes', true), 'yes');
  assert.equal(execConfirmAnswer('', true), 'no');
});

// The default follows the core's own sandbox setting (read when the core loads), so each case is a fresh process.
function defaultChoices(env) {
  const script = `const c = require(${JSON.stringify(COMMON)}); process.stdout.write(JSON.stringify(c.execConfirmChoices('task-1', false)));`;
  const r = spawnSync(process.execPath, ['-e', script], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('with the exec sandbox turned off (OMK_BRIDGE_SANDBOX=0) a is not offered on any OS', () => {
  assert.deepEqual(defaultChoices({ OMK_BRIDGE_SANDBOX: '0' }), { allowAll: false, line: 'y=실행 / n=거부' });
});

test('by default a is offered only on macOS, where the exec sandbox is on', () => {
  assert.equal(defaultChoices({}).allowAll, process.platform === 'darwin');
});
