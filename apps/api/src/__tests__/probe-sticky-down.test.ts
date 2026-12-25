/**
 * probeLocalModelAvailability — demote 된 모델의 회복(up) 회귀 테스트.
 *
 * 2026-09-03 운영 실측: ping 1회 abort 로 demote 된 retired-chat-model 를 다음 주기 프로브가
 * `available === false` = "명시 비활성" 으로 보고 건너뛰어, 재시작 전까지 6시간 `skipped` 로 남았다.
 * 건너뛰는 것은 카탈로그 명시 비활성(사유 없음 / EXPLICIT_DISABLED_REASON)뿐이어야 한다.
 */
import {
    probeLocalModelAvailability,
    getLocalModels,
} from '../config/local-models';
import { EXPLICIT_DISABLED_REASON } from '../config/local-model-unavailable';
import { GATEWAY_NO_RETRY_HEADERS } from '../llm/gateway-headers';

type LocalModelEntry = ReturnType<typeof getLocalModels>[number];

const originalFetch = global.fetch;
let chatPingedModels: string[] = [];
let calls: Array<{ url: string; headers: Record<string, string> }> = [];

beforeEach(() => {
    chatPingedModels = [];
    calls = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
        const body = init?.body ? JSON.parse(String(init.body)) : {};
        if (url.endsWith('/v1/models')) {
            return { ok: true, status: 200, json: async () => ({ data: getLocalModels().map(m => ({ id: m.id })) }) } as Response;
        }
        if (url.endsWith('/v1/chat/completions')) {
            chatPingedModels.push(body.model);
            return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: 'x' } }] }) } as Response;
        }
        if (url.endsWith('/v1/embeddings')) {
            return { ok: true, status: 200, json: async () => ({ data: [{ embedding: [0] }] }) } as Response;
        }
        // /model/info(발견)·기타 실측 호출은 실패로 — 카탈로그 변경 없음
        return { ok: false, status: 404, json: async () => ({}) } as Response;
    }) as typeof fetch;
});

afterEach(() => {
    global.fetch = originalFetch;
});

describe('probeLocalModelAvailability — 게이트웨이 Router 재시도 헤더', () => {
    test('모델 호출 probe(가용·도구·문맥 chat, 임베딩)는 헤더를 싣고, /v1/models 조회는 싣지 않는다', async () => {
        await probeLocalModelAvailability('http://test', 'sk-test', 1000);
        const modelCalls = calls.filter(c => c.url.endsWith('/v1/chat/completions') || c.url.endsWith('/v1/embeddings'));
        expect(modelCalls.length).toBeGreaterThan(0);
        for (const c of modelCalls) {
            expect(c.headers).toMatchObject({ ...GATEWAY_NO_RETRY_HEADERS, Authorization: 'Bearer sk-test' });
        }
        const list = calls.find(c => c.url.endsWith('/v1/models'));
        expect(list?.headers).not.toHaveProperty('x-litellm-num-retries');
    });
});

describe('probeLocalModelAvailability — demote 회복', () => {
    let snapshot: LocalModelEntry[];
    beforeEach(() => { snapshot = getLocalModels().map(m => ({ ...m })); });
    afterEach(() => {
        const live = getLocalModels();
        for (let i = 0; i < live.length; i++) Object.assign(live[i], snapshot[i]);
    });

    test('직전 ping 실패로 demote 된 모델은 다음 프로브에서 다시 ping 해 회복한다', async () => {
        const chat = getLocalModels().find(m => m.role === 'chat');
        if (!chat) return;
        chat.available = false;
        chat.unavailableReason = 'This operation was aborted';

        const r = await probeLocalModelAvailability('http://test', 'sk-test', 1000);
        expect(r.probed).toBe(true);
        expect(chatPingedModels).toContain(chat.id);
        expect(r.available).toContain(chat.id);
        expect(r.skipped).not.toContain(chat.id);
        expect(chat.available).toBe(true);
        expect(chat.unavailableReason).toBeUndefined();
    });

    test('런타임 fallback 이 demote 한 모델(runtime: …)도 다시 ping 한다', async () => {
        const chat = getLocalModels().find(m => m.role === 'chat');
        if (!chat) return;
        chat.available = false;
        chat.unavailableReason = 'runtime: fast-fail-timeout';

        const r = await probeLocalModelAvailability('http://test', 'sk-test', 1000);
        expect(chatPingedModels).toContain(chat.id);
        expect(r.available).toContain(chat.id);
    });

    test('카탈로그 명시 비활성(사유 없음)은 ping 하지 않고 사유를 고정한다', async () => {
        const chat = getLocalModels().find(m => m.role === 'chat');
        if (!chat) return;
        chat.available = false;
        chat.unavailableReason = undefined;

        const r = await probeLocalModelAvailability('http://test', 'sk-test', 1000);
        expect(chatPingedModels).not.toContain(chat.id);
        expect(r.skipped).toContain(chat.id);
        expect(chat.available).toBe(false);
        expect(chat.unavailableReason).toBe(EXPLICIT_DISABLED_REASON);
    });

    test('명시 비활성은 두 번째 프로브에서도 계속 건너뛴다', async () => {
        const chat = getLocalModels().find(m => m.role === 'chat');
        if (!chat) return;
        chat.available = false;
        chat.unavailableReason = EXPLICIT_DISABLED_REASON;

        const r = await probeLocalModelAvailability('http://test', 'sk-test', 1000);
        expect(chatPingedModels).not.toContain(chat.id);
        expect(r.skipped).toContain(chat.id);
    });

    test('임베딩이 기한 안에 답하지 않으면 지금 값을 두고, 예비까지 기다려 정한다', async () => {
        const embed: LocalModelEntry = { id: 'embed-x', displayName: 'embed-x', description: '', role: 'embedding' };
        getLocalModels().push(embed);
        const quick = global.fetch;
        /** 멈춘 주 서버 뒤의 예비가 answerMs 뒤에 답하는 게이트웨이 */
        const slow = (answerMs: number, status: number) => {
            global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => !String(input).endsWith('/v1/embeddings') ? quick(input, init) : new Promise((resolve, reject) => {
                const timer = setTimeout(() => resolve({ ok: status === 200, status, json: async () => ({}) } as Response), answerMs);
                init!.signal!.addEventListener('abort', () => { clearTimeout(timer); reject(new Error('This operation was aborted')); });
            })) as typeof fetch;
        };
        jest.useFakeTimers();
        try {
            for (const [answerMs, status, before, after] of [[46_000, 200, true, true], [46_000, 200, false, true], [46_000, 500, true, false], [90_000, 200, true, false]] as const) {
                Object.assign(embed, { available: before, unavailableReason: before ? undefined : 'HTTP 500' });
                slow(answerMs, status);
                const probe = probeLocalModelAvailability('http://test', 'sk-test', 1000);
                await jest.advanceTimersByTimeAsync(1000);
                expect((await probe).available.includes(embed.id)).toBe(before); // 정해질 때까지 상태가 바뀌었다고 알리지 않는다
                expect(embed.available).toBe(before);
                await jest.advanceTimersByTimeAsync(60_000);
                expect([answerMs, status, embed.available]).toEqual([answerMs, status, after]);
            }
        } finally { jest.useRealTimers(); getLocalModels().pop(); }
    });

    test('먼저 시작해 늦게 끝난 핑이 나중 프로브의 결과를 덮지 않는다', async () => {
        const embed: LocalModelEntry = { id: 'embed-y', displayName: 'embed-y', description: '', role: 'embedding', available: true };
        getLocalModels().push(embed);
        const quick = global.fetch;
        let answers = false;
        global.fetch = jest.fn((input: RequestInfo | URL, init?: RequestInit) => !String(input).endsWith('/v1/embeddings') || answers ? quick(input, init) : new Promise((_resolve, reject) => {
            init!.signal!.addEventListener('abort', () => reject(new Error('This operation was aborted')));
        })) as typeof fetch;
        jest.useFakeTimers();
        try {
            const first = probeLocalModelAvailability('http://test', 'sk-test', 1000);
            await jest.advanceTimersByTimeAsync(1000);
            await first;
            await jest.advanceTimersByTimeAsync(50_000);
            answers = true;
            await probeLocalModelAvailability('http://test', 'sk-test', 1000);
            await jest.advanceTimersByTimeAsync(10_000); // 앞의 핑이 기한을 넘겨 실패한다
            expect([embed.available, embed.unavailableReason]).toEqual([true, undefined]);
        } finally { jest.useRealTimers(); getLocalModels().pop(); }
    });
});
