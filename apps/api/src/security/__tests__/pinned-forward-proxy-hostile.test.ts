/**
 * 이상한 응답을 보내는 원격 서버가 프록시를 거쳐 API 프로세스를 내리지 못한다(보안 점검 H-7).
 * 이벤트 리스너 안에서 던지면 uncaughtException 이 되고, 그러면 서버가 스스로 내려간다(boot/graceful-shutdown).
 * 원격 서버는 소켓으로 응답 바이트를 그대로 보낸다 — http 서버로는 이런 응답을 만들 수 없다.
 */
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import { forwardableHeaders, startPinnedForwardProxy, type PinnedForwardProxy } from '../pinned-forward-proxy';

const ORIGINAL = process.env.SSRF_ALLOWED_HOSTS;
const HOST = 'allowed.example';
const GIVE_UP_MS = 2_000;

let proxy: PinnedForwardProxy | undefined;
let target: net.Server;
let targetPort = 0;
/** 이번 시험에서 원격 서버가 받은 연결 */
let accepted: net.Socket[] = [];
/** 연결마다 할 일 — 시험이 정한다 */
let serve: (socket: net.Socket) => void = () => undefined;
const uncaught: unknown[] = [];
let original: NodeJS.UncaughtExceptionListener[] = [];
const collect = (error: unknown): void => { uncaught.push(error); };

beforeAll(async () => {
    target = net.createServer((socket) => { accepted.push(socket); socket.on('error', () => undefined); serve(socket); });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
    targetPort = (target.address() as AddressInfo).port;
    process.env.SSRF_ALLOWED_HOSTS = `${HOST}:${targetPort}`;
});
beforeEach(() => {
    accepted = [];
    uncaught.length = 0;
    original = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', collect);
});
afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
    for (const socket of accepted) socket.destroy();
    process.removeListener('uncaughtException', collect);
    for (const listener of original) process.on('uncaughtException', listener);
    jest.restoreAllMocks();
});
afterAll(async () => {
    if (ORIGINAL === undefined) delete process.env.SSRF_ALLOWED_HOSTS;
    else process.env.SSRF_ALLOWED_HOSTS = ORIGINAL;
    await new Promise((resolve) => target.close(resolve));
});

const start = async (limits?: Parameters<typeof startPinnedForwardProxy>[1]): Promise<number> => {
    proxy = await startPinnedForwardProxy(async () => ({ address: '127.0.0.1' }), limits);
    return Number(new URL(proxy.url).port);
};
/** 받은 요청마다 이 바이트를 그대로 보내고 닫는다 */
const replies = (...lines: string[]): void => {
    serve = (socket) => socket.once('data', () => socket.end(Buffer.from(`${lines.join('\r\n')}\r\n\r\n`, 'latin1')));
};
interface Reply { status: number; headers: http.IncomingHttpHeaders; body: string }
/** 평문 GET — 연결이 끊기면 'closed', 끝나지 않으면 'hang' */
function get(port: number): Promise<Reply | 'closed' | 'hang'> {
    return new Promise((resolve) => {
        const timer = setTimeout(() => { req.destroy(); resolve('hang'); }, GIVE_UP_MS);
        const done = (value: Reply | 'closed'): void => { clearTimeout(timer); resolve(value); };
        const req = http.get({ host: '127.0.0.1', port, path: `http://${HOST}:${targetPort}/`, agent: false }, (res) => {
            let body = '';
            res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
            res.on('end', () => done({ status: res.statusCode ?? 0, headers: res.headers, body }));
            res.on('error', () => done('closed'));
        });
        req.on('error', () => done('closed'));
    });
}
/** CONNECT 를 열고 첫 응답 줄과 소켓을 돌려준다 */
async function connect(port: number): Promise<{ line: string; socket: net.Socket }> {
    const socket = net.connect(port, '127.0.0.1');
    socket.on('error', () => undefined);
    socket.write(`CONNECT ${HOST}:${targetPort} HTTP/1.1\r\n\r\n`);
    const line = await new Promise<string>((resolve) => {
        socket.once('data', (chunk: Buffer) => resolve(chunk.toString().split('\r\n')[0]));
        socket.once('close', () => resolve('closed'));
    });
    return { line, socket };
}

describe('이상한 응답은 그 요청만 502 로 끝낸다', () => {
    it.each([
        ['상태 코드 000', ['HTTP/1.1 000 X', 'content-length: 0']],
        ['상태 코드 099', ['HTTP/1.1 099 X', 'content-length: 0']],
        ['상태 코드 1000', ['HTTP/1.1 1000 X', 'content-length: 0']],
        ['값에 제어 문자가 든 헤더', ['HTTP/1.1 200 OK', 'x-a: a\u0001b', 'content-length: 0']],
        ['값이 다른 중복 content-length', ['HTTP/1.1 200 OK', 'content-length: 0', 'content-length: 3']],
        ['요청하지 않은 업그레이드', ['HTTP/1.1 101 Switching Protocols', 'connection: upgrade', 'upgrade: websocket']],
        ['업그레이드 헤더도 없는 101', ['HTTP/1.1 101 Switching Protocols']],
        ['HTTP 가 아닌 응답', ['garbage']],
    ])('%s', async (_name, lines) => {
        const port = await start();
        replies(...lines);
        const reply = await get(port);
        expect(uncaught).toEqual([]);
        expect(reply).toMatchObject({ status: 502 });
        replies('HTTP/1.1 200 OK', 'content-length: 0');
        await expect(get(port)).resolves.toMatchObject({ status: 200 }); // 프록시는 계속 일한다
    });

    it('헤더를 쓰다 던져도(예상하지 못한 입력) 프로세스까지 올라가지 않는다', async () => {
        const port = await start();
        replies('HTTP/1.1 200 OK', 'content-length: 0');
        jest.spyOn(http.ServerResponse.prototype, 'writeHead').mockImplementationOnce(() => { throw new Error('writeHead'); });
        const reply = await get(port);
        expect(uncaught).toEqual([]);
        expect(reply).toMatchObject({ status: 502 });
    });
});

describe('응답 헤더', () => {
    it('프록시 구간의 헤더와 Connection 이 지목한 헤더는 빼고 나머지는 그대로 싣는다', async () => {
        const port = await start();
        replies('HTTP/1.1 200 OK', 'trailer: x-t', 'connection: close, X-Hop', 'x-hop: 1', 'keep-alive: timeout=5', 'proxy-authenticate: Basic',
            'x-keep: kept', 'set-cookie: a=1', 'set-cookie: b=2', 'content-length: 0');
        const reply = await get(port);
        expect(uncaught).toEqual([]);
        expect(reply).toMatchObject({ status: 200, headers: { 'x-keep': 'kept', 'set-cookie': ['a=1', 'b=2'] } });
        const names = Object.keys((reply as Reply).headers);
        for (const name of ['trailer', 'x-hop', 'proxy-authenticate']) expect(names).not.toContain(name);
    });

    it('실을 수 없는 이름·값은 그 헤더만 뺀다', () => {
        expect(forwardableHeaders({ 'x-a': 'a\u0001b', 'x b': '1', 'x-list': ['ok', 'bad\n'], 'x-ok': 'v', 'x-none': undefined })).toEqual({ 'x-ok': 'v' });
    });
});

describe('도중에 끊기는 연결', () => {
    it('본문 도중에 끊기면 그 응답만 끊는다', async () => {
        const port = await start();
        serve = (socket) => socket.once('data', () => { socket.write('HTTP/1.1 200 OK\r\ncontent-length: 99\r\n\r\nhi'); setTimeout(() => socket.resetAndDestroy(), 20); });
        await expect(get(port)).resolves.toBe('closed');
        expect(uncaught).toEqual([]);
    });

    it('터널이 어느 쪽에서 끊겨도 그 터널만 끝난다', async () => {
        const port = await start();
        serve = (socket) => socket.once('data', () => socket.resetAndDestroy());
        const remote = await connect(port);
        expect(remote.line).toContain('200');
        const closed = new Promise((resolve) => remote.socket.once('close', resolve));
        remote.socket.write('x');
        await closed;
        serve = (socket) => { socket.write('x'.repeat(100_000)); };
        const client = await connect(port);
        client.socket.resetAndDestroy();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(uncaught).toEqual([]);
    });

    it('연결을 받지 못한 오류(파일 수 한도 등)도 프로세스까지 올라가지 않는다', async () => {
        const created = jest.spyOn(http, 'createServer');
        const port = await start();
        const server = created.mock.results[0].value as http.Server;
        expect(() => server.emit('error', new Error('accept EMFILE'))).not.toThrow();
        replies('HTTP/1.1 200 OK', 'content-length: 0');
        await expect(get(port)).resolves.toMatchObject({ status: 200 });
    });
});

describe('상한', () => {
    it('동시에 여는 목적지 연결이 상한이면 새 요청은 503 이고, 자리가 나면 다시 받는다', async () => {
        const port = await start({ MAX_CONNECTIONS: 2, MAX_TOTAL_BYTES: 1_000_000 });
        serve = () => undefined;
        const held = await connect(port);
        expect(held.line).toContain('200');
        // 한 연결에 요청을 이어 보내면(파이프라이닝) 브라우저 연결 수로는 막히지 않는다
        const piped = net.connect(port, '127.0.0.1');
        piped.on('error', () => undefined);
        const request = `GET http://${HOST}:${targetPort}/ HTTP/1.1\r\nhost: ${HOST}\r\n\r\n`;
        let answers = '';
        piped.on('data', (chunk: Buffer) => { answers += chunk.toString(); });
        piped.write(request.repeat(5));
        await new Promise((resolve) => setTimeout(resolve, 150));
        expect(accepted).toHaveLength(2);
        accepted[1].write('HTTP/1.1 200 OK\r\ncontent-length: 0\r\n\r\n'); // 답은 순서대로 나간다 — 첫 요청이 끝나야 나머지가 보인다
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(answers.match(/^HTTP\/1\.1 \d{3}/gm)).toEqual(['HTTP/1.1 200', ...Array(4).fill('HTTP/1.1 503')]);
        held.socket.destroy();
        piped.destroy();
        await new Promise((resolve) => setTimeout(resolve, 50));
        replies('HTTP/1.1 200 OK', 'content-length: 0');
        await expect(get(port)).resolves.toMatchObject({ status: 200 });
        expect(uncaught).toEqual([]);
    });

    it.each(['평문', '터널'])('주고받은 바이트가 상한을 넘으면 모두 끊고 더 받지 않는다 — %s', async (kind) => {
        const port = await start({ MAX_CONNECTIONS: 8, MAX_TOTAL_BYTES: 200_000 });
        let sent = 0;
        serve = (socket) => {
            const pump = (): void => { while (!socket.destroyed && socket.write(Buffer.alloc(16_384))) sent += 16_384; };
            socket.on('drain', pump);
            if (kind === '평문') socket.once('data', () => { socket.write('HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n'); pump(); });
            else pump();
        };
        if (kind === '평문') await expect(get(port)).resolves.toBe('closed');
        else {
            const { socket } = await connect(port);
            socket.resume();
            await new Promise((resolve) => socket.once('close', resolve));
        }
        expect(sent).toBeLessThan(20_000_000);
        const before = accepted.length;
        await expect(get(port)).resolves.toBe('closed');
        expect(accepted).toHaveLength(before);
        expect(uncaught).toEqual([]);
    });
});
