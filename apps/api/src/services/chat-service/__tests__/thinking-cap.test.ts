/** 본문도 도구 호출도 없이 추론만 이어지는 호출 — 상한에서 끊고, 도구·추론 없이 한 번 다시 답하게 한다(빈 응답 복구 경로). */
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, CHAT_THINKING_ONLY: { MAX_CHARS: 100, MAX_CHARS_REQUESTED: 300 } };
});

import type { ResolvedProvider } from '../../../providers/provider-router';
import type { ChatMessage } from '../../../llm';
import { CHAT_THINKING_ONLY } from '../../../config/runtime-limits';
import { createThinkingCap } from '../thinking-cap';
import { streamFromExternalProvider } from '../external-fallback';

interface Call { messages: ChatMessage[]; tools?: unknown[]; thinking?: unknown; abortSignal?: AbortSignal }
interface Callbacks { onToken?: (t: string) => void; onThinking?: (t: string) => void; onToolCallStart?: () => void }
/** toolAt — 추론이 그만큼 쌓였을 때 도구 호출 조각이 오기 시작한다 */
type Script = { thinkChars: number; text?: string; toolAt?: number };

/** 추론을 10자씩 흘리다가 신호가 끊기면 멈추는 공급자 — onAbort 는 끊겼을 때의 두 모양(중단 결과를 돌려주거나 던진다) */
async function chat(scripts: Script[], o: { onAbort?: 'return' | 'throw'; thinkingMode?: boolean; abortSignal?: AbortSignal } = {}) {
    const calls: Array<Call & { thought: number }> = [];
    const tokens: string[] = [];
    const queue = [...scripts];
    const resolved = {
        providerId: 'local-llm', modelId: 'm', fullId: 'local-llm:m',
        provider: {
            id: 'local-llm', sdkType: 'local-llm', displayName: 'local-llm',
            getCapabilities: () => ({ streaming: true, toolCalling: true, vision: true, thinking: true }),
            listModels: async () => [], validateCredentials: async () => ({ ok: true }),
            streamChat: async (opts: Call, cb: Callbacks) => {
                const script = queue.shift() ?? { thinkChars: 0 };
                const call = { ...opts, thought: 0 };
                calls.push(call);
                while (call.thought < script.thinkChars) {
                    if (opts.abortSignal?.aborted) {
                        if (o.onAbort === 'throw') throw new Error('Request was aborted');
                        return { content: '', thinking: '생'.repeat(call.thought), usage: {}, finishReason: 'aborted' };
                    }
                    if (call.thought === script.toolAt) cb.onToolCallStart?.();
                    call.thought += 10;
                    cb.onThinking?.('생'.repeat(10));
                    await Promise.resolve();
                }
                if (script.toolAt !== undefined) return { content: '', toolCalls: [{ id: 't1', name: 'no_such_tool', args: {} }], usage: {}, finishReason: 'tool_calls' };
                if (script.text) cb.onToken?.(script.text);
                return { content: script.text ?? '', usage: {}, finishReason: 'stop' };
            },
        },
    } as unknown as ResolvedProvider;
    const deps = { currentUserContext: { userId: 'u1', role: 'user' }, allowedTools: [], providerRouter: { resolve: jest.fn(), getExternalKeysRepo: () => undefined } } as never;
    const req = { message: '설명해줘', userId: 'u1', userRole: 'user', userLanguagePreference: 'ko', thinkingMode: o.thinkingMode, abortSignal: o.abortSignal };
    const content = await streamFromExternalProvider(deps, resolved, req as never, (t) => { if (t) tokens.push(t); });
    return { content, calls, streamed: tokens.join('') };
}

it.each(['return', 'throw'] as const)('상한에서 끊고 다시 답하게 한다 — 추론은 답변이 되지 않는다 (공급자가 %s)', async (onAbort) => {
    const r = await chat([{ thinkChars: 10_000 }, { thinkChars: 0, text: '답입니다' }], { onAbort });
    expect(r.calls).toHaveLength(2);
    expect(r.calls[0].thought).toBe(CHAT_THINKING_ONLY.MAX_CHARS);
    expect(r.calls[1].tools ?? []).toHaveLength(0);
    expect(r.content).toContain('답입니다');
    expect(r.streamed).not.toContain('생');
});

it('상한 안에서 답을 시작한 호출은 끊지 않는다', async () => {
    const r = await chat([{ thinkChars: 90, text: '답입니다' }]);
    expect(r.calls).toHaveLength(1);
    expect(r.content).toContain('답입니다');
});

it('도구 호출이 시작된 뒤에 추론이 상한을 넘어도 끊지 않는다 — 그 도구를 실행하고 이어 간다', async () => {
    const r = await chat([{ thinkChars: 1000, toolAt: 90 }, { thinkChars: 0, text: '답입니다' }]);
    expect(r.calls[0].thought).toBe(1000);
    expect(r.calls).toHaveLength(2);
    expect(r.calls[1].messages.some((m) => m.role === 'tool')).toBe(true);
    expect(r.content).toContain('답입니다');
});

it('기본 상한은 실측한 실패 턴(1만 8천~2만 7천 자)보다 넉넉하고 환경 변수로 바꿀 수 있다', () => {
    const load = (): { MAX_CHARS: number; MAX_CHARS_REQUESTED: number } => {
        let limits: { MAX_CHARS: number; MAX_CHARS_REQUESTED: number } | undefined;
        jest.isolateModules(() => { limits = jest.requireActual('../../../config/runtime-limits-services').CHAT_THINKING_ONLY; });
        return limits!;
    };
    const names = ['CHAT_THINKING_ONLY_MAX_CHARS', 'CHAT_THINKING_ONLY_MAX_CHARS_REQUESTED'] as const;
    const saved = names.map((n) => process.env[n]);
    try {
        for (const n of names) delete process.env[n];
        expect(load()).toEqual({ MAX_CHARS: 60_000, MAX_CHARS_REQUESTED: 120_000 });
        process.env.CHAT_THINKING_ONLY_MAX_CHARS = '7';
        expect(load().MAX_CHARS).toBe(7);
    } finally {
        names.forEach((n, i) => { if (saved[i] === undefined) delete process.env[n]; else process.env[n] = saved[i]; });
    }
});

it('사용자가 추론을 켠 턴은 더 기다리고, 끊은 뒤에는 추론을 끄고 답한다', async () => {
    const r = await chat([{ thinkChars: 10_000 }, { thinkChars: 0, text: '답입니다' }], { thinkingMode: true });
    expect(r.calls[0].thought).toBe(CHAT_THINKING_ONLY.MAX_CHARS_REQUESTED);
    expect(r.calls[0].thinking).not.toBe(false);
    expect(r.calls[1].thinking).toBe(false);
});

it('다시 답하는 호출도 추론만 하면 거기서 끝난다 — 끝없이 되풀이하지 않는다', async () => {
    const r = await chat([{ thinkChars: 10_000 }, { thinkChars: 10_000 }, { thinkChars: 0, text: '세 번째' }]);
    expect(r.calls).toHaveLength(2);
    expect(r.content).not.toContain('생');
});

describe('createThinkingCap', () => {
    it('본문이나 도구 호출이 시작된 뒤의 추론은 세지 않는다', () => {
        const cap = createThinkingCap({ thinkingRequested: false, model: 'm' });
        cap.onOutput();
        cap.onThinking('x'.repeat(1000));
        expect(cap.signal?.aborted).toBe(false);
        expect(cap.cut()).toBeNull();
    });

    it('사용자 중단은 상한으로 끊은 것이 아니다', () => {
        const caller = new AbortController();
        const cap = createThinkingCap({ thinkingRequested: false, model: 'm', callerSignal: caller.signal });
        caller.abort();
        expect(cap.signal?.aborted).toBe(true);
        expect(cap.cut()).toBeNull();
        cap.onThinking('x'.repeat(1000));
        expect(cap.cut()).toBeNull();
    });

    it('0 이면 끈다', () => {
        const limits = CHAT_THINKING_ONLY as { MAX_CHARS: number };
        const saved = limits.MAX_CHARS;
        limits.MAX_CHARS = 0;
        try {
            const cap = createThinkingCap({ thinkingRequested: false, model: 'm' });
            cap.onThinking('x'.repeat(100_000));
            expect(cap.signal).toBeUndefined();
            expect(cap.cut()).toBeNull();
        } finally {
            limits.MAX_CHARS = saved;
        }
    });
});
