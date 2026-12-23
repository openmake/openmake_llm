// Plain http:// to a server outside this PC is refused before any request is sent (run `npm run build --workspace=@openmake/cli` first).
// HOME points into a temporary directory; the hosts are under `.invalid`, which never resolves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
const REFUSED = /암호화되지 않은 http:\/\//;
const REMOTE = 'http://bridge.invalid:52416';

function home(t, serverUrl) {
  const dir = mkdtempSync(join(tmpdir(), 'omk-cli-http-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  if (serverUrl) {
    mkdirSync(join(dir, '.openmake'));
    writeFileSync(join(dir, '.openmake/config.json'), JSON.stringify({ serverUrl, apiKey: 'omk_live_fixture' }));
  }
  return dir;
}
const run = (dir, args, { env = {}, input = '' } = {}) => {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, ...env }, input, encoding: 'utf8', timeout: 30000 });
  return { code: r.status, out: r.stdout + r.stderr };
};

test('every command refuses a remote http:// server and names the option', t => {
  const dir = home(t, REMOTE);
  for (const args of [['status'], ['connect'], ['tasks'], ['show', 'x'], ['share', 'x'], ['resume', 'x'], ['목표'], ['목표', '--resume']]) {
    const { code, out } = run(dir, args);
    assert.equal(code, 1, args.join(' '));
    assert.match(out, REFUSED, args.join(' '));
    assert.match(out, /--insecure-http/);
  }
});

test('login refuses before asking for the key and saves nothing', t => {
  const dir = home(t);
  const { code, out } = run(dir, ['login'], { input: `${REMOTE}\n` });
  assert.equal(code, 1);
  assert.match(out, REFUSED);
  assert.doesNotMatch(out, /API key \(/);
  assert.equal(existsSync(join(dir, '.openmake/config.json')), false);
});

test('the option or the environment variable lets it through', t => {
  const dir = home(t, REMOTE);
  for (const [args, env] of [[['status', '--insecure-http'], {}], [['--insecure-http', 'status'], {}], [['status'], { OMK_INSECURE_HTTP: '1' }]]) {
    const { out } = run(dir, args, { env });
    assert.doesNotMatch(out, REFUSED);
    assert.match(out, /상태 조회 실패/);
  }
});

test('https and this PC are not affected', t => {
  for (const url of ['https://bridge.invalid', 'http://127.0.0.1:1', 'http://localhost:1']) {
    const { out } = run(home(t, url), ['status']);
    assert.doesNotMatch(out, REFUSED);
    assert.match(out, /상태 조회 실패/);
  }
});
