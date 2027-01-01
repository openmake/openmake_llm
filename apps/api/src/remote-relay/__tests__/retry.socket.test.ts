/**
 * 중계의 경로에서 DB 가 잠깐 실패해 다시 해 볼 때의 로그. 저장소와 재시도 계층은 진짜를 쓰고, 막은 것은 DB 연결과 로그를 받는 곳뿐이다.
 */
const mockLines: unknown[][] = [];
jest.mock('../../utils/logger', () => {
    const at = (level: string, category: string) => (...args: unknown[]) => { mockLines.push([level, category, ...args]); };
    return {
        createLogger: (category: string) => ({ debug: () => undefined, info: at('info', category), warn: at('warn', category), error: at('error', category) }),
    };
});
const mockDb: { current: object } = { current: {} };
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => mockDb.current }));

import { createServer } from 'http';
import type { AddressInfo } from 'net';
import type { Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { generateApiKey, hashApiKey } from '../../auth/api-key-utils';
import { closeServerConnections } from '../../boot/graceful-shutdown';
import { REMOTE_RELAY } from '../../config/remote-relay';
import { RETRY_DEFAULTS } from '../../config/runtime-limits';
import { ApiKeyRepository } from '../../data/repositories/api-key-repository';
import { AuditRepository } from '../../data/repositories/audit-repository';
import { withErrorKindsOnly, withRetry, withTransaction } from '../../data/retry-wrapper';
import { UserRepository } from '../../data/repositories/user-repository';
import { attachRemoteRelay } from '../socket';

const SECRET = 'do-not-log-5ec2e7';
const KINDS = {
    조회: /FROM user_api_keys/, 사용자: /FROM users/, '사용 기록': /INSERT INTO api_usage/, 감사: /INSERT INTO audit_logs/,
};

/** 종류마다 처음 한 번은 실패하는 DB. 오류의 글과 딸린 값에 비밀이 들어 있다 */
function flakyDb(scopes: string[], failure: () => unknown): { pool: Pool; failed: Set<string> } {
    const failed = new Set<string>();
    const query = async (sql: string): Promise<object> => {
        for (const [kind, pattern] of Object.entries(KINDS)) {
            if (!pattern.test(sql) || failed.has(kind)) continue;
            failed.add(kind);
            throw failure();
        }
        if (KINDS.조회.test(sql)) return { rows: [{ id: 'k1', user_id: 'u1', scopes, is_active: true }], rowCount: 1 };
        if (KINDS.사용자.test(sql)) return { rows: [{ id: 'u1', role: 'user', is_active: true }], rowCount: 1 };
        return { rows: [], rowCount: 0 };
    };
    return { pool: { query } as unknown as Pool, failed };
}

const refused = (code?: string) => () => Object.assign(new TypeError(`${SECRET} 연결이 끊김`), { code, detail: SECRET });
const reset = refused('ECONNRESET');

it.each<[string, string[], () => unknown, string, string[]]>([
    ['붙는 PC', ['bridge'], reset, 'ECONNRESET', ['조회', '사용자', '사용 기록']],
    ['스코프가 모자란 키', ['chat'], reset, 'ECONNRESET', ['조회', '사용자', '사용 기록', '감사']],
    ['코드가 없는 오류', ['bridge'], () => new Error('timeout exceeded when trying to connect'), 'Error', ['조회', '사용자', '사용 기록']],
])('%s: 다시 해 볼 때 오류의 종류만 남긴다', async (_name, scopes, failure, kind, kinds) => {
    jest.replaceProperty(RETRY_DEFAULTS as { BASE_DELAY_MS: number }, 'BASE_DELAY_MS', 1);
    jest.replaceProperty(RETRY_DEFAULTS as { JITTER_MAX_MS: number }, 'JITTER_MAX_MS', 1);
    const { pool, failed } = flakyDb(scopes, failure);
    const [keys, users, audits] = [new ApiKeyRepository(pool), new UserRepository(pool), new AuditRepository(pool)];
    mockDb.current = {
        getApiKeyByHash: keys.getApiKeyByHash.bind(keys), recordApiKeyUsage: keys.recordApiKeyUsage.bind(keys),
        getUserById: users.getUserById.bind(users), logAudit: audits.logAudit.bind(audits),
    };
    const server = createServer();
    const chat = new WebSocketServer({ server });
    const relay = attachRemoteRelay(chat, true)!;
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    mockLines.length = 0;

    const key = generateApiKey();
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}${REMOTE_RELAY.PATH}`, { headers: { authorization: `Bearer ${key}` } });
    ws.on('error', () => undefined);
    const status = await new Promise((r) => {
        ws.on('open', () => r(101));
        ws.on('unexpected-response', (_q, res) => { r(res.statusCode); ws.terminate(); });
    });
    expect(status).toBe(scopes.includes('bridge') ? 101 : 403);
    for (let i = 0; i < 100 && failed.size < kinds.length; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 30));
    relay.stop();
    await closeServerConnections(server, chat, 200);

    expect([...failed].sort()).toEqual([...kinds].sort());
    const retries = mockLines.filter(([level, category]) => level === 'warn' && category === 'RetryWrapper');
    expect(retries.map(([, , , meta]) => meta)).toEqual(kinds.map(() => ({ error: kind })));
    const all = JSON.stringify(mockLines);
    for (const secret of [SECRET, 'timeout exceeded', key.slice(9, 21), hashApiKey(key).slice(0, 12)]) expect(all).not.toContain(secret);
});

it('이 경로 밖의 로그는 그대로다. 안에서는 되돌리지 못한 오류도 종류만 남긴다', async () => {
    const once = () => {
        let failed = false;
        return withRetry(async () => { if (!failed) { failed = true; throw reset(); } }, { baseDelayMs: 1 });
    };
    const undone = () => withTransaction({
        connect: async () => ({ query: async () => { throw new RangeError(SECRET); }, release: () => undefined }),
    }, async () => undefined).catch(() => undefined);
    const logged = async (run: () => Promise<unknown>) => { mockLines.length = 0; await run(); return JSON.stringify(mockLines); };
    expect(await logged(once)).toContain(`${SECRET} 연결이 끊김`);
    expect(await logged(undone)).toContain(`원본 에러 유지: ${SECRET}`);
    expect(await logged(() => withErrorKindsOnly(once))).toContain('{"error":"ECONNRESET"}');
    expect(await logged(() => withErrorKindsOnly(undone))).toContain('원본 에러 유지: RangeError');
    expect(await logged(() => withErrorKindsOnly(() => Promise.all([once(), undone()])))).not.toContain(SECRET);
});
