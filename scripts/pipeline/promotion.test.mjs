import test from 'node:test';
import assert from 'node:assert/strict';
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
    const candidate = { sha: X, draft: false, failed: false, devCheck: 'passed', metadataOnly: true };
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
