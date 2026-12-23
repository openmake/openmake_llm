import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { orchestrate } from './github.mjs';
import { candidateSha, devCheckState, nextStep } from './promotion.mjs';

const X = 'a'.repeat(40), Y = 'b'.repeat(40);

test('only promote/<full sha> names a pinned commit', () => {
    assert.equal(candidateSha(`promote/${X}`), X);
    for (const ref of ['promote/abc', `promote/${X}0`, `promote/${X.toUpperCase()}`, `feature/${X}`, 'dev', '', undefined]) {
        assert.equal(candidateSha(ref), null, String(ref));
    }
});

test('Dev checks state follows the latest push run of the exact commit, including re-runs', () => {
    const run = (id, conclusion, extra = {}) => ({ id, conclusion, head_sha: X, event: 'push', ...extra });
    const state = (...runs) => devCheckState({ workflow_runs: runs }, X);
    assert.equal(state(), 'missing');
    assert.equal(devCheckState(undefined, X), 'missing');
    assert.equal(state(run(1, null)), 'pending');
    assert.equal(state(run(1, 'success')), 'passed');
    for (const conclusion of ['failure', 'cancelled', 'timed_out']) assert.equal(state(run(1, conclusion)), 'failed', conclusion);
    assert.equal(state(run(1, 'failure'), run(2, 'success')), 'passed');
    // 사람이 실패한 실행을 다시 돌리면 같은 id 의 결과가 비워진다 — 실패가 아니라 대기다.
    assert.equal(state(run(2, null), run(1, 'failure')), 'pending');
    assert.equal(state(run(1, 'success', { head_sha: Y }), run(2, 'success', { event: 'pull_request' })), 'missing');
});

test('the next promotion step is decided from current state alone', () => {
    const base = { dev: Y, devCheck: 'pending', hasChanges: true, metadataOnly: true, candidate: null };
    const candidate = { sha: X, draft: false, conflicted: false, failed: false, devCheck: 'passed', metadataOnly: true };
    const cases = [
        ['no candidate', {}, 'create'],
        ['passed dev head', { devCheck: 'passed' }, 'create'],
        ['nothing to promote', { hasChanges: false }, 'idle'],
        ['nothing to promote wins over main-only code', { hasChanges: false, metadataOnly: false }, 'idle'],
        ['dev head has no checks yet', { devCheck: 'missing' }, 'wait'],
        ['dev head failed', { devCheck: 'failed' }, 'wait'],
        ['main has code dev lacks', { metadataOnly: false }, 'sync'],
        ['everything passed', { candidate }, 'merge'],
        ['dev checks still running', { candidate: { ...candidate, devCheck: 'pending' } }, 'wait'],
        ['dev checks missing', { candidate: { ...candidate, devCheck: 'missing' } }, 'wait'],
        ['failed, dev unchanged', { dev: X, candidate: { ...candidate, failed: true } }, 'wait'],
        ['failed, newer dev', { candidate: { ...candidate, failed: true } }, 'close'],
        ['dev checks failed, dev unchanged', { dev: X, candidate: { ...candidate, devCheck: 'failed' } }, 'wait'],
        ['dev checks failed, newer dev', { candidate: { ...candidate, devCheck: 'failed' } }, 'close'],
        ['main gained code', { candidate: { ...candidate, metadataOnly: false } }, 'close'],
        ['main gained code, dev unchanged', { dev: X, candidate: { ...candidate, metadataOnly: false } }, 'close'],
        ['conflicts with main', { candidate: { ...candidate, conflicted: true } }, 'close'],
        ['conflicts with main, dev unchanged', { dev: X, candidate: { ...candidate, conflicted: true } }, 'close'],
        // 후보가 멀쩡하면 dev 머리의 상태는 상관없다.
        ['newer dev head failed', { devCheck: 'failed', candidate }, 'merge'],
        ['newer dev head has no changes', { hasChanges: false, candidate }, 'merge'],
    ];
    for (const [name, patch, step] of cases) {
        const result = nextStep({ ...base, ...patch });
        assert.equal(result.step, step, name);
        assert.ok(result.reason, `${name}: the reason is logged`);
        // draft 는 사람이 승격을 멈춘 것이다.
        if (patch.candidate) {
            assert.equal(nextStep({ ...base, ...patch, candidate: { ...patch.candidate, draft: true } }).step, 'wait', `${name} (draft)`);
        }
    }
});

// ── 승격 절차 전체: 진짜 git 저장소와 상태를 가진 가짜 GitHub ──
const REQUIRED = 'CI Gate (Test → Build → Size → Lint)';

// main: 1.0.0 → dev 의 one 을 승격 → 1.1.0 릴리스. dev: one → X(two) → Y(three).
async function withRepo(body) {
    const saved = { ...process.env }, cwd = process.cwd();
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-pinned-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const commit = (branch, path, text) => {
        git('checkout', '-q', branch); writeFileSync(join(dir, path), text); git('add', '-A'); git('commit', '-qm', `${branch}: ${path} ${text}`);
        return git('rev-parse', 'HEAD');
    };
    try {
        git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
        git('remote', 'add', 'origin', dir);
        writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
        writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}'); git('add', '-A'); git('commit', '-qm', 'initial');
        git('branch', 'dev'); commit('dev', 'code.js', 'one');
        git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'promotion', 'dev');
        const main = commit('main', 'package.json', '{"version":"1.1.0"}');
        const x = commit('dev', 'code.js', 'two'), y = commit('dev', 'code.js', 'three');
        Object.assign(process.env, { OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r' });
        delete process.env.GITHUB_EVENT_PATH; // 주기 실행에는 workflow_run 이벤트가 없다 — 모든 시험이 이벤트 없이 돈다.
        process.chdir(dir);
        await body({ git, commit, main, x, y });
    } finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
}

function fakeGitHub({ main, dev, ...rest }) {
    const state = { main, dev, devChecks: {}, checks: {}, mergeable: {}, jobs: [], pulls: [], refs: [], mergeError: null, staleList: false, nextPull: 70, ...rest };
    const writes = [];
    const ok = (id, path, extra) => ({ id, path: `.github/workflows/${path}`, event: 'pull_request', conclusion: 'success', ...extra });
    const gh = args => {
        const field = name => args.find(a => a.startsWith(`${name}=`))?.slice(name.length + 1);
        const flag = name => args[args.indexOf(name) + 1];
        if (args[0] === 'pr') {
            writes.push(args.slice(0, 2).join(' '));
            if (args[1] === 'create') {
                const ref = flag('--head');
                assert.ok(state.refs.includes(ref), `PR head ${ref} exists`);
                state.pulls.push({ number: state.nextPull++, title: flag('--title'), draft: false, state: 'open', head: { ref, sha: `head-of-${ref}`, repo: { full_name: 'o/r' } }, base: { ref: flag('--base') } });
                return '';
            }
            assert.equal(args[1], 'merge');
            const pull = state.pulls.find(p => String(p.number) === args[2]);
            assert.equal(flag('--match-head-commit'), pull.head.sha);
            state.merged = [...(state.merged ?? []), pull.head.ref];
            pull.state = 'closed'; state.refs = state.refs.filter(r => r !== pull.head.ref);
            state.onMerge?.(state);
            return '';
        }
        const method = args.includes('--method') ? flag('--method') : 'GET';
        const path = args.find(a => a.startsWith('repos/')).replace('repos/o/r/', '');
        if (method !== 'GET') {
            writes.push(`${method} ${path}`);
            if (path === 'git/refs') { state.refs.push(field('ref').replace('refs/heads/', '')); state.refSha = field('sha'); return '{}'; }
            if (method === 'DELETE') {
                const ref = path.replace('git/refs/heads/', '');
                if (!state.refs.includes(ref)) throw Object.assign(new Error('Command failed'), { stderr: 'gh: Reference does not exist (HTTP 422)' });
                state.refs = state.refs.filter(r => r !== ref); return '';
            }
            if (path === 'merges') {
                assert.ok(state.refs.includes(field('base'))); state.mergedInto = field('head');
                if (state.mergeError) throw Object.assign(new Error('Command failed: gh api'), { stderr: state.mergeError });
                return '{}';
            }
            if (method === 'PATCH') { assert.equal(field('state'), 'closed'); state.pulls.find(p => path === `pulls/${p.number}`).state = 'closed'; return '{}'; }
            if (path.endsWith('/comments')) { state.comment = field('body'); return '{}'; }
            throw new Error(`Unexpected ${args}`);
        }
        const json = value => JSON.stringify(value);
        const query = new URLSearchParams(path.split('?')[1]);
        if (path === 'branches/dev' || path === 'branches/main') return json({ commit: { sha: state[path.slice(9)] } });
        if (path.endsWith('/protection')) return json({ required_status_checks: { strict: true, contexts: [REQUIRED] } });
        if (path === 'compare/main...dev') return json(state.compare ?? { ahead_by: 1, files: [{ filename: 'code.js' }] });
        if (path.startsWith('pulls?')) return json(state.pulls.filter(p => p.base.ref === query.get('base') && (p.state === 'open' || state.staleList)));
        if (path.startsWith('pulls/')) { const p = state.pulls.find(q => path === `pulls/${q.number}`); return json({ ...p, mergeable_state: state.mergeable[p.number] ?? 'clean' }); }
        if (path.startsWith('actions/workflows/dev-checks.yml/runs?')) {
            const sha = query.get('head_sha');
            return json({ workflow_runs: sha in state.devChecks ? [{ id: 1, head_sha: sha, event: 'push', conclusion: state.devChecks[sha] }] : [] });
        }
        if (path.startsWith('actions/workflows/ci.yml/runs?')) return json({ workflow_runs: [{ id: 2, head_sha: query.get('head_sha'), conclusion: state.checks['ci.yml'] ?? 'success' }] });
        if (path.startsWith('actions/runs?')) {
            const sha = query.get('head_sha');
            const runs = Object.entries({ 'ci.yml': 'success', ...state.checks }).map(([file, conclusion], i) => ok(10 + i, file, { head_sha: sha, conclusion: conclusion === 'running' ? null : conclusion }));
            return json({ total_count: runs.length, workflow_runs: runs });
        }
        if (/^actions\/runs\/\d+\/jobs/.test(path)) return json({ jobs: state.jobs });
        if (path.startsWith('git/matching-refs/heads/')) return json(state.refs.filter(r => r.startsWith(path.slice('git/matching-refs/heads/'.length))).map(r => ({ ref: `refs/heads/${r}` })));
        throw new Error(`Unexpected ${args}`);
    };
    return { state, writes, run: () => orchestrate('promote', gh, async () => {}), open: base => state.pulls.filter(p => p.state === 'open' && p.base.ref === base).map(p => p.head.ref) };
}
const pull = (sha, extra = {}) => ({ number: 7, draft: false, state: 'open', head: { ref: `promote/${sha}`, sha: 'h7', repo: { full_name: 'o/r' } }, base: { ref: 'main' }, ...extra });
const pinned = (sha, extra) => ({ pulls: [pull(sha, extra)], refs: [`promote/${sha}`] });

test('a new promotion pins the exact dev head, brings main in and opens the PR while Dev checks still run', () => withRepo(async ({ main, y }) => {
    const hub = fakeGitHub({ main, dev: y, devChecks: { [y]: null } });
    await hub.run();
    assert.deepEqual(hub.writes, ['POST git/refs', 'POST merges', 'pr create']);
    assert.equal(hub.state.refSha, y);
    assert.equal(hub.state.mergedInto, main);
    assert.deepEqual(hub.open('main'), [`promote/${y}`]);
    assert.equal(hub.state.pulls[0].title, 'release: dev → main');
    // 다시 깨어나도 같은 후보를 두고 기다린다.
    await hub.run();
    assert.equal(hub.writes.length, 3);
}));

test('nothing is created when dev has nothing new, its checks never started or they failed', () => withRepo(async ({ main, y }) => {
    for (const patch of [{ compare: { ahead_by: 0, files: [] } }, { compare: { ahead_by: 2, files: [] } }, { devChecks: {} }, { devChecks: { [y]: 'failure' } }]) {
        const hub = fakeGitHub({ main, dev: y, devChecks: { [y]: null }, ...patch });
        await hub.run();
        assert.deepEqual(hub.writes, [], JSON.stringify(patch));
    }
}));

test('dev moving on does not disturb the pinned promotion, and the next one starts in the same run', () => withRepo(async ({ main, x, y }) => {
    const hub = fakeGitHub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, ...pinned(x) });
    await hub.run();
    assert.deepEqual(hub.state.merged, [`promote/${x}`]);
    assert.deepEqual(hub.open('main'), [`promote/${y}`]);
}));

test('both the pinned Dev checks and the promotion PR CI are required', () => withRepo(async ({ main, x, y }) => {
    for (const patch of [{ devChecks: { [x]: null } }, { devChecks: {} }, { devChecks: { [x]: 'success' }, checks: { 'ci.yml': 'running' }, mergeable: { 7: 'blocked' } }, { devChecks: { [x]: 'success' }, checks: { 'ios.yml': 'running' }, mergeable: { 7: 'unstable' } }]) {
        const hub = fakeGitHub({ main, dev: y, ...pinned(x), ...patch });
        await hub.run();
        assert.deepEqual(hub.writes, [], JSON.stringify(patch));
    }
}));

test('the commit just promoted is never pinned again while GitHub still lists the old state', () => withRepo(async ({ main, x }) => {
    const hub = fakeGitHub({ main, dev: x, devChecks: { [x]: 'success' }, staleList: true, ...pinned(x) });
    await hub.run();
    assert.deepEqual(hub.writes, ['pr merge']);
}));

test('a failed promotion is replaced only when dev has something newer', () => withRepo(async ({ main, x, y }) => {
    const failures = [{ checks: { 'ios.yml': 'failure' } }, { checks: { 'ci.yml': 'failure' } }, { devChecks: { [x]: 'failure', [y]: null } }];
    for (const failure of failures) {
        const make = dev => fakeGitHub({ main, dev, devChecks: { [x]: 'success', [y]: null }, ...pinned(x), ...failure });
        const newer = make(y);
        await newer.run();
        assert.deepEqual(newer.open('main'), [`promote/${y}`]);
        assert.deepEqual(newer.state.refs, [`promote/${y}`]);
        assert.match(newer.state.comment, /failed/);
        assert.equal(newer.state.merged, undefined);
        const same = make(x);
        await same.run();
        assert.deepEqual(same.writes, []);
    }
}));

test('code that only main has goes back to dev through one sync PR before promoting', () => withRepo(async ({ commit, x, y }) => {
    const main = commit('main', 'hotfix.js', 'x');
    for (const start of [{}, pinned(x)]) {
        const hub = fakeGitHub({ main, dev: y, devChecks: { [x]: 'success', [y]: 'success' }, ...start });
        await hub.run(); await hub.run();
        assert.deepEqual(hub.open('main'), []);
        assert.deepEqual(hub.open('dev'), [`chore/sync-main-${main.slice(0, 9)}`]);
        assert.equal(hub.state.refSha, main);
        assert.equal(hub.state.merged, undefined);
    }
}));

test('a conflict with main leaves no half-made promotion and asks for a sync', () => withRepo(async ({ main, x, y }) => {
    // 만들 때 충돌하거나, 열린 뒤 main 이 바뀌어 충돌하거나.
    for (const start of [{}, { ...pinned(x), mergeable: { 7: 'dirty' } }]) {
        const hub = fakeGitHub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, mergeError: 'gh: Merge conflict (HTTP 409)', ...start });
        await hub.run(); await hub.run();
        assert.deepEqual(hub.open('main'), []);
        assert.deepEqual(hub.state.refs, [`chore/sync-main-${main.slice(0, 9)}`]);
        assert.deepEqual(hub.open('dev'), [`chore/sync-main-${main.slice(0, 9)}`]);
    }
}));

test('an unrelated failure while merging main in is reported, not treated as a conflict', () => withRepo(async ({ main, y }) => {
    const hub = fakeGitHub({ main, dev: y, devChecks: { [y]: null }, mergeError: 'gh: Server Error (HTTP 502)' });
    await assert.rejects(hub.run(), /Command failed/);
    assert.deepEqual([hub.open('main'), hub.open('dev')], [[], []]);
    hub.state.mergeError = null;
    await hub.run();
    assert.deepEqual(hub.open('main'), [`promote/${y}`]);
}));

test('a branch left by an interrupted run is cleared before pinning again', () => withRepo(async ({ main, x, y }) => {
    for (const left of [x, y]) {
        const hub = fakeGitHub({ main, dev: y, devChecks: { [y]: null }, refs: [`promote/${left}`] });
        await hub.run();
        assert.deepEqual(hub.state.refs, [`promote/${y}`]);
        assert.deepEqual(hub.open('main'), [`promote/${y}`]);
    }
}));

test('a promote/* PR from a fork or a paused draft is never merged or closed', () => withRepo(async ({ main, x, y }) => {
    const fork = fakeGitHub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, pulls: [pull(x, { head: { ref: `promote/${x}`, sha: 'evil', repo: { full_name: 'someone/r' } } })] });
    await fork.run();
    assert.equal(fork.state.pulls[0].state, 'open');
    assert.equal(fork.state.merged, undefined);
    const draft = fakeGitHub({ main, dev: y, devChecks: { [x]: 'success' }, checks: { 'ios.yml': 'failure' }, ...pinned(x, { draft: true }) });
    await draft.run();
    assert.deepEqual(draft.writes, []);
}));
