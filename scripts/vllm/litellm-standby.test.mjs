// 임베딩 주 서버가 실패하거나 답하지 않으면 예비로 넘어가는지 — 진짜 LiteLLM 과 가짜 서버 둘로 본다.
// LiteLLM 의 `order` 동작에 기대므로 판(scripts/env/omk.sh OMK_LITELLM_VERSION)을 올릴 때 다시 돌린다. CI 에는 LiteLLM 이 없어 건너뛴다:
//   LITELLM_BIN=~/.openmake/<env>/litellm/venv/bin/litellm node --test scripts/vllm/litellm-standby.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const BIN = process.env.LITELLM_BIN;
const opts = { skip: !BIN && 'LITELLM_BIN 없음' };
const KEY = 'sk-test-master';
const TIMEOUT_S = 2; // 레포 설정의 45초·60초 대신 — 나머지는 그대로 쓴다
const COOLDOWN_S = 4;

/** 임베딩만 받는 서버 — 다른 길은 404(Ollama 앞의 프록시가 그렇다). mode: 'ok' | 'hang' | HTTP 상태 */
function fakeServer(mark) {
  const s = { mode: 'ok', hits: 0, auth: undefined };
  s.http = createServer((req, res) => {
    if (!req.url.endsWith('/embeddings')) { res.writeHead(404).end(); return; }
    s.hits++; s.auth = req.headers.authorization;
    req.resume().on('end', () => {
      if (s.mode === 'hang') return;
      res.writeHead(s.mode === 'ok' ? 200 : s.mode, { 'content-type': 'application/json' });
      res.end(JSON.stringify(s.mode === 'ok'
        ? { object: 'list', model: 'bge-m3', data: [{ object: 'embedding', index: 0, embedding: [mark] }], usage: { prompt_tokens: 1, total_tokens: 1 } }
        : { error: { message: 'boom' } }));
    });
  });
  s.close = () => { s.http.closeAllConnections(); s.http.close(); };
  return new Promise((resolve) => s.http.listen(0, '127.0.0.1', () => { s.url = `http://127.0.0.1:${s.http.address().port}/v1`; resolve(s); }));
}

let main; let standby; let proxy; let dir; let base;
const headers = { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', 'x-litellm-num-retries': '0' }; // 앱이 보내는 것과 같다
const rest = (s) => new Promise((r) => setTimeout(r, s * 1000));
async function embed() {
  main.hits = 0; standby.hits = 0;
  const res = await fetch(`${base}/v1/embeddings`, { method: 'POST', headers, body: JSON.stringify({ model: 'bge-m3', input: ['글'] }) });
  const body = await res.json();
  return { status: res.status, retryAfter: res.headers.get('retry-after'), from: { 1: 'main', 2: 'standby' }[body.data?.[0].embedding[0]], main: main.hits, standby: standby.hits };
}

before(async () => {
  if (!BIN) return;
  [main, standby] = [await fakeServer(1), await fakeServer(2)];
  dir = mkdtempSync(path.join(tmpdir(), 'litellm-standby-'));
  const config = readFileSync(new URL('./litellm.config.yaml', import.meta.url), 'utf8');
  const fast = config.replace(/^(\s+timeout: )45$/gm, `$1${TIMEOUT_S}`).replace(/^(\s+cooldown_time: )60$/m, `$1${COOLDOWN_S}`);
  assert.notEqual(fast, config);
  writeFileSync(path.join(dir, 'config.yaml'), fast);
  const port = await new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  base = `http://127.0.0.1:${port}`;
  const closed = 'http://127.0.0.1:9/v1';
  proxy = spawn(BIN, ['--config', path.join(dir, 'config.yaml'), '--host', '127.0.0.1', '--port', String(port)], {
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, PYTHONDONTWRITEBYTECODE: '1', DEFAULT_MAX_RETRIES: '0', LITELLM_MASTER_KEY: KEY, DUMMY_UPSTREAM_KEY: 'x',
      QWEN_VLLM_API_BASE: closed, ACESTEP_API_BASE: closed, ACESTEP_CHAT_URL: closed, VLLM_API_KEY: 'main-key',
      STT_API_BASE: closed, STT_API_KEY: 'x', TTS_API_BASE: closed, TTS_API_KEY: 'x',
      BGE_VLLM_API_BASE: main.url, BGE_STANDBY_API_BASE: standby.url, BGE_STANDBY_API_KEY: 'standby-key',
    },
  });
  for (let i = 0; i < 180; i++) { if (await fetch(`${base}/health/liveliness`).then((r) => r.ok, () => false)) return; await rest(0.5); }
  throw new Error('LiteLLM 이 뜨지 않았다');
}, { timeout: 120_000 });
after(() => { proxy?.kill('SIGKILL'); main?.close(); standby?.close(); if (dir) rmSync(dir, { recursive: true, force: true }); });

test('주 서버가 정상이면 주만 부르고, 서버마다 자기 키를 받는다', opts, async () => {
  for (let i = 0; i < 3; i++) assert.deepEqual(await embed(), { status: 200, retryAfter: null, from: 'main', main: 1, standby: 0 });
  assert.equal(main.auth, 'Bearer main-key');
  main.mode = 500; await embed(); main.mode = 'ok';
  assert.equal(standby.auth, 'Bearer standby-key');
});

test('모델 목록에 임베딩 배포 둘이 실린다 — 서버의 /v1/models 가 404 여도', opts, async () => {
  const { data } = await (await fetch(`${base}/model/info`, { headers })).json();
  assert.deepEqual(data.filter((d) => d.model_name === 'bge-m3').map((d) => d.model_info.mode), ['embedding', 'embedding']);
});

test('주 서버가 500 이면 같은 요청이 예비에서 답을 받는다', opts, async () => {
  main.mode = 500;
  assert.deepEqual(await embed(), { status: 200, retryAfter: null, from: 'standby', main: 1, standby: 1 });
  main.mode = 'ok';
  await rest(COOLDOWN_S + 1);
  assert.equal((await embed()).from, 'main');
});

test('주 서버가 답하지 않으면 기한 뒤 예비로 가고, 쉬는 동안은 바로 예비로 간다', opts, async () => {
  main.mode = 'hang';
  let calls = 0;
  for (;;) { // 몇 번 만에 쉬게 하는지는 LiteLLM 의 규칙이다
    const started = Date.now();
    const r = await embed();
    assert.deepEqual([r.status, r.from], [200, 'standby']);
    if (r.main === 0) { assert.ok(Date.now() - started < TIMEOUT_S * 1000); break; }
    assert.ok(++calls <= 4, '주 서버를 쉬게 하지 않는다');
  }
  main.mode = 'ok';
  await rest(COOLDOWN_S + 1);
  assert.equal((await embed()).from, 'main');
});

test('둘 다 답하지 않아도 두 기한 안에 오류로 끝난다', opts, async () => {
  main.mode = 'hang'; standby.mode = 'hang';
  const started = Date.now();
  const r = await embed();
  assert.ok(r.status >= 400, `${r.status}`);
  assert.ok(Date.now() - started < TIMEOUT_S * 2000 + 1500, `${Date.now() - started}ms`);
  main.mode = 'ok'; standby.mode = 'ok';
  await rest(COOLDOWN_S + 1);
  assert.equal((await embed()).from, 'main');
});

test('둘 다 거듭 실패하면 부르지 않고 429 를 주고, 쉼이 끝나면 바로 돌아온다', opts, async () => {
  main.mode = 500; standby.mode = 500;
  let r; let calls = 0;
  do { r = await embed(); assert.ok(++calls <= 12, '둘을 쉬게 하지 않는다'); } while (r.main + r.standby > 0);
  // 앱은 이 429 를 한도로 기억하지 않는다(services/orchestrator/text-embed.ts isBlocked)
  assert.equal(r.status, 429);
  assert.ok(Number(r.retryAfter) > 0);
  main.mode = 'ok'; standby.mode = 'ok';
  await rest(COOLDOWN_S + 1);
  assert.deepEqual([(await embed()).status, (await embed()).from], [200, 'main']);
});

test('주 서버가 꺼져 있으면 바로 예비로 가고, 둘 다 실패하면 오류를 돌려준다', opts, async () => {
  main.close();
  assert.equal((await embed()).from, 'standby');
  standby.mode = 500;
  assert.equal((await embed()).status, 500);
});
