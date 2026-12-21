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
    assert.match(macos, /push:\s*\n\s+branches: \[main, dev\]/);
    assert.match(macos, /runs-on: macos-latest/);
});

// 병합은 다른 검사(iOS·openmake-code)의 통과를 기다린다. 그 검사가 CI 보다 늦게 끝나도 다시 불려야 멈추지 않는다.
test('auto-merge and promote re-evaluate when any gating workflow completes', () => {
    const names = ['ci.yml', 'ci-macos.yml', 'ios.yml', 'openmake-code.yml'].map(file => /^name: (.+)$/m.exec(read(file))[1].trim());
    for (const file of ['auto-merge.yml', 'promote.yml']) {
        const listed = /workflow_run:[\s\S]*?workflows: \[([^\]]+)\]/.exec(read(file))[1].split(',').map(s => s.trim());
        assert.deepEqual(listed.sort(), [...names].sort(), file);
    }
});

// apps/openmake-code 는 동결 사본이다(개발은 openmake/openmake_code, 2026-12-22). fixture·openapi.v1.json 만 바꾼 PR 이
// 더 따라가지 않는 사본의 Rust 검사(cargo deny 의 새 권고 등)에 막히지 않도록, 그 폴더와 워크플로 자신이 바뀔 때만 돈다.
test('openmake-code runs only when the frozen Rust copy or the workflow itself changes', () => {
    const workflow = read('openmake-code.yml');
    for (const event of ['push', 'pull_request']) {
        const block = new RegExp(`^  ${event}:\\n    branches: \\[main, dev\\]\\n    paths:\\n((?:      - .+\\n)+)`, 'm').exec(workflow);
        assert.ok(block, event);
        const paths = block[1].split('\n').filter(Boolean).map(line => /^      - '([^']+)'$/.exec(line)?.[1] ?? line);
        assert.deepEqual(paths, ['apps/openmake-code/**', '.github/workflows/openmake-code.yml'], event);
    }
    const triggers = /^on:\n((?: {2}.*\n|\n)+)/m.exec(workflow)?.[1] ?? '';
    assert.deepEqual([...triggers.matchAll(/^ {2}(\w+):/gm)].map(m => m[1]), ['push', 'pull_request']);
});
