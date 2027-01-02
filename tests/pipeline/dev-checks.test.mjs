import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isolatedDatabase, fixtureResponse, assertChat } from '../../scripts/ci/dev-checks-fixture.mjs';
import { BUILD_PARTS, FEATURE_CHECKS_TIMEOUT_MS, featureChecksTimeoutMs } from '../../scripts/ci/dev-checks.mjs';
import { phaseTimer } from '../../scripts/ci/phase-timer.mjs';
const source = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
test('disposable DB requires explicit local _test URL, never DATABASE_URL fallback', () => {
  for (const url of [undefined, 'postgresql://u:p@db.example/a_test', 'postgresql://u:p@localhost/production']) assert.throws(() => isolatedDatabase(url), /TEST_DATABASE_URL/);
  assert.equal(isolatedDatabase('postgresql://u:p@127.0.0.1:5433/pipeline_test').pathname, '/pipeline_test');
});
test('fixture supports both SDK JSON and SSE without model service', () => {
  assert.equal(fixtureResponse(false).choices[0].message.content, 'PIPELINE_CHAT_OK');
  assert.match(fixtureResponse(true), /data: \[DONE\]/);
});
test('chat must contain fixture marker, completion, and no SSE error', () => {
  assert.doesNotThrow(() => assertChat('data: {"token":"PIPELINE_CHAT_OK"}\n\ndata: {"done":true}\n'));
  for (const body of ['data: {"token":"PIPELINE_CHAT_OK"}', 'data: {"done":true}', 'data: {"error":"bad","done":true,"token":"PIPELINE_CHAT_OK"}']) assert.throws(() => assertChat(body));
});

test('model fixture serves actual HTTP model catalog and SDK stream', async () => {
  const { startModelFixture, MODEL } = await import('../../scripts/ci/dev-checks-fixture.mjs');
  const fixture = await startModelFixture();
  try {
    const catalog = await (await fetch(`${fixture.url}/models`)).json();
    assert.equal(catalog.data[0].id, MODEL);
    const response = await fetch(`${fixture.url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: MODEL, stream: true, messages: [{ role: 'user', content: 'hello' }] }) });
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    assert.match(await response.text(), /PIPELINE_CHAT_OK/);
    assert.equal(fixture.calls(), 1);
    assert.equal((await fetch(`${fixture.url}/unknown`)).status, 404);
  } finally { fixture.server.closeAllConnections(); await new Promise(resolve => fixture.server.close(resolve)); }
});

test('invalid fixture JSON is rejected without killing HTTP fixture', async () => {
  const { startModelFixture } = await import('../../scripts/ci/dev-checks-fixture.mjs');
  const fixture = await startModelFixture();
  try {
    const response = await fetch(`${fixture.url}/chat/completions`, { method: 'POST', body: '{bad' });
    assert.equal(response.status, 400);
    assert.equal((await fetch(`${fixture.url}/models`)).status, 200);
  } finally { fixture.server.closeAllConnections(); await new Promise(resolve => fixture.server.close(resolve)); }
});

test('health identity must be the successful data.build object, never an unrelated substring', async () => {
  const { assertHealthIdentity } = await import('../../scripts/ci/dev-checks-fixture.mjs');
  const sha = 'a'.repeat(40), hash = sha.slice(0, 7);
  const health = { success: true, data: { status: 'healthy', build: { gitHash: hash } } };
  assert.doesNotThrow(() => assertHealthIdentity(health, sha, hash));
  for (const invalid of [{ message: hash }, { success: true, build: { gitHash: hash } }, { success: false, data: health.data }, { success: true, data: { status: 'healthy', build: { gitHash: 'bbbbbbb' }, message: hash } }]) assert.throws(() => assertHealthIdentity(invalid, sha, hash), /identity/);
});

test('selected feature suites get their own time limit, overridable by env and never disabled', () => {
  assert.equal(featureChecksTimeoutMs(''), FEATURE_CHECKS_TIMEOUT_MS);
  assert.equal(featureChecksTimeoutMs('3600000'), 3_600_000);
  // 0 and values above the 32-bit timer range would fire immediately or drop the limit.
  for (const invalid of ['0', '-1', '1.5', 'Infinity', 'none', '2147483648']) assert.throws(() => featureChecksTimeoutMs(invalid), /OMK_DEV_CHECKS_FEATURE_TIMEOUT_MS/);
  const call = source('scripts/ci/dev-checks.mjs').split('\n').find(line => line.includes("'scripts/ci/feature-checks.mjs', '--files'"));
  assert.match(call, /timeoutMs: featureTimeoutMs/);
});

test('the feature time limit ends before the Dev checks job limit, so a hang still leaves its evidence file', () => {
  // Everything else in the job: containers, install, isolated build and migrations. Measured under 3 min; the rest is slack for slow runners.
  const otherStepsMinutes = 15;
  const jobMinutes = [...source('.github/workflows/dev-checks.yml').matchAll(/^ {4}timeout-minutes: (\d+)$/gm)].map(match => Number(match[1]));
  assert.equal(jobMinutes.length, 1);
  assert.ok(FEATURE_CHECKS_TIMEOUT_MS / 60_000 + otherStepsMinutes <= jobMinutes[0], `${FEATURE_CHECKS_TIMEOUT_MS / 60_000} + ${otherStepsMinutes} > ${jobMinutes[0]}`);
});

test('a phase ends when the next one starts, and an unfinished one still gets its time', () => {
  let clock = 0;
  const lines = [], phases = phaseTimer({ now: () => clock, log: line => lines.push(line) });
  phases.end();
  phases.start('install'); clock += 12_340;
  phases.start('features'); clock += 60_000;
  assert.deepEqual(phases.seconds, { install: 12.3 });
  phases.start('cleanup'); clock += 500; phases.end(); phases.end();
  assert.deepEqual(phases.seconds, { install: 12.3, features: 60, cleanup: 0.5 });
  assert.deepEqual(lines, ['[phase] install: 12.3s', '[phase] features: 60s', '[phase] cleanup: 0.5s']);
});

test('the separately timed build parts are exactly the root build script', () => {
  assert.equal(JSON.parse(source('package.json')).scripts.build, BUILD_PARTS.map(part => `npm run ${part}`).join(' && '));
});
