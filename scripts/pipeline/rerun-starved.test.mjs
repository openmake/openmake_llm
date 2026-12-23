import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { headChecksFailed, neverStarted, onlyOptionalUnfinished } from './github.mjs';
import { rerunStarved } from './rerun-starved.mjs';

const starved = [{ conclusion: 'cancelled', steps: [] }];
const cases = {
    'no runner was ever assigned': [starved, true],
    'one job passed, the other got no runner': [[{ conclusion: 'success', steps: [{}] }, ...starved], true],
    'a test really failed': [[{ conclusion: 'failure', steps: [{}] }], false],
    'a real failure next to a starved job': [[{ conclusion: 'failure', steps: [{}] }, ...starved], false],
    'cancelled while running': [[{ conclusion: 'cancelled', steps: [{}] }], false],
    'everything passed': [[{ conclusion: 'success', steps: [{}] }], false],
    'no jobs could be read': [[], false],
    'the answer was not a list': [undefined, false],
};

test('only jobs GitHub gave up on without a runner count as never started', () => {
    for (const [name, [jobs, expected]] of Object.entries(cases)) {
        assert.equal(neverStarted(jobs), expected, name);
    }
});

test('a starved run is run again; a real failure is left for people', () => {
    for (const [name, [jobs, expected]] of Object.entries(cases)) {
        const calls = [];
        const did = rerunStarved(args => {
            calls.push(args);
            return args.includes('POST') ? '' : JSON.stringify({ jobs });
        }, 'o/r', '42');
        assert.equal(did, expected, name);
        assert.deepEqual(calls.filter(args => args.includes('POST')), expected ? [['api', '--method', 'POST', 'repos/o/r/actions/runs/42/rerun-failed-jobs']] : [], name);
    }
});

// 러너를 못 받은 iOS 는 실패가 아니라 아직 안 돈 것이다 — 멀쩡한 승격을 닫지 않는다. 그러나 통과한 것도 아니므로 병합하지 않는다.
test('a starved required check neither fails a promotion nor lets it merge', () => {
    const runs = { workflow_runs: [{ id: 1, head_sha: 'a', path: '.github/workflows/ios.yml', event: 'pull_request', conclusion: 'failure' }] };
    assert.equal(headChecksFailed(runs, 'a', () => starved), false);
    assert.equal(onlyOptionalUnfinished(runs, 'a', () => starved), false);
    assert.equal(headChecksFailed(runs, 'a', () => [{ conclusion: 'failure', steps: [{}] }]), true);
});

test('the workflow runs trusted code, only for our own failed iOS runs, a bounded number of times', () => {
    const text = readFileSync(new URL('../../.github/workflows/rerun-starved-ios.yml', import.meta.url), 'utf8');
    assert.match(text, /workflow_run:\s*\n\s+workflows: \[iOS\]\s*\n\s+types: \[completed\]/);
    const condition = /^\s{4}if: (.+)$/m.exec(text)[1];
    assert.match(condition, /workflow_run\.conclusion == 'failure'/);
    assert.match(condition, /workflow_run\.head_repository\.full_name == github\.repository/);
    assert.match(condition, /workflow_run\.run_attempt < \d+/);
    assert.match(text, /permissions:\n {2}actions: write\n {2}contents: read\n/);
    assert.match(text, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    assert.doesNotMatch(text, /secrets\./);
});
