/** 게이트웨이 모델 목록을 읽지 못한 까닭의 코드 — 관리자 화면이 제 언어로 옮긴다. 글은 종전 그대로다. */
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { fetchGatewayModelInfo } from '../local-models-discovery';

let answer: (res: ServerResponse) => void = () => undefined;
let server: Server;
let url = '';
beforeAll(async () => {
    server = createServer((_req, res) => answer(res));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
});

test.each<[string, (res: ServerResponse) => void, object]>([
    ['오류 상태', (res) => { res.writeHead(401).end('{}'); }, { code: 'http_error', httpStatus: 401, reason: expect.stringMatching(/\/model\/info → 401$/) }],
    ['읽을 수 없는 답', (res) => { res.end('<html>'); }, { code: 'bad_response' }],
    ['답이 없다', () => undefined, { code: 'timeout' }],
    ['머리만 보내고 멈춘다', (res) => { res.write('{"data":'); }, { code: 'timeout' }],
    ['연결이 끊긴다', (res) => { res.destroy(); }, { code: 'unreachable' }],
    ['본문을 보내다 끊긴다', (res) => { res.write('{"data":', () => setTimeout(() => res.destroy(), 20)); }, { code: 'unreachable' }],
    ['본문이 null 이다', (res) => { res.end('null'); }, { code: 'bad_response' }],
])('%s', async (_name, respond, expected) => {
    answer = respond;
    expect(await fetchGatewayModelInfo(url, 'k', 300)).toEqual({ ok: false, reason: expect.any(String), ...expected });
});

test('읽었으면 코드가 없다', async () => {
    answer = (res) => { res.end('{"data":[{"model_name":"m"}]}'); };
    expect(await fetchGatewayModelInfo(url, 'k', 1000)).toEqual({ ok: true, data: [{ model_name: 'm' }] });
});
