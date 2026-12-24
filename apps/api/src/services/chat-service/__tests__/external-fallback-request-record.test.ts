/**
 * 채팅 요청 기록 — 요청 하나의 결과는 마지막에 한 번만 남는다.
 *
 * 회귀(2026-12-17 운영): 외부 모델이 실패해 기본 모델이 답한 요청 37건이 SLO 에 실패로 잡혔다. 두 시도가 같은 request_id 로
 * 행을 넣는데 chat_requests 는 먼저 온 행만 남겨(ON CONFLICT DO NOTHING) 뒤의 성공이 버려졌다.
 * 같은 날 사용자 중단 3건도 provider 가 중단을 UPSTREAM_ERROR 로 던져 CLIENT_ABORTED 이면서 status 는 error 로 남았다.
 */
const insert = jest.fn(async (_row: Record<string, unknown>) => undefined);
jest.mock('../../../data/models/unified-database', () => ({ ...jest.requireActual('../../../data/models/unified-database'), getPool: () => ({}) }));
jest.mock('../../../data/repositories/chat-request-repository', () => ({
    ChatRequestRepository: jest.fn().mockImplementation(() => ({ insert, upsertFingerprint: async () => undefined })),
}));

import { streamFromExternalProvider } from '../external-fallback';
import type { ResolvedProvider } from '../../../providers/provider-router';
import { ProviderError } from '../../../providers/provider-errors';
import { runWithRequestContext } from '../../../utils/request-context';

type StreamImpl = (opts: unknown, cb: { onToken?: (t: string) => void }) => Promise<unknown>;

function makeResolved(providerId: string, modelId: string, streamChat: StreamImpl): ResolvedProvider {
    return {
        providerId, modelId, fullId: `${providerId}:${modelId}`,
        provider: {
            id: providerId, sdkType: providerId === 'local-llm' ? 'local-llm' : 'openai-compatible', displayName: providerId,
            getCapabilities: () => ({ streaming: true, toolCalling: false, vision: true, thinking: false }),
            listModels: async () => [], validateCredentials: async () => ({ ok: true }), streamChat,
        },
    } as unknown as ResolvedProvider;
}

const answering: StreamImpl = async (_opts, cb) => {
    cb.onToken?.('로컬응답');
    return { content: '로컬응답', usage: {}, finishReason: 'stop' };
};
const failing = (code: 'INVALID_API_KEY' | 'UPSTREAM_ERROR'): StreamImpl => async () => { throw new ProviderError(code, '외부 실패'); };

/** 요청 하나를 돌리고 저장된 행을 돌려준다. 채팅이 실패해도 던지지 않고 failed 로 알린다. */
async function runChat(external: ResolvedProvider, p: { resolveLocal: () => Promise<ResolvedProvider>; abortSignal?: AbortSignal }) {
    const deps = { currentUserContext: null, allowedTools: [], providerRouter: { resolve: p.resolveLocal, getExternalKeysRepo: () => undefined } } as never;
    const req = { message: '안녕', userId: 'u1', userRole: 'user', ...(p.abortSignal ? { abortSignal: p.abortSignal } : {}) } as never;
    const failed = await runWithRequestContext({ requestId: 'req-1' }, () => streamFromExternalProvider(deps, external, req, () => {}))
        .then(() => false, () => true);
    await new Promise((r) => setImmediate(r));
    return { failed, rows: insert.mock.calls.map(([row]) => row) };
}
const local = (impl: StreamImpl) => async () => makeResolved('local-llm', 'base', impl);

beforeEach(() => insert.mockClear());

describe('채팅 요청 기록 — 외부 실패 뒤 기본 모델 폴백', () => {
    it('기본 모델이 답하면 성공 한 행만 남긴다', async () => {
        const { failed, rows } = await runChat(makeResolved('hasa', 'm', failing('INVALID_API_KEY')), { resolveLocal: local(answering) });

        expect(failed).toBe(false);
        expect(rows).toEqual([expect.objectContaining({ requestId: 'req-1', status: 'ok', errorCode: undefined, providerId: 'local-llm' })]);
    });

    it('첫 토큰 시간은 실패한 외부 시도에서 기다린 시간까지 센다', async () => {
        const before = Date.now();
        const slowFail: StreamImpl = async () => {
            await new Promise((r) => setTimeout(r, 120));
            throw new ProviderError('UPSTREAM_ERROR', '외부 실패');
        };
        const { rows } = await runChat(makeResolved('hasa', 'm', slowFail), { resolveLocal: local(answering) });

        const row = rows.at(-1) as { status: string; startedAt: Date; ttftMs: number; totalMs: number };
        expect(row.status).toBe('ok');
        expect(row.ttftMs).toBeGreaterThanOrEqual(110);
        expect(row.totalMs).toBeGreaterThanOrEqual(row.ttftMs);
        expect(row.startedAt.getTime()).toBeLessThan(before + 100);
    });

    it('기본 모델도 실패하면 마지막 실패 한 행만 남긴다', async () => {
        const { failed, rows } = await runChat(makeResolved('hasa', 'm', failing('INVALID_API_KEY')), { resolveLocal: local(failing('UPSTREAM_ERROR')) });

        expect(failed).toBe(true);
        expect(rows).toEqual([expect.objectContaining({ status: 'error', errorCode: 'UPSTREAM_ERROR', providerId: 'local-llm' })]);
    });

    it('기본 모델을 찾지 못하면 외부 실패를 남긴다', async () => {
        const { failed, rows } = await runChat(makeResolved('hasa', 'm', failing('INVALID_API_KEY')), { resolveLocal: async () => { throw new Error('없음'); } });

        expect(failed).toBe(true);
        expect(rows).toEqual([expect.objectContaining({ status: 'error', errorCode: 'INVALID_API_KEY', providerId: 'hasa' })]);
    });

    it('토큰이 나간 뒤 실패해 폴백하지 않으면 외부 실패를 남긴다', async () => {
        const midway: StreamImpl = async (_o, cb) => { cb.onToken?.('일부'); throw new ProviderError('UPSTREAM_ERROR', '중간 끊김'); };
        const { failed, rows } = await runChat(makeResolved('hasa', 'm', midway), { resolveLocal: local(answering) });

        expect(failed).toBe(true);
        expect(rows).toEqual([expect.objectContaining({ status: 'error', errorCode: 'UPSTREAM_ERROR', providerId: 'hasa' })]);
    });
});

describe('채팅 요청 기록 — 사용자 중단', () => {
    it('provider 가 중단을 UPSTREAM_ERROR 로 던져도 aborted 로 남긴다', async () => {
        const controller = new AbortController();
        const cutOff: StreamImpl = async () => { controller.abort(); throw new ProviderError('UPSTREAM_ERROR', '호출 중단'); };
        const { failed, rows } = await runChat(makeResolved('hasa', 'm', cutOff), { resolveLocal: local(answering), abortSignal: controller.signal });

        expect(failed).toBe(true);
        expect(rows).toEqual([expect.objectContaining({ status: 'aborted', errorCode: 'CLIENT_ABORTED' })]);
    });
});
