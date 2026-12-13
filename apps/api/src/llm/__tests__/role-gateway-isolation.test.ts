/**
 * 역할 게이트웨이 클라이언트 — 재시도 중복 방지와 키 격리(LLMClient 를 가짜 HTTP 서버에 붙여 실제 전송 횟수·헤더를 센다).
 * - 게이트웨이 오류(429·503·401)는 SDK 재시도·게이트웨이 재시도 없이 호출당 1회만 나간다. 직결로 다시 보내지 않는다.
 * - 401 로 거절된 사용자 키의 차단은 그 키·그 경로에만 걸린다(다른 사용자 키·같은 키의 직결 경로는 그대로).
 * - 게이트웨이 경로의 Authorization 은 마스터키, 공급사 키는 x-api-key 로만. 직결 경로에는 마스터키를 싣지 않는다.
 * 키 값은 시험 전용 가짜 문자열이다.
 */
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { LLMClient } from '../client';

type Call = { path?: string; auth?: string; key?: string; retries?: string };
const okBody = JSON.stringify({ choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'ok' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } });

async function withServer(statusOf: (c: Call) => number, run: (url: string, calls: Call[]) => Promise<void>): Promise<void> {
    const calls: Call[] = [];
    const server = createServer(async (req, res) => {
        for await (const _chunk of req) { /* 본문은 보지 않는다 */ }
        const call: Call = { path: req.url, auth: req.headers.authorization, key: req.headers['x-api-key'] as string | undefined, retries: req.headers['x-litellm-num-retries'] as string | undefined };
        calls.push(call);
        const status = statusOf(call);
        res.writeHead(status, { 'content-type': 'application/json', ...(status === 429 ? { 'retry-after': '0' } : {}) });
        res.end(status === 200 ? okBody : JSON.stringify({ error: { message: `fixture ${status}` } }));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
        await run('http://127.0.0.1:' + (server.address() as AddressInfo).port, calls);
    } finally {
        server.closeAllConnections();
        server.close();
    }
}

const gatewayClient = (url: string, key: string, masterKey = 'fixture-master') => new LLMClient({
    baseUrl: url + '/direct', model: 'vendor/model', apiKey: key, providerId: 'openrouter', quotaExempt: true,
    gateway: { url, modelPrefix: 'openrouter', masterKey },
});
const directClient = (url: string, key: string) => new LLMClient({ baseUrl: url + '/direct', model: 'vendor/model', apiKey: key, providerId: 'openrouter', quotaExempt: true });
const messages = [{ role: 'user' as const, content: 'ping' }];

it('게이트웨이 429·503·401 은 SDK·게이트웨이 재시도 없이 호출당 1회 — 직결 재전송 0', async () => {
    const plan: Record<string, number> = { 'fixture-r429': 429, 'fixture-r503': 503, 'fixture-r401': 401 };
    await withServer((c) => plan[c.key ?? ''] ?? 200, async (url, calls) => {
        for (const [key, status] of Object.entries(plan)) {
            await expect(gatewayClient(url, key).chat(messages)).rejects.toMatchObject({ status });
        }
        expect(calls).toHaveLength(3);
        expect(calls.every((c) => c.path === '/v1/chat/completions' && c.retries === '0' && c.auth === 'Bearer fixture-master')).toBe(true);
    });
}, 15000);

it('401 로 거절된 키의 차단은 그 키·게이트웨이 경로에만 — 다른 사용자 키와 같은 키의 직결 경로는 그대로 전송', async () => {
    await withServer((c) => (c.path?.startsWith('/v1/') && c.key === 'fixture-key-a' ? 401 : 200), async (url, calls) => {
        await expect(gatewayClient(url, 'fixture-key-a').chat(messages)).rejects.toMatchObject({ status: 401 });
        // 같은 키·같은 경로는 냉각 동안 보내지 않는다(서버 호출 수 그대로)
        await expect(gatewayClient(url, 'fixture-key-a').chat(messages)).rejects.toMatchObject({ status: 401 });
        expect(calls).toHaveLength(1);
        await expect(gatewayClient(url, 'fixture-key-b').chat(messages)).resolves.toMatchObject({ content: 'ok' });
        await expect(directClient(url, 'fixture-key-a').chat(messages)).resolves.toMatchObject({ content: 'ok' });
        expect(calls).toHaveLength(3);
        expect(calls[1]).toMatchObject({ path: '/v1/chat/completions', auth: 'Bearer fixture-master', key: 'fixture-key-b' });
        // 직결 경로: 공급사 키는 Authorization 으로만, 마스터키·x-api-key 없음
        expect(calls[2]).toMatchObject({ path: '/direct/chat/completions', auth: 'Bearer fixture-key-a', key: undefined });
    });
}, 15000);

it('게이트웨이 401은 사용자 키 거절로 단정하지 않고 마스터키 교체 즉시 재검증한다', async () => {
    await withServer((c) => c.auth === 'Bearer fixture-old' ? 401 : 200, async (url, calls) => {
        for (let i = 0; i < 2; i++) {
            await expect(gatewayClient(url, 'fixture-same', 'fixture-old').chat(messages))
                .rejects.toMatchObject({ status: 401, code: 'gateway_auth_failed' });
        }
        expect(calls).toHaveLength(1);
        await expect(gatewayClient(url, 'fixture-same', 'fixture-new').chat(messages)).resolves.toMatchObject({ content: 'ok' });
        expect(calls).toHaveLength(2);
    });
});

it.each([undefined, '', '  ', 'sk-no-key'])('역할 게이트웨이 활성 시 미설정 마스터키는 설정 검증에서 거절한다 (%s)', (key) => {
    const { envSchema } = jest.requireActual('../../config/env.schema') as typeof import('../../config/env.schema');
    const config = { NODE_ENV: 'test', LLM_ROLE_GATEWAY_PROVIDERS: 'inherit', LLM_API_KEY: key };
    const invalid = envSchema.safeParse(config);
    expect(invalid.error?.issues.some(issue => issue.path[0] === 'LLM_API_KEY')).toBe(true);
    expect(envSchema.safeParse({ ...config, LLM_ROLE_GATEWAY_PROVIDERS: '' }).success).toBe(true);
    expect(envSchema.safeParse({ ...config, LLM_API_KEY: 'fixture-valid' }).success).toBe(true);
});

it('계정 한정 역할 게이트웨이는 마스터 키와 단일 대상을 요구하며 전역 설정을 거절한다', () => {
    const { envSchema } = jest.requireActual('../../config/env.schema') as typeof import('../../config/env.schema');
    const config = { NODE_ENV: 'test', LLM_API_KEY: 'fixture-valid', LLM_GATEWAY_PROVIDERS: 'one,two', LLM_ROLE_GATEWAY_CANARY: 'one:trial' };
    expect(envSchema.safeParse(config).success).toBe(true);
    for (const override of [
        { LLM_API_KEY: '' }, { LLM_ROLE_GATEWAY_PROVIDERS: 'inherit' },
        { LLM_ROLE_GATEWAY_PROVIDERS: 'one' }, { LLM_ROLE_GATEWAY_CANARY: 'other:trial' },
        { LLM_ROLE_GATEWAY_CANARY: 'one:*' }, { LLM_ROLE_GATEWAY_CANARY: 'one:' },
        { LLM_ROLE_GATEWAY_CANARY: 'one:trial,two:trial' },
    ]) expect(envSchema.safeParse({ ...config, ...override }).success).toBe(false);
});
