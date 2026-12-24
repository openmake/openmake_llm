import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MANIFEST_PATH, REVIEW_LABEL } from '../ci/rsi-ring0.mjs';
import { orchestrate } from './github.mjs';
import { commentMarker, reviewRequest, ring0Review } from './ring0-review.mjs';

const manifestFile = (over = {}) => ({ filename: MANIFEST_PATH, status: 'modified', sha: 'm2', changes: 4, ...over });
const labeled = (over = {}) => ({ id: 10, event: 'labeled', label: { name: REVIEW_LABEL }, created_at: '2026-01-01T10:00:00Z', actor: { type: 'User' }, performed_via_github_app: null, ...over });
const push = (timestamp, after) => ({ timestamp, after, activity_type: 'push' });
// 라벨(10:00) 전에 올린 커밋 b 의 매니페스트가 지금 것(m2)과 같다
const PUSHES = [push('2026-01-01T09:30:00Z', 'b'), push('2026-01-01T09:00:00Z', 'a')];
const MANIFESTS = { a: 'm1', b: 'm2', c: 'm3' };
const review = (o = {}) => ring0Review(o.files ?? [manifestFile()], {
    events: () => o.events ?? [labeled()],
    pushes: () => o.pushes ?? PUSHES,
    manifestAt: sha => MANIFESTS[sha],
});

test('a PR that does not touch the Ring 0 manifest is not gated and costs no extra reads', () => {
    const never = () => assert.fail('must not read');
    assert.equal(ring0Review([{ filename: 'a.js', sha: 'x' }, { filename: `${MANIFEST_PATH}.bak`, sha: 'y' }], { events: never, pushes: never, manifestAt: never }), null);
});

test('a Ring 0 change merges only with a label a person added', () => {
    assert.deepEqual(review(), { approved: true, reason: null, manifest: 'm2' });
    for (const events of [
        [],
        [labeled({ label: { name: 'documentation' } })],
        [labeled({ actor: { type: 'Bot' } })],
        [labeled({ actor: null })],
        [labeled({ performed_via_github_app: { slug: 'some-app' } })],
        [labeled(), labeled({ id: 11, event: 'unlabeled' })],
        // 사람이 붙였다 뗀 뒤 봇이 다시 붙였다 — 순서가 뒤섞여 와도 마지막 것으로 본다
        [labeled({ id: 12, actor: { type: 'Bot' } }), labeled(), labeled({ id: 11, event: 'unlabeled' })],
    ]) assert.equal(review({ events }).approved, false, JSON.stringify(events));
    assert.equal(review({ events: [labeled({ actor: { type: 'Bot' } }), labeled({ id: 11, event: 'unlabeled' }), labeled({ id: 12 })] }).approved, true);
});

test('the label covers only the manifest it was put on', () => {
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
    assert.equal(review({ pushes: [after] }).approved, false);
});

test('removing or moving the manifest is never approved by a label', () => {
    assert.equal(review({ files: [manifestFile({ status: 'removed' })] }).approved, false);
    assert.equal(review({ files: [manifestFile({ filename: 'docs/rsi/old.json', previous_filename: MANIFEST_PATH, status: 'renamed' })] }).approved, false);
});

/** CI 가 통과한 PR 하나로 자동 병합을 돌린다 — 병합 횟수, 남긴 주석, 부른 경로 */
async function autoMerge({ files = [manifestFile()], events = [], comments = [], pr = {}, commentFails = false } = {}) {
    const saved = { ...process.env };
    const dir = mkdtempSync(join(tmpdir(), 'pipeline-ring0-')), eventPath = join(dir, 'event.json');
    writeFileSync(eventPath, JSON.stringify({ workflow_run: { event: 'pull_request', conclusion: 'success', head_repository: { full_name: 'o/r' }, head_sha: 'b', pull_requests: [{ number: 1 }], id: 42 } }));
    Object.assign(process.env, { OMK_AUTOMATION_TOKEN: 'test-token', GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: eventPath });
    const calls = [], posted = [];
    let error;
    try {
        await orchestrate('feature', args => {
            calls.push(args.join(' '));
            if (args[0] === 'pr') return '';
            if (args.includes('POST')) {
                if (commentFails) throw new Error('HTTP 403');
                assert.equal(args[3], 'repos/o/r/issues/1/comments');
                posted.push(args.at(-1).replace(/^body=/, ''));
                return '{}';
            }
            const path = args.find(a => a.startsWith('repos/')).slice('repos/o/r/'.length);
            if (path === 'pulls/1') return JSON.stringify({ number: 1, state: 'open', draft: false, changed_files: files.length, head: { sha: 'b', ref: 'feat/x&y', repo: { full_name: 'o/r' } }, base: { ref: 'dev' }, mergeable_state: 'clean', ...pr });
            if (path.startsWith('pulls/1/files')) return JSON.stringify([files]);
            if (path.startsWith('issues/1/events')) return JSON.stringify([events.slice(0, 1), events.slice(1)]);
            if (path.startsWith('issues/1/comments')) return JSON.stringify([comments]);
            if (path === 'activity?ref=refs%2Fheads%2Ffeat%2Fx%26y&per_page=100') return JSON.stringify(PUSHES);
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
    assert.deepEqual(first.posted, [reviewRequest('m2')]);
    assert.ok(first.posted[0].includes(REVIEW_LABEL));
    // 같은 매니페스트로 다시 돌면 되풀이하지 않고, 매니페스트가 바뀌었으면 다시 알린다
    assert.deepEqual((await autoMerge({ comments: [{ body: 'LGTM' }, { body: first.posted[0] }] })).posted, []);
    assert.equal((await autoMerge({ comments: [{ body: reviewRequest('m1') }] })).posted.length, 1);
    // 주석을 남기지 못해도 병합하지 않는다
    const silent = await autoMerge({ commentFails: true });
    assert.deepEqual([silent.error, silent.merges], [undefined, 0]);
});

test('auto-merge continues once a person labels it, and ordinary PRs are unaffected', async () => {
    const approved = await autoMerge({ events: [labeled({ id: 1, label: { name: 'documentation' } }), labeled()] });
    assert.deepEqual([approved.error, approved.merges, approved.posted], [undefined, 1, []]);
    const ordinary = await autoMerge({ files: [{ filename: 'a.js', status: 'modified', changes: 1 }] });
    assert.deepEqual([ordinary.error, ordinary.merges, ordinary.posted], [undefined, 1, []]);
    assert.equal(ordinary.calls.some(c => /issues\/|activity|contents\//.test(c)), false);
});

test('a truncated file list cannot hide a Ring 0 change', async () => {
    const result = await autoMerge({ files: [{ filename: 'a.js', status: 'modified', changes: 1 }], pr: { changed_files: 3001 } });
    assert.match(result.error?.message ?? '', /File list is incomplete/);
    assert.equal(result.merges, 0);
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
    assert.match(text, /^\s+types: \[labeled\]$/m);
    assert.match(text, new RegExp(`^\\s{4}if: github\\.event\\.label\\.name == '${REVIEW_LABEL}'$`, 'm'));
    assert.doesNotMatch(text, /\$\{\{|uses:|secrets/);
});

test('no workflow puts the review label on by itself', () => {
    const naming = readdirSync(workflows).filter(file => /\.ya?ml$/.test(file) && workflow(file).includes(REVIEW_LABEL));
    assert.deepEqual(naming, ['ring0-review.yml']);
});

test('the marker is tied to the manifest content', () => {
    assert.ok(reviewRequest('m2').startsWith(commentMarker('m2')));
    assert.notEqual(commentMarker('m2'), commentMarker('m1'));
});
