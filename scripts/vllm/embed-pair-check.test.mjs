// 임베딩 주·예비 견주기 — 가짜 서버 둘로 본다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { comparePair, DIFFERENT, SAME, UNKNOWN } from './embed-pair-check.mjs';

/** 글마다 다른 벡터를 준다. answer(vector, i) 로 답을 바꾼다. mode: 'ok' | 'hang' | HTTP 상태 */
function fakeServer() {
  const s = { mode: 'ok', answer: (v) => v, order: (rows) => rows };
  s.http = createServer((req, res) => {
    s.url = req.url; s.auth = req.headers.authorization;
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      if (s.mode === 'hang') return;
      if (s.mode !== 'ok') { res.writeHead(s.mode).end(); return; }
      s.sent = JSON.parse(body);
      const rows = s.sent.input.map((_, i) => ({ index: i, embedding: s.answer([1, i + 1, 0.5, 0], i) }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: s.order(rows) }));
    });
  });
  return new Promise((resolve) => s.http.listen(0, '127.0.0.1', () => { s.base = `http://127.0.0.1:${s.http.address().port}/v1`; resolve(s); }));
}

let main; let standby;
before(async () => { main = await fakeServer(); standby = await fakeServer(); });
after(() => { for (const s of [main, standby]) { s.http.closeAllConnections(); s.http.close(); } });
const compare = (over = {}) => {
  Object.assign(standby, { mode: 'ok', answer: (v) => v, order: (rows) => rows }, over);
  return comparePair({ model: 'bge-m3', main: { base: main.base, key: 'main-key' }, standby: { base: `${standby.base}/`, key: 'standby-key' }, timeoutMs: 300 });
};

test('같은 벡터면 같다고 하고, 같은 글을 서버마다 자기 키로 보낸다', async () => {
  assert.deepEqual(await compare(), { code: SAME, detail: '코사인 1.0000' });
  assert.deepEqual([main.auth, standby.auth], ['Bearer main-key', 'Bearer standby-key']);
  assert.deepEqual([main.url, standby.url], ['/v1/embeddings', '/v1/embeddings']);
  assert.deepEqual(main.sent, standby.sent);
  assert.equal(main.sent.model, 'bge-m3');
});

test('구현이 달라 조금 어긋나거나 크기만 다르면 같다고 본다', async () => {
  assert.equal((await compare({ answer: (v) => v.map((x) => x * 3 + 0.01) })).code, SAME);
});

test('답의 차례가 달라도 번호로 맞춘다', async () => {
  assert.equal((await compare({ order: (rows) => rows.toReversed() })).code, SAME);
});

test('글 하나만 어긋나도 다르다', async () => {
  const r = await compare({ answer: (v, i) => (i === 2 ? [0, 0, 0, 1] : v) });
  assert.deepEqual(r, { code: DIFFERENT, detail: '코사인 0.0000' });
});

test('0.999 에 못 미치면 다르다', async () => {
  const r = await compare({ answer: (v) => [...v.slice(0, 3), 0.1] });
  assert.equal(r.code, DIFFERENT);
  assert.match(r.detail, /^코사인 0\.99[78]\d$/);
});

test('차원이 다르면 다르다', async () => {
  assert.deepEqual(await compare({ answer: (v) => [...v, 0] }), { code: DIFFERENT, detail: '차원 4 · 5' });
});

test('모두 0 인 벡터는 같다고 보지 않는다', async () => {
  assert.equal((await compare({ answer: () => [0, 0, 0, 0] })).code, DIFFERENT);
});

test('답하지 않으면 견주지 못했다고 하고, 주소를 적지 않는다', async () => {
  assert.deepEqual(await compare({ mode: 'hang' }), { code: UNKNOWN, detail: '예비 서버 시간 초과' });
  assert.deepEqual(await compare({ mode: 401 }), { code: UNKNOWN, detail: '예비 서버 HTTP 401' });
  assert.deepEqual(await compare({ answer: () => null }), { code: UNKNOWN, detail: '예비 서버 벡터가 아닌 답' });
  const closed = { base: 'http://127.0.0.1:9/v1', key: '' };
  assert.deepEqual(await comparePair({ model: 'bge-m3', main: closed, standby: closed, timeoutMs: 300 }), { code: UNKNOWN, detail: '주 서버 연결 실패, 예비 서버 연결 실패' });
  assert.deepEqual(await comparePair({ model: 'bge-m3', main: { base: 'not a url' }, standby: closed, timeoutMs: 300 }), { code: UNKNOWN, detail: '주 서버 연결 실패, 예비 서버 연결 실패' });
});
