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
    const candidate = { sha: X, draft: false, foreign: false, conflicted: false, failed: false, devCheck: 'passed', metadataOnly: true };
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
        ['someone pushed onto the promotion branch', { candidate: { ...candidate, foreign: true } }, 'close'],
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
    // 스크립트는 빈 작업 저장소에서 돈다 — 필요한 커밋을 스스로 fetch 하지 않으면 실패한다.
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-pinned-')), work = mkdtempSync(join(tmpdir(), 'pipeline-work-'));
    const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const commit = (branch, path, text) => {
        git('checkout', '-q', branch); writeFileSync(join(dir, path), text); git('add', '-A'); git('commit', '-qm', `${branch}: ${path} ${text}`);
        return git('rev-parse', 'HEAD');
    };
    try {
        git('init', '-q', '-b', 'main'); git('config', 'user.email', 'test@example.com'); git('config', 'user.name', 'test');
        execFileSync('git', ['init', '-q', work]); execFileSync('git', ['-C', work, 'remote', 'add', 'origin', dir]);
        writeFileSync(join(dir, 'release-please-config.json'), '{"packages":{".":{"extra-files":[]}}}');
        writeFileSync(join(dir, 'package.json'), '{"version":"1.0.0"}'); git('add', '-A'); git('commit', '-qm', 'initial');
        git('branch', 'dev'); commit('dev', 'code.js', 'one');
        git('checkout', '-q', 'main'); git('merge', '-q', '--no-ff', '-m', 'promotion', 'dev');
        const main = commit('main', 'package.json', '{"version":"1.1.0"}');
        const x = commit('dev', 'code.js', 'two'), y = commit('dev', 'code.js', 'three');
        Object.assign(process.env, { OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r' });
        delete process.env.GITHUB_EVENT_PATH; // 주기 실행에는 workflow_run 이벤트가 없다 — 모든 시험이 이벤트 없이 돈다.
        process.chdir(work);
        // GitHub 의 merges API 처럼 체크아웃 없이 병합 커밋을 만든다.
        const mergeInto = (ref, sha) => {
            const tree = git('merge-tree', '--write-tree', ref, sha).split('\n')[0];
            git('update-ref', `refs/heads/${ref}`, git('commit-tree', tree, '-p', ref, '-p', sha, '-m', `Merge main into ${ref}`));
            return git('rev-parse', ref);
        };
        // 열려 있는 승격: promote/<sha> = sha + main. extra 는 그 위에 누가 더 올린 파일.
        const pinned = (sha, { extra, ...patch } = {}) => {
            const ref = `promote/${sha}`;
            git('update-ref', `refs/heads/${ref}`, sha);
            let head = mergeInto(ref, git('rev-parse', 'main'));
            if (extra) head = commit(ref, extra, 'extra');
            return { pulls: [{ number: 7, draft: false, state: 'open', head: { ref, sha: head, repo: { full_name: 'o/r' } }, base: { ref: 'main' }, ...patch }], refs: [ref] };
        };
        await body({ git, commit, main, x, y, pinned, hub: options => fakeGitHub({ git, mergeInto, ...options }) });
    } finally {
        process.chdir(cwd);
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        for (const d of [dir, work]) rmSync(d, { recursive: true, force: true });
    }
}

function fakeGitHub({ git, mergeInto, main, dev, ...rest }) {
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
                state.pulls.push({ number: state.nextPull++, title: flag('--title'), draft: false, state: 'open', head: { ref, sha: git('rev-parse', ref), repo: { full_name: 'o/r' } }, base: { ref: flag('--base') } });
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
            if (path === 'git/refs') { state.refs.push(field('ref').replace('refs/heads/', '')); state.refSha = field('sha'); git('update-ref', field('ref'), field('sha')); return '{}'; }
            if (method === 'DELETE') {
                const ref = path.replace('git/refs/heads/', '');
                if (state.deleteError) throw Object.assign(new Error('Command failed'), { stderr: state.deleteError });
                if (!state.refs.includes(ref)) throw Object.assign(new Error('Command failed'), { stderr: 'gh: Reference does not exist (HTTP 422)' });
                state.refs = state.refs.filter(r => r !== ref); return '';
            }
            if (path === 'merges') {
                assert.ok(state.refs.includes(field('base'))); state.mergedInto = field('head');
                if (state.mergeError) throw Object.assign(new Error('Command failed: gh api'), { stderr: state.mergeError });
                mergeInto(field('base'), field('head'));
                return '{}';
            }
            if (method === 'PUT') { state.updatedBranch = field('expected_head_sha'); return '{}'; }
            if (method === 'PATCH') { assert.equal(field('state'), 'closed'); state.pulls.find(p => path === `pulls/${p.number}`).state = 'closed'; return '{}'; }
            if (path.endsWith('/comments')) { state.comment = field('body'); return '{}'; }
            throw new Error(`Unexpected ${args}`);
        }
        const json = value => JSON.stringify(value);
        const query = new URLSearchParams(path.split('?')[1]);
        if (path === 'branches/dev' || path === 'branches/main') { state.onBranch?.(path.slice(9), state); return json({ commit: { sha: state[path.slice(9)] } }); }
        if (path.endsWith('/protection')) return json({ required_status_checks: { strict: true, contexts: state.required ?? [REQUIRED] } });
        if (path === 'compare/main...dev') return json(state.compare ?? { ahead_by: 1, files: [{ filename: 'code.js' }] });
        if (path.startsWith('pulls?')) return json(state.pulls.filter(p => p.base.ref === query.get('base') && (p.state === 'open' || state.staleList)));
        if (path.startsWith('pulls/')) { const p = state.pulls.find(q => path === `pulls/${q.number}`); return json({ ...p, ...state.fresh, mergeable_state: state.mergeable[p.number] ?? 'clean' }); }
        if (path.startsWith('actions/workflows/dev-checks.yml/runs?')) {
            const sha = query.get('head_sha');
            return json({ workflow_runs: sha in state.devChecks ? [{ id: 1, head_sha: sha, event: 'push', conclusion: state.devChecks[sha] }] : [] });
        }
        if (path.startsWith('actions/workflows/ci.yml/runs?')) return json({ workflow_runs: [{ id: 2, head_sha: query.get('head_sha'), conclusion: state.checks['ci.yml'] ?? 'success' }] });
        if (path.startsWith('actions/runs?')) {
            const sha = query.get('head_sha');
            const runs = [...(state.pushRuns ?? []).filter(r => !query.get('event') || r.event === query.get('event')).map(r => ({ ...r, head_sha: sha })), ...Object.entries({ 'ci.yml': 'success', ...state.checks }).map(([file, conclusion], i) => ok(10 + i, file, { head_sha: sha, conclusion: conclusion === 'running' ? null : conclusion }))];
            return json({ total_count: runs.length, workflow_runs: runs });
        }
        if (/^actions\/runs\/\d+\/jobs/.test(path)) return json({ jobs: state.jobs });
        if (path.startsWith('git/matching-refs/heads/')) return json(state.refs.filter(r => r.startsWith(path.slice('git/matching-refs/heads/'.length))).map(r => ({ ref: `refs/heads/${r}` })));
        throw new Error(`Unexpected ${args}`);
    };
    return { state, writes, run: () => orchestrate('promote', gh, async () => {}), open: base => state.pulls.filter(p => p.state === 'open' && p.base.ref === base).map(p => p.head.ref) };
}

test('a new promotion pins the exact dev head, brings main in and opens the PR while Dev checks still run', () => withRepo(async ({ main, y, hub }) => {
    const github = hub({ main, dev: y, devChecks: { [y]: null } });
    await github.run();
    assert.deepEqual(github.writes, ['POST git/refs', 'POST merges', 'pr create']);
    assert.equal(github.state.refSha, y);
    assert.equal(github.state.mergedInto, main);
    assert.deepEqual(github.open('main'), [`promote/${y}`]);
    assert.equal(github.state.pulls[0].title, 'release: dev → main');
    // 다시 깨어나도 같은 후보를 두고 기다린다.
    await github.run();
    assert.equal(github.writes.length, 3);
}));

test('nothing is created when dev has nothing new, its checks never started or they failed', () => withRepo(async ({ main, y, hub }) => {
    for (const patch of [{ compare: { ahead_by: 0, files: [] } }, { compare: { ahead_by: 2, files: [] } }, { devChecks: {} }, { devChecks: { [y]: 'failure' } }]) {
        const github = hub({ main, dev: y, devChecks: { [y]: null }, ...patch });
        await github.run();
        assert.deepEqual(github.writes, [], JSON.stringify(patch));
    }
}));

test('dev moving on does not disturb the pinned promotion, and the next one starts in the same run', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    const github = hub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, ...pinned(x) });
    await github.run();
    assert.deepEqual(github.state.merged, [`promote/${x}`]);
    assert.deepEqual(github.open('main'), [`promote/${y}`]);
}));

test('both the pinned Dev checks and the promotion PR CI are required', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    for (const patch of [{ devChecks: { [x]: null } }, { devChecks: {} }, { devChecks: { [x]: 'success' }, checks: { 'ci.yml': 'running' }, mergeable: { 7: 'blocked' } }, { devChecks: { [x]: 'success' }, checks: { 'ios.yml': 'running' }, mergeable: { 7: 'unstable' } }]) {
        const github = hub({ main, dev: y, ...pinned(x), ...patch });
        await github.run();
        assert.deepEqual(github.writes, [], JSON.stringify(patch));
    }
}));

test('the commit just promoted is never pinned again while GitHub still lists the old state', () => withRepo(async ({ main, x, hub, pinned }) => {
    const github = hub({ main, dev: x, devChecks: { [x]: 'success' }, staleList: true, ...pinned(x) });
    await github.run();
    assert.deepEqual(github.writes, ['pr merge']);
}));

test('a failed promotion is replaced only when dev has something newer', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    const failures = [{ checks: { 'ios.yml': 'failure' } }, { checks: { 'ci.yml': 'failure' } }, { devChecks: { [x]: 'failure', [y]: null } }];
    for (const failure of failures) {
        const make = dev => hub({ main, dev, devChecks: { [x]: 'success', [y]: null }, ...pinned(x), ...failure });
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

// 나뉜 CI 작업이 러너를 받지 못하면 모으는 작업은 돌아서 실패한다 — 그 실행은 시작하지 못한 것이 아니라 실패다.
test('jobs that got no runner count as a failure once the gate job ran and failed', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    const starved = name => ({ name, conclusion: 'cancelled', steps: [] });
    const waiting = [{ name: 'Jest', conclusion: 'success', steps: [{}] }, starved('DB Tests'), starved('Build · Web · Lint · Eval')];
    const gateFailed = [...waiting, { name: REQUIRED, conclusion: 'failure', steps: [{}] }];
    const run = async (dev, jobs) => {
        const github = hub({ main, dev, devChecks: { [x]: 'success', [y]: null }, ...pinned(x), checks: { 'ci.yml': 'failure' }, mergeable: { 7: 'blocked' }, jobs });
        await github.run();
        assert.equal(github.state.merged, undefined);
        return github;
    };
    const newer = await run(y, gateFailed);
    assert.deepEqual(newer.open('main'), [`promote/${y}`]);
    assert.match(newer.state.comment, /failed/);
    assert.deepEqual((await run(x, gateFailed)).writes, []);
    // 모으는 작업도 러너를 받지 못했으면 아직 안 돈 것이다 — 새 dev 커밋이 있어도 닫지 않고 기다린다.
    assert.deepEqual((await run(y, [...waiting, starved(REQUIRED)])).writes, []);
}));

test('code that only main has goes back to dev through one sync PR before promoting', () => withRepo(async ({ commit, x, y, hub, pinned }) => {
    const main = commit('main', 'hotfix.js', 'x');
    for (const start of [{}, pinned(x)]) {
        const github = hub({ main, dev: y, devChecks: { [x]: 'success', [y]: 'success' }, ...start });
        await github.run(); await github.run();
        assert.deepEqual(github.open('main'), []);
        assert.deepEqual(github.open('dev'), [`chore/sync-main-${main.slice(0, 9)}`]);
        assert.equal(github.state.refSha, main);
        assert.equal(github.state.merged, undefined);
    }
}));

test('a conflict with main leaves no half-made promotion and asks for a sync', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    // 만들 때 충돌하거나, 열린 뒤 main 이 바뀌어 충돌하거나.
    for (const start of [{}, { ...pinned(x), mergeable: { 7: 'dirty' } }]) {
        const github = hub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, mergeError: 'gh: Merge conflict (HTTP 409)', ...start });
        await github.run(); await github.run();
        assert.deepEqual(github.open('main'), []);
        assert.deepEqual(github.state.refs, [`chore/sync-main-${main.slice(0, 9)}`]);
        assert.deepEqual(github.open('dev'), [`chore/sync-main-${main.slice(0, 9)}`]);
    }
}));

test('an unrelated failure while merging main in is reported, not treated as a conflict', () => withRepo(async ({ main, y, hub }) => {
    const github = hub({ main, dev: y, devChecks: { [y]: null }, mergeError: 'gh: Server Error (HTTP 502)' });
    await assert.rejects(github.run(), /Command failed/);
    assert.deepEqual([github.open('main'), github.open('dev')], [[], []]);
    github.state.mergeError = null;
    await github.run();
    assert.deepEqual(github.open('main'), [`promote/${y}`]);
}));

test('a branch left by an interrupted run is cleared before pinning again', () => withRepo(async ({ main, x, y, hub }) => {
    for (const left of [x, y]) {
        const github = hub({ main, dev: y, devChecks: { [y]: null }, refs: [`promote/${left}`] });
        await github.run();
        assert.deepEqual(github.state.refs, [`promote/${y}`]);
        assert.deepEqual(github.open('main'), [`promote/${y}`]);
    }
}));

test('a promote/* PR from a fork or a paused draft is never merged or closed', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    const fork = hub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, pulls: pinned(x, { head: { ref: `promote/${x}`, sha: 'evil', repo: { full_name: 'someone/r' } } }).pulls });
    await fork.run();
    assert.equal(fork.state.pulls[0].state, 'open');
    assert.equal(fork.state.merged, undefined);
    const draft = hub({ main, dev: y, devChecks: { [x]: 'success' }, checks: { 'ios.yml': 'failure' }, ...pinned(x, { draft: true }) });
    await draft.run();
    assert.deepEqual(draft.writes, []);
}));

// 병합 조건은 브랜치 이름이 아니라 내용에 걸린다 — 고정한 커밋과 main 말고 다른 것이 얹혔으면 Dev checks 를 거치지 않은 코드다.
test('commits pushed onto a promotion branch, or a pin that is not on dev, never reach main', () => withRepo(async ({ git, commit, main, x, y, hub, pinned }) => {
    git('checkout', '-q', '-b', 'elsewhere', x);
    const stray = commit('elsewhere', 'stray.js', 'x');
    for (const [sha, extra] of [[x, 'evil.js'], [stray, undefined]]) {
        const github = hub({ main, dev: y, devChecks: { [sha]: 'success', [y]: null }, ...pinned(sha, { extra }) });
        const head = github.state.pulls[0].head.sha;
        await github.run();
        assert.equal(github.state.merged, undefined);
        assert.deepEqual(github.open('main'), [`promote/${y}`]);
        assert.match(github.state.comment, new RegExp(head), 'the closing comment says where the commits are');
        assert.match(github.state.comment, /PR to dev/);
    }
}));

test('release metadata landing on main while a promotion is open keeps it, re-checking only the PR', () => withRepo(async ({ commit, main, x, y, hub, pinned }) => {
    const start = pinned(x);
    const released = commit('main', 'package.json', '{"version":"1.2.0"}');
    const github = hub({ main: released, dev: y, devChecks: { [x]: 'success' }, mergeable: { 7: 'behind' }, ...start });
    await github.run();
    assert.notEqual(released, main);
    assert.equal(github.state.updatedBranch, start.pulls[0].head.sha);
    assert.deepEqual(github.open('main'), [`promote/${x}`]);
    assert.equal(github.state.merged, undefined);
}));

test('main moving during the merge is handled in the same run, because nothing else would wake it', () => withRepo(async ({ commit, main, x, y, hub, pinned }) => {
    const start = pinned(x);
    const released = commit('main', 'package.json', '{"version":"1.2.0"}');
    let reads = 0;
    const github = hub({ main, dev: y, devChecks: { [x]: 'success' }, ...start, onBranch: (name, state) => {
        if (name === 'main' && ++reads === 2) { state.main = released; state.mergeable[7] = 'behind'; }
    } });
    await github.run();
    assert.equal(github.state.merged, undefined);
    assert.equal(github.state.updatedBranch, start.pulls[0].head.sha);
}));

test('a stale PR list or a cancelled dev-push run does not close a healthy promotion', () => withRepo(async ({ x, y, main, hub, pinned }) => {
    // 목록은 옛 머리를, 단건 조회는 새 머리를 준다.
    const start = pinned(x), fresh = { ...start.pulls[0].head };
    start.pulls[0].head = { ...fresh, sha: x };
    const lagging = hub({ main, dev: y, devChecks: { [x]: 'success' }, checks: { 'ci.yml': 'running' }, mergeable: { 7: 'blocked' }, ...start, fresh: { head: fresh } });
    await lagging.run();
    assert.deepEqual(lagging.writes, []);
    // 이미 닫힌 PR 이 목록에 남아 있으면 없는 것으로 본다.
    const closed = hub({ main, dev: y, devChecks: { [x]: 'success', [y]: null }, ...pinned(x), fresh: { state: 'closed' } });
    await closed.run();
    assert.equal(closed.state.merged, undefined);
    assert.ok(closed.open('main').includes(`promote/${y}`));
    const cancelled = hub({ main, dev: y, devChecks: { [x]: null }, ...pinned(x), pushRuns: [{ id: 90, path: '.github/workflows/ci.yml', event: 'push', conclusion: 'cancelled' }] });
    await cancelled.run();
    assert.deepEqual(cancelled.writes, []);
}));

test('only branches this script generates are cleaned up', () => withRepo(async ({ git, commit, y, main, hub }) => {
    const mine = ['promote/keep-me', 'chore/sync-main-notes'];
    for (const ref of mine) git('update-ref', `refs/heads/${ref}`, y);
    const create = hub({ main, dev: y, devChecks: { [y]: null }, refs: [...mine] });
    await create.run();
    assert.deepEqual(create.state.refs, [...mine, `promote/${y}`]);
    const sync = hub({ main: commit('main', 'hotfix.js', 'x'), dev: y, devChecks: { [y]: null }, refs: [...mine, 'chore/sync-main-012345678'] });
    await sync.run();
    assert.deepEqual(sync.state.refs, [...mine, `chore/sync-main-${sync.state.main.slice(0, 9)}`]);
}));

test('a sync PR opened from a fork does not count as ours', () => withRepo(async ({ commit, y, hub }) => {
    const main = commit('main', 'hotfix.js', 'x');
    const github = hub({ main, dev: y, devChecks: { [y]: null }, pulls: [{ number: 9, draft: false, state: 'open', head: { ref: 'chore/sync-main-012345678', sha: 'f', repo: { full_name: 'someone/r' } }, base: { ref: 'dev' } }] });
    await github.run();
    assert.ok(github.open('dev').includes(`chore/sync-main-${main.slice(0, 9)}`));
}));

test('promotion refuses to act when main does not require the CI gate', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    const github = hub({ main, dev: y, devChecks: { [x]: 'success' }, required: [], ...pinned(x) });
    await assert.rejects(github.run(), /must require strict CI Gate/);
    assert.deepEqual(github.writes, []);
}));

test('a branch GitHub already deleted is fine, any other delete failure is reported', () => withRepo(async ({ main, x, y, hub, pinned }) => {
    const failed = error => hub({ main, dev: y, devChecks: { [x]: 'failure', [y]: null }, ...pinned(x), deleteError: error });
    const gone = failed('gh: Reference does not exist (HTTP 422)');
    await gone.run();
    assert.ok(gone.open('main').includes(`promote/${y}`));
    await assert.rejects(failed('gh: Server Error (HTTP 502)').run(), /Command failed/);
}));
