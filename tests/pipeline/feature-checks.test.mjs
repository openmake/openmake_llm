import test from 'node:test';
import assert from 'node:assert/strict';
import { selectFeatures, requireRelated, assertExecuted, mergeReports, suiteTimes } from '../../scripts/ci/feature-checks.mjs';

test('API sources require nonempty related Jest tests per changed source', () => {
  assert.deepEqual(selectFeatures(['apps/api/src/llm/client.ts']).api, ['apps/api/src/llm/client.ts']);
  assert.throws(() => requireRelated('apps/api/src/new.ts', []), /No related/);
  assert.throws(() => requireRelated('x', ['tests/e2e/all.spec.ts']), /Jest/);
});
test('web and known pipeline spec use fixed suites, unknown specs fail closed', () => {
  assert.equal(selectFeatures(['apps/web/src/app/page.tsx']).web, true);
  assert.equal(selectFeatures(['docs/architecture/pipeline-flow-design.md']).pipeline, true);
  assert.throws(() => selectFeatures(['docs/specs/new-feature.md']), /Unmapped/);
});
test('documentation only does not invent changed feature coverage', () => {
  assert.deepEqual(selectFeatures(['README.md']), { api: [], web: false, pipeline: false, releasePr: false, infra: false, bridge: false, discordBot: false, cli: false, hostSetup: false, iosScripts: false, e2e: [] });
  assert.deepEqual(selectFeatures(['apps/api/src/evaluation/README.md']).api, []);
  assert.deepEqual(selectFeatures(['apps/api/src/evaluation/redteam/golden-redteam.json']).api, []);
  assert.deepEqual(selectFeatures(['packages/api-client/package.json']).api, []);
  assert.deepEqual(selectFeatures(['packages/shared-types/README.md']).api, []);
});
test('release runner and dependency changes select the runtime contract and pipeline checks', () => {
  for (const path of ['scripts/pipeline/release-pr.mjs', 'scripts/pipeline/release-please/package-lock.json', 'scripts/pipeline/release-please/package.json']) {
    const selection = selectFeatures([path]);
    assert.equal(selection.releasePr, true, path);
    assert.equal(selection.pipeline, true, path);
  }
  assert.equal(selectFeatures(['scripts/pipeline/github.mjs']).releasePr, false);
});
test('LiteLLM gateway config selects the pipeline suite; unmapped YAML elsewhere still fails closed', () => {
  assert.equal(selectFeatures(['scripts/vllm/litellm.config.yaml']).pipeline, true);
  assert.throws(() => selectFeatures(['scripts/foo/bar.yaml']), /Unmapped changed source: scripts\/foo\/bar\.yaml/);
});
test('root shell scripts select the pipeline suite', () => {
  const r = selectFeatures(['install_linux.sh', 'openmake_llm.sh']);
  assert.equal(r.pipeline, true); assert.deepEqual(r.api, []); assert.equal(r.web, false);
});
test('the shared DGX model library selects the pipeline suite', () => {
  const r = selectFeatures(['scripts/lib/dgx-model.sh']);
  assert.equal(r.pipeline, true); assert.equal(r.hostSetup, false);
});
test('the root eslint config selects the pipeline suite', () => {
  const r = selectFeatures(['eslint.config.mjs']);
  assert.equal(r.pipeline, true); assert.deepEqual(r.api, []); assert.equal(r.web, false);
});
test('the desktop publish scripts select the pipeline suite', () => {
  const r = selectFeatures(['scripts/publish-desktop.sh', 'scripts/publish-desktop-windows.sh', 'scripts/desktop-signature.mjs']);
  assert.equal(r.pipeline, true); assert.deepEqual(r.api, []); assert.equal(r.web, false);
});
test('the contract export script selects the pipeline suite', () => {
  const r = selectFeatures(['scripts/export-openapi.ts']);
  assert.equal(r.pipeline, true); assert.deepEqual(r.api, []); assert.equal(r.web, false);
});
// Root reproducer: CI 49100346801 (#2556) rejected the read-only BYOK reconcile script as "Unmapped changed source".
// Its test (scripts/ci/byok-reconcile.test.mjs) runs in the pipeline suite, so the exact file maps there — not the scripts/ops/ prefix.
test('the BYOK reconcile ops script selects the pipeline suite that runs its test', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const r = selectFeatures(['scripts/ops/byok-reconcile.cjs']);
  assert.equal(r.pipeline, true); assert.deepEqual(r.api, []); assert.equal(r.web, false); assert.equal(r.infra, false);
  const both = selectFeatures(['scripts/ops/byok-reconcile.cjs', 'scripts/ci/byok-reconcile.test.mjs']);
  assert.equal(both.pipeline, true); assert.deepEqual(both.api, []);
  // The pipeline runner collects scripts/ci/*.test.mjs; that test loads exactly this script.
  const testFile = new URL('../../scripts/ci/byok-reconcile.test.mjs', import.meta.url);
  assert.equal(existsSync(testFile), true);
  assert.match(readFileSync(testFile, 'utf8'), /require\('\.\.\/ops\/byok-reconcile\.cjs'\)/);
  // Other ops scripts stay unmapped until they have their own coverage.
  assert.throws(() => selectFeatures(['scripts/ops/new-audit.cjs']), /Unmapped changed source: scripts\/ops\/new-audit\.cjs/);
});
test('the shared browser-flow fixture selects both the infra and bridge suites', () => {
  const r = selectFeatures(['infra/task-runtime/__fixtures__/browser-flow-cases.json']);
  assert.equal(r.infra, true); assert.equal(r.bridge, true); assert.deepEqual(r.api, []); assert.equal(r.pipeline, false);
});
test('an unmapped root shell script still throws', () => {
  assert.throws(() => selectFeatures(['never-mapped.sh']), /Unmapped changed source: never-mapped\.sh/);
});

test('Jest success with skipped or missing assertions is not feature coverage', () => {
  const related = new Map([['source', ['/apps/api/src/a.test.ts']]]);
  assert.throws(() => assertExecuted(related, { testResults: [{ name: '/apps/api/src/a.test.ts', assertionResults: [{ status: 'pending' }] }] }), /No executed/);
  assert.doesNotThrow(() => assertExecuted(related, { testResults: [{ name: '/apps/api/src/a.test.ts', assertionResults: [{ status: 'passed' }] }] }));
});

// A test that needs something CI does not have (a real Chrome, a Redis) skips itself there. Changing it must not block
// every later promotion, but only a file the manifest names with a reason is excused — and only for itself.
test('a skipped test file is excused only when the manifest "localOnlyTests" names it with a reason', () => {
  const file = 'apps/api/src/a.integration.test.ts';
  const path = `/repo/${file}`;
  const report = (...statuses) => ({ testResults: [{ name: path, assertionResults: statuses.map(status => ({ status })) }] });
  const related = new Map([[file, [path]]]);
  const localOnly = { [file]: 'needs a real Chrome' };
  assert.deepEqual(assertExecuted(related, report('pending', 'pending'), localOnly), [{ file, reason: 'needs a real Chrome' }]);
  // Where the dependency exists the test runs: nothing is excused.
  assert.deepEqual(assertExecuted(related, report('passed', 'pending'), localOnly), []);
  // Not listed, no reason, never loaded by Jest, or loaded without a single test: still a failure.
  assert.throws(() => assertExecuted(related, report('pending'), {}), /No executed related tests for .*a\.integration\.test\.ts.*localOnlyTests/);
  assert.throws(() => assertExecuted(related, report('pending'), { [file]: '' }), /No executed/);
  assert.throws(() => assertExecuted(related, { testResults: [] }, localOnly), /No executed/);
  assert.throws(() => assertExecuted(related, report(), localOnly), /No executed/);
  // Product source covered only by a local-only test has no executed coverage: listing the test does not excuse the source.
  assert.throws(() => assertExecuted(new Map([['apps/api/src/a.ts', [path]]]), report('pending'), localOnly), /No executed related tests for apps\/api\/src\/a\.ts/);
});
test('every manifest localOnlyTests entry is an existing test file that skips itself, with a reason', async () => {
  const { existsSync, readFileSync } = await import('node:fs');
  const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const { localOnlyTests } = JSON.parse(read('scripts/ci/feature-checks.manifest.json'));
  assert.ok(localOnlyTests['apps/api/src/services/local-bridge/local-browser.integration.test.ts']);
  for (const [file, reason] of Object.entries(localOnlyTests)) {
    assert.match(file, /^apps\/api\/src\/.*\.test\.ts$/);
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), file);
    assert.match(read(file), /\? describe : describe\.skip/, `${file} no longer skips itself — remove it from localOnlyTests`);
    assert.ok(reason.trim(), file);
  }
});

test('pipeline mapping requires all five fixed environment shell suites', async () => {
  const { environmentTests } = await import('../../scripts/ci/feature-checks.mjs');
  assert.deepEqual(environmentTests().map(path => path.split('/').pop()), ['approve.test.sh', 'omk.test.sh', 'pipeline-distribution.test.sh', 'pipeline-errexit.test.sh', 'pipeline.test.sh']);
  assert.throws(() => environmentTests('/missing-fixture-checkout'), /Missing required/);
});

// Host setup (macOS installer · Colima/PM2 boot recovery): exact changed files only, fixed fixture runner.
const HOST_SETUP_FILES = [
  'scripts/setup/colima-boot-guard.cjs', 'scripts/setup/colima-boot-guard.test.sh', 'scripts/setup/colima-selection.test.sh',
  'scripts/setup/docker-config-reconcile.cjs', 'scripts/setup/fake-launchctl.test-lib.sh', 'scripts/setup/gen-env.mjs', 'scripts/setup/gen-env.test.mjs', 'scripts/setup/linux-install-verify.test.sh', 'scripts/setup/mac-host-repair.sh', 'scripts/setup/mac-host-repair.test.sh',
  'scripts/setup/mac-pm2-boot.sh', 'scripts/setup/mac-pm2-boot.test.sh', 'scripts/setup/mac-toolchain.test.sh',
  'scripts/setup/mac/30-toolchain.sh', 'scripts/setup/mac/60-app.sh', 'scripts/setup/mac/80-finish.sh', 'scripts/setup/pm2-boot-guard.sh',
  'scripts/lib/pm2-save.sh', 'scripts/lib/web-port.sh', 'scripts/setup/linux-web-port.test.sh',
];
test('each changed host setup file selects the host setup suite; unknown setup sources still fail closed', () => {
  for (const file of HOST_SETUP_FILES) assert.equal(selectFeatures([file]).hostSetup, true, file);
  assert.equal(selectFeatures(['README.md']).hostSetup, false);
  for (const file of ['scripts/setup/new.sh', 'scripts/setup/mac/90-new.sh', 'scripts/setup/new-helper.cjs']) {
    assert.throws(() => selectFeatures([file]), /Unmapped changed source/, file);
  }
});

const HOST_PORTABLE_FIXTURES = ['scripts/ci/docker-config-reconcile.test.mjs', 'scripts/setup/mac-toolchain.test.sh',
  'scripts/setup/colima-selection.test.sh', 'scripts/setup/gen-env.test.mjs', 'scripts/setup/linux-install-verify.test.sh',
  'scripts/setup/linux-web-port.test.sh'];
const HOST_MAC_FIXTURES = ['scripts/setup/colima-boot-guard.test.sh', 'scripts/setup/mac-host-repair.test.sh', 'scripts/setup/mac-pm2-boot.test.sh'];
const HOST_FIXTURES = [...HOST_PORTABLE_FIXTURES, ...HOST_MAC_FIXTURES];
// Tiny stand-in fixtures that only record that they ran (and can be told to fail).
// The child `node --test` must not inherit this runner's test context, or it reports instead of running.
const childEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== 'NODE_TEST_CONTEXT'));
async function fakeHostRoot(t, { failing } = {}) {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'omk-host-fixtures-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'ran.log');
  for (const file of HOST_FIXTURES) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    const code = file === failing ? 1 : 0;
    writeFileSync(join(root, file), file.endsWith('.mjs')
      ? `import test from 'node:test'; import { appendFileSync } from 'node:fs';\ntest('ran', () => { appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(file + '\n')}); if (${code}) throw new Error('fixture failed'); });\n`
      : `printf '%s\\n' ${JSON.stringify(file)} >> ${JSON.stringify(log)}\nexit ${code}\n`);
  }
  return { root, log };
}

test('host setup runs the fixed portable fixtures on Linux and does not claim the delegated macOS suites ran', async t => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const { readFileSync } = await import('node:fs');
  const { root, log } = await fakeHostRoot(t);
  const report = await runFeatures(['scripts/setup/mac-host-repair.sh'], { cwd: root, platform: 'linux', stdio: 'ignore', env: childEnv });
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), HOST_PORTABLE_FIXTURES);
  assert.deepEqual(report.hostSetup, { platform: 'linux', executed: HOST_PORTABLE_FIXTURES, delegatedToMacJob: HOST_MAC_FIXTURES });
});

test('host setup on macOS also runs the Colima guard, host repair and PM2 boot suites', async t => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const { readFileSync } = await import('node:fs');
  const { root, log } = await fakeHostRoot(t);
  const report = await runFeatures(['scripts/setup/colima-boot-guard.cjs'], { cwd: root, platform: 'darwin', stdio: 'ignore', env: childEnv });
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), HOST_FIXTURES);
  assert.deepEqual(report.hostSetup, { platform: 'darwin', executed: HOST_FIXTURES, delegatedToMacJob: [] });
});

test('host setup fails when a fixed fixture fails or is missing (even suites delegated on Linux)', async t => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const { rmSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const failing = await fakeHostRoot(t, { failing: 'scripts/setup/mac-toolchain.test.sh' });
  await assert.rejects(runFeatures(['scripts/setup/mac/30-toolchain.sh'], { cwd: failing.root, platform: 'linux', stdio: 'ignore', env: childEnv }), /failed \(1\)/);
  const nodeFailing = await fakeHostRoot(t, { failing: 'scripts/ci/docker-config-reconcile.test.mjs' });
  await assert.rejects(runFeatures(['scripts/setup/mac/30-toolchain.sh'], { cwd: nodeFailing.root, platform: 'linux', stdio: 'ignore', env: childEnv }), /failed/);
  const missing = await fakeHostRoot(t);
  rmSync(join(missing.root, 'scripts/setup/mac-pm2-boot.test.sh'));
  await assert.rejects(runFeatures(['scripts/setup/pm2-boot-guard.sh'], { cwd: missing.root, platform: 'linux', stdio: 'ignore', env: childEnv }), /Missing required host setup test: scripts\/setup\/mac-pm2-boot.test.sh/);
  assert.equal(existsSync(missing.log), false, 'nothing runs before all fixed fixtures are present');
});

test('without host setup changes the report carries no host setup payload', async () => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  assert.equal('hostSetup' in await runFeatures(['README.md'], { stdio: 'ignore', env: childEnv }), false);
});

// Root reproducer: the exact changed files of CI 39509448977 (origin/main..origin/dev at 2c43f122), which failed as unmapped.
test('the merged dev change set that failed as unmapped now selects host setup alongside its other suites', () => {
  const files = [
    ".github/workflows/ci.yml",
    "apps/api/src/addons/mcp-runtime/data/mcp-admin-monitoring-repository.ts",
    "apps/web/addons/mcp-runtime/pages/admin-mcp-monitoring-page.tsx",
    "apps/web/messages/de.json",
    "apps/web/messages/en.json",
    "apps/web/messages/ja.json",
    "apps/web/messages/ko.json",
    "apps/web/messages/zh.json",
    "package-lock.json",
    "packages/shared-types/src/index.ts",
    "packages/shared-types/src/mcp-monitoring.ts",
    "scripts/ci/docker-config-reconcile.test.mjs",
    "scripts/env/README.md",
    "scripts/env/pipeline-distribution.test.sh",
    "scripts/env/pipeline.test.sh",
    "scripts/setup/colima-boot-guard.cjs",
    "scripts/setup/colima-boot-guard.test.sh",
    "scripts/setup/docker-config-reconcile.cjs",
    "scripts/setup/fake-launchctl.test-lib.sh",
    "scripts/setup/mac-host-repair.sh",
    "scripts/setup/mac-host-repair.test.sh",
    "scripts/setup/mac-pm2-boot.sh",
    "scripts/setup/mac-pm2-boot.test.sh",
    "scripts/setup/mac-toolchain.test.sh",
    "scripts/setup/mac/30-toolchain.sh",
    "scripts/setup/mac/80-finish.sh",
    "scripts/setup/pm2-boot-guard.sh",
    "tests/web/mcp-monitoring.test.tsx"
  ];
  const selection = selectFeatures(files);
  assert.equal(selection.hostSetup, true);
  assert.equal(selection.web, true); assert.equal(selection.pipeline, true);
});

// The MCP monitoring contract (type-only exports) has no related Jest tests; its consumer is the web monitoring suite
// (tests/web/mcp-monitoring.test.tsx) and the required build gate typechecks the API producer and web consumer.
test('the two exact MCP monitoring shared-type files select the web suite, not related API Jest', () => {
  for (const file of ['packages/shared-types/src/index.ts', 'packages/shared-types/src/mcp-monitoring.ts']) {
    const selection = selectFeatures([file]);
    assert.equal(selection.web, true, file);
    assert.deepEqual(selection.api, [], file);
  }
  // Any other shared-types source keeps the generic related-Jest rule (and fails if nothing relates to it).
  assert.deepEqual(selectFeatures(['packages/shared-types/src/new-contract.ts']).api, ['packages/shared-types/src/new-contract.ts']);
  assert.equal(selectFeatures(['packages/shared-types/src/new-contract.ts']).web, false);
});

// PR CI selection: the same "related Jest tests must exist" rule as merged dev, without running anything.
test('selectRelatedTests requires related Jest tests per API source and never lists for docs', async () => {
  const { selectRelatedTests } = await import('../../scripts/ci/feature-checks.mjs');
  const source = 'apps/api/src/llm/client.ts';
  assert.throws(() => selectRelatedTests([source], { listRelated: () => [] }), /No related Jest tests for apps\/api\/src\/llm\/client\.ts/);
  const related = '/repo/apps/api/src/llm/__tests__/client.test.ts';
  const selected = selectRelatedTests([source], { listRelated: file => (assert.equal(file, source), [related]) });
  assert.deepEqual(selected.related.get(source), [related]);
  assert.equal(selected.tests.has(related), true);
  let calls = 0;
  const docs = selectRelatedTests(['README.md'], { listRelated: () => { calls += 1; return []; } });
  assert.equal(calls, 0);
  assert.deepEqual(docs.selection.api, []);
});

// A deleted test file was itself the regression test, but deleting it now needs an explicit reason in the manifest.
// Deleted non-test API source still fails closed until a regression test is mapped.
test('selectRelatedTests requires a manifest reason for deleted test files and still rejects deleted API source', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { selectRelatedTests } = await import('../../scripts/ci/feature-checks.mjs');
  const root = mkdtempSync(join(tmpdir(), 'omk-deleted-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const never = () => { throw new Error('Jest is not consulted for deleted files'); };
  const opts = log => ({ cwd: root, log, listRelated: never, listImporters: never, listAll: never });
  const deletedTests = ['apps/api/src/__tests__/gone-provider.test.ts', 'apps/api/src/chat/__tests__/helper.ts'];
  assert.throws(() => selectRelatedTests(deletedTests, opts(() => {})), /Deleted test file requires a reason/);
  const logs = [];
  const reasons = Object.fromEntries(deletedTests.map(file => [file, 'replaced by a narrower suite']));
  const selected = selectRelatedTests(deletedTests, { ...opts(line => logs.push(line)), deletedTests: reasons });
  assert.equal(selected.related.size, 0);
  assert.equal(selected.tests.size, 0);
  assert.deepEqual(logs, deletedTests.map(file => `Deleted test file (replaced by a narrower suite): ${file}`));
  assert.throws(() => selectRelatedTests(['apps/api/src/chat/gone.ts'], opts(() => {})), /Deleted source requires explicit regression mapping: apps\/api\/src\/chat\/gone\.ts/);
});

// The explicit mapping for deleted API source: the manifest "deletedSources" names existing regression tests that must run.
test('selectRelatedTests maps deleted API source to its manifest regression tests (existing test files only)', async t => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { selectRelatedTests } = await import('../../scripts/ci/feature-checks.mjs');
  const root = mkdtempSync(join(tmpdir(), 'omk-deleted-src-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const never = () => { throw new Error('Jest is not consulted for deleted files'); };
  const opts = { cwd: root, log: () => {}, listRelated: never, listImporters: never, listAll: never };
  const regression = 'apps/api/src/chat/__tests__/replacement.test.ts';
  mkdirSync(join(root, 'apps/api/src/chat/__tests__'), { recursive: true });
  writeFileSync(join(root, regression), '');
  const selected = selectRelatedTests(['apps/api/src/chat/gone.ts'], { ...opts, deletedSources: { 'apps/api/src/chat/gone.ts': [regression] } });
  assert.deepEqual(selected.related.get('apps/api/src/chat/gone.ts'), [resolve(root, regression)]);
  assert.deepEqual([...selected.tests], [resolve(root, regression)]);
  assert.throws(() => selectRelatedTests(['apps/api/src/chat/gone.ts'], { ...opts, deletedSources: { 'apps/api/src/chat/gone.ts': ['apps/api/src/chat/__tests__/missing.test.ts'] } }), /Deleted source regression test does not exist/);
  assert.throws(() => selectRelatedTests(['apps/api/src/chat/gone.ts'], { ...opts, deletedSources: { 'apps/api/src/chat/gone.ts': [] } }), /No related Jest tests/);
});

// packages/ source is outside the API Jest roots, so --findRelatedTests is empty: the manifest "fixedTests" names the API test that checks it.
// Jest checks only its values (constants); the type-equivalence lines (`pin`) are checked by tsc in `npm run build`.
test('selectRelatedTests uses manifest fixedTests when Jest finds no related test (existing test files only)', async t => {
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import('node:fs');
  const { join, resolve } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { selectRelatedTests } = await import('../../scripts/ci/feature-checks.mjs');
  const root = mkdtempSync(join(tmpdir(), 'omk-fixed-tests-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = 'packages/plugin-contracts/src/contributions.ts';
  const other = 'packages/plugin-contracts/src/other.ts';
  const compat = 'apps/api/src/__tests__/plugin-contracts-compat.test.ts';
  mkdirSync(join(root, 'packages/plugin-contracts/src'), { recursive: true });
  mkdirSync(join(root, 'apps/api/src/__tests__'), { recursive: true });
  writeFileSync(join(root, source), 'export const a = 1;\n');
  writeFileSync(join(root, other), 'export const b = 1;\n');
  writeFileSync(join(root, compat), '');
  const opts = { cwd: root, log: () => {}, listRelated: () => [], listImporters: () => [], listAll: () => [] };
  const selected = selectRelatedTests([source], { ...opts, fixedTests: { [source]: [compat] } });
  assert.deepEqual(selected.related.get(source), [resolve(root, compat)]);
  assert.deepEqual([...selected.tests], [resolve(root, compat)]);
  assert.throws(() => selectRelatedTests([source], { ...opts, fixedTests: { [source]: ['apps/api/src/__tests__/missing.test.ts'] } }), /Fixed mapping test does not exist: apps\/api\/src\/__tests__\/missing\.test\.ts/);
  assert.throws(() => selectRelatedTests([other], { ...opts, fixedTests: { [source]: [compat] } }), /No related Jest tests for packages\/plugin-contracts\/src\/other\.ts/);
  const found = '/repo/apps/api/src/__tests__/found.test.ts';
  const jest = selectRelatedTests([source], { ...opts, listRelated: () => [found], fixedTests: { [source]: [compat] } });
  assert.deepEqual(jest.related.get(source), [found]);
  assert.equal(jest.tests.has(resolve(root, compat)), false);
});

// Type-only edges are in Jest's graph (apps/api/jest.dependency-extractor.mjs). Last resort: a type-only source with no related
// test is excused only when nothing imports it (or it is a declaration file); importers that reach no test still fail.
test('selectRelatedTests excuses only unimported type-only API sources and still requires tests for any runtime code', async t => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { selectRelatedTests, isTypeOnlySource, runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const root = mkdtempSync(join(tmpdir(), 'omk-type-only-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'apps/api/src/chat'), { recursive: true });
  const typesOnly = 'apps/api/src/chat/types.ts';
  const mixed = 'apps/api/src/chat/mixed.ts';
  writeFileSync(join(root, typesOnly), "// params\nimport type { A } from './a';\nexport interface P { a?: A; approvalCards?: boolean }\nexport type Q = P | null;\nexport type { R } from './r';\n");
  writeFileSync(join(root, mixed), 'export interface P { a: string }\nexport const LIMIT = 3;\n');
  const logs = [];
  const asked = [];
  const selected = selectRelatedTests([typesOnly], { cwd: root, log: line => logs.push(line), listRelated: () => [], listImporters: file => { asked.push(file); return []; } });
  assert.deepEqual(asked, [typesOnly]);
  assert.deepEqual(selected.typeOnly, [typesOnly]);
  assert.equal(selected.related.size, 0);
  assert.equal(selected.tests.size, 0);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /Type-only source with no importers, .*: apps\/api\/src\/chat\/types\.ts$/);
  // Imported, but no importer reaches a test: the type change cannot be exercised — fail like any untested source.
  const importer = join(root, 'apps/api/src/chat/strategy.ts');
  assert.throws(() => selectRelatedTests([typesOnly], { cwd: root, log: () => {}, listRelated: () => [], listImporters: () => [importer] }), /No related Jest tests for apps\/api\/src\/chat\/types\.ts; its importers reach no test \(apps\/api\/src\/chat\/strategy\.ts\)/);
  assert.throws(() => selectRelatedTests([mixed], { cwd: root, log: () => {}, listRelated: () => [], listImporters: () => [] }), /No related Jest tests for apps\/api\/src\/chat\/mixed\.ts/);
  const consumer = '/repo/apps/api/src/chat/consumer.test.ts';
  const found = selectRelatedTests([typesOnly], { cwd: root, log: line => logs.push(line), listRelated: () => [consumer], listImporters: () => { throw new Error('not asked when related tests exist'); } });
  assert.deepEqual([...found.related], [[typesOnly, [consumer]]]);
  assert.deepEqual(found.typeOnly, []);
  assert.equal(logs.length, 1);
  const test = '/repo/apps/api/src/chat/mixed.test.ts';
  const both = selectRelatedTests([typesOnly, mixed], { cwd: root, log: () => {}, listRelated: file => (file === mixed ? [test] : []), listImporters: () => [] });
  assert.deepEqual([...both.related], [[mixed, [test]]]);
  for (const text of ["import './side-effect';\n", 'export enum E { A }\n', 'const enum C { A }\n', "export { x } from './x';\n", 'export interface P {}\nexport function f() {}\n', 'export namespace N { export const v = 1 }\n']) assert.equal(isTypeOnlySource('a.ts', text), false, text);
  assert.equal(isTypeOnlySource('a.js', ''), false);
  // A syntax error emits only the preamble too — never excused.
  assert.equal(isTypeOnlySource('a.ts', 'export interface P { a: string\n'), false);
  for (const text of ['export {};\n', 'declare const x: number;\ndeclare function f(): void;\n', 'declare enum E { A }\n', 'export namespace N { export type T = string; export interface I {} }\n']) assert.equal(isTypeOnlySource('a.ts', text), true, text);
  // Declaration files cannot be transpiled (TypeScript throws) and have no emit by definition.
  for (const file of ['a.d.ts', 'a.d.mts', 'a.d.cts']) assert.equal(isTypeOnlySource(file, 'export interface P {}\n'), true, file);
  const declaration = 'apps/api/src/chat/globals.d.ts';
  writeFileSync(join(root, declaration), 'declare global { interface Window { omk?: string } }\nexport {};\n');
  // Ambient declarations apply without import edges, so importers are not asked.
  const declared = [];
  assert.deepEqual(selectRelatedTests([declaration], { cwd: root, log: line => declared.push(line), listRelated: () => [], listImporters: () => { throw new Error('not asked for a declaration file'); } }).typeOnly, [declaration]);
  assert.match(declared[0], /Type-only declaration file, .*globals\.d\.ts$/);
  // Run mode (`<sha>` / `--files`): a stand-in Jest finds nothing related, so nothing runs and no "No executed related tests".
  mkdirSync(join(root, 'node_modules/jest/bin'), { recursive: true });
  writeFileSync(join(root, 'node_modules/jest/bin/jest.js'), "if (!process.argv.includes('--listTests')) process.exit(1);\nconsole.log('[]');\n");
  const report = await runFeatures([typesOnly], { cwd: root, stdio: 'ignore', env: childEnv, log: () => {} });
  assert.deepEqual(report.relatedTests, []);
  assert.deepEqual(report.typeOnly, [typesOnly]);
  // Only what ran is timed.
  assert.deepEqual(Object.keys(report.phases), ['select']);
  assert.equal('jestSuites' in report, false);
});

test('the report says how the selected Jest files spent their time', () => {
  const file = (name, startTime, endTime) => ({ name: `/repo/${name}`, startTime, endTime });
  const report = { testResults: [file('a.test.ts', 0, 1_000), ...Array.from({ length: 10 }, (_, i) => file(`b${i}.test.ts`, 0, 2_000)), file('c.test.ts', 1_000, 31_040)] };
  const { count, seconds, longest } = suiteTimes(report, '/repo');
  assert.deepEqual([count, seconds, longest.length, longest[0]], [12, 51, 10, { file: 'c.test.ts', seconds: 30 }]);
});

// A stand-in Jest: lists `listed`, and in run mode appends its arguments to ran.json and reports the files it was given.
async function fakeJest(listed, body = '') {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, realpathSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omk-feature-jest-groups-'))), ran = join(root, 'ran.txt');
  const paths = listed.map(name => join(root, 'apps/api/src', name));
  mkdirSync(join(root, 'apps/api/src'), { recursive: true });
  mkdirSync(join(root, 'node_modules/jest/bin'), { recursive: true });
  writeFileSync(join(root, 'apps/api/src/a.ts'), 'export const a = 1;\n');
  writeFileSync(join(root, 'node_modules/jest/bin/jest.js'), `const fs = require('node:fs'); const args = process.argv.slice(2);
if (args.includes('--listTests')) { console.log(${JSON.stringify(JSON.stringify(paths))}); process.exit(0); }
const files = args.slice(args.indexOf('--runTestsByPath') + 1), database = process.env.TEST_DATABASE_URL, ran = ${JSON.stringify(ran)};
fs.appendFileSync(ran, JSON.stringify({ args, files, database }) + '\\n');
let testResults = files.map(name => ({ name, startTime: 0, endTime: 1000, assertionResults: [{ status: 'passed' }] }));
${body}
fs.writeFileSync(args[args.indexOf('--outputFile') + 1], JSON.stringify({ testResults }));
`);
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  return { root, paths, run: () => runFeatures(['apps/api/src/a.ts'], { cwd: root, stdio: 'ignore', env: { ...childEnv, TEST_DATABASE_URL: 'postgresql://test' }, log: () => {} }), ran: () => readFileSync(ran, 'utf8').trim().split('\n').map(line => JSON.parse(line)) };
}

// In band, 1000+ suites pile up in one heap until it runs out (2026-12-01); more workers would share the one test database.
test('database tests run one at a time on the test database, the others beside them without it', async () => {
  const { rmSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { createRequire } = await import('node:module');
  const jest = await fakeJest(['a.test.ts', 'b.db.test.ts', 'c.test.ts']);
  try {
    const report = await jest.run();
    const [db, unit] = jest.ran().sort((x, y) => x.files.length - y.files.length);
    assert.deepEqual([db.files, unit.files], [[jest.paths[1]], [jest.paths[0], jest.paths[2]]]);
    assert.deepEqual([db.database, unit.database], ['postgresql://test', '']);
    assert.equal(db.args.includes('--maxWorkers=1'), true);
    for (const { args } of [db, unit]) {
      assert.equal(args.includes('--runInBand') || args.includes('-i'), false);
      assert.equal(args.includes('--testTimeout=30000'), true);
    }
    assert.equal(report.jestSuites.count, 3);
    assert.deepEqual(Object.keys(report.phases).sort(), ['jest', 'jest-db', 'jest-wall', 'select']);
    assert.equal('skippedFiles' in report, false);
  } finally { rmSync(jest.root, { recursive: true, force: true }); }
  const config = createRequire(import.meta.url)(fileURLToPath(new URL('../../apps/api/jest.config.js', import.meta.url)));
  assert.ok(config.workerIdleMemoryLimit);
  assert.ok(config.maxWorkers > 1);
});

test('either Jest group fails the run, after both ended', async () => {
  const { rmSync } = await import('node:fs');
  for (const [failing, other] of [['b.db.test.ts', 'a.test.ts'], ['a.test.ts', 'b.db.test.ts']]) {
    // The other group is slower and still runs to its end.
    const jest = await fakeJest(['a.test.ts', 'b.db.test.ts'], `if (files[0].endsWith(${JSON.stringify(`/${failing}`)})) process.exit(1);
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300); fs.writeFileSync(${JSON.stringify('ended')}, files[0]);`);
    try {
      await assert.rejects(jest.run(), /failed \(1\)/);
      const { readFileSync } = await import('node:fs');
      assert.match(readFileSync(`${jest.root}/ended`, 'utf8'), new RegExp(`/${other.replaceAll('.', '\\.')}$`));
    } finally { rmSync(jest.root, { recursive: true, force: true }); }
  }
});

test('the groups run at the same time, and a group on its own keeps the time limit of the Jest config', async () => {
  const { rmSync } = await import('node:fs');
  // Each group waits until the other one started; alone it would give up.
  const both = await fakeJest(['a.test.ts', 'b.db.test.ts'], `const until = Date.now() + 20000;
while (fs.readFileSync(ran, 'utf8').trim().split('\\n').length < 2) { if (Date.now() > until) process.exit(1); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }`);
  const alone = [await fakeJest(['a.test.ts']), await fakeJest(['b.db.test.ts'])];
  try {
    await both.run();
    for (const jest of alone) {
      await jest.run();
      assert.equal(jest.ran().length, 1);
      assert.equal(jest.ran()[0].args.some(arg => arg.startsWith('--testTimeout')), false);
    }
  } finally { for (const { root } of [both, ...alone]) rmSync(root, { recursive: true, force: true }); }
});

test('a group that a signal ended fails the run by name, and the reports are cleared away', async () => {
  const { mkdtempSync, readdirSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const jest = await fakeJest(['a.test.ts', 'b.db.test.ts'], "if (database) process.kill(process.pid, 'SIGKILL');");
  const temporary = mkdtempSync(join(tmpdir(), 'omk-feature-tmp-')), saved = process.env.TMPDIR;
  try {
    process.env.TMPDIR = temporary;
    await assert.rejects(jest.run(), /^Error: jest-db: .* failed \(SIGKILL\)$/);
    assert.deepEqual(readdirSync(temporary), []);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved;
    for (const dir of [jest.root, temporary]) rmSync(dir, { recursive: true, force: true });
  }
});

test('a file that skipped all its tests is named in the report when another test covers the source', async () => {
  const { rmSync } = await import('node:fs');
  const jest = await fakeJest(['a.test.ts', 'b.db.test.ts'], "if (database) for (const result of testResults) result.assertionResults = [{ status: 'pending' }];");
  try { assert.deepEqual((await jest.run()).skippedFiles, ['apps/api/src/b.db.test.ts']); }
  finally { rmSync(jest.root, { recursive: true, force: true }); }
});

// The real Jest with apps/api's own setup files. .env names another test database: neither group may pick it up.
test('with a .env beside them, the database group keeps its database and the other group has none', async () => {
  const { cpSync, mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { fileURLToPath } = await import('node:url');
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omk-feature-env-')));
  try {
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    writeFileSync(join(root, 'package.json'), '{ "private": true }\n');
    const api = join(root, 'apps/api'), src = join(api, 'src');
    mkdirSync(src, { recursive: true });
    for (const file of ['jest.setup.ts', 'jest.setup-after-env.ts']) cpSync(join(repo, 'apps/api', file), join(api, file));
    const config = {
      roots: ['<rootDir>/src'], testMatch: ['**/*.test.ts'], cacheDirectory: join(root, '.jest-cache'), maxWorkers: 2,
      dependencyExtractor: join(repo, 'apps/api/jest.dependency-extractor.mjs'),
      setupFiles: ['<rootDir>/jest.setup.ts'], setupFilesAfterEnv: ['<rootDir>/jest.setup-after-env.ts'],
      transform: { '\\.ts$': ['ts-jest', { diagnostics: false, tsconfig: { module: 'commonjs', target: 'es2022', esModuleInterop: true, isolatedModules: true } }] },
    };
    writeFileSync(join(api, 'jest.config.js'), `module.exports = ${JSON.stringify(config)};\n`);
    writeFileSync(join(root, '.env'), 'TEST_DATABASE_URL=postgresql://from-env-file/other_test\nDATABASE_URL=postgresql://from-env-file/other\n');
    writeFileSync(join(src, 'a.ts'), 'export const a = 1;\n');
    const expectation = body => `import { Pool } from 'pg';\nimport { a } from './a';\ntest('a', async () => {\n  expect(a).toBe(1);\n${body}\n});\n`;
    writeFileSync(join(src, 'a.test.ts'), expectation(`  expect(process.env.TEST_DATABASE_URL).toBeFalsy();
  expect(process.env.DATABASE_URL).toBeUndefined();
  await expect(new Pool().connect()).rejects.toThrow('TEST_DATABASE_URL');`));
    writeFileSync(join(src, 'a.db.test.ts'), expectation(`  expect([process.env.TEST_DATABASE_URL, process.env.DATABASE_URL]).toEqual(Array(2).fill('postgresql://given/this_test'));
  expect(new Pool().options).toBeDefined();`));
    const report = await runFeatures(['apps/api/src/a.ts'], { cwd: root, stdio: 'ignore', log: () => {}, env: { ...childEnv, TEST_DATABASE_URL: 'postgresql://given/this_test' } });
    assert.equal(report.jestSuites.count, 2);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a selected file that a Jest group did not report, or an unexecuted source, fails the run', async () => {
  const { rmSync } = await import('node:fs');
  const dropped = await fakeJest(['a.test.ts', 'b.db.test.ts', 'c.test.ts'], "testResults = testResults.filter(result => !result.name.endsWith('/c.test.ts'));");
  const skipped = await fakeJest(['a.test.ts', 'b.db.test.ts'], "for (const result of testResults) result.assertionResults = [{ status: 'pending' }];");
  try {
    await assert.rejects(dropped.run(), /do not add up to the selection: 3 selected, 2 reported, 1 missing .*c\.test\.ts/);
    await assert.rejects(skipped.run(), /No executed related tests for apps\/api\/src\/a\.ts/);
  } finally { for (const { root } of [dropped, skipped]) rmSync(root, { recursive: true, force: true }); }
  const report = name => ({ testResults: [{ name }] });
  assert.throws(() => mergeReports([report('/a'), report('/a')], new Set(['/a'])), /do not add up/);
  assert.throws(() => mergeReports([report('/a'), report('/b')], new Set(['/a'])), /do not add up/);
});

// Same exemption against a real Jest graph: the broad `--testMatch` importer discovery (not a stub) decides it.
test('selectRelatedTests with real Jest fails a type module imported by untested code and excuses an unreferenced one', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, realpathSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { fileURLToPath } = await import('node:url');
  const { selectRelatedTests } = await import('../../scripts/ci/feature-checks.mjs');
  const repo = fileURLToPath(new URL('../../', import.meta.url));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omk-feature-real-jest-')));
  try {
    // The fixture borrows the installed Jest through a link; apps/api's roots/testMatch and the real extractor.
    symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
    writeFileSync(join(root, 'package.json'), '{ "private": true }\n'); // Jest needs a project root, as in the repo
    const src = join(root, 'apps/api/src');
    mkdirSync(join(src, 'types'), { recursive: true });
    const config = { roots: ['<rootDir>/src'], testMatch: ['**/*.test.ts'], cacheDirectory: join(root, '.jest-cache'), dependencyExtractor: join(repo, 'apps/api/jest.dependency-extractor.mjs') };
    writeFileSync(join(root, 'apps/api/jest.config.js'), `module.exports = ${JSON.stringify(config)};\n`);
    writeFileSync(join(src, 'types/used.ts'), 'export interface Used { a: string }\n');
    writeFileSync(join(src, 'consumer.ts'), "import type { Used } from './types/used';\nexport const make = (): Used => ({ a: '' });\n");
    writeFileSync(join(src, 'types/orphan.ts'), 'export type Orphan = string;\n');
    writeFileSync(join(src, 'types/tested.ts'), 'export type Tested = number;\n');
    writeFileSync(join(src, 'tested.ts'), "import type { Tested } from './types/tested';\nexport const n: Tested = 1;\n");
    writeFileSync(join(src, 'tested.test.ts'), "import './tested';\n");
    const logs = [];
    const options = { cwd: root, log: line => logs.push(line) };
    assert.throws(() => selectRelatedTests(['apps/api/src/types/used.ts'], options), /No related Jest tests for apps\/api\/src\/types\/used\.ts; its importers reach no test \(apps\/api\/src\/consumer\.ts\)/);
    const orphan = selectRelatedTests(['apps/api/src/types/orphan.ts'], options);
    assert.deepEqual(orphan.typeOnly, ['apps/api/src/types/orphan.ts']);
    assert.equal(orphan.tests.size, 0);
    assert.deepEqual(logs, ['Type-only source with no importers, related Jest tests not required: apps/api/src/types/orphan.ts']);
    const tested = selectRelatedTests(['apps/api/src/types/tested.ts'], options);
    assert.deepEqual([...tested.tests], [join(src, 'tested.test.ts')]);
    assert.deepEqual(tested.typeOnly, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  // Cleanup removed exactly the fixture: the link went, the installed Jest it pointed at did not.
  assert.equal(existsSync(root), false);
  assert.equal(existsSync(join(repo, 'node_modules/jest/bin/jest.js')), true);
});

// apps/discord-bot is a separate workspace with its own node --test suite — its sources select that suite, never apps/api Jest.
test('discord-bot sources select the discord-bot workspace suite', () => {
  const selection = selectFeatures(['apps/discord-bot/src/attachments.ts', 'apps/discord-bot/src/attachments.test.ts']);
  assert.equal(selection.discordBot, true);
  assert.deepEqual(selection.api, []);
  assert.equal(selectFeatures(['README.md']).discordBot, false);
});

// Jest bootstrap files (config/setup/dependency extractor) are imported by no test but run before every suite: a change selects every suite.
test('selectRelatedTests selects every Jest suite for a Jest bootstrap file', async () => {
  const { selectFeatures, selectRelatedTests } = await import('../../scripts/ci/feature-checks.mjs');
  const setup = 'apps/api/jest.setup-after-env.ts';
  assert.deepEqual(selectFeatures([setup]).api, [setup]);
  assert.deepEqual(selectFeatures(['apps/api/jest.config.js']).api, ['apps/api/jest.config.js']);
  assert.deepEqual(selectFeatures(['apps/api/jest.dependency-extractor.mjs']).api, ['apps/api/jest.dependency-extractor.mjs']);
  const all = ['/repo/apps/api/src/a.test.ts', '/repo/apps/api/src/b/__tests__/c.test.ts'];
  let related = 0;
  const selected = selectRelatedTests([setup], { listAll: () => all, listRelated: () => { related += 1; return []; } });
  assert.equal(related, 0);
  assert.deepEqual(selected.related.get(setup), all);
  assert.equal(selected.tests.size, 2);
  assert.throws(() => selectRelatedTests([setup], { listAll: () => [] }), /No related Jest tests for apps\/api\/jest\.setup-after-env\.ts/);
});

test('--select-only refuses a SHA that is not the checkout HEAD', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const result = spawnSync(process.execPath, ['scripts/ci/feature-checks.mjs', '--select-only', '0'.repeat(40)], { cwd: root, env: childEnv, encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Tested SHA differs from checkout HEAD/);
});

// Root reproducer: the non-API sources of the environment-specific string removal that the PR selection rejected
// as "Unmapped changed source" (and packages/api-client, which has no apps/api Jest test). Each maps to the suite
// that actually exercises it.
test('the org-specific removal change set selects a real suite for every non-API source', () => {
  const cases = {
    'apps/cli/src/index.ts': 'cli',
    'apps/cli/test/login-default.test.mjs': 'cli',
    'db/init/004-admin-user.sh': 'infra',
    'infra/db-init-admin-user.test.mjs': 'infra',
    'scripts/release/lib.test.mjs': 'infra',
    'scripts/bench/lib.test.mjs': 'infra',
    'scripts/setup/colima-selection.test.sh': 'hostSetup',
    'scripts/setup/gen-env.mjs': 'hostSetup',
    'scripts/setup/gen-env.test.mjs': 'hostSetup',
    'packages/api-client/src/index.ts': 'web',
  };
  for (const [file, suite] of Object.entries(cases)) {
    const selection = selectFeatures([file]);
    assert.equal(selection[suite], true, `${file} → ${suite}`);
    assert.deepEqual(selection.api, [], file);
  }
  const all = selectFeatures(Object.keys(cases));
  for (const suite of new Set(Object.values(cases))) assert.equal(all[suite], true, suite);
  // Other db/init sources stay unmapped until they have coverage.
  assert.throws(() => selectFeatures(['db/init/005-new.sh']), /Unmapped changed source/);
});

// 데스크톱 앱·Rust 코어는 openmake/openmake_code 로 옮겼다. main 기준 diff 에는 지운 경로가 남으므로 폴더째 넘기되,
// 그 자리에 파일이 다시 생기면 넘기지 않는다 — 시험이 정해질 때까지 Unmapped 로 막힌다.
test('files of a folder recorded in deletedFolders are skipped only while they are gone', async t => {
  const { inDeletedFolder } = await import('../../scripts/ci/feature-checks.mjs');
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const none = selectFeatures([]);
  for (const file of ['apps/desktop-native/build.sh', 'apps/desktop-native/helper/src/helper.mjs', 'apps/desktop-windows/src/main.mjs', 'apps/openmake-code/Cargo.toml']) {
    assert.deepEqual(selectFeatures([file]), none, file);
  }
  const root = mkdtempSync(join(tmpdir(), 'omk-deleted-folder-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'apps/moved'), { recursive: true });
  writeFileSync(join(root, 'apps/moved/back.mjs'), '');
  const folders = { 'apps/moved/': 'moved to another repository', 'apps/no-reason/': '' };
  assert.equal(inDeletedFolder('apps/moved/gone.mjs', folders, root), true);
  assert.equal(inDeletedFolder('apps/moved/back.mjs', folders, root), false);
  assert.equal(inDeletedFolder('apps/no-reason/gone.mjs', folders, root), false);
  assert.equal(inDeletedFolder('apps/moved-elsewhere/gone.mjs', folders, root), false);
  // 기록하지 않은 폴더의 삭제는 전처럼 막힌다.
  assert.throws(() => selectFeatures(['apps/other-app/gone.mjs']), /Unmapped changed source/);
});

test('CLI and admin-init fixtures referenced by the new suites exist', async () => {
  const { existsSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const file of ['apps/cli/test/login-default.test.mjs',
    'infra/db-init-admin-user.test.mjs', 'scripts/setup/gen-env.test.mjs', 'scripts/setup/colima-selection.test.sh']) {
    assert.ok(existsSync(`${root}${file}`), file);
  }
});

// iOS 스크립트(apps/ios/scripts, npm workspaces 밖): 정확한 세 파일만 매핑한다 — 새 스크립트는 검사가 정해질 때까지 Unmapped.
// TestFlight 시험은 PlistBuddy·plutil 이 있어야 해 macOS 에서만 돌고, 그 밖에서는 iOS 워크플로(ios.yml)에 맡긴다 — hostSetup 의 macOnly 와 같은 방식.
// 생성 스크립트는 시험이 없다 — ios.yml 의 Codegen drift 게이트가 돌리므로 어느 플랫폼에서도 여기서 돌았다고 적지 않는다.
const IOS_TESTFLIGHT_FIXTURE = 'apps/ios/scripts/archive-testflight.test.sh';
const IOS_CODEGEN_SCRIPT = 'apps/ios/scripts/generate-openmakekit.sh';
const IOS_SCRIPT_FILES = ['apps/ios/scripts/archive-testflight.sh', IOS_TESTFLIGHT_FIXTURE, IOS_CODEGEN_SCRIPT];

test('each iOS script selects the iOS script suite; other iOS files pass as before and new scripts stay unmapped', () => {
  for (const file of IOS_SCRIPT_FILES) {
    const selection = selectFeatures([file]);
    assert.equal(selection.iosScripts, true, file);
    assert.deepEqual(selection.api, [], file);
  }
  for (const file of ['apps/ios/README.md', 'apps/ios/ExportOptions.plist', 'apps/ios/OpenMakeApp.xcodeproj/project.pbxproj', 'apps/ios/OpenMakeApp/App/AppConfig.swift']) {
    assert.equal(selectFeatures([file]).iosScripts, false, file);
  }
  for (const file of ['apps/ios/scripts/new.sh', 'apps/ios/scripts/new.test.sh']) assert.throws(() => selectFeatures([file]), /Unmapped changed source/, file);
});

// Root reproducer: the TestFlight server-URL change set that the PR selection rejected as "Unmapped changed source".
test('the TestFlight server URL change set selects the iOS script suite', () => {
  const selection = selectFeatures(['apps/ios/OpenMakeApp.xcodeproj/project.pbxproj', 'apps/ios/README.md', 'apps/ios/ExportOptions.plist', 'apps/ios/scripts/archive-testflight.sh', IOS_TESTFLIGHT_FIXTURE]);
  assert.equal(selection.iosScripts, true);
  assert.deepEqual(selection.api, []);
});

async function fakeIosRoot(t, { failing, missing } = {}) {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'omk-ios-scripts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const log = join(root, 'ran.log');
  for (const file of [IOS_TESTFLIGHT_FIXTURE, IOS_CODEGEN_SCRIPT]) {
    if (file === missing) continue;
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), `printf '%s\\n' ${JSON.stringify(file)} >> ${JSON.stringify(log)}\nexit ${file === failing ? 1 : 0}\n`);
  }
  return { root, log };
}

test('iOS scripts on Linux run nothing and delegate the TestFlight fixture and the codegen drift to the iOS workflow', async t => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const { existsSync } = await import('node:fs');
  const { root, log } = await fakeIosRoot(t);
  const report = await runFeatures(['apps/ios/scripts/archive-testflight.sh'], { cwd: root, platform: 'linux', stdio: 'ignore', env: childEnv });
  assert.equal(existsSync(log), false);
  assert.deepEqual(report.iosScripts, { platform: 'linux', executed: [], delegatedToMacJob: [IOS_TESTFLIGHT_FIXTURE, IOS_CODEGEN_SCRIPT] });
});

test('iOS scripts on macOS run the TestFlight fixture but never claim the codegen script ran', async t => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const { readFileSync } = await import('node:fs');
  const { root, log } = await fakeIosRoot(t);
  const report = await runFeatures([IOS_CODEGEN_SCRIPT], { cwd: root, platform: 'darwin', stdio: 'ignore', env: childEnv });
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), [IOS_TESTFLIGHT_FIXTURE]);
  assert.deepEqual(report.iosScripts, { platform: 'darwin', executed: [IOS_TESTFLIGHT_FIXTURE], delegatedToMacJob: [IOS_CODEGEN_SCRIPT] });
});

test('iOS scripts fail when the TestFlight fixture fails on macOS or a required check is missing on any platform', async t => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  const { existsSync } = await import('node:fs');
  const files = ['apps/ios/scripts/archive-testflight.sh'];
  const failing = await fakeIosRoot(t, { failing: IOS_TESTFLIGHT_FIXTURE });
  await assert.rejects(runFeatures(files, { cwd: failing.root, platform: 'darwin', stdio: 'ignore', env: childEnv }), /failed \(1\)/);
  for (const missing of [IOS_TESTFLIGHT_FIXTURE, IOS_CODEGEN_SCRIPT]) {
    for (const platform of ['linux', 'darwin']) {
      const fake = await fakeIosRoot(t, { missing });
      await assert.rejects(runFeatures(files, { cwd: fake.root, platform, stdio: 'ignore', env: childEnv }), new RegExp(`Missing required iOS script check: ${missing.replaceAll('.', '\\.')}`), `${missing} on ${platform}`);
      assert.equal(existsSync(fake.log), false, 'nothing runs before all checks are present');
    }
  }
});

test('without iOS script changes the report carries no iOS script payload', async () => {
  const { runFeatures } = await import('../../scripts/ci/feature-checks.mjs');
  assert.equal('iosScripts' in await runFeatures(['README.md'], { stdio: 'ignore', env: childEnv }), false);
});

// 위임은 iOS 워크플로가 그 검사를 실제로 돌릴 때만 참이다 — apps/ios 를 바꾼 PR(dev·main)과 main 푸시마다 macOS 러너에서.
// 병합된 dev 의 내용은 최신 기준(strict) PR 검사가 이미 봤고, 승격 PR 이 main 에 들어가기 전에 다시 돈다.
test('the iOS workflow runs every iOS script check the selection delegates to it', async () => {
  const { readFileSync } = await import('node:fs');
  const { iosScriptTests } = await import('../../scripts/ci/feature-checks.mjs');
  const workflow = readFileSync(new URL('../../.github/workflows/ios.yml', import.meta.url), 'utf8');
  for (const [event, branches] of [['push', 'main'], ['pull_request', 'main, dev']]) {
    const block = new RegExp(`^  ${event}:\\n    branches: \\[${branches}\\]\\n    paths:\\n((?:      - .+\\n)+)`, 'm').exec(workflow);
    assert.ok(block, event);
    assert.match(block[1], /^      - 'apps\/ios\/\*\*'$/m, event);
  }
  // arm64(macos-latest) 러너는 부족해 시작도 못 하는 일이 잦다. 이 검사는 필수라 승격이 멈춘다.
  assert.match(workflow, /runs-on: macos-26-intel$/m);
  const { macOnly, macJobOnly } = iosScriptTests();
  for (const file of macOnly) assert.match(workflow, new RegExp(`^\\s+run: bash ${file.replaceAll('.', '\\.')}$`, 'm'), file);
  // 생성 스크립트: 다시 생성한 뒤 Generated 가 바뀌었으면 실패하는 단계.
  for (const file of macJobOnly) {
    assert.match(workflow, new RegExp(`^\\s+\\./${file.replaceAll('.', '\\.')}\\n\\s+DRIFT=\\$\\(git status --porcelain -- apps/ios/Packages/OpenMakeKit/Sources/OpenMakeKit/Generated\\)`, 'm'), file);
  }
});
