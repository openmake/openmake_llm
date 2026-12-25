import test from 'node:test';
import assert from 'node:assert/strict';
import { metadataOnly, eligiblePull, requireToken, latestCI, dependabotUpdate } from './github.mjs';
test('metadata JSON permits version only and rejects additions and dependency changes', () => {
    const allow = new Set(['package.json', 'package-lock.json']);
    assert.equal(metadataOnly('{"version":"1.0.0","dependencies":{"x":"1"}}', '{"version":"2.0.0","dependencies":{"x":"1"}}', 'package.json', allow), true);
    assert.equal(metadataOnly('{"version":"1.0.0"}', '{"version":"2.0.0","scripts":{"x":"bad"}}', 'package.json', allow), false);
    assert.equal(metadataOnly('{"version":"1.0.0","dependencies":{"x":"1"}}', '{"version":"2.0.0","dependencies":{"x":"2"}}', 'package.json', allow), false);
    assert.equal(metadataOnly('{"version":"1.0.0"}', '{"version":"malicious"}', 'package.json', allow), false);
    assert.equal(metadataOnly('{"version":"1.0.0"}', '{"version":"1.0.1-.."}', 'package.json', allow), false);
    assert.equal(metadataOnly(null, '{"version":"1.0.0"}', 'package.json', allow), false);
    assert.equal(metadataOnly('{"version":"1.0.0"}', '{"version":"2.0.0"}', 'evil.json', allow), false);
});
test('fork and stale PR heads cannot merge', () => {
    const pr = { state: 'open', draft: false, head: { sha: 'a', ref: 'feature/x', repo: { full_name: 'o/r' } }, base: { ref: 'dev' } };
    assert.equal(eligiblePull(pr, 'a', 'o/r'), true);
    assert.equal(eligiblePull({ ...pr, head: { ...pr.head, ref: 'feat/pipeline-flow' } }, 'a', 'o/r'), true);
    assert.equal(eligiblePull({ ...pr, head: { ...pr.head, ref: 'release/foo' } }, 'a', 'o/r'), false);
    assert.equal(eligiblePull(pr, 'b', 'o/r'), false);
    assert.equal(eligiblePull({ ...pr, head: { ...pr.head, repo: { full_name: 'fork/r' } } }, 'a', 'o/r'), false);
});
test('Dependabot PRs merge only for patch/minor updates by dependabot itself', () => {
    const pr = { state: 'open', draft: false, user: { login: 'dependabot[bot]' }, title: 'build(deps): bump pgvector/pgvector from 0.8.3-pg16-trixie to 0.8.7-pg16-trixie in /infra', head: { sha: 'a', ref: 'dependabot/docker_compose/infra/dev/pgvector', repo: { full_name: 'o/r' } }, base: { ref: 'dev' } };
    assert.equal(eligiblePull(pr, 'a', 'o/r'), true);
    assert.equal(eligiblePull({ ...pr, title: 'build(deps): bump the minor-and-patch group with 10 updates' }, 'a', 'o/r'), true);
    // .github/dependabot.yml 이 서버 의존성을 fix(deps)·개발 의존성을 chore(deps-dev) 로 커밋한다
    assert.equal(eligiblePull({ ...pr, title: 'fix(deps): bump the minor-and-patch group with 3 updates' }, 'a', 'o/r'), true);
    assert.equal(eligiblePull({ ...pr, title: 'chore(deps-dev): bump the minor-and-patch group with 2 updates' }, 'a', 'o/r'), true);
    assert.equal(eligiblePull({ ...pr, title: 'fix(deps): bump redis from 7.4.12-alpine to 8.10.3-alpine in /infra' }, 'a', 'o/r'), false);
    assert.equal(eligiblePull({ ...pr, title: 'build(deps): bump redis from 7.4.12-alpine to 8.10.3-alpine in /infra' }, 'a', 'o/r'), false);
    assert.equal(eligiblePull({ ...pr, title: 'build(deps-dev): bump typescript from 5.9.3 to 6.0.2 in /scripts/pipeline/release-please' }, 'a', 'o/r'), false);
    assert.equal(eligiblePull({ ...pr, user: { login: 'someone' } }, 'a', 'o/r'), false);
    assert.equal(eligiblePull({ ...pr, base: { ref: 'main' } }, 'a', 'o/r'), false);
    assert.equal(eligiblePull({ ...pr, title: 'build(deps): bump something' }, 'a', 'o/r'), false);
});
test('Dependabot update width: 0.x minor and any major change need review', () => {
    assert.equal(dependabotUpdate('build(deps-dev): bump typescript from 5.8.3 to 5.9.3 in /scripts/pipeline/release-please'), 'minor');
    assert.equal(dependabotUpdate('build(deps): bump actions/checkout from v7.0.1 to v8.0.0'), 'major');
    assert.equal(dependabotUpdate('build(deps): bump x from 0.8.3 to 0.9.0'), 'major');
    assert.equal(dependabotUpdate('build(deps): bump x from 0.8.3 to 0.8.4'), 'minor');
    assert.equal(dependabotUpdate('no versions here'), null);
});
test('latest CI attempt must succeed at exact SHA', () => {
    const runs = [{ id: 2, head_sha: 'a', conclusion: 'failure' }, { id: 1, head_sha: 'a', conclusion: 'success' }];
    assert.equal(latestCI(runs, 'a'), false);
    assert.equal(latestCI([{ id: 3, head_sha: 'b', conclusion: 'success' }], 'a'), false);
});
test('missing automation credential fails actionably', () => assert.throws(() => requireToken({}), /OMK_AUTOMATION_TOKEN/));
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { headChecksFailed, metadataRange, onlyMetadataSince } from './github.mjs';
test('per-commit gate rejects code edits even when later reverted and trusts baseline allowlist', () => {
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-metadata-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    writeFileSync(join(dir, 'release-please-config.json'), JSON.stringify({ packages: { '.': { 'extra-files': [] } } }));
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}');
    writeFileSync(join(dir, 'code.js'), 'safe');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'package.json'), '{"version":"2.0.0"}');
    git('commit', '-qam', 'version');
    try {
        process.chdir(dir);
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), true);
        writeFileSync(join(dir, 'code.js'), 'unsafe');
        git('commit', '-qam', 'code');
        writeFileSync(join(dir, 'code.js'), 'safe');
        git('commit', '-qam', 'revert');
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), false);
    }
    finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
    }
});
test('the metadata-range command runs through a symlinked install and proves the exact range it passed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-linked-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const commit = (message) => {
        git('add', '-A');
        git('-c', 'user.email=test@example.com', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', 'commit', '-qm', message);
        return git('rev-parse', 'HEAD');
    };
    try {
        git('init', '-q');
        writeFileSync(join(dir, 'release-please-config.json'), JSON.stringify({ packages: { '.': {} } }));
        writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}');
        writeFileSync(join(dir, 'code.js'), 'a');
        const base = commit('initial');
        writeFileSync(join(dir, 'package.json'), '{"version":"1.0.1"}');
        const release = commit('release');
        writeFileSync(join(dir, 'code.js'), 'b');
        const code = commit('code');
        symlinkSync(fileURLToPath(new URL('.', import.meta.url)), join(dir, 'linked'));
        for (const script of [fileURLToPath(new URL('./github.mjs', import.meta.url)), join(dir, 'linked', 'github.mjs')]) {
            const run = (head) => spawnSync(process.execPath, [script, 'metadata-range', base, head], { cwd: dir, encoding: 'utf8' });
            const passed = run(release), blocked = run(code);
            assert.equal(passed.status, 0, passed.stderr);
            assert.equal(passed.stdout.trim(), `Metadata gate passed ${base}..${release}`);
            assert.equal(blocked.status, 1);
            assert.doesNotMatch(blocked.stdout, /passed/);
            assert.equal(spawnSync(process.execPath, [script], { cwd: dir, encoding: 'utf8', env: { PATH: process.env.PATH } }).status, 1, 'no mode is an error, not a silent success');
        }
    }
    finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
test('a lockfile larger than 1 MiB is still compared, not treated as missing', () => {
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-lock-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const lock = (version) => JSON.stringify({ version, filler: 'x'.repeat(1.5 * 1024 * 1024) });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{}}}');
    writeFileSync(join(dir, 'package-lock.json'), lock('1.0.0'));
    git('add', '.');
    git('commit', '-qm', 'verified');
    const base = git('rev-parse', 'HEAD');
    writeFileSync(join(dir, 'package-lock.json'), lock('1.0.1'));
    git('commit', '-qam', 'release');
    try {
        process.chdir(dir);
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), true);
    }
    finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
    }
});
import { orchestrate } from './github.mjs';
// 승격 시험용 저장소: main 과 dev 가 같은 커밋이고 origin 은 자기 자신이다. 승격할 커밋의 SHA 를 돌려준다.
const child = (dir, parent, message) => execFileSync('git', ['commit-tree', `${parent}^{tree}`, '-p', parent, '-m', message], {cwd: dir, encoding: 'utf8'}).trim();
function promotionRepo(dir) {
    const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'}).trim();
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
    git('remote', 'add', 'origin', dir);
    writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
    git('add', 'release-please-config.json'); git('commit', '-qm', 'initial'); git('branch', 'dev');
    return git('rev-parse', 'HEAD');
}
test('GitHub responses larger than 1 MiB do not stop promotion', async () => {
    const saved = { ...process.env };
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-large-')), log = join(dir, 'calls');
    const sha = promotionRepo(dir);
    // 진짜 gh 자리에 두는 가짜 — 주입(commandGh)하면 기본 래퍼를 지나지 않는다.
    writeFileSync(join(dir, 'gh'), `#!${process.execPath}
const path = process.argv[3];
require('node:fs').appendFileSync(${JSON.stringify(log)}, path + ' ');
const reply = path.includes('/branches/') && !path.endsWith('/protection') ? { commit: { sha: ${JSON.stringify(sha)} } }
    : path.includes('/pulls?') ? []
    : path.includes('/runs?') ? { workflow_runs: [{ id: 1, head_sha: ${JSON.stringify(sha)}, event: 'push', conclusion: 'success' }] }
    : path.endsWith('/protection') ? { required_status_checks: { strict: true, contexts: ['CI Gate (Test → Build → Size → Lint)'] } }
    : { ahead_by: 0, files: [{ patch: 'x'.repeat(3 * 1024 * 1024) }] };
process.stdout.write(JSON.stringify(reply));
`, { mode: 0o755 });
    Object.assign(process.env, { OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', PATH: `${dir}:${process.env.PATH}` });
    try {
        process.chdir(dir);
        await orchestrate('promote');
        assert.match(readFileSync(log, 'utf8'), /compare\/main\.\.\.dev/);
    }
    finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});
test('trusted orchestration never enables merge after latest CI fails or head changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-event-')), eventPath = join(dir, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ workflow_run: { event: 'pull_request', conclusion: 'success', head_repository: { full_name: 'o/r' }, head_sha: 'a', pull_requests: [{ number: 1 }], id: 42 } }));
    const saved = { ...process.env };
    Object.assign(process.env, { OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: eventPath });
    try {
        for (const scenario of ['stale-ci', 'head-changed', 'behind']) {
            const calls = [];
            let reads = 0;
            const pr = { number: 1, state: 'open', draft: false, changed_files: 1, head: { sha: 'a', ref: 'feat/foo', repo: { full_name: 'o/r' } }, base: { ref: 'dev' } };
            await orchestrate('feature', args => {
                calls.push(args);
                if (args[0] !== 'api') {
                    throw new Error('Unexpected mutation');
                }
                const path = args[1];
                if (path.endsWith('/pulls/1')) {
                    reads++;
                    return JSON.stringify({ ...pr, head: { ...pr.head, sha: scenario === 'head-changed' && reads > 1 ? 'b' : 'a' }, mergeable_state: scenario === 'behind' ? 'behind' : 'clean' });
                }
                if (path.includes('/runs?')) {
                    return JSON.stringify({ workflow_runs: [{ id: 2, head_sha: 'a', conclusion: scenario === 'stale-ci' ? 'failure' : 'success' }] });
                }
                if (args.includes('--slurp')) {
                    return JSON.stringify([[{ filename: 'a.js', status: 'modified', changes: 1 }]]);
                }
                if (path.endsWith('/protection')) {
                    return JSON.stringify({ required_status_checks: { strict: true, contexts: ['CI Gate (Test → Build → Size → Lint)'] } });
                }
                if (args.includes('PUT')) {
                    return '{}';
                }
                throw new Error(`Unexpected ${args}`);
            }).catch(error => {
                if (scenario !== 'head-changed') {
                    throw error;
                }
                assert.match(error.message, /head changed/);
            });
            assert.equal(calls.some(args => args[0] === 'pr' && args[1] === 'merge'), false);
            if (scenario === 'behind') {
                assert.ok(calls.some(args => args.includes('expected_head_sha=a')));
            }
        }
    }
    finally {
        for (const key of Object.keys(process.env)) {
            if (!(key in saved)) {
                delete process.env[key];
            }
        }
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});
test('metadata-only release branch and its ordinary main merge retain verified ancestry', () => {
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-release-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}');
    git('add', '.');
    git('commit', '-qm', 'verified');
    const base = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'release-please--branches--main');
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.1"}');
    git('commit', '-qam', 'release');
    const release = git('rev-parse', 'HEAD');
    git('checkout', '-q', 'main');
    git('merge', '--no-ff', '-qm', 'release merge', release);
    try {
        process.chdir(dir);
        assert.equal(metadataRange(base, release), true);
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), true);
    }
    finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
    }
});

test('promotion merges the pinned commit immediately once both its checks pass, whatever dev head is', async () => {
    const saved = {...process.env};
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-promote-'));
    const pinned = promotionRepo(dir);
    const newer = child(dir, pinned, 'newer'), head = child(dir, pinned, 'promotion head');
    Object.assign(process.env, {OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r'});
    try {
        process.chdir(dir);
        for (const scenario of ['ready', 'delayed-pr-ci', 'new-dev-head', 'failed-push', 'blocked']) {
            const calls = [];
            const pr = {number: 1, state: 'open', draft: false, head: {sha: head, ref: `promote/${pinned}`, repo: {full_name: 'o/r'}}, base: {ref: 'main'}, mergeable_state: scenario === 'blocked' ? 'blocked' : 'clean'};
            await orchestrate('promote', args => {
                calls.push(args);
                if (args[0] === 'pr') return '';
                const path = args[1];
                if (path.endsWith('/branches/dev')) return JSON.stringify({commit: {sha: scenario === 'new-dev-head' ? newer : pinned}});
                if (path.endsWith('/branches/main')) return JSON.stringify({commit: {sha: pinned}});
                if (path.includes('/dev-checks.yml/runs?')) return JSON.stringify({workflow_runs: [{id: 3, head_sha: pinned, event: 'push', conclusion: scenario === 'failed-push' ? 'failure' : 'success'}]});
                if (path.includes('/runs?')) return JSON.stringify({workflow_runs: [{id: 2, head_sha: head, path: '.github/workflows/ci.yml', event: 'pull_request', conclusion: scenario === 'delayed-pr-ci' ? null : 'success'}]});
                if (path.endsWith('/protection')) return JSON.stringify({required_status_checks: {strict: true, contexts: ['CI Gate (Test → Build → Size → Lint)']}});
                if (path.endsWith('/compare/main...dev')) return '{"ahead_by":0}';
                if (path.includes('/pulls?')) return JSON.stringify([pr]);
                if (path.endsWith('/pulls/1')) return JSON.stringify(pr);
                throw new Error(`Unexpected ${args}`);
            }, async () => {});
            const merges = calls.filter(args => args[0] === 'pr' && args[1] === 'merge');
            assert.equal(merges.length, ['ready', 'new-dev-head'].includes(scenario) ? 1 : 0, scenario);
            if (merges.length) {
                assert.ok(!merges[0].includes('--auto'));
                assert.deepEqual(merges[0].slice(-5), ['--merge', '--match-head-commit', head, '--body', `Merged head ${head}`]);
                // 머지 커밋 본문이 PR 제목(fix(..): ..)이면 release-please 가 같은 변경을 두 번 적는다.
                assert.doesNotMatch(merges[0].at(-1), /^[a-z]+(\(.+\))?!?: /);
            }
        }
    } finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});

test('promotion re-reads a lagging mergeable_state but never merges without clean and PR CI', async () => {
    const saved = {...process.env};
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-promote-retry-'));
    const pinned = promotionRepo(dir);
    const head = child(dir, pinned, 'promotion head'), pushed = child(dir, head, 'pushed'), moved = child(dir, pinned, 'main moved');
    Object.assign(process.env, {OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r'});
    const cases = {
        'unknown-then-clean': {states: ['unknown', 'clean'], merges: 1, waits: 1},
        'stays-blocked': {states: ['blocked'], merges: 0, waits: 6},
        'delayed-pr-ci': {states: ['unknown'], merges: 0, waits: 0, prCI: null},
        'head-changed-during-retry': {states: ['unknown', 'clean'], heads: [head, pushed], merges: 0, waits: 1, error: /head changed/},
        // 충돌한 후보를 닫고 draft 를 두는 것은 promotion.test.mjs 가 본다 — 여기서는 판정 뒤에 상태가 바뀐 경우다.
        'dirty': {states: ['dirty'], merges: 0, waits: 0},
        'draft': {states: ['draft'], merges: 0, waits: 0},
        // main 조회 순서: expectedBase(호출부) → 1회차 → 2회차. 바뀐 main 으로 다시 판단해 브랜치를 갱신한다.
        'base-changed-during-retry': {states: ['unknown', 'clean', 'behind'], mains: [pinned, pinned, moved], merges: 0, waits: 1, updates: 1, log: /Base changed for PR #1/},
    };
    const pr = {number: 1, state: 'open', draft: false, head: {sha: head, ref: `promote/${pinned}`, repo: {full_name: 'o/r'}}, base: {ref: 'main'}};
    try {
        process.chdir(dir);
        for (const [name, c] of Object.entries(cases)) {
            const calls = [];
            let reads = -1, mainReads = 0, waits = 0; // 첫 조회(-1)는 판정이 충돌을 보는 것이다.
            const pick = (list, i) => list[Math.min(i, list.length - 1)];
            const logs = [];
            const log = console.log;
            console.log = (...args) => logs.push(args.join(' '));
            // setImmediate 로 미뤄야 호출부의 await 가 빠졌을 때 머지가 검사 뒤에 일어나 테스트가 깨진다.
            const deferredWait = () => new Promise(resolve => setImmediate(() => { waits++; resolve(); }));
            try {
                await orchestrate('promote', args => {
                    calls.push(args);
                    if (args[0] === 'pr' || args.includes('PUT')) return '';
                    const path = args[1];
                    if (path.endsWith('/branches/dev')) return JSON.stringify({commit: {sha: pinned}});
                    if (path.endsWith('/branches/main')) return JSON.stringify({commit: {sha: pick(c.mains || [pinned], mainReads++)}});
                    if (path.includes('/dev-checks.yml/runs?')) return JSON.stringify({workflow_runs: [{id: 3, head_sha: pinned, event: 'push', conclusion: 'success'}]});
                    if (path.includes('/runs?')) return JSON.stringify({workflow_runs: [{id: 2, head_sha: head, path: '.github/workflows/ci.yml', event: 'pull_request', conclusion: 'prCI' in c ? c.prCI : 'success'}]});
                    if (path.endsWith('/protection')) return JSON.stringify({required_status_checks: {strict: true, contexts: ['CI Gate (Test → Build → Size → Lint)']}});
                    if (path.endsWith('/compare/main...dev')) return '{"ahead_by":0}';
                    if (path.includes('/pulls?')) return JSON.stringify([pr]);
                    if (path.endsWith('/pulls/1')) {
                        const i = reads++;
                        return JSON.stringify({...pr, head: {...pr.head, sha: pick(c.heads || [head], Math.max(i, 0))}, mergeable_state: i < 0 ? 'unknown' : pick(c.states, i)});
                    }
                    throw new Error(`Unexpected ${args}`);
                }, deferredWait).then(() => assert.equal(c.error, undefined, name), error => {
                    if (!c.error) throw error;
                    assert.match(error.message, c.error, name);
                });
            } finally {
                console.log = log;
            }
            assert.equal(calls.filter(args => args[0] === 'pr' && args[1] === 'merge').length, c.merges, name);
            assert.equal(waits, c.waits, name);
            assert.equal(calls.filter(args => args.includes('PUT')).length, c.updates ?? 0, name);
            if (c.log) {
                assert.ok(logs.some(line => c.log.test(line)), `${name}: ${logs.join(' | ')}`);
            } else if (!c.merges && !c.error) {
                assert.ok(logs.some(line => line.includes(`mergeable_state=${pick(c.states, reads - 1)}`) && line.includes(`PR CI=${c.prCI === null ? 'false' : 'true'}`)), `${name}: ${logs.join(' | ')}`);
            }
        }
    } finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});

test('release polling does not retain merge approval while main gains functional changes', async () => {
    const saved = {...process.env}, cwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-release-poll-'));
    const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'}).trim();
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
    git('remote', 'add', 'origin', dir);
    writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}'); git('add', '.'); git('commit', '-qm', 'verified');
    const verified = git('rev-parse', 'HEAD'); git('update-ref', `refs/omk/verified/${verified}`, verified);
    git('checkout', '-qb', 'release-please--branches--main');
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.1"}'); git('commit', '-qam', 'release');
    const head = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main');
    Object.assign(process.env, {OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r'});
    const calls = [];
    try {
        process.chdir(dir);
        for (const scenario of ['waiting-ci', 'new-functional-main']) {
            if (scenario === 'new-functional-main') {
                writeFileSync(join(dir, 'code.js'), 'functional change'); git('add', '.'); git('commit', '-qm', 'code');
            }
            const main = git('rev-parse', 'main');
            await orchestrate('release', args => {
                calls.push(args);
                if (args[0] !== 'api') throw new Error('Unexpected merge mutation');
                const path = args[1];
                if (path.endsWith('/branches/main')) return JSON.stringify({commit: {sha: main}});
                if (path.includes('/git/matching-refs/')) return JSON.stringify([{ref: `refs/omk/verified/${verified}`, object: {sha: verified}}]);
                if (path.includes('/pulls?')) return JSON.stringify([{number: 1, head: {sha: head, ref: 'release-please--branches--main', repo: {full_name: 'o/r'}}, labels: [{name: 'autorelease: pending'}], draft: false}]);
                if (path.includes('/runs?')) return JSON.stringify({workflow_runs: [{id: 1, head_sha: head, conclusion: scenario === 'waiting-ci' ? null : 'success'}]});
                throw new Error(`Unexpected ${args}`);
            });
        }
        assert.equal(calls.some(args => args[0] === 'pr'), false);
    } finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});
test('release gate accepts lockfile workspace versions listed in extra-files and nothing else', () => {
    const cwd = process.cwd(), dir = mkdtempSync(join(tmpdir(), 'pipeline-lock-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
    const lock = (root, ws, dep = '1.0.0') => JSON.stringify({ name: 'r', version: root, packages: { '': { version: root }, 'apps/api': { version: ws, dependencies: { x: dep } }, 'node_modules/x': { version: dep } } });
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    writeFileSync(join(dir, 'release-please-config.json'), JSON.stringify({ packages: { '.': { 'extra-files': [{ type: 'json', path: 'package-lock.json', jsonpath: "$.packages['apps/api'].version" }] } } }));
    writeFileSync(join(dir, 'package-lock.json'), lock('1.0.0', '0.9.0'));
    git('add', '.');
    git('commit', '-qm', 'initial');
    const base = git('rev-parse', 'HEAD');
    try {
        process.chdir(dir);
        writeFileSync(join(dir, 'package-lock.json'), lock('1.0.1', '1.0.1'));
        git('commit', '-qam', 'release');
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), true);
        git('reset', '-q', '--hard', base);
        writeFileSync(join(dir, 'package-lock.json'), lock('1.0.1', 'malicious'));
        git('commit', '-qam', 'bad version');
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), false);
        git('reset', '-q', '--hard', base);
        writeFileSync(join(dir, 'package-lock.json'), lock('1.0.1', '1.0.1', '2.0.0'));
        git('commit', '-qam', 'dependency change');
        assert.equal(metadataRange(base, git('rev-parse', 'HEAD')), false);
    }
    finally {
        process.chdir(cwd);
        rmSync(dir, { recursive: true, force: true });
    }
});

// 재시도는 merge() 공통이다 — feature·release 호출부의 await 가 빠지면 머지가 검사 뒤로 밀려 아래 두 테스트가 깨진다.
const deferredCounter = () => {
    const counter = {waits: 0};
    counter.wait = () => new Promise(resolve => setImmediate(() => { counter.waits++; resolve(); }));
    return counter;
};
const protectionJson = JSON.stringify({required_status_checks: {strict: true, contexts: ['CI Gate (Test → Build → Size → Lint)']}});

test('feature auto-merge re-reads a lagging mergeable_state and merges once it is clean', async () => {
    const saved = {...process.env};
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-feature-retry-')), eventPath = join(dir, 'event.json');
    writeFileSync(eventPath, JSON.stringify({workflow_run: {event: 'pull_request', conclusion: 'success', head_repository: {full_name: 'o/r'}, head_sha: 'a', pull_requests: [{number: 1}], id: 42}}));
    Object.assign(process.env, {OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: eventPath});
    const calls = [], counter = deferredCounter();
    // PR 조회 순서: 대상 확인 → 리뷰 뒤 head 확인 → merge 1회차(unknown) → 2회차(clean).
    const states = ['unknown', 'unknown', 'unknown', 'clean'];
    let reads = 0;
    try {
        await orchestrate('feature', args => {
            calls.push(args);
            if (args[0] === 'pr') return '';
            const path = args[1];
            if (path.endsWith('/pulls/1')) {
                return JSON.stringify({number: 1, state: 'open', draft: false, changed_files: 1, head: {sha: 'a', ref: 'feat/foo', repo: {full_name: 'o/r'}}, base: {ref: 'dev'}, mergeable_state: states[Math.min(reads++, states.length - 1)]});
            }
            if (path.includes('/runs?')) return JSON.stringify({workflow_runs: [{id: 2, head_sha: 'a', conclusion: 'success'}]});
            if (args.includes('--slurp')) return JSON.stringify([[{filename: 'a.js', status: 'modified', changes: 1}]]);
            if (path.endsWith('/protection')) return protectionJson;
            throw new Error(`Unexpected ${args}`);
        }, counter.wait);
        assert.equal(calls.filter(args => args[0] === 'pr' && args[1] === 'merge').length, 1);
        assert.equal(counter.waits, 1);
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});

// 검사 구성만 바꿔 가며 unstable PR 하나를 병합하는지 본다.
const unstableFeatureMerges = async (runs, jobs = []) => {
    const saved = {...process.env};
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-feature-unstable-')), eventPath = join(dir, 'event.json');
    writeFileSync(eventPath, JSON.stringify({workflow_run: {event: 'pull_request', conclusion: 'success', head_repository: {full_name: 'o/r'}, head_sha: 'a', pull_requests: [{number: 1}], id: 42}}));
    Object.assign(process.env, {OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: eventPath});
    const calls = [];
    try {
        await orchestrate('feature', args => {
            calls.push(args);
            if (args[0] === 'pr') return '';
            const path = args[1];
            if (path.endsWith('/pulls/1')) return JSON.stringify({number: 1, state: 'open', draft: false, changed_files: 1, head: {sha: 'a', ref: 'docs/changelog', repo: {full_name: 'o/r'}}, base: {ref: 'dev'}, mergeable_state: 'unstable'});
            if (path.includes('/workflows/ci.yml/runs?')) return JSON.stringify({workflow_runs: [{id: 2, head_sha: 'a', conclusion: 'success'}]});
            if (path.includes('/jobs?')) return JSON.stringify({jobs});
            if (path.includes('/actions/runs?')) return JSON.stringify(runs);
            if (args.includes('--slurp')) return JSON.stringify([[{filename: 'CHANGELOG.md', status: 'modified', changes: 1}]]);
            if (path.endsWith('/protection')) return protectionJson;
            throw new Error(`Unexpected ${args}`);
        }, deferredCounter().wait);
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, {recursive: true, force: true});
    }
    return calls.filter(args => args[0] === 'pr' && args[1] === 'merge').length;
};
const workflowRun = (file, conclusion, over = {}) => ({id: 10, head_sha: 'a', event: 'pull_request', path: `.github/workflows/${file}`, conclusion, ...over});
const runsOf = (...workflow_runs) => ({total_count: workflow_runs.length, workflow_runs});
const ciPassed = workflowRun('ci.yml', 'success');

test('unstable merges only while the optional macOS check is unfinished or never got a runner', async () => {
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, workflowRun('ci-macos.yml', null))), 1);
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, workflowRun('ci-macos.yml', 'failure')), [{conclusion: 'cancelled', steps: []}]), 1);
    // 예약·자동화 실행과 다른 커밋의 실행은 보지 않는다.
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, workflowRun('ci-macos.yml', null), workflowRun('promote.yml', 'failure', {event: 'workflow_run'}), workflowRun('ios.yml', 'failure', {head_sha: 'b'}))), 1);
    // 다시 돌려 통과한 검사는 최신 실행만 본다(목록 순서와 무관).
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, workflowRun('ci-macos.yml', null), workflowRun('ios.yml', 'success', {id: 12}), workflowRun('ios.yml', 'failure', {id: 11}))), 1);
});

test('unstable never merges past a failed or unfinished iOS, unlisted or real macOS check', async () => {
    const macPending = workflowRun('ci-macos.yml', null);
    // 예외는 ci-macos.yml 하나다 — 이름을 모르는 검사도 끝나서 통과해야 한다.
    for (const file of ['ios.yml', 'some-other-check.yml']) {
        for (const conclusion of ['failure', 'cancelled', 'timed_out', null]) {
            assert.equal(await unstableFeatureMerges(runsOf(ciPassed, macPending, workflowRun(file, conclusion))), 0, `${file} ${conclusion}`);
        }
    }
    // 한쪽 이벤트(push)만 실패해도 막는다.
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, macPending, workflowRun('ios.yml', 'success'), workflowRun('ios.yml', 'failure', {event: 'push'}))), 0);
    // 다시 돌려 실패한 검사는 먼저 통과했어도 막는다.
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, macPending, workflowRun('ios.yml', 'success', {id: 11}), workflowRun('ios.yml', 'failure', {id: 12}))), 0);
    // macOS 시험이 실제로 돌아 실패하거나 도중에 끊긴 것은 러너 부족이 아니다.
    const macFailed = workflowRun('ci-macos.yml', 'failure');
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, macFailed), [{conclusion: 'failure', steps: [{name: 'x'}]}]), 0);
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, macFailed), [{conclusion: 'cancelled', steps: [{name: 'x'}]}]), 0);
    assert.equal(await unstableFeatureMerges(runsOf(ciPassed, macFailed), []), 0);
});

test('unstable does not merge when the check list is empty, truncated or unreadable', async () => {
    assert.equal(await unstableFeatureMerges(runsOf()), 0);
    assert.equal(await unstableFeatureMerges({}), 0);
    assert.equal(await unstableFeatureMerges({total_count: 101, workflow_runs: [ciPassed]}), 0);
    assert.equal(await unstableFeatureMerges(runsOf(workflowRun('ci.yml', 'success', {head_sha: 'b'}))), 0);
});

// 승격 후보 교체(promotion.mjs)는 "실패했다"만 묻는다 — 진행 중이거나 알 수 없으면 실패가 아니다.
test('head checks count as failed only for a finished failure that would block the merge', () => {
    const failed = (runs, jobs = []) => headChecksFailed(runs, 'a', () => jobs);
    assert.equal(failed(runsOf(ciPassed)), false);
    for (const file of ['ci.yml', 'ios.yml']) {
        for (const conclusion of ['failure', 'cancelled', 'timed_out']) assert.equal(failed(runsOf(workflowRun(file, conclusion, {id: 50}))), true, `${file} ${conclusion}`);
        assert.equal(failed(runsOf(workflowRun(file, null))), false, `${file} running`);
    }
    // 다시 돌리는 중이거나 다시 돌려 통과했으면 실패가 아니다.
    assert.equal(failed(runsOf(ciPassed, workflowRun('ios.yml', 'failure', {id: 11}), workflowRun('ios.yml', null, {id: 12}))), false);
    // 러너를 받지 못한 macOS 는 병합을 막지 않으므로 실패도 아니다. 실제로 돌아 실패한 것은 막는다.
    assert.equal(failed(runsOf(ciPassed, workflowRun('ci-macos.yml', 'cancelled')), [{conclusion: 'cancelled', steps: []}]), false);
    assert.equal(failed(runsOf(ciPassed, workflowRun('ci-macos.yml', 'failure')), [{conclusion: 'failure', steps: [{name: 'x'}]}]), true);
    // 다른 커밋·자동화 실행은 보지 않고, 목록을 다 읽지 못했으면 단정하지 않는다.
    assert.equal(failed(runsOf(ciPassed, workflowRun('ios.yml', 'failure', {head_sha: 'b'}), workflowRun('promote.yml', 'failure', {event: 'workflow_run'}))), false);
    assert.equal(failed({total_count: 101, workflow_runs: [workflowRun('ios.yml', 'failure')]}), false);
    assert.equal(failed({}), false);
});

test('main-only changes are judged by net difference, so earlier promotion merges do not count as code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-main-only-')), cwd = process.cwd();
    const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'}).trim();
    const write = (path, text, message) => { writeFileSync(join(dir, path), text); git('add', '-A'); git('commit', '-qm', message); return git('rev-parse', 'HEAD'); };
    try {
        git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
        writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
        writeFileSync(join(dir, 'CHANGELOG.md'), '1.0.0');
        write('package.json', '{"version":"1.0.0"}', 'initial');
        git('checkout', '-qb', 'dev');
        write('code.js', 'one', 'feature one');
        git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'promotion', 'dev');
        writeFileSync(join(dir, 'CHANGELOG.md'), '1.1.0');
        const released = write('package.json', '{"version":"1.1.0"}', 'release');
        git('checkout', '-q', 'dev');
        const dev = write('code.js', 'two', 'feature two');
        git('checkout', '-q', 'main');
        process.chdir(dir);
        assert.equal(onlyMetadataSince(dev, released), true, 'release metadata only');
        const dependency = write('package.json', '{"version":"1.1.0","dependencies":{"x":"1"}}', 'dependency');
        assert.equal(onlyMetadataSince(dev, dependency), false, 'a dependency change is code');
        git('reset', '-q', '--hard', released);
        const hotfix = write('hotfix.js', 'x', 'hotfix');
        assert.equal(onlyMetadataSince(dev, hotfix), false, 'a hotfix is code');
        // dev 가 main 을 받으면 다시 참이 된다.
        git('checkout', '-q', 'dev'); git('merge', '-q', '--no-edit', 'main');
        assert.equal(onlyMetadataSince(git('rev-parse', 'HEAD'), hotfix), true, 'synced dev');
    } finally {
        process.chdir(cwd);
        rmSync(dir, {recursive: true, force: true});
    }
});

test('release merge re-reads a lagging mergeable_state and merges once it is clean', async () => {
    const saved = {...process.env}, cwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-release-retry-'));
    const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8'}).trim();
    git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
    git('remote', 'add', 'origin', dir);
    writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}'); git('add', '.'); git('commit', '-qm', 'verified');
    const verified = git('rev-parse', 'HEAD'); git('update-ref', `refs/omk/verified/${verified}`, verified);
    git('checkout', '-qb', 'release-please--branches--main');
    writeFileSync(join(dir, 'package.json'), '{"version":"1.0.1"}'); git('commit', '-qam', 'release');
    const head = git('rev-parse', 'HEAD'); git('checkout', '-q', 'main');
    Object.assign(process.env, {OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r'});
    const calls = [], counter = deferredCounter();
    // PR 조회 순서: 검증 뒤 head 확인 → merge 1회차(unknown) → 2회차(clean).
    const states = ['unknown', 'unknown', 'clean'];
    let reads = 0;
    try {
        process.chdir(dir);
        await orchestrate('release', args => {
            calls.push(args);
            if (args[0] === 'pr') return '';
            const path = args[1];
            if (path.endsWith('/branches/main')) return JSON.stringify({commit: {sha: verified}});
            if (path.includes('/git/matching-refs/')) return JSON.stringify([{ref: `refs/omk/verified/${verified}`, object: {sha: verified}}]);
            if (path.includes('/pulls?')) return JSON.stringify([{number: 1, head: {sha: head, ref: 'release-please--branches--main', repo: {full_name: 'o/r'}}, base: {ref: 'main'}, labels: [{name: 'autorelease: pending'}], draft: false}]);
            if (path.includes('/runs?')) return JSON.stringify({workflow_runs: [{id: 1, head_sha: head, conclusion: 'success'}]});
            if (path.endsWith('/protection')) return protectionJson;
            if (path.endsWith('/pulls/1')) return JSON.stringify({number: 1, head: {sha: head}, base: {ref: 'main'}, mergeable_state: states[Math.min(reads++, states.length - 1)]});
            throw new Error(`Unexpected ${args}`);
        }, counter.wait);
        const merges = calls.filter(args => args[0] === 'pr' && args[1] === 'merge');
        assert.equal(merges.length, 1);
        assert.ok(merges[0].includes(head));
        assert.equal(counter.waits, 1);
    } finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
});
