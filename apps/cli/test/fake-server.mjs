// Shared fixtures for CLI tests: a temporary HOME with a saved config and a fake server
// (HTTP + WebSocket on one port) that records what the built CLI sends. Not a test file itself.
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

export const CLI = fileURLToPath(new URL('../dist/index.js', import.meta.url));
export const DIST = fileURLToPath(new URL('../dist/', import.meta.url));
const FAKE_TTY = new URL('./fake-tty.mjs', import.meta.url).href;

/** Temporary HOME. `serverUrl` (optional) is saved to ~/.openmake/config.json. */
export function tempHome(t, { serverUrl, hostId } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'omk-cli-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, '.openmake');
  mkdirSync(dir, { recursive: true });
  if (serverUrl) writeFileSync(join(dir, 'config.json'), JSON.stringify({ serverUrl, apiKey: 'omk_live_fixture' }));
  if (hostId) writeFileSync(join(dir, 'device-id'), hostId);
  return home;
}

/** Runs the built CLI with HOME=home (plus `env`) and resolves { code, out, err }. stdin is not a TTY. */
export function runCli(home, args, { cwd, timeoutMs = 20000, env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { PATH: process.env.PATH, HOME: home, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`CLI timed out: ${out}\n${err}`)); }, timeoutMs);
    child.on('error', reject);
    child.on('exit', code => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/**
 * Runs the built CLI with a stdin that looks like a terminal (fake-tty.mjs). `type(text)` types into it, `text()` is what
 * was printed so far (stdout and stderr), `until(find, what)` waits until `find(text())` is truthy, `exited` resolves to
 * the exit code.
 */
export function ttyCli(t, home, args) {
  const child = spawn(process.execPath, ['--import', FAKE_TTY, CLI, ...args], { env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill('SIGKILL'));
  let text = '';
  child.stdout.setEncoding('utf8').on('data', d => { text += d; });
  child.stderr.setEncoding('utf8').on('data', d => { text += d; });
  const until = async (find, what, timeoutMs = 15000) => {
    const end = Date.now() + timeoutMs;
    while (!find(text)) {
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}: ${JSON.stringify(text)}`);
      await new Promise(r => setTimeout(r, 20));
    }
  };
  return { type: s => child.stdin.write(s), text: () => text, until, exited: new Promise(r => child.on('exit', r)) };
}

/**
 * Fake OpenMake server. `routes(method, url, body)` may return a JSON value to override the default.
 * Records every HTTP request and every bridge_hello. Sends bridge_ready after each hello and lists
 * connected hellos in /api/local-bridge/status. `exec(command)` asks the connected CLI to run a shell command and
 * `taskEnd()` tells it the task is over; what it answers is collected in `results`.
 */
export async function fakeServer(t, routes = () => undefined) {
  const requests = [];
  const hellos = [];
  const results = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method, url: req.url, body });
      let out = routes(req.method, req.url, body);
      if (out === undefined) {
        if (req.url === '/api/local-bridge/status') out = { enabled: true, devices: hellos.map(h => ({ deviceId: h.deviceId, label: h.label, folderName: h.folderName })) };
        else if (req.url.startsWith('/api/agent-tasks/approvals/pending')) out = { pending: [] };
        else if (req.method === 'POST' && req.url === '/api/agent-tasks') out = { task: { id: 'task-1', status: 'pending' } };
        else if (req.url.startsWith('/api/agent-tasks?')) out = { tasks: [], total: 0 };
        else if (req.url === '/api/agent-tasks/task-1') out = { task: { id: 'task-1', status: 'completed', progress: 100 } };
        else out = {};
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  const wss = new WebSocketServer({ server });
  wss.on('connection', ws => {
    ws.on('message', d => {
      const m = JSON.parse(String(d));
      if (m.type === 'bridge_hello') { hellos.push(m); ws.send(JSON.stringify({ type: 'bridge_ready' })); }
      if (m.type === 'bridge_result') results.push(m);
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(); server.close(r); }));
  let sent = 0;
  const send = (frame) => {
    sent += 1;
    for (const c of wss.clients) c.send(JSON.stringify({ type: 'bridge_exec', reqId: `req-${sent}`, ...frame }));
  };
  const exec = (command, taskId = 'task-1') => send({ kind: 'exec', command, taskId });
  const taskEnd = (taskId = 'task-1') => send({ kind: 'task_end', taskId });
  return { url: `http://127.0.0.1:${server.address().port}`, requests, hellos, results, exec, taskEnd };
}
