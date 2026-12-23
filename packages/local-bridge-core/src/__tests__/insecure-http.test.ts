/**
 * 암호화 없는 원격 서버에는 붙지 않는다 — 2026-12-23 보안 점검 B-6. 접속 헤더에 API key 가 실린다.
 */
import * as os from 'os';
import { BridgeConnection } from '../connection';
import { PLAIN_REMOTE_REFUSED_ERROR } from '../constants';
import { BridgeCore } from '../core';
import { isPlainRemoteBridge } from '../endpoints';

describe('isPlainRemoteBridge', () => {
    it.each(['http://example.com', 'HTTP://example.com', ' http://192.0.2.10:52416', 'ws://example.com', 'WS://example.com', 'http://localhost.example.com', 'http://127.0.0.1@example.com'])(
        '%s — 막는다', (u) => expect(isPlainRemoteBridge(u)).toBe(true));
    it.each(['https://example.com', 'wss://example.com', 'http://localhost:52416', 'ws://localhost', 'http://127.0.0.1:1', 'ws://[::1]:1'])(
        '%s — 통과', (u) => expect(isPlainRemoteBridge(u)).toBe(false));
});

describe('BridgeConnection', () => {
    const connect = async (serverUrl: string, allowInsecureHttp?: boolean): Promise<{ headers: jest.Mock; status: jest.Mock }> => {
        const core = new BridgeCore({ folder: os.tmpdir(), confirm: async () => 'no', sandboxProfileDir: '' });
        // 헤더를 물을 때 던져 소켓을 만들지 않는다 — 여기까지 왔는지만 본다.
        const headers = jest.fn(() => { throw new Error('헤더까지 왔다'); });
        const status = jest.fn();
        const c = new BridgeConnection({ serverUrl, core, deviceId: 'd', label: 'l', headers, onStatus: status, ...(allowInsecureHttp === undefined ? {} : { allowInsecureHttp }) });
        await c.connect();
        c.disconnect();
        return { headers, status };
    };
    it('원격 http 는 헤더를 만들기 전에 이유를 알리고 멈춘다', async () => {
        const { headers, status } = await connect('http://bridge.invalid:52416');
        expect(headers).not.toHaveBeenCalled();
        expect(status.mock.calls[0]).toEqual([PLAIN_REMOTE_REFUSED_ERROR, 'auth_error', PLAIN_REMOTE_REFUSED_ERROR]);
    });
    it('명시로 허용했거나 https·이 PC 면 종전대로 진행한다', async () => {
        for (const [u, allow] of [['http://bridge.invalid:52416', true], ['https://bridge.invalid', undefined], ['http://127.0.0.1:1', undefined]] as const) {
            expect((await connect(u, allow)).headers).toHaveBeenCalledTimes(1);
        }
    });
});
