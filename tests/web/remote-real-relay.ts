/**
 * 시험이 쓰는 진짜 중계 — `apps/api/src/remote-relay` 를 그 자리의 코드 그대로 묶어 이 프로세스에서 연다.
 * 서버의 나머지(DB, .env, 로그 파일)가 딸려 오지 않게, 중계가 기대는 바깥 것만 시험용으로 갈아 끼운다.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { relative, resolve } from 'node:path';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';
import type * as Relay from '../../apps/api/src/remote-relay/socket';

/** 그대로 쓰는 파일. 이 가운데 하나만 바뀐 PR 에서도 이 시험이 돌아야 해서 온전한 경로로 적는다(scripts/ci/web-tests-needed.mjs) */
const REAL = [
    'apps/api/src/auth/api-key-utils.ts',
    'apps/api/src/config/remote-relay.ts',
    'apps/api/src/config/secure-defaults.ts',
    'apps/api/src/config/timeouts.ts',
    'apps/api/src/data/retry-wrapper.ts',
    'apps/api/src/remote-relay/rooms.ts',
    'apps/api/src/remote-relay/socket.ts',
    'apps/api/src/security/cors-policy.ts',
    'apps/api/src/sockets/ws-connection-guard.ts',
    'apps/api/src/utils/client-ip.ts',
    'apps/api/src/utils/event-bus.ts',
];

const CONFIG = 'export const getConfig = () => ({ trustedProxies: [], corsOrigins: globalThis.relayOrigins });';
const STAND_IN: Record<string, string> = {
    'apps/api/src/config/index.ts': CONFIG,
    'apps/api/src/config/env.ts': CONFIG,
    'apps/api/src/config/api-key-scopes.ts': 'export const API_KEY_ACCESS = { remoteRelay: "bridge" };',
    // DB 를 다시 묻는 횟수와 사이 — 이 시험은 DB 를 쓰지 않는다
    'apps/api/src/config/runtime-limits.ts': 'export const RETRY_DEFAULTS = {};',
    'apps/api/src/utils/logger.ts': 'const f = () => undefined; export const createLogger = () => ({ debug: f, info: f, warn: f, error: f });',
    // 키마다 사용자 하나. 정해 둔 키가 있으면 그것만 받는다. 스코프가 모자란 키는 쓰지 않으므로 감사 기록은 불리지 않는다
    'apps/api/src/sockets/ws-auth.ts': `export const resolveAuthFromApiKey = async (key) =>
        (globalThis.relayKey ?? key) !== key ? { userId: null, apiKeyId: null } : ({ userId: 'user of ' + key, apiKeyId: 'id of ' + key, apiKeyScopes: ['bridge'], tokenExpiresAtMs: null });`,
    'apps/api/src/security/security-audit.ts': 'export const auditSecurityEvent = async () => { throw new Error("감사"); };',
    'apps/api/src/data/models/unified-database.ts': 'export const getUnifiedDatabase = () => { throw new Error("DB"); };',
};

let attach: Promise<typeof Relay.attachRemoteRelay> | null = null;
async function load(): Promise<typeof Relay.attachRemoteRelay> {
    const root = process.cwd();
    const entry = resolve(root, 'apps/api/src/remote-relay/socket.ts');
    const made = await build({
        entryPoints: [entry],
        absWorkingDir: root, bundle: true, write: false, metafile: true, platform: 'node', format: 'cjs', packages: 'external', logLevel: 'warning',
        plugins: [{
            name: 'stand-in',
            setup: (b) => b.onLoad({ filter: /\/apps\/api\/src\/.*\.ts$/ }, ({ path }) => {
                const contents = STAND_IN[relative(root, path)];
                return contents === undefined ? undefined : { contents, loader: 'js' };
            }),
        }],
    });
    // 중계가 다른 파일에 기대기 시작하면 여기서 안다
    assert.deepEqual(Object.keys(made.metafile.inputs).filter((f) => !(f in STAND_IN)).sort(), REAL);
    const module = { exports: {} as typeof Relay };
    new Function('require', 'module', 'exports', made.outputFiles[0].text)(createRequire(entry), module, module.exports);
    return module.exports.attachRemoteRelay;
}

/** 이 컴퓨터의 임시 포트에 중계를 켠다. 한 번에 하나만 쓴다. `key` 를 주면 PC 의 키로 그것만 받는다 */
export async function openRelay(key?: string) {
    const server = createServer();
    const relay = (await (attach ??= load()))(new WebSocketServer({ server }), true)!;
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    Object.assign(globalThis, { relayOrigins: `http://${base}`, relayKey: key });
    return {
        relay, server, base,
        close: async () => {
            relay.stop();
            server.closeAllConnections();
            await new Promise((go) => server.close(go));
        },
    };
}

/** 그 서버가 내준 화면의 웹소켓. node 의 것은 브라우저와 달리 `Origin` 을 붙이지 않는다 */
export function browserSocket(base: string): new (url: string) => WebSocket {
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { protocol: 'http:', host: base } });
    const Real = globalThis.WebSocket;
    return class extends Real {
        constructor(url: string) {
            super(url, { headers: { origin: `http://${base}` } } as unknown as string[]);
        }
    };
}
