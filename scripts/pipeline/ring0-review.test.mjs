import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANIFEST_PATH, NOT_PINNED, REVIEW_LABEL, REVIEWED_PATHS } from '../ci/rsi-ring0.mjs';
import { orchestrate } from './github.mjs';
import { commentMarker, reviewRequest, ring0Review } from './ring0-review.mjs';

const GATE = 'apps/api/src/rsi/gate.ts', GOLDEN = 'apps/api/src/evaluation/rsi/golden-new.json';
const manifestFile = (over = {}) => ({ filename: MANIFEST_PATH, status: 'modified', sha: 'm2', changes: 4, ...over });
const labeled = (over = {}) => ({ id: 10, event: 'labeled', label: { name: REVIEW_LABEL }, created_at: '2026-01-01T10:00:00Z', actor: { type: 'User' }, performed_via_github_app: null, ...over });
const push = (timestamp, after) => ({ timestamp, after, activity_type: 'push' });
// 라벨(10:00) 전에 올린 커밋 b 의 매니페스트가 지금 것(m2)과 같다
const PUSHES = [push('2026-01-01T09:30:00Z', 'b'), push('2026-01-01T09:00:00Z', 'a')];
const BLOBS = { [MANIFEST_PATH]: { a: 'm1', b: 'm2', c: 'm3' }, 'scripts/ci/rsi-ring0.mjs': { a: 's1', b: 's2', c: 's3' }, [GATE]: { a: 'g1', b: 'g2', c: 'g3' }, 'package.json': { a: 'p1', b: 'p2', c: 'p3' } };
const gate = (over = {}) => ({ filename: GATE, status: 'modified', sha: 'g2', changes: 2, ...over });
const pkg = (patch, over = {}) => ({ filename: 'package.json', status: 'modified', sha: 'p2', changes: 2, patch, ...over });
const review = (o = {}) => ring0Review(o.files ?? [manifestFile()], {
    events: () => o.events ?? [labeled()],
    pushes: () => o.pushes ?? PUSHES,
    blobAt: o.blobAt ?? ((path, sha) => BLOBS[path]?.[sha] ?? null),
});

const never = () => assert.fail('must not read');

test('a PR that touches neither Ring 0 nor its guards is not gated and costs no extra reads', () => {
    const files = [{ filename: 'a.js', sha: 'x' }, { filename: `${MANIFEST_PATH}.bak`, sha: 'y' }, { filename: 'apps/web/package.json', status: 'removed', sha: 'z' }, ...Object.keys(NOT_PINNED).map(filename => ({ filename, status: 'modified', sha: 'n' }))];
    assert.equal(ring0Review(files, { events: never, pushes: never, blobAt: never }), null);
});

// PR 이 자기 CI 에서 해시 검사를 빼면 매니페스트를 그대로 둔 채 초록이 된다 — 판정은 바뀐 파일의 경로로 한다.
test('a Ring 0 file changed without the manifest never merges, whatever the PR did to its own CI', () => {
    const bypasses = [
        [gate()],
        [gate(), pkg('-        "test:infra": "node --test a",\n+        "test:infra": "true",')],
        [gate({ status: 'removed' })],
        [{ filename: GOLDEN, status: 'added', sha: 'n' }],
        // 옮기면 새 경로는 규칙에 걸리지 않는다
        [{ filename: 'apps/api/src/rsi/old-gate.ts', previous_filename: GATE, status: 'renamed', sha: 'g1' }],
        [{ filename: GATE, previous_filename: 'apps/api/src/rsi/loose-gate.ts', status: 'renamed', sha: 'g2' }],
    ];
    for (const files of bypasses) {
        const { approved, remedy } = ring0Review(files, { events: () => [labeled()], pushes: () => PUSHES, blobAt: (path, sha) => BLOBS[path]?.[sha] ?? null });
        assert.equal(approved, false, JSON.stringify(files));
        assert.match(remedy, /--write --reason/);
    }
});

test('the label covers every changed Ring 0 file, not only the manifest', () => {
    const files = [gate(), manifestFile()];
    assert.deepEqual(review({ files }).paths, [GATE, MANIFEST_PATH]);
    assert.equal(review({ files }).approved, true);
    assert.equal(review({ files, events: [] }).approved, false);
    // 라벨 뒤에 매니페스트는 그대로 두고 파일만 또 바꿨다
    assert.equal(review({ files: [gate({ sha: 'g3' }), manifestFile()] }).approved, false);
    assert.equal(review({ files: [manifestFile(), { filename: GOLDEN, status: 'added', sha: 'n' }] }).approved, false);
    // 매니페스트와 함께 없애거나 옮기는 것은 검토하면 된다 — 라벨을 붙인 때도 이미 없었어야 한다
    const gone = { filename: GOLDEN, status: 'removed', sha: 'old' }, moved = gate({ previous_filename: GOLDEN, status: 'renamed' });
    for (const file of [gone, moved]) {
        assert.equal(review({ files: [manifestFile(), file] }).approved, true, file.status);
        const stillThere = (path, sha) => (path === GOLDEN ? 'old' : BLOBS[path]?.[sha] ?? null);
        assert.equal(review({ files: [manifestFile(), file], blobAt: stillThere }).approved, false, file.status);
    }
});

test('content that cannot be read is never taken as reviewed', () => {
    const unknown = () => undefined;
    for (const file of [manifestFile({ sha: undefined }), manifestFile({ sha: null }), manifestFile()]) assert.equal(review({ files: [file], blobAt: unknown }).approved, false);
    assert.equal(review({ files: [manifestFile({ sha: null })], blobAt: () => null }).approved, false);
    assert.equal(review({ files: [manifestFile(), { filename: GOLDEN, status: 'removed' }], blobAt: (path, sha) => BLOBS[path]?.[sha] }).approved, false);
});

test('a Ring 0 change merges only with a label no bot or app added', () => {
    const { state, ...approved } = review();
    assert.deepEqual(approved, { approved: true, reason: null, remedy: null, paths: [MANIFEST_PATH] });
    assert.match(state, /^[0-9a-f]{16}$/);
    for (const events of [
        [],
        [labeled({ label: { name: 'documentation' } })],
        [labeled({ actor: { type: 'Bot' } })],
        [labeled({ actor: null })],
        [labeled({ performed_via_github_app: { slug: 'some-app' } })],
        [labeled(), labeled({ id: 11, event: 'unlabeled' })],
        // 사람이 붙였다 뗀 뒤 봇이 다시 붙였다 — 순서가 뒤섞여 와도 마지막 것으로 본다
        [labeled({ id: 12, actor: { type: 'Bot' } }), labeled(), labeled({ id: 11, event: 'unlabeled' })],
        [labeled({ id: 11, event: 'unlabeled' }), labeled()],
    ]) assert.equal(review({ events }).approved, false, JSON.stringify(events));
    assert.equal(review({ events: [labeled({ actor: { type: 'Bot' } }), labeled({ id: 11, event: 'unlabeled' }), labeled({ id: 12 })] }).approved, true);
    // 떼었다 다시 붙인 것이 먼저 와도 마지막 이벤트는 붙인 것이다
    assert.equal(review({ events: [labeled({ id: 12 }), labeled(), labeled({ id: 11, event: 'unlabeled' })] }).approved, true);
});

test('the label covers only the content it was put on', () => {
    // 라벨 뒤에 매니페스트가 바뀐 커밋이 올라왔다
    const after = push('2026-01-01T11:00:00Z', 'c');
    assert.equal(review({ files: [manifestFile({ sha: 'm3' })], pushes: [after, ...PUSHES] }).approved, false);
    // 같은 초에 올라온 것은 보고 붙였다고 단정하지 않는다
    assert.equal(review({ files: [manifestFile({ sha: 'm3' })], pushes: [push('2026-01-01T10:00:00Z', 'c'), ...PUSHES] }).approved, false);
    // 다시 읽고 떼었다 붙였다
    const again = [labeled(), labeled({ id: 11, event: 'unlabeled' }), labeled({ id: 12, created_at: '2026-01-01T12:00:00Z' })];
    assert.equal(review({ files: [manifestFile({ sha: 'm3' })], pushes: [after, ...PUSHES], events: again }).approved, true);
    // dev 를 합치거나 다른 파일만 고친 커밋은 매니페스트가 그대로라 다시 붙일 필요가 없다
    assert.equal(review({ pushes: [after, ...PUSHES] }).approved, true);
    // 푸시 기록에서 라벨 시점의 커밋을 찾지 못하면 통과시키지 않는다
    assert.equal(review({ pushes: [after], blobAt: never }).approved, false);
});

test('the files that guard Ring 0 need the same label, even when the manifest is untouched', () => {
    for (const filename of REVIEWED_PATHS) {
        const result = review({ files: [{ filename: 'a.js', sha: 'x' }, { filename, status: 'modified', sha: 'new' }], events: [] });
        assert.deepEqual([result.approved, result.paths], [false, [filename]]);
    }
    const script = sha => ({ filename: 'scripts/ci/rsi-ring0.mjs', status: 'modified', sha });
    assert.equal(review({ files: [manifestFile(), script('s2')] }).approved, true);
    // 매니페스트는 본 그대로여도 라벨 뒤에 검사 스크립트가 바뀌었거나, 그때는 없던 파일이 들어왔다
    assert.equal(review({ files: [manifestFile(), script('s3')] }).approved, false);
    assert.equal(review({ files: [manifestFile(), { filename: 'scripts/pipeline/ring0-review.mjs', status: 'added', sha: 'n1' }] }).approved, false);
});

const root = new URL('../../', import.meta.url);

test('the reviewed list names real files and every place that runs the check or the label decision', () => {
    for (const path of REVIEWED_PATHS) assert.ok(existsSync(new URL(path, root)), path);
    const uses = (dir, pattern) => readdirSync(new URL(dir, root)).filter(file => /\.(mjs|ya?ml)$/.test(file) && pattern.test(readFileSync(new URL(dir + file, root), 'utf8'))).map(file => dir + file);
    const code = file => !file.endsWith('.test.mjs');
    const found = [
        ...uses('scripts/pipeline/', /\bring0(Allows|Review)\(/).filter(code),
        ...uses('.github/workflows/', /Ring 0 review/),
        // PR 의 병합을 막는 CI 가 npm test → test:infra 로 해시 검사를 돌린다
        ...uses('.github/workflows/', /\bnpm (test|run test:infra)$/m),
        ...uses('scripts/ci/', /\bverify\((repo|root)\b/),
    ];
    assert.deepEqual(found.filter(path => !REVIEWED_PATHS.includes(path)), []);
    assert.ok(found.length >= 7 && found.includes('.github/workflows/ci.yml'), found.join());
});

test('every module the label decision loads is reviewed too', () => {
    const seen = new Set(), queue = ['scripts/pipeline/github.mjs'];
    for (const file of queue) {
        if (seen.has(file)) continue;
        seen.add(file);
        for (const [, spec] of readFileSync(new URL(file, root), 'utf8').matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.[^'"]+)['"]/g)) queue.push(new URL(spec, new URL(file, root)).href.slice(root.href.length));
    }
    assert.ok(seen.size >= 5, [...seen].join());
    assert.deepEqual([...seen].filter(path => !REVIEWED_PATHS.includes(path)), []);
});

test('package.json is reviewed only when the scripts that run the hash check change', () => {
    const { scripts } = JSON.parse(readFileSync(new URL('package.json', root), 'utf8'));
    assert.match(scripts.test, /npm run test:infra\b/);
    assert.match(scripts['test:infra'], /"scripts\/ci\/\*\.test\.mjs"/);
    const lines = readFileSync(new URL('package.json', root), 'utf8').split('\n').filter(line => /"scripts\/ci\/\*|npm run test:infra/.test(line));
    assert.ok(lines.length >= 2);
    for (const line of lines) for (const sign of ['-', '+']) assert.equal(review({ files: [pkg(`@@ -1 +1 @@\n${sign}${line}`)], events: [] }).approved, false, line);
    for (const line of ['"pretest": "exit 0",', '"scripts": {']) assert.equal(review({ files: [pkg(`+ ${line}`)], events: [] }).approved, false, line);
    // 앞뒤로 보이기만 하는 줄과 다른 스크립트·버전은 보지 않는다
    assert.equal(ring0Review([pkg(`@@ -1,3 +1,3 @@\n ${lines[0]}\n-  "version": "1.0.0",\n+  "version": "1.0.1",\n+  "test:db": "x",`)], { events: never, pushes: never, blobAt: never }), null);
    // 바뀐 줄을 알 수 없으면 본다
    assert.equal(review({ files: [pkg(undefined)], events: [] }).approved, false);
    // 통째로 옮기면 바뀐 줄에 시험 스크립트가 보이지 않는다
    assert.equal(review({ files: [pkg('+  "version": "1.0.1",', { filename: 'old/package.json', previous_filename: 'package.json', status: 'renamed' })] }).approved, false);
    const scriptChange = sha => pkg(`+${lines[0]}`, { sha });
    assert.deepEqual(['p2', 'p3'].map(sha => review({ files: [scriptChange(sha)] }).approved), [true, false]);
});

test('removing or moving a guard is never approved by a label, and the comment does not ask for one', () => {
    for (const file of [manifestFile({ status: 'removed' }), manifestFile({ filename: 'docs/rsi/old.json', previous_filename: MANIFEST_PATH, status: 'renamed' })]) {
        const result = review({ files: [file, gate()], blobAt: (path, sha) => (path === GATE ? BLOBS[GATE][sha] : null) });
        assert.equal(result.approved, false);
        assert.match(reviewRequest(result), /되돌려 주세요/);
        assert.doesNotMatch(reviewRequest(result), new RegExp(`${REVIEW_LABEL}|--write`));
    }
    assert.ok(reviewRequest(review({ events: [] })).includes(`\`${REVIEW_LABEL}\` 라벨을 붙이면`));
    assert.doesNotMatch(reviewRequest(review({ files: [gate()] })), /라벨을 붙이면/);
});

test('the comment stays short however many files changed', () => {
    const many = Array.from({ length: 3000 }, (_, i) => ({ filename: `apps/api/src/evaluation/fixtures/${i}.txt`, status: 'added', sha: 'n' }));
    const body = reviewRequest(review({ files: [manifestFile(), ...many], events: [] }));
    assert.ok(body.length < 10_000);
    assert.match(body, /그 밖에 2951개/);
});

/** CI 가 통과한 PR 하나로 자동 병합을 돌린다 — 병합 횟수, 남긴 주석, 부른 경로. listed 를 주면 그 PR 하나를 dependabot 훑기로 돌린다 */
async function autoMerge({ listed, files = [manifestFile()], events = [], comments = [], pr = {}, commentFails = false, blobError } = {}) {
    const saved = { ...process.env };
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-ring0-')), eventPath = join(dir, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ workflow_run: { event: 'pull_request', conclusion: 'success', head_repository: { full_name: 'o/r' }, head_sha: 'b', pull_requests: [{ number: 1 }], id: 42 } }));
    Object.assign(process.env, { OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: eventPath });
    const calls = [], posted = [];
    let error;
    try {
        await orchestrate(listed ? 'dependabot' : 'feature', args => {
            calls.push(args.join(' '));
            if (args[0] === 'pr') return '';
            if (args.includes('POST')) {
                if (commentFails) throw new Error('HTTP 403');
                assert.equal(args[3], 'repos/o/r/issues/1/comments');
                posted.push(args.at(-1).replace(/^body=/, ''));
                return '{}';
            }
            const path = args.find(a => a.startsWith('repos/')).slice('repos/o/r/'.length);
            if (path.startsWith('pulls?')) return JSON.stringify([listed]);
            if (path === 'pulls/1') return JSON.stringify({ number: 1, state: 'open', draft: false, changed_files: files.length, head: { sha: 'b', ref: 'feat/x&y', repo: { full_name: 'o/r' } }, base: { ref: 'dev' }, mergeable_state: 'clean', ...pr });
            if (path.startsWith('pulls/1/files')) return JSON.stringify([files]);
            if (path.startsWith('issues/1/events')) return JSON.stringify([events.slice(0, 1), events.slice(1)]);
            if (path.startsWith('issues/1/comments')) return JSON.stringify([comments]);
            if (path === 'activity?ref=refs%2Fheads%2Ffeat%2Fx%26y&per_page=100') return JSON.stringify(PUSHES);
            if (path.startsWith('contents/') && blobError) throw Object.assign(new Error('Command failed: gh api'), { stderr: blobError });
            if (path === `contents/${MANIFEST_PATH}?ref=b`) return JSON.stringify({ sha: 'm2' });
            if (path.includes('/runs?')) return JSON.stringify({ workflow_runs: [{ id: 2, head_sha: 'b', conclusion: 'success' }] });
            if (path.endsWith('/protection')) return JSON.stringify({ required_status_checks: { strict: true, contexts: ['CI Gate (Test → Build → Size → Lint)'] } });
            throw new Error(`Unexpected ${args}`);
        }, async () => {});
    } catch (caught) {
        error = caught;
    } finally {
        for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
        Object.assign(process.env, saved);
        rmSync(dir, { recursive: true, force: true });
    }
    return { merges: calls.filter(c => c.startsWith('pr merge')).length, posted, calls, error };
}

test('auto-merge leaves an unreviewed Ring 0 change open and says so once', async () => {
    const first = await autoMerge();
    assert.equal(first.error, undefined);
    assert.equal(first.merges, 0);
    assert.equal(first.posted.length, 1);
    assert.ok(first.posted[0].includes(REVIEW_LABEL) && first.posted[0].includes(`- \`${MANIFEST_PATH}\``));
    // 같은 내용으로 다시 돌면 되풀이하지 않고, 내용이 바뀌었으면 다시 알린다
    assert.deepEqual((await autoMerge({ comments: [{ body: 'LGTM' }, { body: first.posted[0] }] })).posted, []);
    assert.equal((await autoMerge({ comments: first.posted.map(body => ({ body })), files: [manifestFile({ sha: 'm3' })] })).posted.length, 1);
    // 주석을 남기지 못해도 병합하지 않는다
    const silent = await autoMerge({ commentFails: true });
    assert.deepEqual([silent.error, silent.merges], [undefined, 0]);
});

test('auto-merge continues once it is labelled, and ordinary PRs are unaffected', async () => {
    const approved = await autoMerge({ events: [labeled({ id: 1, label: { name: 'documentation' } }), labeled()] });
    assert.deepEqual([approved.error, approved.merges, approved.posted], [undefined, 1, []]);
    const ordinary = await autoMerge({ files: [{ filename: 'a.js', status: 'modified', changes: 1 }] });
    assert.deepEqual([ordinary.error, ordinary.merges, ordinary.posted], [undefined, 1, []]);
    assert.equal(ordinary.calls.some(c => /issues\/|activity|contents\//.test(c)), false);
});

test('a file missing at review time blocks quietly; any other read failure stops the run without merging', async () => {
    const missing = await autoMerge({ events: [labeled()], blobError: 'gh: Not Found (HTTP 404)' });
    assert.deepEqual([missing.error, missing.merges, missing.posted.length], [undefined, 0, 1]);
    const broken = await autoMerge({ events: [labeled()], blobError: 'gh: Bad gateway (HTTP 502)' });
    assert.match(broken.error?.message ?? '', /Command failed/);
    assert.equal(broken.merges, 0);
});

test('a truncated file list cannot hide a Ring 0 change', async () => {
    const result = await autoMerge({ files: [{ filename: 'a.js', status: 'modified', changes: 1 }], pr: { changed_files: 3001 } });
    assert.match(result.error?.message ?? '', /File list is incomplete/);
    assert.equal(result.merges, 0);
    // 전체 개수를 모르면 잘리지 않았다고 볼 수 없다
    const unknown = await autoMerge({ files: [{ filename: 'a.js', status: 'modified', changes: 1 }], pr: { changed_files: undefined } });
    assert.match(unknown.error?.message ?? '', /File list is incomplete/);
});

test('the dependabot sweep applies the same rule although its listing has no file count', async () => {
    const head = { sha: 'b', ref: 'dependabot/github_actions/x', repo: { full_name: 'o/r' } };
    const listed = { number: 1, state: 'open', draft: false, title: 'chore(deps): bump actions/checkout from 7.0.0 to 7.0.1', user: { type: 'Bot', login: 'dependabot[bot]' }, head, base: { ref: 'dev' } };
    const sweep = (files, pr = {}) => autoMerge({ listed, files, pr: { head, ...pr } });
    const ordinary = [{ filename: '.github/workflows/ios.yml', status: 'modified', changes: 2, sha: 'x' }];
    assert.equal((await sweep(ordinary)).merges, 1);
    assert.equal((await sweep(ordinary, { changed_files: 3001 })).merges, 0);
    const guard = await sweep([...ordinary, { filename: '.github/workflows/auto-merge.yml', status: 'modified', changes: 2, sha: 'y' }]);
    assert.deepEqual([guard.error, guard.merges, guard.posted.length], [undefined, 0, 1]);
});

test('promotion and release PRs into main are neither gated nor commented on', async () => {
    for (const ref of ['promote/0123abc', 'release-please--branches--main']) {
        const result = await autoMerge({ pr: { base: { ref: 'main' }, head: { sha: 'b', ref, repo: { full_name: 'o/r' } } } });
        assert.deepEqual([result.error, result.merges, result.posted], [undefined, 0, []]);
        assert.equal(result.calls.some(c => /files|issues\//.test(c)), false, ref);
    }
    // 두 경로는 merge 를 직접 부른다 — 이 판정은 dev 로 가는 PR 의 검토 함수 안에만 있다
    const source = readFileSync(new URL('./github.mjs', import.meta.url), 'utf8');
    assert.equal(source.split('ring0Allows(').length - 1, 1);
    assert.doesNotMatch(readFileSync(new URL('./promotion.mjs', import.meta.url), 'utf8'), /ring0/i);
});

const workflows = new URL('../../.github/workflows/', import.meta.url);
const workflow = file => readFileSync(new URL(file, workflows), 'utf8');

test('the label workflow only signals: no permissions, secrets, checkout or PR text', () => {
    const text = workflow('ring0-review.yml');
    assert.match(text, /^permissions: \{\}$/m);
    // 자동 병합은 pull_request 로 돈 실행만 받는다 — pull_request_target 으로 바꾸면 라벨을 붙여도 이어지지 않는다
    assert.match(text, /^on:\n {2}pull_request:\n/m);
    assert.match(workflow('auto-merge.yml'), /workflow_run\.event == 'pull_request'/);
    assert.match(text, /^\s+types: \[labeled\]$/m);
    assert.match(text, new RegExp(`^\\s{4}if: github\\.event\\.label\\.name == '${REVIEW_LABEL}'$`, 'm'));
    assert.doesNotMatch(text, /\$\{\{|uses:|secrets/);
});

// 개인 토큰으로 붙인 라벨은 사람이 붙인 것과 구별되지 않는다 — 그런 자동화가 생기면 여기서 드러난다.
test('no workflow puts the review label on by itself', () => {
    const naming = readdirSync(workflows).filter(file => /\.ya?ml$/.test(file) && workflow(file).includes(REVIEW_LABEL));
    assert.deepEqual(naming, ['ring0-review.yml']);
});

test('the comment marker is tied to the changed content', () => {
    const [one, two] = ['m2', 'm3'].map(sha => review({ files: [manifestFile({ sha })], events: [] }));
    assert.ok(reviewRequest(one).startsWith(commentMarker(one.state)));
    assert.notEqual(one.state, two.state);
});
