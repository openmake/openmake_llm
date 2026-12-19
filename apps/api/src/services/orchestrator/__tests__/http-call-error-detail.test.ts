/**
 * capability HTTP 실패의 진단 정보(HttpCallError.detail) — 로그 전용.
 * 운영 — `[RerankShadow] 리랭킹 skip: HTTP 403 {"error":{"message":"litellm.PermissionDeniedError: ... failed with the error abo` 에서
 * 끊겨 upstream 사유가 어디에도 남지 않았다(14일 403 69건). 오류 문구(message)는 사용자 안내로도 쓰여 그대로 두고, 본문 앞부분과
 * 단서 헤더를 detail 에 따로 싣는다.
 */
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { callBinary, callJson, HttpCallError, httpErrorDetail } from '../http-call';
import { __resetExternalThrottleForTest } from '../../../llm/external-throttle';
import { CAPABILITY_HTTP_ERROR_LOG } from '../../../config/capabilities';

const target = {
    capability: 'text.embed', fullId: 'hasa:nemotron-embed-8b', providerId: 'hasa', model: 'hasa/nemotron-embed-8b', baseUrl: 'http://gw', endpoint: '/v1/embeddings',
    headers: { Authorization: 'Bearer m', 'x-api-key': 'k' }, params: {}, source: 'user', transport: 'gateway',
} as const;

/** LiteLLM 이 돌려준 403 — 앞 160자는 머리말뿐이고 upstream 사유는 그 뒤에 있다 */
const UPSTREAM_REASON = 'upstream said: organization quota exhausted for embeddings (plan=free, resets 2026-12-20T00:00:00Z)';
const body = JSON.stringify({ error: {
    message: `litellm.PermissionDeniedError: OpenAIException - Error code: 403\n\nLiteLLM: model group 'hasa/nemotron-embed-8b' failed with the error above. ${UPSTREAM_REASON}`,
    type: 'permission_error', param: null, code: '403',
} });

const realFetch = global.fetch;
const answer = (status: number, text: string, headers: Record<string, string> = {}): void => {
    global.fetch = (async () => new Response(text, { status, headers })) as unknown as typeof fetch;
};

beforeEach(() => { __resetExternalThrottleForTest(); });
afterEach(() => { global.fetch = realFetch; });

describe('http-call — 실패 응답의 진단 정보', () => {
    it('문구는 종전대로 앞 160자, detail 에는 그 뒤의 upstream 사유와 단서 헤더가 있다', async () => {
        answer(403, body, { 'Retry-After': '30', 'x-ratelimit-remaining-requests': '0', 'set-cookie': 'sid=secret', 'content-type': 'application/json' });
        const err = await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e) as HttpCallError;
        expect(err).toBeInstanceOf(HttpCallError);
        expect(err.message).toBe(`HTTP 403 ${body.slice(0, 160).replace(/\s+/g, ' ')}`);
        expect(err.message).not.toContain(UPSTREAM_REASON);
        expect(err.detail?.bodyHead).toContain(UPSTREAM_REASON);
        expect(err.detail?.bodyHead).not.toMatch(/\n/);
        expect(err.detail?.hintHeaders).toEqual({ 'retry-after': '30', 'x-ratelimit-remaining-requests': '0' });
    });

    it('detail 은 열거되지 않는다 — 오류 객체를 JSON 으로 옮겨도 본문이 실리지 않는다', async () => {
        answer(403, body);
        const err = await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e) as HttpCallError;
        expect(err.detail).toBeDefined();
        expect(Object.keys(err)).not.toContain('detail');
        expect(JSON.stringify(err)).not.toContain(UPSTREAM_REASON);
    });

    it('바이너리 호출의 실패도 같은 진단 정보를 싣는다', async () => {
        answer(429, body, { 'retry-after': '12' });
        const err = await callBinary(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e) as HttpCallError;
        expect(err.status).toBe(429);
        expect(err.detail?.bodyHead).toContain(UPSTREAM_REASON);
        expect(err.detail?.hintHeaders).toEqual({ 'retry-after': '12' });
    });

    it('키 거절 문구로 바뀌어도 detail 에 본문이 남는다', async () => {
        answer(401, JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }));
        const err = await callJson(target as never, { timeoutMs: 1000 }).catch((e: unknown) => e) as HttpCallError;
        expect(err.keyRejected).toBe(true);
        expect(err.detail?.bodyHead).toContain('Incorrect API key provided');
    });
});

describe('httpErrorDetail — 상한', () => {
    it('본문은 BODY_CHARS 글자에서, 헤더 값은 HEADER_VALUE_CHARS 에서 자른다(여러 바이트 글자 포함)', () => {
        const long = '가'.repeat(CAPABILITY_HTTP_ERROR_LOG.BODY_CHARS + 500);
        const d = httpErrorDetail(Buffer.from(long, 'utf8'), new Headers({ 'retry-after': 'x'.repeat(CAPABILITY_HTTP_ERROR_LOG.HEADER_VALUE_CHARS + 50) }));
        expect(d.bodyHead).toBe('가'.repeat(CAPABILITY_HTTP_ERROR_LOG.BODY_CHARS));
        expect(d.hintHeaders['retry-after']).toHaveLength(CAPABILITY_HTTP_ERROR_LOG.HEADER_VALUE_CHARS);
    });

    it('헤더가 없으면 단서 헤더는 비고, 본문 공백은 한 칸으로 줄인다', () => {
        expect(httpErrorDetail(Buffer.from('  a\n\n b\t c  '))).toEqual({ bodyHead: 'a b c', hintHeaders: {} });
    });
});
