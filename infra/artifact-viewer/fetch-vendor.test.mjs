// fetch-vendor.sh — 뷰어 라이브러리를 판·sha256 으로 고정해 data/vendor 에 받는다. 'omk env update' 가 배포마다 부르므로
// ① 이미 고정 판이면 받지 않고 ② 받지 못하거나 내용이 다르면 그 파일은 있던 것을 두고 ③ bootstrap.js 는 그래도 저장소에
// 맞추고 ④ --check 는 받지도 쓰지도 않는다. 네트워크는 쓰지 않는다 — curl 은 PATH 앞에 둔 가짜다.
// 고정 sha256 은 실제 라이브러리 바이트 없이는 맞출 수 없으므로, 동작 시험은 스크립트 사본의 *_SHA256 값만 가짜 내용의
// sha256 으로 바꿔 돌린다(그 밖의 줄은 원본 그대로). 실제 고정 값으로는 받는 주소와 실패 경로를 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SCRIPT = readFileSync(join(HERE, 'fetch-vendor.sh'), 'utf8');
const BOOTSTRAP = join(HERE, 'vendor/bootstrap.js');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const fileSha = (file) => sha256(readFileSync(file));

// 스크립트의 고정 값(NAME="…")과 받는 줄(pinned <파일> "<주소>" "$<SHA 변수>")을 읽는다.
const VARS = Object.fromEntries([...SCRIPT.matchAll(/^([A-Z_]+_(?:VERSION|SHA256))="([^"]*)"/gm)].map((m) => [m[1], m[2]]));
const PINS = [...SCRIPT.matchAll(/^pinned\s+(\S+)\s+"([^"]+)"\s+"\$([A-Z0-9_]+)"\s*$/gm)].map(([, file, template, shaVar]) => ({
  file,
  template,
  shaVar,
  url: template.replace(/\$([A-Z0-9_]+)/g, (_, name) => VARS[name] ?? `<${name} 없음>`),
}));
const fake = (url) => `fake:${url}`;

// curl 대신: 받은 주소를 적고, FAKE_FAIL 이 든 주소는 exit 22, FAKE_WRONG 이 든 주소는 다른 내용, 그 밖은 "fake:<주소>".
function fakeCurlDir() {
  const bin = mkdtempSync(join(tmpdir(), 'viewer-fake-curl-'));
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
out=""; url=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; http*) url="$1" ;; esac; shift; done
echo "$url" >> "$FAKE_CURL_LOG"
if [ -n "\${FAKE_FAIL:-}" ] && [[ "$url" == *"$FAKE_FAIL"* ]]; then exit 22; fi
if [ -n "\${FAKE_WRONG:-}" ] && [[ "$url" == *"$FAKE_WRONG"* ]]; then printf 'wrong' > "$out"; exit 0; fi
printf 'fake:%s' "$url" > "$out"
`);
  chmodSync(join(bin, 'curl'), 0o755);
  return bin;
}

// 스크립트(원본 또는 sha256 을 바꾼 사본)를 가짜 curl 로 돌린다.
function run(scriptPath, dataDir, { args = [], env = {} } = {}) {
  const bin = fakeCurlDir();
  const log = join(bin, 'urls.log');
  try {
    const result = spawnSync('bash', [scriptPath, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ARTIFACT_VIEWER_DATA_DIR: dataDir, FAKE_CURL_LOG: log, ...env },
    });
    return { ...result, urls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [] };
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

// sha256 만 "fake:<주소>" 의 것으로 바꾼 사본 — bootstrap.js 는 사본 옆 vendor/ 에 둔다(스크립트가 $HERE/vendor 에서 읽는다).
function fakePinnedCopy(dir) {
  const shas = Object.fromEntries(PINS.map((p) => [p.shaVar, sha256(fake(p.url))]));
  const text = SCRIPT.replace(/^([A-Z_]+_SHA256)="[0-9a-f]{64}"/gm, (m, name) => (shas[name] ? `${name}="${shas[name]}"` : m));
  mkdirSync(join(dir, 'vendor'), { recursive: true });
  writeFileSync(join(dir, 'fetch-vendor.sh'), text);
  copyFileSync(BOOTSTRAP, join(dir, 'vendor/bootstrap.js'));
  return join(dir, 'fetch-vendor.sh');
}

const snapshot = (dir) => Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
const leftovers = (dir) => readdirSync(dir).filter((f) => f.endsWith('.download'));

function withTmp(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'viewer-vendor-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('bootstrap.js 가 부르는 라이브러리는 전부 정확한 판·sha256 으로 고정돼 있다', () => {
  const loaded = [...readFileSync(BOOTSTRAP, 'utf8').matchAll(/load\("\/vendor\/([^"]+)"\)/g)].map((m) => m[1]);
  assert.deepEqual([...PINS.map((p) => p.file)].sort(), [...new Set(loaded)].sort(), 'bootstrap.js 가 부르는 파일과 고정 목록이 다르다');
  for (const [name, value] of Object.entries(VARS)) {
    assert.match(value, name.endsWith('_VERSION') ? /^\d+\.\d+\.\d+$/ : /^[0-9a-f]{64}$/, `${name}="${value}"`);
  }
  for (const pin of PINS) {
    assert.ok(VARS[pin.shaVar], `${pin.file}: ${pin.shaVar} 가 없다`);
    assert.match(pin.template, /@\$[A-Z_]+_VERSION\//, `${pin.file}: 주소에 고정 판 변수가 없다 — ${pin.template}`);
    assert.match(pin.url, /@\d+\.\d+\.\d+\//, `${pin.file}: ${pin.url}`);
  }
  assert.equal(new Set(PINS.map((p) => p.shaVar)).size, PINS.length, '파일마다 sha256 이 따로 있어야 한다');
  const react = PINS.find((p) => p.file === 'react.production.min.js').url.match(/@(\d+\.\d+\.\d+)\//)[1];
  const reactDom = PINS.find((p) => p.file === 'react-dom.production.min.js').url.match(/@(\d+\.\d+\.\d+)\//)[1];
  assert.equal(reactDom, react, 'react·react-dom 은 같은 판이어야 한다');
  // 확인 없이 받는 길이 없어야 한다 — curl 은 pinned() 안의 한 곳뿐이다.
  const curls = SCRIPT.split('\n').filter((line) => !/^\s*#/.test(line) && /\bcurl\s/.test(line));
  assert.equal(curls.length, 1, curls.join('\n'));
});

test('실제 고정 값: 고정한 주소에서만 받고, 내용이 다르면 있던 파일을 두고 실패하되 bootstrap.js 는 맞춘다', () => withTmp((data) => {
  const vendor = join(data, 'vendor');
  mkdirSync(vendor);
  writeFileSync(join(vendor, 'mermaid.min.js'), 'old mermaid');
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');

  const r = run(join(HERE, 'fetch-vendor.sh'), data);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.deepEqual(r.urls, PINS.map((p) => p.url));
  for (const pin of PINS) assert.match(r.stderr, new RegExp(`${pin.file.replace(/\./g, '\\.')} 의 sha256 이 다릅니다`));
  assert.match(r.stderr, /vendor 준비 실패/);
  assert.equal(readFileSync(join(vendor, 'mermaid.min.js'), 'utf8'), 'old mermaid', '있던 mermaid.min.js 를 덮었다');
  assert.equal(fileSha(join(vendor, 'bootstrap.js')), fileSha(BOOTSTRAP), '라이브러리 실패로 bootstrap.js 를 맞추지 않았다');
  assert.deepEqual(readdirSync(vendor).sort(), ['bootstrap.js', 'mermaid.min.js'], '확인하지 못한 파일이 생겼다');
}));

test('이미 고정 판이면 받지 않고, --check 는 받지도 쓰지도 않는다', () => withTmp((dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  const vendor = join(data, 'vendor');

  const first = run(script, data);
  assert.equal(first.status, 0, first.stderr);
  assert.deepEqual(first.urls, PINS.map((p) => p.url));
  for (const pin of PINS) assert.equal(readFileSync(join(vendor, pin.file), 'utf8'), fake(pin.url));
  assert.equal(fileSha(join(vendor, 'bootstrap.js')), fileSha(BOOTSTRAP));
  assert.match(first.stdout, new RegExp(`받음 ${PINS.length} · 그대로 0`));

  const second = run(script, data);
  assert.equal(second.status, 0, second.stderr);
  assert.deepEqual(second.urls, [], '고정 판이 그대로인데 다시 받았다');
  assert.match(second.stdout, new RegExp(`받음 0 · 그대로 ${PINS.length}`));

  const before = snapshot(vendor);
  const check = run(script, data, { args: ['--check'] });
  assert.equal(check.status, 0, check.stderr);
  assert.deepEqual(check.urls, []);
  assert.deepEqual(snapshot(vendor), before);

  // 한 파일이 바뀌었으면 --check 는 알리기만 하고, 그냥 돌리면 그 파일만 다시 받는다.
  const babel = PINS.find((p) => p.file === 'babel.min.js');
  writeFileSync(join(vendor, 'babel.min.js'), 'tampered');
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');
  const drift = run(script, data, { args: ['--check'] });
  assert.equal(drift.status, 1);
  assert.deepEqual(drift.urls, []);
  assert.match(drift.stderr, /babel\.min\.js 이 고정 판이 아닙니다/);
  assert.match(drift.stderr, /bootstrap\.js 가 저장소의 것과 다릅니다/);
  assert.equal(readFileSync(join(vendor, 'babel.min.js'), 'utf8'), 'tampered', '--check 가 파일을 고쳤다');

  const repair = run(script, data);
  assert.equal(repair.status, 0, repair.stderr);
  assert.deepEqual(repair.urls, [babel.url]);
  assert.equal(readFileSync(join(vendor, 'babel.min.js'), 'utf8'), fake(babel.url));
  assert.equal(fileSha(join(vendor, 'bootstrap.js')), fileSha(BOOTSTRAP));
}));

test('받지 못하거나 내용이 다른 파일만 있던 것을 두고, 나머지와 bootstrap.js 는 맞춘 뒤 실패한다', () => withTmp((dir) => {
  const script = fakePinnedCopy(join(dir, 'av'));
  const data = join(dir, 'data');
  const vendor = join(data, 'vendor');
  mkdirSync(vendor, { recursive: true });
  for (const pin of PINS) writeFileSync(join(vendor, pin.file), `old:${pin.file}`);
  writeFileSync(join(vendor, 'bootstrap.js'), 'old bootstrap');

  const r = run(script, data, { env: { FAKE_FAIL: '@babel/standalone@', FAKE_WRONG: 'mermaid@' } });
  assert.equal(r.status, 1, r.stdout);
  assert.deepEqual(r.urls, PINS.map((p) => p.url), '한 파일이 실패해도 나머지를 계속 받아야 한다');
  assert.match(r.stderr, /babel\.min\.js 을 받지 못했습니다/);
  assert.match(r.stderr, /mermaid\.min\.js 의 sha256 이 다릅니다/);
  assert.match(r.stderr, /vendor 준비 실패: mermaid\.min\.js babel\.min\.js/);
  for (const pin of PINS) {
    const kept = pin.file === 'babel.min.js' || pin.file === 'mermaid.min.js';
    assert.equal(readFileSync(join(vendor, pin.file), 'utf8'), kept ? `old:${pin.file}` : fake(pin.url), pin.file);
  }
  assert.equal(fileSha(join(vendor, 'bootstrap.js')), fileSha(BOOTSTRAP));
  assert.deepEqual(leftovers(vendor), [], '받다 만 파일이 남았다');
}));
