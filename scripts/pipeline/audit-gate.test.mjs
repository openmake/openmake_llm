import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';

const RELEASE_DIRECTORY = 'scripts/pipeline/release-please';
const ADVISORY = 'GHSA-xxxx-yyyy-zzzz';

function runGate(t, releaseReport, advisories = []) {
    const root = mkdtempSync(join(tmpdir(), 'pipeline-audit-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, RELEASE_DIRECTORY), { recursive: true });
    copyFileSync(new URL('../audit-gate.cjs', import.meta.url), join(root, 'scripts', 'audit-gate.cjs'));
    writeFileSync(join(root, '.audit-allowlist.json'), JSON.stringify({ advisories }));
    const calls = join(root, 'calls');
    writeFileSync(join(root, 'npm'), `#!${process.execPath}
        const fs = require('node:fs');
        const path = require('node:path');
        const root = path.dirname(fs.realpathSync(process.argv[1]));
        const directory = path.relative(root, process.cwd());
        fs.appendFileSync(path.join(root, 'calls'), JSON.stringify([directory, ...process.argv.slice(2)]) + '\\n');
        const report = directory ? ${JSON.stringify(releaseReport)} : { vulnerabilities: {} };
        console.log(JSON.stringify(report));
        if (directory) process.exitCode = 1;
    `, { mode: 0o755 });
    const result = spawnSync(process.execPath, ['scripts/audit-gate.cjs'], {
        cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${root}${delimiter}${process.env.PATH}` },
    });
    const expectedArgs = ['audit', '--omit=dev', '--json'];
    return { result, calls: readFileSync(calls, 'utf8').trim().split('\n').map(line => JSON.parse(line)), expectedArgs };
}

const highReport = { vulnerabilities: {
    example: { via: [{ severity: 'high', name: 'example', url: `https://github.com/advisories/${ADVISORY}` }] },
} };

test('audit fails for a high advisory found only in the release runtime', t => {
    const { result, calls, expectedArgs } = runGate(t, highReport);
    assert.equal(result.status, 1);
    assert.deepEqual(calls, [['', ...expectedArgs], [RELEASE_DIRECTORY, ...expectedArgs]]);
    assert.match(result.stdout, new RegExp(`새 high 권고: ${ADVISORY}`));
});

test('audit applies the shared allowlist to the release runtime', t => {
    const { result } = runGate(t, highReport, [{ id: ADVISORY, reason: 'fixture', expires: '2099-01-01' }]);
    assert.equal(result.status, 0);
    assert.match(result.stdout, new RegExp(`허용.*${ADVISORY}`));
    assert.doesNotMatch(result.stdout, /해소돼 지워도 되는 허용 항목/);
});

test('audit treats an npm registry error response as a failed check', t => {
    const { result } = runGate(t, { error: { code: 'E503' } });
    assert.equal(result.status, 1);
    assert.ok(result.stderr.includes(`실행 실패 (${RELEASE_DIRECTORY})`));
});
