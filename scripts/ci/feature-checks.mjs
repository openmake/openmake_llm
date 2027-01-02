// Only fixed runner arguments: changed filenames and manifest data never become shell code.
// Modes: `<sha>` selects and runs changed-feature checks; `--files <json>` does the same for a given file list;
// `--select-only <sha>` only selects and requires related Jest tests to exist (PR CI — nothing runs).
import { readFileSync, existsSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, relative } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { isDeletedE2E, selectE2E } from './feature-checks-e2e.mjs';
import { isEntrypoint } from './entrypoint.mjs';
import { phaseTimer } from './phase-timer.mjs';
import { DB_TEST_PATH_PATTERN } from './run-db-tests.mjs';
import { roleOf as ring0Role } from './rsi-ring0.mjs';
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const manifest = JSON.parse(readFileSync(new URL('./feature-checks.manifest.json', import.meta.url)));
// Jest bootstrap files are imported by no test, yet every apps/api suite runs through them: a change selects every suite.
// The dependency extractor decides which tests are "related" at all, so it is bootstrap too.
const JEST_BOOTSTRAP = ['apps/api/jest.config.js', 'apps/api/jest.setup.ts', 'apps/api/jest.setup-after-env.ts', 'apps/api/jest.dependency-extractor.mjs', 'apps/api/__mocks__/web-push.js'];
// A folder that moved to another repository: the deletion diff still lists each old path, and nothing here can run for it.
// The manifest "deletedFolders" names the folder with a reason. A file that exists again under it is not skipped — it stays
// unmapped (and fails) until it gets a suite of its own.
export function inDeletedFolder(file, folders = manifest.deletedFolders, root = repoRoot) {
  return Object.entries(folders ?? {}).some(([prefix, reason]) => prefix.endsWith('/') && file.startsWith(prefix) && Boolean(reason)) && !existsSync(resolve(root, file));
}
export function selectFeatures(files) {
  const result = { api: [], web: false, pipeline: false, releasePr: false, infra: false, bridge: false, discordBot: false, cli: false, hostSetup: false, iosScripts: false, e2e: selectE2E(files) };
  for (const file of files) {
    if (result.e2e.some(spec => spec.file === file) || isDeletedE2E(file) || inDeletedFolder(file)) continue;
    // Files pinned by hash for RSI (graders, golden sets, kill-switch): scripts/ci/rsi-ring0.test.mjs runs in the pipeline suite.
    if (ring0Role(file)) result.pipeline = true;
    if (JEST_BOOTSTRAP.includes(file)) { result.api.push(file); continue; }
    if (file.startsWith('apps/api/src/') && /\.[cm]?[jt]sx?$/.test(file)) { result.api.push(file); continue; }
    if (manifest.specs[file]) { result[manifest.specs[file]] = true; continue; }
    // Exact host setup files only — a new setup script stays unmapped until it is listed with fixture coverage.
    if (manifest.hostSetup.includes(file)) { result.hostSetup = true; continue; }
    // Exact non-API files with a fixed consumer suite (e.g. type-only shared contracts) — never a package prefix.
    // A value may name several suites (a fixture shared by more than one consumer).
    if (manifest.exactFiles[file]) { for (const k of [].concat(manifest.exactFiles[file])) result[k] = true; continue; }
    if (/(?:^|\/)(?:specs|specifications)\//.test(file)) throw new Error(`Unmapped changed spec: ${file}; add a fixed manifest suite`);
    const match = Object.entries(manifest.prefixes).find(([prefix]) => file.startsWith(prefix));
    if (match) { for (const k of [].concat(match[1])) result[k] = true; continue; }
    if (/\.(?:md|html|svg|png|json)$/.test(file)) continue;
    if (file.startsWith('packages/') && /\.[cm]?[jt]sx?$/.test(file)) { result.api.push(file); continue; }
    // Unknown executable source requires an explicit mapping instead of silently claiming coverage.
    if (selectE2E([file]).length) continue;
    if (/\.(?:[cm]?[jt]sx?|sh|ya?ml)$/.test(file)) throw new Error(`Unmapped changed source: ${file}`);
  }
  return result;
}
export function requireRelated(source, tests) {
  if (!tests.length) throw new Error(`No related Jest tests for ${source}; add coverage or a fixed mapping`);
  if (tests.some(path => !path.includes('/apps/api/src/') || !/\.(test|spec)\.ts$/.test(path))) throw new Error('Unexpected Jest test selection');
  return tests;
}
// apps/api/jest.dependency-extractor.mjs counts `import type`/`export type … from` as edges, so a changed type module
// selects the tests of the code using it. Last resort only: a type-only source (CommonJS emit is just the preamble)
// that still has no related test is excused when nothing imports it, or when it is a declaration file (ambient
// declarations apply without import edges). A type module whose importers reach no test still fails.
// A source with syntax errors is never excused (its emit proves nothing).
const DECLARATION_RE = /\.d\.[cm]?ts$/;
const COMMONJS_PREAMBLE = new Set(['"use strict";', 'Object.defineProperty(exports, "__esModule", { value: true });']);
export function isTypeOnlySource(file, text) {
  if (!/\.[cm]?tsx?$/.test(file)) return false;
  if (DECLARATION_RE.test(file)) return true;
  const ts = createRequire(import.meta.url)('typescript');
  const { outputText, diagnostics } = ts.transpileModule(text, { fileName: file, reportDiagnostics: true, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, removeComments: true } });
  if (diagnostics?.length) return false;
  return outputText.split('\n').every(line => !line.trim() || COMMONJS_PREAMBLE.has(line.trim()));
}
// Every changed file needs a related test that really ran. The one exception is a changed test file that skips itself where
// its dependency is missing (a real Chrome, a Redis): the manifest "localOnlyTests" names it with a reason, Jest must still
// have loaded it, and it excuses only itself — product source covered by nothing else still fails. Returns what was excused.
export function assertExecuted(related, report, localOnlyTests = manifest.localOnlyTests ?? {}) {
  const results = report.testResults || [];
  const notExecuted = [];
  for (const [source, paths] of related) {
    if (results.some(result => paths.includes(result.name) && (result.assertionResults || []).some(assertion => assertion.status === 'passed'))) continue;
    const reason = localOnlyTests[source];
    const own = results.find(result => paths.includes(result.name) && result.name.endsWith(`/${source}`));
    if (!reason || !own?.assertionResults?.length || !own.assertionResults.every(assertion => assertion.status === 'pending')) throw new Error(`No executed related tests for ${source} (all skipped or missing); a test file that cannot run in CI needs a reason in scripts/ci/feature-checks.manifest.json "localOnlyTests"`);
    notExecuted.push({ file: source, reason });
  }
  return notExecuted;
}
function execute(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
  return result;
}
export function changedFiles(sha, base = 'origin/main') {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Expected exact 40-character tested SHA');
  const git = args => execute('git', args, { encoding: 'utf8', stdio: 'pipe' }).stdout.trim();
  if (git(['rev-parse', 'HEAD']) !== sha) throw new Error('Tested SHA differs from checkout HEAD');
  const ancestor = git(['merge-base', sha, base]);
  const files = git(['diff', '--name-only', '-z', ancestor, sha]).split('\0').filter(Boolean);
  return { base: ancestor, files };
}
export function environmentTests(root = repoRoot) {
  const files = ['approve.test.sh', 'omk.test.sh', 'pipeline-distribution.test.sh', 'pipeline-errexit.test.sh', 'pipeline.test.sh'];
  for (const file of files) if (!existsSync(resolve(root, 'scripts/env', file))) throw new Error(`Missing required environment test: ${file}`);
  return files.map(file => `scripts/env/${file}`);
}
// Host setup fixtures: the portable ones run everywhere; the rest need macOS (lockf, plutil, launchd fakes) and run on
// darwin here — elsewhere the mac-host-repair job (ci-macos.yml) runs them on the same commit with bash 3.2 and 5.
export function hostSetupTests(root = repoRoot) {
  const portable = ['scripts/ci/docker-config-reconcile.test.mjs', 'scripts/setup/mac-toolchain.test.sh', 'scripts/setup/colima-selection.test.sh', 'scripts/setup/gen-env.test.mjs', 'scripts/setup/linux-install-verify.test.sh', 'scripts/setup/linux-web-port.test.sh'];
  const macOnly = ['scripts/setup/colima-boot-guard.test.sh', 'scripts/setup/mac-host-repair.test.sh', 'scripts/setup/mac-pm2-boot.test.sh'];
  for (const file of [...portable, ...macOnly]) if (!existsSync(resolve(root, file))) throw new Error(`Missing required host setup test: ${file}`);
  return { portable, macOnly };
}
// apps/ios scripts (outside the npm workspaces): the iOS workflow (ios.yml, macOS runner) runs on every apps/ios/** change.
// archive-testflight.test.sh fakes xcodebuild but builds and reads the archive with PlistBuddy/plutil: it runs on darwin
// here, elsewhere ios.yml runs it on the same commit (like hostSetup's macOnly). generate-openmakekit.sh has no fixture:
// ios.yml "Gate 2: Codegen drift" runs it (pinned Swift generator + quicktype) and diffs Generated/, so it is delegated
// on every platform and never reported as executed here.
export function iosScriptTests(root = repoRoot) {
  const macOnly = ['apps/ios/scripts/archive-testflight.test.sh'];
  const macJobOnly = ['apps/ios/scripts/generate-openmakekit.sh'];
  for (const file of [...macOnly, ...macJobOnly]) if (!existsSync(resolve(root, file))) throw new Error(`Missing required iOS script check: ${file}`);
  return { macOnly, macJobOnly };
}
const DELETED_TEST_RE = /\.test\.[cm]?[jt]sx?$|\/__tests__\//;
export function selectRelatedTests(files, options = {}) {
  const root = options.cwd || repoRoot;
  // Deleting a test removes coverage. The manifest must name the path with a reason, so the deletion is an
  // explicit, reviewable decision instead of a silent pass.
  const deletedTests = options.deletedTests ?? manifest.deletedTests ?? {};
  // Deleted API source cannot be resolved by Jest: the manifest "deletedSources" maps it to existing regression tests that must run.
  const deletedSources = options.deletedSources ?? manifest.deletedSources ?? {};
  // Source outside the API Jest roots (packages/) has no Jest graph edge: the manifest "fixedTests" names the API tests that check it.
  // Jest checks only the values (constants) there; the type-equivalence lines (`pin`) are checked by tsc in `npm run build`.
  const fixedTests = options.fixedTests ?? manifest.fixedTests ?? {};
  const listRelated = options.listRelated || (file => JSON.parse(execute(process.execPath, [resolve(root, 'node_modules/jest/bin/jest.js'), '--config', 'apps/api/jest.config.js', '--findRelatedTests', resolve(root, file), '--listTests', '--json', '--runInBand'], { cwd: root, env: options.env || process.env, encoding: 'utf8', stdio: 'pipe' }).stdout));
  // Every module (not only tests) that reaches the file through the same graph — its transitive importers.
  const listImporters = options.listImporters || (file => JSON.parse(execute(process.execPath, [resolve(root, 'node_modules/jest/bin/jest.js'), '--config', 'apps/api/jest.config.js', '--findRelatedTests', resolve(root, file), '--listTests', '--json', '--runInBand', '--testMatch', '<rootDir>/src/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}'], { cwd: root, env: options.env || process.env, encoding: 'utf8', stdio: 'pipe' }).stdout).filter(path => path !== resolve(root, file)));
  const listAll = options.listAll || (() => JSON.parse(execute(process.execPath, [resolve(root, 'node_modules/jest/bin/jest.js'), '--config', 'apps/api/jest.config.js', '--listTests', '--json', '--runInBand'], { cwd: root, env: options.env || process.env, encoding: 'utf8', stdio: 'pipe' }).stdout));
  const selection = selectFeatures(files);
  const tests = new Set();
  const related = new Map();
  const typeOnly = [];
  const log = options.log || (line => console.error(line));
  for (const file of selection.api) {
    // A deleted test file was itself the regression test — nothing to map, but only when the manifest records why.
    // Deleted source cannot be resolved by Jest: fail explicitly until a regression test is mapped ("deletedSources").
    if (!existsSync(resolve(root, file)) && DELETED_TEST_RE.test(file)) {
      const reason = deletedTests[file];
      if (!reason) throw new Error(`Deleted test file requires a reason in scripts/ci/feature-checks.manifest.json "deletedTests" (a rename lists the old path too): ${file}`);
      log(`Deleted test file (${reason}): ${file}`);
      continue;
    }
    if (!existsSync(resolve(root, file))) {
      const mapped = deletedSources[file];
      if (!mapped) throw new Error(`Deleted source requires explicit regression mapping: ${file} (scripts/ci/feature-checks.manifest.json "deletedSources")`);
      const missing = mapped.filter(test => !existsSync(resolve(root, test)));
      if (missing.length) throw new Error(`Deleted source regression test does not exist: ${missing.join(', ')} (for ${file})`);
      const paths = requireRelated(file, mapped.map(test => resolve(root, test)));
      related.set(file, paths);
      for (const path of paths) tests.add(path);
      continue;
    }
    const listed = JEST_BOOTSTRAP.includes(file) ? listAll() : listRelated(file);
    if (!listed.length && file.startsWith('apps/api/src/') && isTypeOnlySource(file, readFileSync(resolve(root, file), 'utf8'))) {
      const declaration = DECLARATION_RE.test(file);
      const importers = declaration ? [] : listImporters(file);
      if (importers.length) throw new Error(`No related Jest tests for ${file}; its importers reach no test (${importers.map(path => relative(root, path)).join(', ')}) — add coverage or a fixed mapping`);
      typeOnly.push(file);
      log(`Type-only ${declaration ? 'declaration file' : 'source with no importers'}, related Jest tests not required: ${file}`);
      continue;
    }
    if (!listed.length && fixedTests[file]) {
      const missing = fixedTests[file].filter(test => !existsSync(resolve(root, test)));
      if (missing.length) throw new Error(`Fixed mapping test does not exist: ${missing.join(', ')} (for ${file}, scripts/ci/feature-checks.manifest.json "fixedTests")`);
      const paths = requireRelated(file, fixedTests[file].map(test => resolve(root, test)));
      related.set(file, paths);
      for (const path of paths) tests.add(path);
      continue;
    }
    const paths = requireRelated(file, listed);
    related.set(file, paths);
    for (const path of paths) tests.add(path);
  }
  return { selection, related, tests, typeOnly };
}
// How the selected Jest files spent their time: how many, in total, and the ten longest.
export function suiteTimes(report, root = repoRoot) {
  const suites = report.testResults.map(({ name, startTime, endTime }) => ({ file: relative(root, name), seconds: Math.round((endTime - startTime) / 100) / 10 })).sort((a, b) => b.seconds - a.seconds);
  return { count: suites.length, seconds: Math.round(suites.reduce((sum, suite) => sum + suite.seconds, 0)), longest: suites.slice(0, 10) };
}
// The same as execute(), without blocking the commands that run beside it.
async function start(command, args, options = {}) {
  const child = spawn(command, args, { cwd: repoRoot, stdio: 'inherit', ...options });
  const [code, signal] = await once(child, 'exit');
  if (code !== 0) throw new Error(`${command} failed (${code ?? signal})`);
}
// Waits for every one to end, then fails with all that failed: no process is left running, and no failure is hidden.
async function all(promises) {
  const failures = (await Promise.allSettled(promises)).filter(result => result.status === 'rejected').map(result => result.reason);
  if (failures.length) throw failures.length === 1 ? failures[0] : new Error(failures.map(error => error.message).join('; '));
}
// One report from the Jest groups. Every selected file must be in exactly one of them.
export function mergeReports(reports, tests) {
  const testResults = reports.flatMap(report => report.testResults);
  const seen = new Set(testResults.map(result => result.name));
  const missing = [...tests].filter(test => !seen.has(test));
  if (missing.length || seen.size !== testResults.length || seen.size !== tests.size) throw new Error(`Jest groups do not add up to the selection: ${tests.size} selected, ${testResults.length} reported, ${missing.length} missing (${missing.slice(0, 3).join(', ')})`);
  return { testResults };
}
const DB_TEST_RE = new RegExp(DB_TEST_PATH_PATTERN);
// The *.db.test.ts files share one test database, so they run one at a time. The others run beside them as in CI Gate 1:
// without a test database (pg refuses to connect) and with the worker count of jest.config.js. TEST_DATABASE_URL is empty,
// not absent: jest.setup.ts reads .env, which fills in only what is absent.
// Workers, not in band: jest.config's workerIdleMemoryLimit replaces them, while in band the memory of 1000+ suites
// piles up in one process until the heap limit kills it.
// A test that takes 2s alone took 10s at the worst moment beside the other group. The default limit only ends a hang, so it is wider
// while both groups run; limits that a test sets or asserts itself stay as they are.
const JEST_TEST_TIMEOUT_MS = 30_000;
// Selected test files in which nothing ran: every test skipped itself.
export function skippedFiles(report, root = repoRoot) {
  return report.testResults.filter(({ assertionResults }) => assertionResults?.length && assertionResults.every(({ status }) => status === 'pending')).map(({ name }) => relative(root, name)).sort();
}
export function jestGroups(tests, env) {
  return [
    { name: 'jest-db', tests: [...tests].filter(test => DB_TEST_RE.test(test)), args: ['--maxWorkers=1'], env },
    { name: 'jest', tests: [...tests].filter(test => !DB_TEST_RE.test(test)), args: [], env: { ...env, TEST_DATABASE_URL: '' } },
  ].filter(group => group.tests.length);
}
export async function runFeatures(files, options = {}) {
  const root = options.cwd || repoRoot;
  const env = options.env || process.env;
  const run = (command, args, config = {}) => start(command, args, { cwd: root, env, ...(options.stdio ? { stdio: options.stdio } : {}), ...config });
  const phases = phaseTimer();
  phases.start('select');
  const { selection, related, tests, typeOnly } = selectRelatedTests(files, { cwd: root, env: options.env, log: options.log });
  let notExecuted = [], skipped = [], jestSuites;
  phases.end();
  if (tests.size) {
    const temporary = mkdtempSync(resolve(tmpdir(), 'omk-feature-jest-'));
    try {
      const groups = jestGroups(tests, env).map(group => ({ ...group, report: resolve(temporary, `${group.name}.json`) }));
      const limit = groups.length > 1 ? [`--testTimeout=${JEST_TEST_TIMEOUT_MS}`] : [];
      phases.start('jest-wall'); // both groups together; the groups' own times overlap
      await all(groups.map(async group => {
        const timer = phaseTimer({ seconds: phases.seconds });
        timer.start(group.name);
        try { await run(process.execPath, [resolve(root, 'node_modules/jest/bin/jest.js'), '--config', 'apps/api/jest.config.js', ...group.args, ...limit, '--json', '--outputFile', group.report, '--runTestsByPath', ...group.tests], { env: group.env }); }
        catch (error) { throw new Error(`${group.name}: ${error.message}`, { cause: error }); }
        finally { timer.end(); }
      }));
      phases.end();
      const results = mergeReports(groups.map(group => JSON.parse(readFileSync(group.report))), tests);
      notExecuted = assertExecuted(related, results);
      jestSuites = suiteTimes(results, root);
      skipped = skippedFiles(results, root);
      if (skipped.length) (options.log || console.error)(`Selected test files that skipped every test: ${skipped.join(', ')}`);
      for (const { file, reason } of notExecuted) (options.log || console.error)(`Local-only test NOT run here (${reason}): ${file}`);
    } finally { rmSync(temporary, { recursive: true, force: true }); }
  }
  if (selection.web) { phases.start('web'); await run('npm', ['run', 'test:web']); }
  if (selection.releasePr) {
    phases.start('release-pr');
    const runtime = 'scripts/pipeline/release-please';
    await run('npm', ['ci', '--prefix', runtime, '--ignore-scripts', '--no-audit', '--no-fund']);
    await run(process.execPath, ['--test', `${runtime}/release-pr.contract.test.mjs`]);
  }
  if (selection.pipeline) {
    phases.start('pipeline');
    const files = readdirSync(resolve(root, 'tests/pipeline')).filter(f => f.endsWith('.test.mjs'));
    if (!files.length) throw new Error('Empty required pipeline test suite');
    const additional = ['scripts/ci', 'scripts/pipeline', 'scripts/vllm'].flatMap(dir => readdirSync(resolve(root, dir)).filter(f => f.endsWith('.test.mjs')).map(f => `${dir}/${f}`));
    await run(process.execPath, ['--test', ...files.map(f => `tests/pipeline/${f}`), ...additional]);
    phases.start('environment');
    for (const script of environmentTests(root)) await run('bash', [script]);
  }
  if (selection.infra) { phases.start('infra'); await run('npm', ['run', 'test:infra']); }
  if (selection.bridge) { phases.start('bridge'); await run('npm', ['test', '--workspace=@openmake/local-bridge-core']); }
  // apps/discord-bot is its own workspace (node --test, see its package.json), not part of the apps/api Jest project.
  if (selection.discordBot) { phases.start('discord-bot'); await run('npm', ['test', '--workspace=openmake-discord-bot']); }
  // The CLI workspace has no Jest project: its tsc build, then the fixtures that drive the built CLI.
  if (selection.cli) {
    phases.start('cli');
    await run('npm', ['run', 'build', '--workspace=@openmake/cli']);
    await run(process.execPath, ['--test', ...readdirSync(resolve(root, 'apps/cli/test')).filter(f => f.endsWith('.test.mjs')).map(f => `apps/cli/test/${f}`)]);
  }
  let hostSetup;
  if (selection.hostSetup) {
    phases.start('host-setup');
    const { portable, macOnly } = hostSetupTests(root);
    const platform = options.platform || process.platform;
    const executed = platform === 'darwin' ? [...portable, ...macOnly] : portable;
    for (const file of executed) await run(...(file.endsWith('.mjs') ? [process.execPath, ['--test', file]] : ['bash', [file]]));
    hostSetup = { platform, executed, delegatedToMacJob: platform === 'darwin' ? [] : macOnly };
  }
  let iosScripts;
  if (selection.iosScripts) {
    phases.start('ios-scripts');
    const { macOnly, macJobOnly } = iosScriptTests(root);
    const platform = options.platform || process.platform;
    const executed = platform === 'darwin' ? macOnly : [];
    for (const file of executed) await run('bash', [file]);
    iosScripts = { platform, executed, delegatedToMacJob: [...(platform === 'darwin' ? [] : macOnly), ...macJobOnly] };
  }
  phases.end();
  return { selection, relatedTests: [...tests].map(path => relative(root, path)), typeOnly, phases: phases.seconds, ...(jestSuites ? { jestSuites } : {}), ...(notExecuted.length ? { notExecuted } : {}), ...(skipped.length ? { skippedFiles: skipped } : {}), ...(hostSetup ? { hostSetup } : {}), ...(iosScripts ? { iosScripts } : {}) };
}
const isMain = isEntrypoint(import.meta.url);
if (isMain && process.argv[2] === '--select-only') {
  try {
    const sha = process.argv[3];
    const change = changedFiles(sha);
    const { selection, tests, typeOnly } = selectRelatedTests(change.files);
    console.log(JSON.stringify({ sha, ...change, selection, relatedTests: [...tests].map(path => relative(repoRoot, path)), typeOnly }, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
} else if (isMain) {
  try {
    let sha, change;
    if (process.argv[2] === '--files') {
      const input = JSON.parse(readFileSync(process.argv[3]));
      sha = input.sha;
      const head = execute('git', ['rev-parse', 'HEAD'], { encoding: 'utf8', stdio: 'pipe' }).stdout.trim();
      if (!/^[0-9a-f]{40}$/.test(sha) || head !== sha || !Array.isArray(input.files) || input.files.some(file => typeof file !== 'string')) throw new Error('Invalid tested SHA or feature input');
      change = { files: input.files };
    } else { sha = process.argv[2]; change = changedFiles(sha); }
    const report = { sha, ...change, ...await runFeatures(change.files) };
    if (process.argv[4] === '--report') writeFileSync(process.argv[5], JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
