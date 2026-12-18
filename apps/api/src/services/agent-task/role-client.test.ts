// TURN_RETRY_* 는 .env 에 좌우된다 — 재시도 2회·백오프 1ms 로 고정해 결정적으로 만든다.
jest.mock('../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../config/runtime-limits');
    return {
        ...actual,
        AGENT_TASK_LIMITS: {
            ...actual.AGENT_TASK_LIMITS,
            TURN_RETRY_MAX: 2,
            TURN_RETRY_BACKOFF_MS: 1,
            TURN_CALL_TIMEOUT_RETRY_MAX: 1,
            TURN_EXTERNAL_IDLE_RETRY_MAX: 1,
            TURN_RATE_LIMIT_WAIT_MAX: 2,
            TURN_RATE_LIMIT_WAIT_BASE_MS: 1,
            TURN_RATE_LIMIT_WAIT_TOTAL_MS: 60_000,
        },
    };
});
jest.mock('../../config/agent-task-turn-loop', () => {
    const actual = jest.requireActual('../../config/agent-task-turn-loop');
    return { ...actual, AGENT_TASK_TURN_LOOP: { ...actual.AGENT_TASK_TURN_LOOP, THINKING_DOWNGRADE_AFTER_FAILURES: 2 } };
});
// 로컬 폴백 경로가 실제 클라이언트를 만들지 않게 차단(이 스위트는 재시도 정책만 검증).
jest.mock('../../llm', () => ({ createClient: jest.fn() }));
jest.mock('../model-role-resolver', () => ({ resolveRoleClientForUser: jest.fn() }));
jest.mock('../../config/model-roles', () => ({ getModelForRole: (role: string) => `local-${role}-model` }));
const mockLogger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => ({ createLogger: () => mockLogger }));

import {
    chatTurnWithRoleFallback, idleLimitsFor, initAgentRoleState, isTransientLLMError, ModelSwitchRequired, modelSwitchReasonOf, TurnCallCapExceeded, TurnCallIdle,
    type AgentRoleState,
} from './role-client';
import { ProviderError } from '../../providers/provider-errors';
import type { LLMClient } from '../../llm';
import { createClient } from '../../llm';
import { resolveRoleClientForUser } from '../model-role-resolver';

/** status 를 가진 오류 생성(openai SDK APIError 형태 흉내). */
function statusError(status: number, message = `http ${status}`): Error {
    const e = new Error(message) as Error & { status: number };
    e.status = status;
    return e;
}

/** chat 이 impls 를 순서대로 소비하는 가짜 클라이언트 상태. */
function fakeState(impls: Array<() => Promise<unknown>>): { state: AgentRoleState; calls: () => number } {
    let i = 0;
    const chat = jest.fn(() => {
        const impl = impls[Math.min(i, impls.length - 1)];
        i++;
        return impl();
    });
    const client = { derive: () => ({ chat }) } as unknown as LLMClient;
    return { state: { client, external: false, fallbackDone: true }, calls: () => i };
}

const params = (signal: AbortSignal = new AbortController().signal) => ({
    conversation: [], tools: [], signal, taskId: 't1', userId: 'u1',
});

describe('isTransientLLMError', () => {
    it('5xx·408·429 는 일시적', () => {
        expect(isTransientLLMError(statusError(500))).toBe(true);
        expect(isTransientLLMError(statusError(503))).toBe(true);
        expect(isTransientLLMError(statusError(408))).toBe(true);
        expect(isTransientLLMError(statusError(429))).toBe(true);
    });

    it('그 외 4xx 는 비일시적', () => {
        expect(isTransientLLMError(statusError(400))).toBe(false);
        expect(isTransientLLMError(statusError(404))).toBe(false);
    });

    it('status 없는 연결류 메시지는 일시적', () => {
        expect(isTransientLLMError(new Error('Connection error.'))).toBe(true);
        expect(isTransientLLMError(new Error('Request timed out.'))).toBe(true);
        expect(isTransientLLMError(new Error('read ECONNRESET'))).toBe(true);
    });

    it('abort·도메인 오류는 비일시적', () => {
        expect(isTransientLLMError(new Error('Request was aborted.'))).toBe(false);
        expect(isTransientLLMError(new Error('invalid tool arguments'))).toBe(false);
    });
});

describe('chatTurnWithRoleFallback 재시도', () => {
    it('일시적 오류는 재시도 후 성공을 반환하고 onRetry 를 호출한다', async () => {
        const ok = { content: 'done' };
        const { state, calls } = fakeState([
            () => Promise.reject(new Error('Connection error.')),
            () => Promise.resolve(ok),
        ]);
        const onRetry = jest.fn();
        const result = await chatTurnWithRoleFallback(state, { ...params(), onRetry });
        expect(result).toBe(ok);
        expect(calls()).toBe(2);
        expect(onRetry).toHaveBeenCalledTimes(1);
        expect(onRetry).toHaveBeenCalledWith(
            expect.objectContaining({ attempt: 1, maxAttempts: 2, error: 'Connection error.' }));
    });

    it('재시도 소진 시 마지막 오류를 throw 한다', async () => {
        const { state, calls } = fakeState([
            () => Promise.reject(statusError(500, 'upstream down')),
        ]);
        await expect(chatTurnWithRoleFallback(state, params())).rejects.toThrow('upstream down');
        expect(calls()).toBe(3); // 최초 1 + 재시도 2
    });

    it('비일시적 오류는 재시도 없이 즉시 throw 한다', async () => {
        const { state, calls } = fakeState([
            () => Promise.reject(statusError(400, 'bad request')),
        ]);
        await expect(chatTurnWithRoleFallback(state, params())).rejects.toThrow('bad request');
        expect(calls()).toBe(1);
    });

    it('signal aborted 면 일시적 오류도 재시도하지 않는다', async () => {
        const ac = new AbortController();
        const { state, calls } = fakeState([
            () => { ac.abort(); return Promise.reject(new Error('Connection error.')); },
        ]);
        await expect(chatTurnWithRoleFallback(state, params(ac.signal))).rejects.toThrow('Connection error.');
        expect(calls()).toBe(1);
    });
});

describe('chatTurnWithRoleFallback 호출당 상한', () => {
    /** signal 이 abort 될 때까지 끝나지 않는 호출(멈춘 모델 서버 흉내). */
    const hang = (seen: AbortSignal[]) => jest.fn((_c: unknown, _o: unknown, _t: unknown, opts: { signal: AbortSignal }) => new Promise((_res, rej) => {
        seen.push(opts.signal);
        opts.signal.addEventListener('abort', () => rej(new Error('Request was aborted.')), { once: true });
    }));
    const stateWith = (chat: jest.Mock): AgentRoleState => ({ client: { derive: () => ({ chat }) } as unknown as LLMClient, external: false, fallbackDone: true });

    it('상한을 넘긴 호출을 끊고 한 번 다시 시도해 성공하면 그 결과를 돌려준다', async () => {
        const seen: AbortSignal[] = [];
        const stuck = hang(seen);
        let n = 0;
        const chat = jest.fn((...a: unknown[]) => (n++ === 0 ? (stuck as unknown as (...x: unknown[]) => Promise<unknown>)(...a) : Promise.resolve({ content: 'ok' })));
        const onRetry = jest.fn();
        const r = await chatTurnWithRoleFallback(stateWith(chat), { ...params(), callTimeoutMs: 20, onRetry });
        expect(r).toEqual({ content: 'ok' });
        expect(chat).toHaveBeenCalledTimes(2);
        expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('호출 상한') }));
    });

    it('다시 시도해도 상한을 넘기면 TurnCallCapExceeded 를 던진다', async () => {
        const chat = hang([]);
        await expect(chatTurnWithRoleFallback(stateWith(chat), { ...params(), callTimeoutMs: 20 })).rejects.toBeInstanceOf(TurnCallCapExceeded);
        expect(chat).toHaveBeenCalledTimes(2);
    });

    it('작업 전체 signal 로 끊긴 호출은 다시 시도하지 않는다', async () => {
        const ac = new AbortController();
        const chat = hang([]);
        const p = chatTurnWithRoleFallback(stateWith(chat), { ...params(ac.signal), callTimeoutMs: 10_000 });
        ac.abort();
        await expect(p).rejects.toThrow('aborted');
        expect(chat).toHaveBeenCalledTimes(1);
    });

    it('상한을 주지 않으면(마무리 턴) 종전처럼 작업 signal 만 쓴다', async () => {
        const seen: AbortSignal[] = [];
        const ac = new AbortController();
        const chat = jest.fn((_c: unknown, _o: unknown, _t: unknown, opts: { signal: AbortSignal }) => { seen.push(opts.signal); return Promise.resolve({ content: 'ok' }); });
        await chatTurnWithRoleFallback(stateWith(chat), params(ac.signal));
        expect(seen[0]).toBe(ac.signal);
    });
});

describe('chatTurnWithRoleFallback 무응답 감지', () => {
    type Opts = { signal: AbortSignal; onChunk?: () => void };
    const stateWith = (chat: jest.Mock, external = false): AgentRoleState => ({ client: { derive: () => ({ chat }) } as unknown as LLMClient, external, fallbackDone: true });
    /** 청크를 everyMs 간격으로 count 번 흘린 뒤 멈추는 호출 — signal 이 abort 되면 실패한다. */
    const stalls = (everyMs: number, count: number) => (_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((_res, rej) => {
        let sent = 0;
        const timer = setInterval(() => { if (sent++ < count) opts.onChunk?.(); else clearInterval(timer); }, everyMs);
        opts.signal.addEventListener('abort', () => { clearInterval(timer); rej(new Error('Request was aborted.')); }, { once: true });
    });
    const idle = { firstChunkMs: 40, gapMs: 30 };

    it('첫 청크가 오지 않으면 끊고 일시적 오류처럼 다시 시도한다', async () => {
        let n = 0;
        const chat = jest.fn((...a: unknown[]) => (n++ === 0 ? (stalls(5, 0) as (...x: unknown[]) => Promise<unknown>)(...a) : Promise.resolve({ content: 'ok' })));
        const onRetry = jest.fn();
        const r = await chatTurnWithRoleFallback(stateWith(chat), { ...params(), idle, onRetry });
        expect(r).toEqual({ content: 'ok' });
        expect(chat).toHaveBeenCalledTimes(2);
        expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('응답 없음') }));
    });

    it('청크가 오다가 멈춰도 끊고 다시 시도한다', async () => {
        let n = 0;
        const chat = jest.fn((...a: unknown[]) => (n++ === 0 ? (stalls(5, 3) as (...x: unknown[]) => Promise<unknown>)(...a) : Promise.resolve({ content: 'ok' })));
        expect(await chatTurnWithRoleFallback(stateWith(chat), { ...params(), idle })).toEqual({ content: 'ok' });
        expect(chat).toHaveBeenCalledTimes(2);
    });

    it('청크가 간격 안에 계속 오면 첫 청크 기한보다 오래 걸려도 끊지 않는다', async () => {
        const chat = jest.fn((_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((res, rej) => {
            let sent = 0;
            const timer = setInterval(() => { opts.onChunk?.(); if (++sent === 12) { clearInterval(timer); res({ content: 'long' }); } }, 10);
            opts.signal.addEventListener('abort', () => { clearInterval(timer); rej(new Error('Request was aborted.')); }, { once: true });
        }));
        expect(await chatTurnWithRoleFallback(stateWith(chat), { ...params(), idle })).toEqual({ content: 'long' });
        expect(chat).toHaveBeenCalledTimes(1);
    });

    it('감시 중에는 호출 상한을 걸지 않는다 — 청크가 오는 긴 생성은 상한을 넘겨도 끝까지 받는다', async () => {
        const chat = jest.fn((_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((res, rej) => {
            let sent = 0;
            const timer = setInterval(() => { opts.onChunk?.(); if (++sent === 12) { clearInterval(timer); res({ content: 'long' }); } }, 10);
            opts.signal.addEventListener('abort', () => { clearInterval(timer); rej(new Error('Request was aborted.')); }, { once: true });
        }));
        expect(await chatTurnWithRoleFallback(stateWith(chat), { ...params(), idle, callTimeoutMs: 30 })).toEqual({ content: 'long' });
        expect(chat).toHaveBeenCalledTimes(1);
    });

    it('감시를 켜면 스트리밍으로 부른다(onToken 을 넘긴다) — 끄면 종전대로 넘기지 않는다', async () => {
        const chat = jest.fn(() => Promise.resolve({ content: 'ok' }));
        await chatTurnWithRoleFallback(stateWith(chat), { ...params(), idle });
        await chatTurnWithRoleFallback(stateWith(chat), params());
        const calls = chat.mock.calls as unknown as Array<[unknown, unknown, unknown, Opts]>;
        expect(typeof calls[0][2]).toBe('function');
        expect(typeof calls[0][3].onChunk).toBe('function');
        expect(calls[1][2]).toBeUndefined();
    });

    it('외부 모델에는 내부 기한(idle)을 걸지 않는다 — 외부는 externalIdle 을 따로 받고, 청크 신호를 밝히지 않은 클라이언트는 감시하지 않는다', async () => {
        const chat = jest.fn(() => new Promise((res) => setTimeout(() => res({ content: 'slow' }), 80)));
        expect(await chatTurnWithRoleFallback(stateWith(chat, true), { ...params(), idle })).toEqual({ content: 'slow' });
        expect(chat).toHaveBeenCalledTimes(1);
        expect((chat.mock.calls as unknown as Array<[unknown, unknown, unknown]>)[0][2]).toBeUndefined();
    });

    it('다시 시도를 다 써도 응답이 없으면 실패로 끝난다', async () => {
        const chat = jest.fn(stalls(5, 0) as (...x: unknown[]) => Promise<unknown>);
        await expect(chatTurnWithRoleFallback(stateWith(chat), { ...params(), idle })).rejects.toThrow('응답 없음');
        expect(chat).toHaveBeenCalledTimes(3);
    });
});

describe('chatTurnWithRoleFallback 외부 모델 무응답 감시(externalIdle) — 운영 2026-12-18 외부 무응답 16분', () => {
    type Opts = { signal: AbortSignal; onChunk?: () => void };
    type Call = [unknown, unknown, unknown, Opts];
    /** 청크 신호를 주는 외부 클라이언트(LLMClient 와 같다) — 신호를 주지 않는 어댑터는 reportsStreamChunks:false */
    const extState = (chat: jest.Mock, o: { chunks?: boolean; fallbackDone?: boolean } = {}): AgentRoleState => ({
        client: { reportsStreamChunks: o.chunks ?? true, derive: () => ({ chat }) } as unknown as LLMClient,
        external: true, fallbackDone: o.fallbackDone ?? true, externalFullId: 'ext:model',
    });
    /** 청크를 한 번도 보내지 않고 매달린 호출 — signal 이 abort 되면 실패한다(운영: 600초 동안 응답 없음). */
    const silent = (_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((_res, rej) => {
        opts.signal.addEventListener('abort', () => rej(new Error('Request was aborted.')), { once: true });
    });
    /** everyMs 간격으로 청크를 count 번 보낸 뒤 끝나는 호출(추론 델타가 계속 오는 긴 생성). */
    const streaming = (everyMs: number, count: number, content = 'long') => (_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((res, rej) => {
        let sent = 0;
        const timer = setInterval(() => { opts.onChunk?.(); if (++sent === count) { clearInterval(timer); res({ content }); } }, everyMs);
        opts.signal.addEventListener('abort', () => { clearInterval(timer); rej(new Error('Request was aborted.')); }, { once: true });
    });
    const externalIdle = { firstChunkMs: 40, gapMs: 30 };
    const createClientMock = createClient as jest.Mock;
    afterEach(() => createClientMock.mockReset());

    it('① 외부 모델의 첫 청크가 기한 안에 오지 않으면 호출 상한을 기다리지 않고 끊어 다시 시도한다(스트리밍으로 부른다)', async () => {
        let n = 0;
        const chat = jest.fn((...a: unknown[]) => (n++ === 0 ? (silent as (...x: unknown[]) => Promise<unknown>)(...a) : Promise.resolve({ content: 'ok' })));
        const onRetry = jest.fn();
        const startedAt = Date.now();
        // 운영과 같이 호출 상한도 함께 준다 — 감시가 걸리면 상한은 쓰지 않는다
        const r = await chatTurnWithRoleFallback(extState(chat), { ...params(), externalIdle, callTimeoutMs: 1_000, onRetry });
        expect(r).toEqual({ content: 'ok' });
        expect(chat).toHaveBeenCalledTimes(2);
        expect(Date.now() - startedAt).toBeLessThan(1_000);
        expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ error: expect.stringContaining('응답 없음') }));
        const first = (chat.mock.calls as unknown as Call[])[0];
        expect(typeof first[2]).toBe('function');
        expect(typeof first[3].onChunk).toBe('function');
    });

    it('② 청크가 계속 오면 호출 상한을 넘겨도 끊지 않는다 — 긴 정상 생성(운영 209초)을 지킨다', async () => {
        const chat = jest.fn(streaming(10, 12));
        expect(await chatTurnWithRoleFallback(extState(chat), { ...params(), externalIdle, callTimeoutMs: 30 })).toEqual({ content: 'long' });
        expect(chat).toHaveBeenCalledTimes(1);
    });

    it('② 외부는 외부 기한을 쓴다 — 내부 첫 청크 기한(40ms)보다 늦은 첫 청크(80ms)도 외부 기한(200ms) 안이면 끊지 않는다', async () => {
        const chat = jest.fn(streaming(80, 1, 'late'));
        const r = await chatTurnWithRoleFallback(extState(chat), { ...params(), idle: { firstChunkMs: 40, gapMs: 30 }, externalIdle: { firstChunkMs: 200, gapMs: 100 } });
        expect(r).toEqual({ content: 'late' });
        expect(chat).toHaveBeenCalledTimes(1);
    });

    it('③ 외부 기한이 0 이면 종전 — 비스트림으로 부르고 호출 상한만 받는다', async () => {
        const chat = jest.fn(silent);
        await expect(chatTurnWithRoleFallback(extState(chat), { ...params(), externalIdle: { firstChunkMs: 0, gapMs: 120 }, callTimeoutMs: 20 }))
            .rejects.toBeInstanceOf(TurnCallCapExceeded);
        expect(chat).toHaveBeenCalledTimes(2);
        expect((chat.mock.calls as unknown as Call[])[0][2]).toBeUndefined();
    });

    it('③ 청크 신호를 주지 않는 외부 클라이언트에는 걸지 않는다 — 비스트림·호출 상한만(무응답은 provider 자체 감시가 잡는다)', async () => {
        const chat = jest.fn(silent);
        await expect(chatTurnWithRoleFallback(extState(chat, { chunks: false }), { ...params(), externalIdle, callTimeoutMs: 20 }))
            .rejects.toBeInstanceOf(TurnCallCapExceeded);
        expect((chat.mock.calls as unknown as Call[])[0][2]).toBeUndefined();
    });

    it('④ 내부 모델은 종전 그대로 — 외부 기한만 주면 감시하지 않고, 둘 다 주면 내부 기한으로 끊는다', async () => {
        const internal = (chat: jest.Mock): AgentRoleState => ({ client: { derive: () => ({ chat }) } as unknown as LLMClient, external: false, fallbackDone: false });
        const plain = jest.fn(() => Promise.resolve({ content: 'ok' }));
        await chatTurnWithRoleFallback(internal(plain), { ...params(), externalIdle });
        expect((plain.mock.calls as unknown as Call[])[0][2]).toBeUndefined();
        let n = 0;
        const chat = jest.fn((...a: unknown[]) => (n++ === 0 ? (silent as (...x: unknown[]) => Promise<unknown>)(...a) : Promise.resolve({ content: 'ok' })));
        const r = await chatTurnWithRoleFallback(internal(chat), { ...params(), idle: { firstChunkMs: 40, gapMs: 30 }, externalIdle: { firstChunkMs: 5_000, gapMs: 5_000 } });
        expect(r).toEqual({ content: 'ok' });
        expect(chat).toHaveBeenCalledTimes(2);
    });

    it('④ 내부 모델의 무응답은 재시도를 다 써도 내부 전환(폴백)을 타지 않고 종전처럼 실패한다', async () => {
        const chat = jest.fn(silent);
        const state: AgentRoleState = { client: { derive: () => ({ chat }) } as unknown as LLMClient, external: false, fallbackDone: false };
        await expect(chatTurnWithRoleFallback(state, { ...params(), idle: { firstChunkMs: 40, gapMs: 30 } })).rejects.toThrow('응답 없음');
        expect(chat).toHaveBeenCalledTimes(3);
        expect(createClientMock).not.toHaveBeenCalled();
    });

    it('외부 무응답은 한 번만 다시 시도한 뒤 전환 결정으로 간다 — 방식이 없으면(auto) 내부 기본 모델로 넘어가 같은 턴을 다시 부르고 이유를 남긴다', async () => {
        const ext = jest.fn(silent);
        const localChat = jest.fn(() => Promise.resolve({ content: 'local ok' }));
        createClientMock.mockReturnValueOnce({ derive: () => ({ chat: localChat }) });
        const state = extState(ext, { fallbackDone: false });
        const onModelFallback = jest.fn();
        const r = await chatTurnWithRoleFallback(state, { ...params(), externalIdle, onModelFallback });
        expect(r).toEqual({ content: 'local ok' });
        expect(ext).toHaveBeenCalledTimes(2); // 첫 호출 + 외부 무응답 재시도 1회(TURN_EXTERNAL_IDLE_RETRY_MAX) — TURN_RETRY_MAX(2) 를 쓰지 않는다
        expect(localChat).toHaveBeenCalledTimes(1);
        expect(createClientMock).toHaveBeenCalledWith({ model: 'local-agent-model', userId: 'u1' });
        expect(state).toMatchObject({ external: false, fallbackDone: true, externalFullId: undefined });
        expect(onModelFallback).toHaveBeenCalledTimes(1);
        expect(onModelFallback.mock.calls[0][0]).toEqual(expect.stringContaining('ext:model'));
        expect(onModelFallback.mock.calls[0][0]).toEqual(expect.stringContaining('NO_RESPONSE'));
        expect(onModelFallback.mock.calls[0][0]).not.toMatch(/잔액|크레딧|토큰/); // 무응답을 소진으로 적지 않는다
    });

    it('외부 무응답 재시도는 추론 강등으로 세지 않는다 — 두 번 다 같은 추론 수준으로 부르고 강등 안내가 없다', async () => {
        const ext = jest.fn(silent);
        createClientMock.mockReturnValueOnce({ derive: () => ({ chat: jest.fn(() => Promise.resolve({ content: 'local ok' })) }) });
        const state: AgentRoleState = { ...extState(ext, { fallbackDone: false }), thinkingLevel: 'high', thinkingFailures: 0, thinkingDowngraded: false };
        const onThinkingDowngrade = jest.fn();
        await chatTurnWithRoleFallback(state, { ...params(), externalIdle, onThinkingDowngrade });
        expect(ext).toHaveBeenCalledTimes(2);
        const calls = ext.mock.calls as unknown as Array<[unknown, unknown, unknown, { think?: unknown }]>;
        expect(calls[1][3]).toMatchObject({ think: 'high' });
        expect(onThinkingDowngrade).not.toHaveBeenCalled();
        expect(state.thinkingFailures).toBe(0);
    });

    it.each(['ask', 'never'] as const)('방식이 %s 면 외부 무응답 재시도 1회 뒤 전환하지 않고 ModelSwitchRequired(NO_RESPONSE) 를 던진다', async (mode) => {
        const ext = jest.fn(silent);
        const state: AgentRoleState = { ...extState(ext, { fallbackDone: false }), switchMode: mode };
        const onModelFallback = jest.fn();
        const err = await chatTurnWithRoleFallback(state, { ...params(), externalIdle, onModelFallback }).catch((e) => e);
        expect(err).toBeInstanceOf(ModelSwitchRequired);
        expect((err as ModelSwitchRequired).info).toEqual({ reason: 'NO_RESPONSE', fromModel: 'ext:model', mode });
        expect(ext).toHaveBeenCalledTimes(2);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(createClientMock).not.toHaveBeenCalled();
        expect(onModelFallback).not.toHaveBeenCalled();
    });

    it('이미 내부 전환을 쓴 작업(fallbackDone)이면 넘어가지 않고 종전처럼 실패한다', async () => {
        const ext = jest.fn(silent);
        const onModelFallback = jest.fn();
        await expect(chatTurnWithRoleFallback(extState(ext, { fallbackDone: true }), { ...params(), externalIdle, onModelFallback })).rejects.toThrow('응답 없음');
        expect(ext).toHaveBeenCalledTimes(3);
        expect(onModelFallback).not.toHaveBeenCalled();
        expect(createClientMock).not.toHaveBeenCalled();
    });
});

describe('전환 결정(role-model-switch 2단계) — 외부 4xx', () => {
    const createClientMock = createClient as jest.Mock;
    afterEach(() => createClientMock.mockReset());
    const extState = (err: Error, mode?: AgentRoleState['switchMode'], unattended?: boolean) => {
        const ext = jest.fn(() => Promise.reject(err));
        const state: AgentRoleState = {
            client: { derive: () => ({ chat: ext }) } as unknown as LLMClient, external: true, fallbackDone: false, externalFullId: 'ext:model',
            ...(mode ? { switchMode: mode } : {}), ...(unattended ? { switchUnattended: true } : {}),
        };
        return { ext, state };
    };

    it.each([
        [402, 'insufficient balance', 'INSUFFICIENT_CREDIT'],
        [401, 'bad key', 'INVALID_API_KEY'],
        [404, 'no such model', 'MODEL_NOT_FOUND'],
        [429, 'You exceeded your current quota, please check your plan and billing details', 'INSUFFICIENT_CREDIT'],
    ] as const)('%i → ask 면 전환하지 않고 사유(%s → %s)를 실어 던진다 — 같은 모델을 다시 부르지 않는다', async (status, message, reason) => {
        const { ext, state } = extState(statusError(status, message), 'ask');
        const err = await chatTurnWithRoleFallback(state, params()).catch((e) => e);
        expect(err).toBeInstanceOf(ModelSwitchRequired);
        expect((err as ModelSwitchRequired).info).toEqual({ reason, status, fromModel: 'ext:model', mode: 'ask' });
        expect(ext).toHaveBeenCalledTimes(1);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(createClientMock).not.toHaveBeenCalled();
    });

    it('never 면 같은 오류에 mode never 로 던진다', async () => {
        const { state } = extState(statusError(402, 'payment required'), 'never');
        const err = await chatTurnWithRoleFallback(state, params()).catch((e) => e);
        expect((err as ModelSwitchRequired).info).toMatchObject({ reason: 'INSUFFICIENT_CREDIT', mode: 'never' });
    });

    it.each([
        [undefined, '설정'], ['auto', '설정'],
    ] as const)('방식 %s(미지정=종전) 면 묻지 않고 전환해 같은 턴을 다시 부르고, 사유 코드를 단계 기록에 남긴다', async (mode, how) => {
        const { state } = extState(statusError(402, 'payment required'), mode);
        const localChat = jest.fn(() => Promise.resolve({ content: 'local ok' }));
        createClientMock.mockReturnValueOnce({ derive: () => ({ chat: localChat }) });
        const onModelFallback = jest.fn();
        expect(await chatTurnWithRoleFallback(state, { ...params(), onModelFallback })).toEqual({ content: 'local ok' });
        expect(state).toMatchObject({ external: false, fallbackDone: true });
        expect(onModelFallback).toHaveBeenCalledTimes(1);
        expect(onModelFallback.mock.calls[0][0]).toEqual(expect.stringContaining('INSUFFICIENT_CREDIT'));
        expect(onModelFallback.mock.calls[0][0]).toEqual(expect.stringContaining(how));
        expect(onModelFallback.mock.calls[0][0]).toEqual(expect.stringContaining('local-llm:local-agent-model'));
    });

    it('예약·트리거(무인) 작업의 자동 전환은 그 사실을 단계 기록에 남긴다', async () => {
        const { state } = extState(statusError(401, 'bad key'), 'auto', true);
        createClientMock.mockReturnValueOnce({ derive: () => ({ chat: jest.fn(() => Promise.resolve({ content: 'ok' })) }) });
        const onModelFallback = jest.fn();
        await chatTurnWithRoleFallback(state, { ...params(), onModelFallback });
        expect(onModelFallback.mock.calls[0][0]).toEqual(expect.stringContaining('예약·트리거'));
    });

    it('이미 전환한 작업(fallbackDone)·내부 모델은 결정을 지나지 않는다 — ask 여도 종전처럼 오류를 그대로 던진다', async () => {
        const { state } = extState(statusError(402, 'payment required'), 'ask');
        state.fallbackDone = true;
        const err = await chatTurnWithRoleFallback(state, params()).catch((e) => e);
        expect(err).not.toBeInstanceOf(ModelSwitchRequired);
        const internal: AgentRoleState = { client: { derive: () => ({ chat: jest.fn(() => Promise.reject(statusError(402))) }) } as unknown as LLMClient,
            external: false, fallbackDone: false, switchMode: 'ask' };
        expect(await chatTurnWithRoleFallback(internal, params()).catch((e) => e)).not.toBeInstanceOf(ModelSwitchRequired);
    });

    it('modelSwitchReasonOf — 무응답은 NO_RESPONSE, provider 오류는 그 코드, 그 밖은 상태 코드 분류', () => {
        expect(modelSwitchReasonOf(new TurnCallIdle(1000))).toBe('NO_RESPONSE');
        expect(modelSwitchReasonOf(new ProviderError('SUBSCRIPTION_REQUIRED', 'x'))).toBe('SUBSCRIPTION_REQUIRED');
        expect(modelSwitchReasonOf(statusError(429))).toBe('QUOTA_EXCEEDED');
        expect(modelSwitchReasonOf(statusError(429, 'insufficient_quota'))).toBe('INSUFFICIENT_CREDIT');
    });
});

describe('호출 한도(429) — 기다린 뒤에도 안 풀릴 때만 전환 결정(role-model-switch 추가 지시)', () => {
    const createClientMock = createClient as jest.Mock;
    afterEach(() => createClientMock.mockReset());
    const withRetryAfter = (secs: string) => Object.assign(statusError(429, 'rate limit'), { headers: { 'retry-after': secs } });
    const extState = (chat: jest.Mock, mode: AgentRoleState['switchMode']): AgentRoleState => ({
        client: { derive: () => ({ chat }) } as unknown as LLMClient, external: true, fallbackDone: false, externalFullId: 'ext:model', switchMode: mode,
    });

    it.each(['ask', 'auto'] as const)('방식 %s — 분당 한도 429 는 TURN_RATE_LIMIT_WAIT_MAX(2)번 기다려 같은 모델로 다시 부르고, 단계(retry)에 기다린다고 남긴다', async (mode) => {
        const ext = jest.fn()
            .mockRejectedValueOnce(statusError(429, 'rate limit'))
            .mockRejectedValueOnce(statusError(429, 'rate limit'))
            .mockResolvedValueOnce({ content: 'ext ok' });
        const state = extState(ext, mode);
        const onRetry = jest.fn();
        expect(await chatTurnWithRoleFallback(state, { ...params(), onRetry })).toEqual({ content: 'ext ok' });
        expect(ext).toHaveBeenCalledTimes(3);
        expect(state).toMatchObject({ external: true, fallbackDone: false });
        expect(onRetry).toHaveBeenCalledTimes(2);
        expect(onRetry.mock.calls[0][0]).toMatchObject({ attempt: 1, maxAttempts: 2, error: expect.stringContaining('호출 한도') });
        expect(createClientMock).not.toHaveBeenCalled();
    });

    it('기다려도 풀리지 않으면 그때 전환 결정(ask → QUOTA_EXCEEDED 로 묻는다) — 외부 3회', async () => {
        const ext = jest.fn(() => Promise.reject(statusError(429, 'rate limit')));
        const err = await chatTurnWithRoleFallback(extState(ext, 'ask'), params()).catch((e) => e);
        expect((err as ModelSwitchRequired).info).toMatchObject({ reason: 'QUOTA_EXCEEDED', status: 429, mode: 'ask' });
        expect(ext).toHaveBeenCalledTimes(3);
    });

    it('잔액·월 한도 소진(insufficient_quota)은 기다리지 않고 바로 결정 — 사유는 INSUFFICIENT_CREDIT', async () => {
        const ext = jest.fn(() => Promise.reject(Object.assign(statusError(429, 'quota exhausted'), { code: 'insufficient_quota' })));
        const onRetry = jest.fn();
        const err = await chatTurnWithRoleFallback(extState(ext, 'ask'), { ...params(), onRetry }).catch((e) => e);
        expect((err as ModelSwitchRequired).info).toMatchObject({ reason: 'INSUFFICIENT_CREDIT', status: 429 });
        expect(ext).toHaveBeenCalledTimes(1);
        expect(onRetry).not.toHaveBeenCalled();
    });

    it('Retry-After 를 존중하되 대기 합계 상한(60초)보다 길면 기다리지 않고 결정', async () => {
        const ext = jest.fn(() => Promise.reject(withRetryAfter('120')));
        await chatTurnWithRoleFallback(extState(ext, 'ask'), params()).catch((e) => e);
        expect(ext).toHaveBeenCalledTimes(1);
    });

    it('남은 작업 시간 예산이 없으면 기다리지 않는다', async () => {
        const ext = jest.fn(() => Promise.reject(statusError(429, 'rate limit')));
        await chatTurnWithRoleFallback(extState(ext, 'ask'), { ...params(), recoveryBudgetMs: 0 }).catch((e) => e);
        expect(ext).toHaveBeenCalledTimes(1);
    });

    it('대기 합계는 턴 호출 시작부터 — 스로틀이 429 를 넘기기 전에 상한(60초)을 다 썼으면 더 기다리지 않는다', async () => {
        const realNow = Date.now;
        let now = realNow();
        const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => now);
        try {
            // 호출 안(스로틀 재시도)에서 61초가 흐른 뒤 429 가 올라온다
            const ext = jest.fn(async () => { now += 61_000; throw statusError(429, 'rate limit'); });
            const err = await chatTurnWithRoleFallback(extState(ext, 'ask'), params()).catch((e) => e);
            expect((err as ModelSwitchRequired).info).toMatchObject({ reason: 'QUOTA_EXCEEDED', status: 429 });
            expect(ext).toHaveBeenCalledTimes(1);
        } finally {
            nowSpy.mockRestore();
        }
    });
});

describe('idleLimitsFor — 호출에 걸 무응답 기한', () => {
    const idle = { firstChunkMs: 120, gapMs: 60 };
    const externalIdle = { firstChunkMs: 180, gapMs: 120 };
    const client = (reportsStreamChunks?: boolean) => ({ reportsStreamChunks }) as unknown as LLMClient;
    it.each([
        ['내부 — 내부 기한', { client: client(), external: false }, { idle, externalIdle }, idle],
        ['내부 — 내부 기한이 없으면 감시 없음', { client: client(true), external: false }, { externalIdle }, null],
        ['외부·청크 신호 있음 — 외부 기한', { client: client(true), external: true }, { idle, externalIdle }, externalIdle],
        ['외부·청크 신호 없음 — 감시 없음', { client: client(false), external: true }, { idle, externalIdle }, null],
        ['외부·신호를 밝히지 않음 — 감시 없음', { client: client(), external: true }, { idle, externalIdle }, null],
        ['외부·기한 0 — 감시 없음', { client: client(true), external: true }, { idle, externalIdle: { firstChunkMs: 180, gapMs: 0 } }, null],
    ])('%s', (_name, state, p, expected) => {
        expect(idleLimitsFor(state, p)).toEqual(expected);
    });
});

describe('추론 수준(184)', () => {
    function stateWithThinking(impls: Array<() => Promise<unknown>>, level: 'off' | 'low' | 'medium' | 'high') {
        const { state, calls } = fakeState(impls);
        state.thinkingLevel = level; state.thinkingFailures = 0; state.thinkingDowngraded = false;
        const chat = (state.client.derive({}) as unknown as { chat: jest.Mock }).chat;
        return { state, calls, chat };
    }
    it('off 는 think:false 그대로 보낸다 — 종전 요청과 같다', async () => {
        const { state, chat } = stateWithThinking([async () => ({ content: 'ok' })], 'off');
        await chatTurnWithRoleFallback(state, params());
        expect(chat.mock.calls[0][3]).toMatchObject({ think: false });
    });
    it('수준을 켜면 think 에 그 값이 실린다', async () => {
        const { state, chat } = stateWithThinking([async () => ({ content: 'ok' })], 'medium');
        await chatTurnWithRoleFallback(state, params());
        expect(chat.mock.calls[0][3]).toMatchObject({ think: 'medium' });
    });
    it('호출 상한 초과가 임계(2)에 닿으면 강등해 think:false 로 다시 부르고 안내를 한 번 남긴다', async () => {
        // TURN_CALL_TIMEOUT_RETRY_MAX 는 1 로 고정돼 있다(위 mock). 상한 초과 2회 → 강등 → 3번째 호출은 think:false.
        // fakeState 의 impl 은 signal 을 받지 않는다 — 상한(20ms)이 끊은 뒤 스스로 거절해 끝나지 않는 호출을 흉내 낸다.
        const hang = () => new Promise<never>((_res, rej) => { setTimeout(() => rej(new Error('aborted')), 50); });
        const { state, chat } = stateWithThinking([hang, hang, async () => ({ content: 'ok' })], 'high');
        const onThinkingDowngrade = jest.fn();
        const r = await chatTurnWithRoleFallback(state, { ...params(), callTimeoutMs: 20, onThinkingDowngrade });
        expect(r).toEqual({ content: 'ok' });
        expect(onThinkingDowngrade).toHaveBeenCalledTimes(1);
        expect(onThinkingDowngrade.mock.calls[0][0]).toContain('추론(high)');
        expect(chat.mock.calls[0][3]).toMatchObject({ think: 'high' });
        expect(chat.mock.calls[2][3]).toMatchObject({ think: false });
        expect(state.thinkingDowngraded).toBe(true);
    });
    it('빈 본문 응답({ content: \'\' })이 돌아와도 thinkingFailures 를 0 으로 되돌리지 않는다', async () => {
        // 성공 처리는 서비스의 비어 있지 않은 정상 턴에서만 한다 — 여기서 되돌리면 빈 응답 연속 강등이 영영 임계에 닿지 않는다.
        const { state } = stateWithThinking([async () => ({ content: '' })], 'high');
        state.thinkingFailures = 1;
        await chatTurnWithRoleFallback(state, params());
        expect(state.thinkingFailures).toBe(1);
    });
    it('무응답 감시 발동이 임계에 닿으면 강등해 think:false 로 다시 부른다', async () => {
        // 감시가 켜진 내부 모델 도구 턴에는 호출 상한이 걸리지 않는다 — 감시 발동도 추론 실패로 세야 강등에 닿는다.
        type Opts = { signal: AbortSignal; onChunk?: () => void };
        const silent = (_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((_res, rej) => {
            opts.signal.addEventListener('abort', () => rej(new Error('Request was aborted.')), { once: true });
        });
        let n = 0;
        const chat = jest.fn((...a: unknown[]) => (n++ < 2 ? (silent as (...x: unknown[]) => Promise<unknown>)(...a) : Promise.resolve({ content: 'ok' })));
        const state: AgentRoleState = { client: { derive: () => ({ chat }) } as unknown as LLMClient, external: false, fallbackDone: true,
            thinkingLevel: 'high', thinkingFailures: 0, thinkingDowngraded: false };
        const onThinkingDowngrade = jest.fn();
        const r = await chatTurnWithRoleFallback(state, { ...params(), idle: { firstChunkMs: 40, gapMs: 30 }, onThinkingDowngrade });
        expect(r).toEqual({ content: 'ok' });
        expect(chat).toHaveBeenCalledTimes(3);
        expect(onThinkingDowngrade).toHaveBeenCalledTimes(1);
        const calls = chat.mock.calls as unknown as Array<[unknown, unknown, unknown, { think?: unknown }]>;
        expect(calls[0][3]).toMatchObject({ think: 'high' });
        expect(calls[2][3]).toMatchObject({ think: false });
    });
    describe('슬롯 대기(#1656) — 슬롯을 받은 뒤부터 첫 청크 감시·호출 상한을 잰다', () => {
        type Opts = { signal: AbortSignal; onChunk?: () => void; onSlotWait?: () => void; onSlotAcquired?: () => void };
        /** 슬롯 Proxy 흉내 — 60ms 슬롯을 기다린 뒤(callHook 이면 대기 시작·획득 훅) 10ms 뒤 첫 청크와 함께 끝나는 호출. abort 되면 거절한다. */
        const queued = (callHook: boolean) => jest.fn((_c: unknown, _o: unknown, _t: unknown, opts: Opts) => new Promise((res, rej) => {
            opts.signal.addEventListener('abort', () => rej(new Error('취소됨')), { once: true });
            if (callHook) opts.onSlotWait?.();
            setTimeout(() => {
                if (callHook) opts.onSlotAcquired?.();
                setTimeout(() => { opts.onChunk?.(); res({ content: 'ok' }); }, 10);
            }, 60);
        }));
        const stateOf = (chat: jest.Mock): AgentRoleState => ({ client: { derive: () => ({ chat }) } as unknown as LLMClient, external: false, fallbackDone: true });

        it('무응답 감시: 슬롯 대기는 첫 청크 기한(40ms)에 넣지 않는다 — 대조: 훅이 없으면 감시가 끊어 다시 부른다', async () => {
            const ok = queued(true);
            await expect(chatTurnWithRoleFallback(stateOf(ok), { ...params(), idle: { firstChunkMs: 40, gapMs: 30 } })).resolves.toEqual({ content: 'ok' });
            expect(ok).toHaveBeenCalledTimes(1);
            expect((ok.mock.calls[0] as unknown as [unknown, unknown, unknown, Opts])[3]).toMatchObject({ onSlotWait: expect.any(Function), onSlotAcquired: expect.any(Function) });
            const noHook = queued(false);
            await chatTurnWithRoleFallback(stateOf(noHook), { ...params(), idle: { firstChunkMs: 40, gapMs: 30 } }).catch(() => undefined);
            expect(noHook.mock.calls.length).toBeGreaterThan(1);
        });

        it('호출 상한: 슬롯 대기는 상한(40ms)에 넣지 않는다 — 대조: 훅이 없으면 상한 초과로 다시 부른다', async () => {
            const ok = queued(true);
            await expect(chatTurnWithRoleFallback(stateOf(ok), { ...params(), callTimeoutMs: 40 })).resolves.toEqual({ content: 'ok' });
            expect(ok).toHaveBeenCalledTimes(1);
            const noHook = queued(false);
            await chatTurnWithRoleFallback(stateOf(noHook), { ...params(), callTimeoutMs: 40 }).catch(() => undefined);
            expect(noHook.mock.calls.length).toBeGreaterThan(1);
        });
    });
    it('off 작업의 호출 상한 초과는 종전처럼 TurnCallCapExceeded 로 끝난다', async () => {
        // fakeState 의 impl 은 signal 을 받지 않는다 — 상한(20ms)이 끊은 뒤 스스로 거절해 끝나지 않는 호출을 흉내 낸다.
        const hang = () => new Promise<never>((_res, rej) => { setTimeout(() => rej(new Error('aborted')), 50); });
        const { state } = stateWithThinking([hang, hang], 'off');
        await expect(chatTurnWithRoleFallback(state, { ...params(), callTimeoutMs: 20 })).rejects.toBeInstanceOf(TurnCallCapExceeded);
    });
});

describe('initAgentRoleState — 이미지 입력과 외부 모델 vision', () => {
    const createClientMock = createClient as jest.Mock;
    const resolveMock = resolveRoleClientForUser as jest.Mock;
    const localClient = { model: 'local-agent-model', local: true };
    // hasa qwen3-coder 는 카탈로그(external-providers fallbackModels)에 vision:false 로 적혀 있다.
    const nonVision = { client: { model: 'qwen3-coder' }, providerId: 'hasa', modelId: 'qwen3-coder', fullId: 'hasa:qwen3-coder' };
    const unknown = { client: { model: 'mystery' }, providerId: 'hasa', modelId: 'mystery-model-x', fullId: 'hasa:mystery-model-x' };

    beforeEach(() => {
        jest.clearAllMocks();
        createClientMock.mockReturnValue(localClient);
    });

    it('vision:false 외부 모델 + 이미지 입력이면 외부 호출 없이 내부 모델로 시작한다', async () => {
        resolveMock.mockResolvedValue(nonVision);
        const s = await initAgentRoleState('t1', 'u1', undefined, { hasImages: true });
        expect(s.client).toBe(localClient);
        expect(createClientMock).toHaveBeenCalledWith({ model: 'local-agent-model', userId: 'u1' });
        expect(s.external).toBe(false);
        expect(s.fallbackDone).toBe(true);
        expect(s.skippedExternal).toBe('hasa:qwen3-coder');
        expect(s.blockedExternal).toBeUndefined();
        expect(mockLogger.info).toHaveBeenCalledWith(expect.stringContaining('hasa:qwen3-coder 는 이미지 입력 미지원'));
    });

    it('vision:false 외부 모델이라도 이미지가 없으면 종전처럼 외부를 쓴다', async () => {
        resolveMock.mockResolvedValue(nonVision);
        const s = await initAgentRoleState('t1', 'u1', undefined, { hasImages: false });
        expect(s.client).toBe(nonVision.client);
        expect(s.external).toBe(true);
        expect(s.fallbackDone).toBe(false);
        expect(s.skippedExternal).toBeUndefined();
        expect(createClientMock).not.toHaveBeenCalled();
    });

    it('vision 을 모르는 외부 모델은 이미지가 있어도 막지 않는다(4xx 폴백은 그대로)', async () => {
        resolveMock.mockResolvedValue(unknown);
        const s = await initAgentRoleState('t1', 'u1', undefined, { hasImages: true });
        expect(s.client).toBe(unknown.client);
        expect(s.external).toBe(true);
        expect(s.fallbackDone).toBe(false);
        expect(createClientMock).not.toHaveBeenCalled();
    });

    it('내부 전용이 먼저 적용된다', async () => {
        resolveMock.mockResolvedValue(nonVision);
        const s = await initAgentRoleState('t1', 'u1', undefined, { internalOnly: true, hasImages: true });
        expect(s.client).toBe(localClient);
        expect(s.blockedExternal).toBe('hasa:qwen3-coder');
        expect(s.skippedExternal).toBeUndefined();
        expect(mockLogger.info).toHaveBeenCalledWith(expect.stringContaining('내부 전용'));
    });
});
