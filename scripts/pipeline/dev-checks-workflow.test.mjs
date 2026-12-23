import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../../.github/workflows/dev-checks.yml', import.meta.url), 'utf8');

// 승격은 고정한 dev 커밋의 Dev checks 결과를 요구한다 — 뒤의 병합이 앞 커밋의 실행을 취소하면 승격이 다시 밀린다.
test('every merged dev commit gets its own uncancelled Dev checks run', () => {
    assert.match(text, /^name: Dev checks$/m);
    // 상황판(monitor)이 잡 이름으로 결과를 찾는다 — 바꾸면 monitor.config.json 의 github.checks.dev 도 바꿔야 한다.
    assert.match(text, /^\s{4}name: Dev checks \(merged dev\)$/m);
    assert.match(text, /^on:\n\s+push:\n\s+branches: \[dev\]$/m);
    assert.doesNotMatch(text, /pull_request|cancel-in-progress: true/);
    assert.match(text, /^\s{2}group: dev-checks-\$\{\{ github\.sha \}\}$/m);
    assert.match(text, /npm run test:dev -- "\$TESTED_SHA"/);
    assert.match(text, /^\s+TESTED_SHA: \$\{\{ github\.sha \}\}$/m);
    assert.match(text, /fetch-depth: 0/); // origin/main 과의 공통 조상이 필요하다
    assert.match(text, /if: always\(\)[\s\S]*path: logs\/dev-checks\.json/); // 실패한 실행의 근거도 남긴다
});
