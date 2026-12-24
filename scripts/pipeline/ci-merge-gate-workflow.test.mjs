import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(new URL(`../../.github/workflows/${file}`, import.meta.url), 'utf8');

// 자동 병합은 CI 워크플로의 완료 이벤트를 기다린다. 필수가 아닌 macOS 잡이 같은 워크플로에
// 남아 큐에서 멈추면 CI Gate 가 통과해도 완료 이벤트가 오지 않아 PR 이 병합 대기에 갇힌다.
test('CI workflow ends with the required gate; macOS fixtures run in a separate workflow', () => {
    const ci = read('ci.yml');
    assert.doesNotMatch(ci, /^\s{2}mac-host-repair:\s*$/m, 'CI must not wait on the optional macOS job');
    assert.doesNotMatch(ci, /macOS host repair fixtures/, 'CI must not wait on the optional macOS job');

    const macos = read('ci-macos.yml');
    assert.match(macos, /macOS host repair fixtures/);
    assert.match(macos, /pull_request:\s*\n\s+branches: \[main, dev\]/);
    assert.match(macos, /runs-on: macos-latest/);
});

// 병합은 다른 검사(iOS)의 통과를 기다린다. 그 검사가 CI 보다 늦게 끝나도 다시 불려야 멈추지 않는다.
test('auto-merge and promote re-evaluate when any gating workflow completes', () => {
    const nameOf = file => /^name: (.+)$/m.exec(read(file))[1].trim();
    const gating = ['ci.yml', 'ci-macos.yml', 'ios.yml'].map(nameOf);
    const triggers = file => {
        const [, workflows, types] = /workflow_run:[\s\S]*?workflows: \[([^\]]+)\]\s*\n\s+types: \[([^\]]+)\]/.exec(read(file));
        return [workflows, types].map(list => list.split(',').map(s => s.trim()).sort());
    };
    // 사람이 Ring 0 검토 라벨을 붙인 것도 신호로 받는다 — CI 는 이미 끝나 있어 다른 완료 이벤트가 오지 않는다.
    assert.deepEqual(triggers('auto-merge.yml'), [[...gating, nameOf('ring0-review.yml')].sort(), ['completed']]);
    // 승격은 고정한 dev 커밋의 Dev checks 도 기다리고, 그 검사가 시작할 때 후보를 만든다.
    assert.deepEqual(triggers('promote.yml'), [[...gating, nameOf('dev-checks.yml')].sort(), ['completed', 'requested']]);
});

// 실패한 후보를 바꾸려면 실패로도 깨어나야 하고, 이벤트를 놓쳐도 이어져야 한다.
test('promote wakes on failures and on a schedule, and only for dev checks, main or promotion branches', () => {
    const text = read('promote.yml');
    const condition = /^\s{4}if: (.+)$/m.exec(text)[1];
    assert.doesNotMatch(condition, /conclusion/);
    assert.match(condition, /github\.event_name != 'workflow_run'/);
    assert.match(condition, /workflow_run\.name == 'Dev checks'/);
    assert.match(condition, /startsWith\(github\.event\.workflow_run\.head_branch, 'promote\/'\)/);
    // main 이 움직이면(릴리스 병합 등) 다시 판단한다 — 예약 실행은 GitHub 사정으로 몇 시간씩 늦어 기댈 수 없다.
    assert.match(condition, /workflow_run\.head_branch == 'main'/);
    assert.match(text, /^\s+schedule:\n\s+- cron: '7,22,37,52 \* \* \* \*'$/m);
    assert.match(text, /^\s+workflow_dispatch:$/m);
});

// PR 은 최신 기준(strict) CI 를 지나 dev 에 들어가므로 dev push 에서 같은 검사를 되풀이하지 않는다.
// 승격 PR 이 main 에 들어가기 전에 공통 검사를 모두 다시 돈다.
test('shared gates run on PRs and main only; merged dev keeps just Dev checks', () => {
    for (const file of ['ci.yml', 'ci-macos.yml', 'ios.yml']) {
        assert.match(read(file), /push:\s*\n\s+branches: \[main\]/, file);
        assert.match(read(file), /pull_request:\s*\n\s+branches: \[main, dev\]/, file);
    }
    assert.doesNotMatch(read('ci.yml'), /npm run test:dev/);
    assert.match(read('dev-checks.yml'), /npm run test:dev/);
});
