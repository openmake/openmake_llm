// Visible form of text the server or the agent wrote (dist/visible.js; run `npm run build --workspace=@openmake/cli` first).
// The rules and cases are those of the Rust CLI (openmake_code crates/omk-bridge-host/src/visible.rs): same input, same output.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { DIST, fakeServer, runCli, tempHome } from './fake-server.mjs';

const require = createRequire(import.meta.url);
const { visibleCount, visibleLine, visibleText, visibleQuestion, visibleNumbered } = require(join(DIST, 'visible.js'));

test('every hidden character becomes visible', () => {
  assert.equal(visibleLine('a\x1b[2K\rb\x08\x7f\t\n\0\x9b\x85'), 'a\\x1b[2K\\rb\\x08\\x7f\\t\\n\\x00\\u{9b}\\u{85}');
  assert.equal(visibleLine('x\u202ey\u2066\u200b\ufeff'), 'x\\u{202e}y\\u{2066}\\u{200b}\\u{feff}');
  assert.equal(visibleLine('\u00ad\u061c\u2028\u2060\u{e0001}\u{e007f}'), '\\u{ad}\\u{61c}\\u{2028}\\u{2060}\\u{e0001}\\u{e007f}');
  for (const [from, to] of [[0, 0x1f], [0x7f, 0x9f], [0x200b, 0x200f], [0x202a, 0x202e], [0x2066, 0x2069], [0xfeff, 0xfeff]]) {
    for (let c = from; c <= to; c += 1) assert.match(visibleLine(String.fromCodePoint(c)), /^\\[\x21-\x7e]+$/, c.toString(16));
  }
});

test('ordinary text is unchanged; only long text keeps its line breaks', () => {
  for (const s of ['', "ls -la | grep 'x\\n'", '가나다 é 日本 🙂 “따옴표”']) {
    for (const f of [visibleLine, visibleText, visibleQuestion]) assert.equal(f(s), s);
  }
  assert.equal(visibleText('가\n\n나\r\n'), '가\n\n나\\r\n');
});

test('show --diff keeps the tabs of the changes, and nothing else hidden; the result above it shows its tabs', async (t) => {
  const server = await fakeServer(t, (_method, url) => {
    if (url === '/api/agent-tasks/task-1') return { task: { id: 'task-1', status: 'completed', result: 'a\tb' } };
    if (url === '/api/agent-tasks/task-1/steps') return { steps: [{ step_number: 1, step_type: 'diff', content: '+\tif ok {\r\n+\t\trun()\x1b[2K\u202e' }], total: 1 };
    return undefined;
  });
  const { code, out } = await runCli(tempHome(t, { serverUrl: server.url }), ['show', 'task-1', '--diff']);
  assert.equal(code, 0);
  assert.ok(out.includes('+\tif ok {\\r\n+\t\trun()\\x1b[2K\\u{202e}\n'), JSON.stringify(out));
  assert.ok(out.includes('\na\\tb\n'), JSON.stringify(out));
});

test('a number from the server is printed as a number whatever its type', async (t) => {
  for (const [v, n] of [[3, 3], [0, 0], ['7', 7], ['\x1b[2K', 0], ['3\x1b[2K', 0], [1.5, 0], [NaN, 0], [Infinity, 0], [null, 0], [undefined, 0], [['\x1b'], 0], [{ length: 1 }, 0]]) assert.equal(visibleCount(v), n, JSON.stringify(v));
  const ESC = '\x1b]0;x\x07\x1b[2K';
  const server = await fakeServer(t, (_method, url) => {
    if (url.startsWith('/api/agent-tasks/task-1/share/preview')) {
      return { preview: {
        taskId: 'task-1', goal: 'g', result: 'r', status: 'completed', summary: { turns: ESC, toolCalls: `4${ESC}`, retries: ESC, diffs: 2, artifacts: ESC },
        steps: [{ n: ESC, type: 'note', text: 't' }], diffs: ['ab', { length: ESC }], artifacts: [{ id: 'a', title: 'T', kind: 'md', body: { length: ESC } }],
      } };
    }
    if (url === '/api/agent-tasks/task-1/subagents') return { traces: [{ traceId: 'x', origin: 'spawn_agents', subIndex: ESC, label: null, steps: { length: ESC, [Symbol.iterator]: null } }] };
    if (url === '/api/agent-tasks/task-1/steps') return { steps: [], total: 0 };
    if (url === '/api/agent-tasks/task-1') return { task: { id: 'task-1', status: 'completed' } };
    return undefined;
  });
  const home = tempHome(t, { serverUrl: server.url });
  const share = await runCli(home, ['share', 'task-1', '--preview']);
  assert.match(share.out, /턴 0 · 도구 호출 0회 · diff 2건/);
  assert.match(share.out, /본문 0자/);
  assert.match(share.out, /변경분\x1b\[0m 2건 \(2자\)/);
  const show = await runCli(home, ['show', 'task-1', '--steps']);
  assert.match(show.out, /병렬 서브 #1/);
  for (const { out } of [share, show]) assert.ok(!out.includes('\x1b]0;') && !out.includes('\x1b[2K'), JSON.stringify(out));
});

test('lines of a command are numbered and lines of a question are marked', () => {
  assert.equal(visibleNumbered('rm a\n\nls', 3), '  1 │ rm a\n  2 │ \n  3 │ ls');
  // the width follows the whole command even when only its head is shown
  assert.equal(visibleNumbered('a\r', 12), '   1 │ a\\r');
  // text that imitates the CLI's own prompt line is marked
  assert.equal(visibleQuestion('지울까요?\n  y=승인 / n=거부: '), '지울까요?\n  │   y=승인 / n=거부: ');
});
