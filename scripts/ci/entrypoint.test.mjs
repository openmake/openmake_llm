import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isEntrypoint } from './entrypoint.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const HELPER = path.join(ROOT, 'scripts/ci/entrypoint.mjs');

test('직접 실행을 경로 모양과 무관하게 알아본다 — 실제 경로·링크 폴더·링크 파일', (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'entrypoint-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    mkdirSync(path.join(dir, 'real'));
    const script = path.join(dir, 'real/run.mjs');
    writeFileSync(script, `import { isEntrypoint } from ${JSON.stringify(pathToFileURL(HELPER).href)};\nconsole.log(isEntrypoint(import.meta.url));\n`);
    symlinkSync(path.join(dir, 'real'), path.join(dir, 'linked'));
    symlinkSync(script, path.join(dir, 'linked.mjs'));
    const run = (...args) => spawnSync(process.execPath, args, { cwd: dir, encoding: 'utf8' }).stdout.trim();
    assert.equal(run(script), 'true');
    assert.equal(run('real/run.mjs'), 'true');
    assert.equal(run(path.join(dir, 'linked/run.mjs')), 'true');
    assert.equal(run(path.join(dir, 'linked.mjs')), 'true');
    writeFileSync(path.join(dir, 'importer.mjs'), "import './real/run.mjs';\n");
    assert.equal(run(path.join(dir, 'importer.mjs')), 'false', 'import 된 모듈은 실행되지 않는다');
});

test('부른 경로가 없거나 다른 파일이면 false', () => {
    const url = pathToFileURL(HELPER).href;
    assert.equal(isEntrypoint(url, HELPER), true);
    assert.equal(isEntrypoint(url, path.join(ROOT, 'package.json')), false);
    assert.equal(isEntrypoint(url, path.join(ROOT, 'no-such-file.mjs')), false);
    assert.equal(isEntrypoint(url, ''), false);
});

test('진입 판정은 entrypoint.mjs 한 곳 — scripts 의 다른 모듈은 argv[1] 을 직접 비교하지 않는다', () => {
    const own = readdirSync(path.join(ROOT, 'scripts'), { recursive: true })
        .map(String)
        .filter(f => f.endsWith('.mjs') && !f.endsWith('.test.mjs') && f !== path.join('ci', 'entrypoint.mjs') && !f.includes('node_modules'))
        .filter(f => /process\.argv\[1\]/.test(readFileSync(path.join(ROOT, 'scripts', f), 'utf8')));
    assert.deepEqual(own, []);
});
