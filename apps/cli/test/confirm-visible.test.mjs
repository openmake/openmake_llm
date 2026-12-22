// What the terminal shows is what runs, and one line answers one question — the built CLI (dist/index.js) end to end against
// a fake server, with a stdin that looks like a terminal (fake-tty.mjs). Run `npm run build --workspace=@openmake/cli` first.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fakeServer, tempHome, ttyCli } from './fake-server.mjs';

const CONFIRM = '에이전트가 셸 명령을 실행하려 합니다';
const APPROVAL = '승인 필요';
const ABANDONED = '  \x1b[33m만료된 요청이라 실행하지 않았습니다\x1b[0m\n';
const PENDING = '/api/agent-tasks/approvals/pending';

/** A run whose task waits on one tool approval (from the first poll on) until it is decided, then completes. */
async function start(t, { toolName = 'write_file', task = {} } = {}) {
  let decided = false;
  const server = await fakeServer(t, (method, url) => {
    if (url === PENDING) return { pending: decided ? [] : [{ approvalId: 'apv-1', taskId: 'task-1', toolName, args: {} }] };
    if (method === 'POST' && url.startsWith('/api/agent-tasks/approvals/apv-1/')) { decided = true; return {}; }
    if (method === 'GET' && url === '/api/agent-tasks/task-1') return { task: { id: 'task-1', status: decided ? 'completed' : 'running', progress: 10, ...(decided ? task : {}) } };
    return undefined;
  });
  const home = tempHome(t, { serverUrl: server.url });
  const cli = ttyCli(t, home, ['목표', '--dir', home]);
  await cli.until(() => server.requests.some(r => r.url.endsWith('/execute')), 'the task to start');
  const decisions = () => server.requests.filter(r => r.url.startsWith('/api/agent-tasks/approvals/apv-1/')).map(r => r.url.split('/').at(-1));
  return { server, cli, home, decisions, polled: () => server.requests.some(r => r.url === PENDING) };
}

// Each case has its own server and process.
describe('terminal questions end to end', { concurrency: true }, () => {
  test('one typed line answers the shell confirm only — the approval that waits behind it is asked afterwards', async (t) => {
    const { server, cli, home, decisions, polled } = await start(t);
    server.exec('touch ran.txt');
    await cli.until(s => s.includes('y=실행'), 'the shell confirm');
    await cli.until(polled, 'the approval to arrive');
    await new Promise(r => setTimeout(r, 300)); // time for a second question to open next to the first
    const before = cli.text();

    cli.type('y\n');
    await cli.until(s => s.includes(APPROVAL), 'the approval question');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(decisions(), [], 'the same line decided the approval too');
    await cli.until(() => server.results.length === 1, 'the command result');
    assert.equal(server.results[0].result.ok, true, JSON.stringify(server.results[0]));
    assert.ok(existsSync(join(home, 'ran.txt')));
    assert.ok(!before.includes(APPROVAL), 'the approval was shown while the shell confirm was open');

    cli.type('n\n');
    assert.equal(await cli.exited, 0);
    assert.deepEqual(decisions(), ['reject']);
  });

  test('lines typed ahead of a question do not answer it', async (t) => {
    const { server, cli, decisions } = await start(t);
    // typed before anything was asked, and more than one line at the first question
    cli.type('y\ny\n');
    await cli.until(s => s.includes(APPROVAL), 'the approval question');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(decisions(), []);
    server.exec('touch ran.txt'); // waits behind the approval
    await new Promise(r => setTimeout(r, 200));
    cli.type('n\ny\ny\n');
    await cli.until(s => s.includes(CONFIRM), 'the shell confirm');
    await new Promise(r => setTimeout(r, 300));
    assert.deepEqual(decisions(), ['reject']);
    assert.deepEqual(server.results, []);
  });

  test('a command allowed after its task ended is not run, and the terminal says so before the next question', async (t) => {
    const { server, cli, home, polled } = await start(t);
    server.exec('touch ran.txt');
    await cli.until(s => s.includes('y=실행'), 'the shell confirm');
    await cli.until(polled, 'the approval to arrive');
    server.taskEnd();
    await cli.until(() => server.results.length === 1, 'the end of the task to be handled');
    await new Promise(r => setTimeout(r, 300));
    assert.ok(!cli.text().includes(ABANDONED), 'said before anything was answered');

    cli.type('y\n');
    await cli.until(s => s.includes(APPROVAL), 'the approval question');
    const text = cli.text();
    assert.equal(text.split(ABANDONED).length, 2, JSON.stringify(text)); // once
    assert.ok(text.indexOf(ABANDONED) < text.indexOf(APPROVAL), JSON.stringify(text));
    await cli.until(() => server.results.length === 2, 'the command result');
    assert.equal(server.results[1].result.rejected, 'expired', JSON.stringify(server.results[1]));
    assert.ok(!existsSync(join(home, 'ran.txt')));

    // refusing is not followed by the notice
    cli.type('n\n');
    assert.equal(await cli.exited, 0);
    assert.equal(cli.text().split(ABANDONED).length, 2);
  });

  test('a command refused after its task ended is just refused', async (t) => {
    const { server, cli } = await start(t);
    server.exec('touch ran.txt');
    await cli.until(s => s.includes('y=실행'), 'the shell confirm');
    server.taskEnd();
    await cli.until(() => server.results.length === 1, 'the end of the task to be handled');
    cli.type('n\n');
    await cli.until(() => server.results.length === 2, 'the command result');
    assert.equal(server.results[1].result.exitCode, 126, JSON.stringify(server.results[1]));
    await cli.until(s => s.includes(APPROVAL), 'the approval question');
    cli.type('n\n');
    assert.equal(await cli.exited, 0);
    assert.ok(!cli.text().includes(ABANDONED), JSON.stringify(cli.text()));
  });

  test('the shell confirm shows control characters instead of obeying them; nothing the server sends reaches the terminal raw', async (t) => {
    const { server, cli, home } = await start(t, { toolName: 'write\x1b[2K\rls', task: { status: 'failed', result: '끝\x1b[2J\n둘째 줄', error: 'bad\x1b]0;t\x07' } });
    server.exec('echo bad\x1b[2K\rls -la');
    await cli.until(s => s.includes('y=실행'), 'the shell confirm');
    assert.ok(cli.text().includes(`(폴더: ${realpathSync(home)})\n  echo bad\\x1b[2K\\rls -la\n`), JSON.stringify(cli.text()));
    cli.type('n\n');
    await cli.until(s => s.includes(APPROVAL), 'the approval question');
    assert.ok(cli.text().includes(': write\\x1b[2K\\rls\n'), JSON.stringify(cli.text()));
    cli.type('n\n');
    assert.equal(await cli.exited, 1);
    const text = cli.text();
    assert.ok(text.includes('끝\\x1b[2J\n둘째 줄') && text.includes('bad\\x1b]0;t\\x07'), JSON.stringify(text));
    // only the colours the CLI itself writes are left
    assert.doesNotMatch(text.replace(/\x1b\[\d*m/g, ''), /[\x00-\x09\x0b-\x1f\x7f-\x9f]/);
  });
});
