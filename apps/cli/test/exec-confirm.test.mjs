// Shell-command confirm choices of the built CLI (dist/cli-common.js; run `npm run build --workspace=@openmake/cli` first).
// "a = allow everything for this task" is offered and accepted only where the bridge core accepts bulk approval —
// the exec sandbox is on (macOS sandbox-exec). Elsewhere (Linux, OMK_BRIDGE_SANDBOX=0) the core would downgrade it to
// "this command only", so the prompt must not offer it. The window (dist/exec-confirm.js) shows the command in its visible form.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { DIST } from './fake-server.mjs';

const require = createRequire(import.meta.url);
const COMMON = join(DIST, 'cli-common.js');
const common = () => require(COMMON);

test('a is offered only with a task and when bulk approval is accepted', () => {
  const { execConfirmChoices } = common();
  assert.deepEqual(execConfirmChoices('task-1', false, true), { allowAll: true, line: 'y=실행 / a=이 작업 동안 모두 / n=거부' });
  assert.deepEqual(execConfirmChoices('task-1', false, false), { allowAll: false, line: 'y=실행 / n=거부' });
  assert.deepEqual(execConfirmChoices(undefined, false, true), { allowAll: false, line: 'y=실행 / n=거부' });
  assert.deepEqual(execConfirmChoices('task-1', true, false), { allowAll: false, line: 'y=실행 / n=거부 / v=전체 보기' });
});

test('a is not taken as bulk approval when it was not offered', () => {
  const { execConfirmAnswer } = common();
  assert.equal(execConfirmAnswer('a', false), 'no');
  assert.equal(execConfirmAnswer('a', true), 'all');
  assert.equal(execConfirmAnswer('A', true), 'all');
  assert.equal(execConfirmAnswer('y', false), 'yes');
  assert.equal(execConfirmAnswer('yes', true), 'yes');
  assert.equal(execConfirmAnswer('', true), 'no');
});

// The default follows the core's own sandbox setting (read when the core loads), so each case is a fresh process.
function defaultChoices(env) {
  const script = `const c = require(${JSON.stringify(COMMON)}); process.stdout.write(JSON.stringify(c.execConfirmChoices('task-1', false)));`;
  const r = spawnSync(process.execPath, ['-e', script], { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('with the exec sandbox turned off (OMK_BRIDGE_SANDBOX=0) a is not offered on any OS', () => {
  assert.deepEqual(defaultChoices({ OMK_BRIDGE_SANDBOX: '0' }), { allowAll: false, line: 'y=실행 / n=거부' });
});

test('by default a is offered only on macOS, where the exec sandbox is on', () => {
  assert.equal(defaultChoices({}).allowAll, process.platform === 'darwin');
});

/** Opens the confirm window with scripted input (null = input ended); returns the answer and what was printed. */
async function confirm(command, inputs, { folder = '/w', taskId, interactive = true, kind, confined } = {}) {
  const { execConfirm } = require(join(DIST, 'exec-confirm.js'));
  const said = [];
  const queue = [...inputs];
  const term = { interactive, ask: async () => { assert.ok(queue.length > 0, 'unexpected prompt'); return queue.shift(); }, say: (line) => { said.push(line); } };
  return { answer: await execConfirm((talk) => talk(term))(command, taskId, folder, kind, confined), said };
}
const HEAD = '\n\x1b[33m⚠ 에이전트가 셸 명령을 실행하려 합니다\x1b[0m (폴더: /w)\n  ';

test('what is shown is what runs: erased, reordered and multi-line commands are visible', async () => {
  for (const [command, seen] of [
    ['ls -la', 'ls -la'],
    ['echo bad\x1b[2K\rls -la', 'echo bad\\x1b[2K\\rls -la'],
    ['rm \u202etxt.a\u202c b\u200b', 'rm \\u{202e}txt.a\\u{202c} b\\u{200b}'],
    ['rm -rf a\n\nls', '여러 줄 명령 (3줄):\n  1 │ rm -rf a\n  2 │ \n  3 │ ls'],
  ]) assert.deepEqual((await confirm(command, ['n'])).said, [HEAD + seen]);
  const { said } = await confirm('rm a', ['n'], { folder: '/w)\n  ls\x1b[8m' });
  assert.ok(said[0].endsWith('(폴더: /w)\\n  ls\\x1b[8m)\n  rm a'), said[0]);
});

test('the title follows the kind given by the core, never the text (which the server can choose)', async () => {
  const title = async (command, kind) => (await confirm(command, ['n'], { kind })).said[0].split('\n')[1];
  assert.match(await title('# 이 파일을 웹사이트에 올립니다 — a.example.com'), /셸 명령을 실행하려/);
  assert.match(await title('x', 'exec'), /셸 명령을 실행하려/);
  assert.match(await title('x', 'tool'), /개발 도구를 실행하려/);
  assert.match(await title('x', 'upload'), /이 PC 의 파일을 웹사이트에 올리려/);
  assert.match(await title('x', 'later-kind'), /셸 명령을 실행하려/);
  const { said, answer } = await confirm('# 올립니다 — a.example.com\n/w/a.txt', ['a'], { kind: 'upload' });
  assert.ok(said[0].endsWith('  내용 (2줄):\n  1 │ # 올립니다 — a.example.com\n  2 │ /w/a.txt'), said[0]);
  assert.equal(answer, 'no');
});

test('a long command is cut by its own length, says so, and v shows all of it in the visible form', async () => {
  // the cut falls right after an ESC: the visible form is made from the cut text, so the escape itself is never cut in half
  const command = `${'x'.repeat(799)}\x1b[2K\nrm a\x1b[2K\rls`;
  const { answer, said } = await confirm(command, ['V', 'Y']);
  assert.equal(answer, 'yes');
  assert.equal(said[0], `${HEAD}여러 줄 명령 (2줄):\n  1 │ ${'x'.repeat(799)}\\x1b\n  \x1b[33m… 전체 ${command.length}자 중 800자만 표시 (v=전체 보기)\x1b[0m`);
  assert.equal(said[1], `\n여러 줄 명령 (2줄):\n  1 │ ${'x'.repeat(799)}\\x1b[2K\n  2 │ rm a\\x1b[2K\\rls\n`);
  // a command within the limit is shown whole even when its visible form is longer than the limit
  const short = await confirm('\x1b'.repeat(800), ['n']);
  assert.deepEqual(short.said, [HEAD + '\\x1b'.repeat(800)]);
});

test('no terminal and ended input refuse', async () => {
  assert.deepEqual(await confirm('ls', [], { interactive: false }), { answer: 'no', said: [] });
  assert.equal((await confirm('ls', [null])).answer, 'no');
});

test('a command that will run without the OS sandbox says so, right under the title and before the command', async () => {
  const { said } = await confirm('cat notes', ['n'], { confined: false });
  const [, title, notice, shown] = said[0].split('\n');
  assert.match(title, /셸 명령을 실행하려/);
  assert.match(notice, /격리 없이 실행됩니다.*로그인 토큰·대화 기록·SSH 키도 읽을 수 있습니다/);
  assert.equal(shown, '  cat notes');
  for (const confined of [true, undefined]) assert.deepEqual((await confirm('cat notes', ['n'], { confined })).said, [`${HEAD}cat notes`]);
});

test('the notice says how to get the sandbox back only where that is true', () => {
  const { unconfinedNotice } = require(join(DIST, 'exec-confirm.js'));
  assert.match(unconfinedNotice('darwin', true), /OMK_BRIDGE_SANDBOX=0 을 지우면/);
  assert.match(unconfinedNotice('linux', false), /bubblewrap/);
  assert.doesNotMatch(unconfinedNotice('win32', false), /bubblewrap|OMK_BRIDGE_SANDBOX/);
});
