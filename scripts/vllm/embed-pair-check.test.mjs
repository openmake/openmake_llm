// 임베딩 주·예비 견주기 — 가짜 서버 둘로 본다.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { comparePair, minCosineOf, DIFFERENT, SAME, UNKNOWN } from './embed-pair-check.mjs';

/** 글마다 다른 벡터를 준다. answer(vector, i, text) 로 답을 바꾼다. mode: 'ok' | 'hang' | HTTP 상태, longMode 는 긴 글에만 */
function fakeServer() {
  const s = { mode: 'ok', longMode: undefined, answer: (v) => v, order: (rows) => rows };
  s.http = createServer((req, res) => {
    s.url = req.url; s.auth = req.headers.authorization;
    let body = '';
    req.on('data', (c) => { body += c; }).on('end', () => {
      const sent = JSON.parse(body);
      const long = sent.input[0].length > 1000;
      const mode = (long ? s.longMode : undefined) ?? s.mode;
      if (mode === 'hang') return;
      if (mode !== 'ok') { res.writeHead(mode).end(); return; }
      s[long ? 'sentLong' : 'sent'] = sent;
      const rows = sent.input.map((text, i) => ({ index: i, embedding: s.answer([1, i + 1, 0.5, 0], i, text) }));
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: s.order(rows) }));
    });
  });
  return new Promise((resolve) => s.http.listen(0, '127.0.0.1', () => { s.base = `http://127.0.0.1:${s.http.address().port}/v1`; resolve(s); }));
}

let main; let standby;
before(async () => { main = await fakeServer(); standby = await fakeServer(); });
after(() => { for (const s of [main, standby]) { s.http.closeAllConnections(); s.http.close(); } });
const compare = (over = {}, minCosine = undefined) => {
  Object.assign(standby, { mode: 'ok', longMode: undefined, answer: (v) => v, order: (rows) => rows }, over);
  return comparePair({ model: 'bge-m3', main: { base: main.base, key: 'main-key' }, standby: { base: `${standby.base}/`, key: 'standby-key' }, timeoutMs: 300, minCosine });
};

test('같은 벡터면 같다고 하고, 같은 글을 서버마다 자기 키로 보낸다', async () => {
  assert.deepEqual(await compare(), { code: SAME, detail: '코사인 1.0000' });
  assert.deepEqual([main.auth, standby.auth], ['Bearer main-key', 'Bearer standby-key']);
  assert.deepEqual([main.url, standby.url], ['/v1/embeddings', '/v1/embeddings']);
  assert.deepEqual(main.sent, standby.sent);
  assert.equal(main.sent.model, 'bge-m3');
  assert.deepEqual(main.sentLong, standby.sentLong);
});

test('구현이 달라 조금 어긋나거나 크기만 다르면 같다고 본다', async () => {
  assert.equal((await compare({ answer: (v) => v.map((x) => x * 3 + 0.01) })).code, SAME);
});

test('답의 차례가 달라도 번호로 맞춘다', async () => {
  assert.equal((await compare({ order: (rows) => rows.toReversed() })).code, SAME);
});

test('번호가 없는 답은 자리 순서로 읽는다', async () => {
  assert.equal((await compare({ order: (rows) => rows.map(({ embedding }) => ({ embedding })) })).code, SAME);
});

test('긴 글에서만 어긋나도 다르다 — 한쪽이 뒤를 잘라 읽는 경우', async () => {
  const r = await compare({ answer: (v, _i, text) => (text.length > 1000 ? [0, 0, 0, 1] : v) });
  assert.equal(r.code, DIFFERENT);
});

test('긴 글만 받지 못하면 견주지 못한 것이고, 그래도 짧은 글이 어긋나면 다르다', async () => {
  assert.deepEqual(await compare({ longMode: 500 }), { code: UNKNOWN, detail: '예비 서버 긴 글에 HTTP 500' });
  assert.equal((await compare({ longMode: 500, answer: () => [0, 0, 0, 1] })).code, DIFFERENT);
});

test('기준은 바꿀 수 있고, 틀린 값이면 기본값이다', async () => {
  const slightly = { answer: (v) => [...v.slice(0, 3), 0.1] };
  assert.equal((await compare(slightly)).code, DIFFERENT);
  assert.equal((await compare(slightly, 0.99)).code, SAME);
  assert.deepEqual(['0.99', '', undefined, 'abc', '0', '-1', '1.5'].map(minCosineOf), [0.99, 0.999, 0.999, 0.999, 0.999, 0.999, 0.999]);
});

test('글 하나만 어긋나도 다르다', async () => {
  const r = await compare({ answer: (v, i) => (i === 2 ? [0, 0, 0, 1] : v) });
  assert.deepEqual(r, { code: DIFFERENT, detail: '코사인 0.0000, 기준 0.999' });
});

test('0.999 에 못 미치면 다르다', async () => {
  const r = await compare({ answer: (v) => [...v.slice(0, 3), 0.1] });
  assert.equal(r.code, DIFFERENT);
  assert.match(r.detail, /^코사인 0\.99[78]\d, 기준 0\.999$/);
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
