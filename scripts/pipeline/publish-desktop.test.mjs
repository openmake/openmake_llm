// 게시 스크립트 두 개(scripts/publish-desktop.sh·publish-desktop-windows.sh) — 자기 블록만 바꾸고 다른 블록은 남긴다.
// 임시 DESKTOP_UPDATE_DIR 에 실제 스크립트를 돈다(bash·node·shasum 만 쓴다).
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MAC_SCRIPT = path.join(ROOT, 'scripts/publish-desktop.sh');
const WIN_SCRIPT = path.join(ROOT, 'scripts/publish-desktop-windows.sh');

const NATIVE = { version: '0.4.3', file: 'OpenMake-Companion-0.4.3-arm64.dmg', sha256: 'a'.repeat(64) };
const MACOS = { version: '0.5.0', file: 'OpenMake-Code-0.5.0-arm64.dmg', sha256: 'b'.repeat(64) };
const WINDOWS = { version: '0.1.0', file: 'OpenMake-Companion-Setup-0.1.0.exe', sha256: 'c'.repeat(64) };
const FUTURE = { anything: 'kept' };

function setup(t) {
    const root = mkdtempSync(path.join(tmpdir(), 'publish-desktop-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'updates'), latest = path.join(dir, 'latest.json');
    /** 게시할 파일을 만든다 → { path, sha256 } */
    const artifact = (name, body = `bytes of ${name}`) => {
        const file = path.join(root, name);
        writeFileSync(file, body);
        return { path: file, sha256: createHash('sha256').update(body).digest('hex') };
    };
    const run = (script, ...args) => spawnSync('bash', [script, ...args], { env: { ...process.env, DESKTOP_UPDATE_DIR: dir }, encoding: 'utf8' });
    const setManifest = (value) => {
        spawnSync('mkdir', ['-p', dir]);
        writeFileSync(latest, typeof value === 'string' ? value : JSON.stringify(value));
    };
    /** 설치 파일 옆의 SIGNATURES.json — openmake_code tools/release.mjs sign 이 쓰는 꼴. */
    const sign = (value) => writeFileSync(path.join(root, 'SIGNATURES.json'), typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`);
    const manifest = () => JSON.parse(readFileSync(latest, 'utf8'));
    return { dir, latest, artifact, run, setManifest, sign, manifest };
}

test('Companion dmg → native 만 바뀌고 macos·windows·모르는 객체 블록이 그대로다', (t) => {
    const s = setup(t);
    s.setManifest({ native: NATIVE, macos: MACOS, windows: WINDOWS, future: FUTURE });
    const dmg = s.artifact('OpenMake-Companion-0.4.4-arm64.dmg');
    const r = s.run(MAC_SCRIPT, dmg.path);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /게시됨\(native\)/);
    assert.deepEqual(s.manifest(), {
        native: { version: '0.4.4', file: 'OpenMake-Companion-0.4.4-arm64.dmg', sha256: dmg.sha256 },
        macos: MACOS, windows: WINDOWS, future: FUTURE,
    });
    assert.ok(existsSync(path.join(s.dir, 'OpenMake-Companion-0.4.4-arm64.dmg')));
});

test('OpenMake Code dmg → macos 만 바뀌고 native·windows 가 그대로다 — 버전은 파일명, sha256 은 내용', (t) => {
    const s = setup(t);
    s.setManifest({ native: NATIVE, windows: WINDOWS });
    const dmg = s.artifact('OpenMake-Code-0.5.1-arm64.dmg');
    const r = s.run(MAC_SCRIPT, dmg.path);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /게시됨\(macos\)/);
    assert.deepEqual(s.manifest(), {
        native: NATIVE, windows: WINDOWS,
        macos: { version: '0.5.1', file: 'OpenMake-Code-0.5.1-arm64.dmg', sha256: dmg.sha256 },
    });
});

test('Windows 설치 파일 → windows 만 바뀌고 native·macos·모르는 객체 블록이 그대로다', (t) => {
    const s = setup(t);
    s.setManifest({ native: NATIVE, macos: MACOS, windows: WINDOWS, future: FUTURE });
    const exe = s.artifact('OpenMake-Companion-Setup-0.1.1.exe');
    const r = s.run(WIN_SCRIPT, exe.path);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(s.manifest(), {
        native: NATIVE, macos: MACOS, future: FUTURE,
        windows: { version: '0.1.1', file: 'OpenMake-Companion-Setup-0.1.1.exe', sha256: exe.sha256 },
    });
});

test('구 Electron 최상위 필드(객체가 아닌 값)는 두 스크립트 모두 게시 뒤 사라진다', (t) => {
    const s = setup(t);
    const electron = { version: '1.10.0', file: 'OpenMake-1.10.0-arm64.dmg', sha256: 'e'.repeat(64) };
    s.setManifest({ ...electron, native: NATIVE, macos: MACOS });
    assert.equal(s.run(MAC_SCRIPT, s.artifact('OpenMake-Code-0.5.1-arm64.dmg').path).status, 0);
    assert.deepEqual(Object.keys(s.manifest()).sort(), ['macos', 'native']);
    s.setManifest({ ...electron, native: NATIVE });
    assert.equal(s.run(WIN_SCRIPT, s.artifact('OpenMake-Companion-Setup-0.1.1.exe').path).status, 0);
    assert.deepEqual(Object.keys(s.manifest()).sort(), ['native', 'windows']);
});

test('접두가 다른 dmg 는 종료 코드 1, latest.json 바이트 그대로', (t) => {
    const s = setup(t);
    const before = JSON.stringify({ native: NATIVE, macos: MACOS }) + '\n';
    s.setManifest(before);
    for (const name of ['OpenMake-1.10.0-arm64.dmg', 'OpenMake-Codex-0.5.0-arm64.dmg', 'Other-0.5.0-arm64.dmg']) {
        const r = s.run(MAC_SCRIPT, s.artifact(name).path);
        assert.equal(r.status, 1, name);
        assert.equal(readFileSync(s.latest, 'utf8'), before, name);
        assert.ok(!existsSync(path.join(s.dir, name)), name);
    }
});

test('매니페스트가 없던 폴더의 첫 게시 — 세 경로 각각 자기 블록 하나만 쓴다', (t) => {
    const cases = [
        [MAC_SCRIPT, 'OpenMake-Companion-0.4.4-arm64.dmg', 'native', '0.4.4'],
        [MAC_SCRIPT, 'OpenMake-Code-0.5.0-arm64.dmg', 'macos', '0.5.0'],
        [WIN_SCRIPT, 'OpenMake-Companion-Setup-0.1.0.exe', 'windows', '0.1.0'],
    ];
    for (const [script, name, block, version] of cases) {
        const s = setup(t);
        const file = s.artifact(name);
        const r = s.run(script, file.path);
        assert.equal(r.status, 0, `${name}: ${r.stdout}${r.stderr}`);
        assert.deepEqual(s.manifest(), { [block]: { version, file: name, sha256: file.sha256 } }, name);
    }
});

// 앱은 openmake/openmake_code 가 만든다 — 체크아웃에 옛 빌드 산출물이 남아 있어도 스스로 골라 게시하지 않는다.
test('파일을 넘기지 않으면 사용법을 알리고 1 — 옛 빌드 폴더의 파일을 게시하지 않는다', (t) => {
    const root = mkdtempSync(path.join(tmpdir(), 'publish-desktop-noarg-'));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = path.join(root, 'updates');
    const cases = [
        [MAC_SCRIPT, 'apps/desktop-native/dist', 'OpenMake-Code-0.5.1-arm64.dmg'],
        [WIN_SCRIPT, 'apps/desktop-windows/release', 'OpenMake-Companion-Setup-0.1.1.exe'],
    ];
    for (const [script, folder, name] of cases) {
        spawnSync('mkdir', ['-p', path.join(root, folder), path.join(root, 'scripts')]);
        writeFileSync(path.join(root, folder, name), `bytes of ${name}`);
        const copy = path.join(root, 'scripts', path.basename(script));
        writeFileSync(copy, readFileSync(script));
        const r = spawnSync('bash', [copy], { env: { ...process.env, DESKTOP_UPDATE_DIR: dir }, encoding: 'utf8' });
        assert.equal(r.status, 1, r.stdout + r.stderr);
        assert.match(r.stdout, /사용법: bash scripts\/publish-desktop/);
        assert.ok(!existsSync(dir), name);
    }
});

const SIGNED_CASES = [
    [MAC_SCRIPT, 'OpenMake-Code-0.9.0-arm64.dmg', 'macos'],
    [WIN_SCRIPT, 'OpenMake-Companion-Setup-0.9.0.exe', 'windows'],
];
const entryOf = (file, os) => ({ version: '0.9.0', os, sha256: file.sha256, size: statSync(file.path).size, signatures: ['0a'.repeat(64), 'bc'.repeat(64)] });

test('옆에 SIGNATURES.json 이 있으면 자기 항목의 size·signatures 를 블록에 싣는다', (t) => {
    for (const [script, name, block] of SIGNED_CASES) {
        const s = setup(t);
        const file = s.artifact(name), entry = entryOf(file, block);
        s.setManifest({ native: NATIVE });
        s.sign({ 'openmake-code-0.9.0-macos-arm64': { ...entry, size: 1 }, [name]: entry });
        const r = s.run(script, file.path);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.doesNotMatch(r.stdout + r.stderr, /서명 없음/);
        assert.deepEqual(s.manifest(), {
            native: NATIVE,
            [block]: { version: '0.9.0', file: name, sha256: file.sha256, size: entry.size, signatures: entry.signatures },
        });
    }
});

test('0.9.0 까지는 SIGNATURES.json 이 없으면 서명 없음을 알리고 게시한다 — 전 판의 서명은 남지 않는다', (t) => {
    for (const [script, name, block] of SIGNED_CASES) {
        const s = setup(t);
        const file = s.artifact(name);
        s.setManifest({ [block]: { version: '0.8.0', file: 'old', sha256: 'a'.repeat(64), size: 3, signatures: ['0a'.repeat(64)] } });
        const r = s.run(script, file.path);
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stderr, /서명 없음/);
        assert.deepEqual(s.manifest(), { [block]: { version: '0.9.0', file: name, sha256: file.sha256 } });
    }
});

test('SIGNATURES.json 이 이 파일과 맞지 않으면 1 — latest.json 도 게시 폴더도 그대로다', (t) => {
    const before = JSON.stringify({ native: NATIVE }) + '\n';
    for (const [script, name, block] of SIGNED_CASES) {
        const s = setup(t);
        const file = s.artifact(name), entry = entryOf(file, block);
        s.setManifest(before);
        const missing = {
            '항목 없음': { 'other.dmg': entry },
            '서명 빈 배열': { [name]: { ...entry, signatures: [] } },
            'signatures 없음': { [name]: { ...entry, signatures: undefined } },
            'null': 'null',
        };
        const mismatched = {
            'sha256 다름': { [name]: { ...entry, sha256: 'f'.repeat(64) } },
            'version 다름': { [name]: { ...entry, version: '0.8.9' } },
            'size 다름': { [name]: { ...entry, size: entry.size + 1 } },
            '서명 꼴 틀림': { [name]: { ...entry, signatures: ['xyz'] } },
            'JSON 아님': '{',
        };
        // --allow-unsigned 는 없는 서명만 넘긴다 — 있는 서명이 이 파일과 다르면 플래그가 있어도 멈춘다
        const runs = [
            ...Object.entries({ ...missing, ...mismatched }).map(([why, value]) => [why, value, []]),
            ...Object.entries(mismatched).map(([why, value]) => [`${why}(--allow-unsigned)`, value, ['--allow-unsigned']]),
        ];
        for (const [why, value, flags] of runs) {
            s.sign(value);
            const r = s.run(script, ...flags, file.path);
            assert.equal(r.status, 1, `${name} ${why}: ${r.stdout}${r.stderr}`);
            assert.match(r.stderr, /게시하지 않았습니다/, why);
            assert.equal(readFileSync(s.latest, 'utf8'), before, why);
            assert.ok(!existsSync(path.join(s.dir, name)), why);
        }
    }
});

// 0.9.0 보다 높은 앱에는 공개 키가 들어 있다 — 서명 없이 게시하면 그 앱에 업데이트가 닿지 않는다.
const unsignedCase = (version) => [
    [MAC_SCRIPT, `OpenMake-Code-${version}-arm64.dmg`, 'macos'],
    [WIN_SCRIPT, `OpenMake-Companion-Setup-${version}.exe`, 'windows'],
];

test('0.9.0 보다 높은 판은 SIGNATURES.json 이 없으면 1 — latest.json 도 게시 폴더도 그대로다', (t) => {
    const before = JSON.stringify({ native: NATIVE }) + '\n';
    // 0.10.0 은 글자로 견주면 0.9.0 보다 낮다. 판을 읽을 수 없는 이름(0.9.0-rc 같은 exe)도 서명이 필요한 쪽으로 본다
    for (const [script, name] of ['0.9.1', '0.10.0', '1.0.0', '0.9.0.1'].flatMap(unsignedCase).concat([[WIN_SCRIPT, 'OpenMake-Companion-Setup-0.9.0-rc.exe']])) {
        const s = setup(t);
        s.setManifest(before);
        const r = s.run(script, s.artifact(name).path);
        assert.equal(r.status, 1, `${name}: ${r.stdout}${r.stderr}`);
        assert.match(r.stderr, /게시하지 않았습니다.*--allow-unsigned/, name);
        assert.equal(readFileSync(s.latest, 'utf8'), before, name);
        assert.ok(!existsSync(path.join(s.dir, name)), name);
    }
});

test('--allow-unsigned 를 앞에 붙이면 서명이 없어도 알리고 게시한다', (t) => {
    for (const [script, name, block] of unsignedCase('0.9.1')) {
        for (const signatures of [undefined, { 'other.dmg': {} }, 'empty']) {
            const s = setup(t);
            const file = s.artifact(name);
            if (signatures === 'empty') s.sign({ [name]: { ...entryOf(file, block), version: '0.9.1', signatures: [] } });
            else if (signatures) s.sign(signatures);
            const r = s.run(script, '--allow-unsigned', file.path);
            assert.equal(r.status, 0, r.stdout + r.stderr);
            assert.match(r.stderr, /서명 없음/);
            assert.deepEqual(s.manifest(), { [block]: { version: '0.9.1', file: name, sha256: file.sha256 } });
        }
    }
});

test('0.9.0 보다 높은 판도 서명이 있으면 플래그 없이 게시한다. 플래그를 붙여도 있는 서명은 싣는다', (t) => {
    for (const [script, name, block] of unsignedCase('0.10.0')) {
        for (const flags of [[], ['--allow-unsigned']]) {
            const s = setup(t);
            const file = s.artifact(name), entry = { ...entryOf(file, block), version: '0.10.0' };
            s.sign({ [name]: entry });
            const r = s.run(script, ...flags, file.path);
            assert.equal(r.status, 0, r.stdout + r.stderr);
            assert.deepEqual(s.manifest()[block].signatures, entry.signatures);
        }
    }
});

test('플래그만 주거나 모르는 플래그를 주면 사용법을 알리고 1', (t) => {
    for (const [script, name] of unsignedCase('0.9.1')) {
        const s = setup(t);
        const file = s.artifact(name);
        for (const args of [['--allow-unsigned'], ['--unsigned', file.path], [file.path, '--allow-unsigned']]) {
            const r = s.run(script, ...args);
            assert.equal(r.status, 1, args.join(' '));
            assert.match(r.stdout, /사용법: .*\[--allow-unsigned\]/);
            assert.ok(!existsSync(s.dir), args.join(' '));
        }
    }
});
