/**
 * 구독 OAuth 채팅도 외부 스트림 무응답 시한을 탄다 — openai-compat-provider 와 같은 SDK 스트림 구조라 같은 구멍이 있었다
 * (설계 .superpowers/sdd/2026-11-18-gemini-chat-stall §4.1). 헤더가 오지 않는 가짜 upstream 으로 확인한다.
 */
process.env.EXTERNAL_LLM_FIRST_CHUNK_TIMEOUT_MS = '300';
process.env.EXTERNAL_LLM_STREAM_IDLE_TIMEOUT_MS = '300';

import { ChatGPTOAuthProvider } from '../provider';
import { ProviderError } from '../../provider-errors';
import { receivedTextOf } from '../../../llm/stream-abort';
import { upstreamErrorText } from '../../provider-error-summary';

let upstreamAborted = false;
function provider(): ChatGPTOAuthProvider {
    return new ChatGPTOAuthProvider({
        session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
        transportFactory: () => ({
            baseURL: 'https://oauth.example.test/v1',
            fetch: (_input, init) => new Promise<Response>((_, reject) => {
                (init?.signal as AbortSignal | undefined)?.addEventListener('abort', () => {
                    upstreamAborted = true;
                    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
                });
            }),
        }),
    });
}

describe('ChatGPTOAuthProvider — 무응답 시한', () => {
    it('헤더가 오지 않으면 첫 청크 시한에 UPSTREAM_TIMEOUT 으로 끝나고 upstream 요청을 끊는다', async () => {
        const err = await provider()
            .streamChat({ messages: [{ role: 'user', content: 'hi' }], modelId: 'm' }, {})
            .then(() => null, (e: unknown) => e);
        expect(err).toBeInstanceOf(ProviderError);
        expect((err as ProviderError).code).toBe('UPSTREAM_TIMEOUT');
        expect(upstreamAborted).toBe(true);
        expect(receivedTextOf(err)).toBe('');
    }, 5000);

    it('답을 보내다 멎으면 받은 데까지를 오류에 붙인다 — 로그와 응답에 나가는 칸에는 두지 않는다', async () => {
        const chunk = new TextEncoder().encode(`data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '앞부분' })}\n\n`);
        const stalling = new ChatGPTOAuthProvider({
            session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
            transportFactory: () => ({
                baseURL: 'https://oauth.example.test/v1',
                fetch: async (_input, init) => new Response(new ReadableStream({
                    start(controller) {
                        controller.enqueue(chunk);
                        (init?.signal as AbortSignal | undefined)?.addEventListener('abort', () => controller.error(Object.assign(new Error('aborted'), { name: 'AbortError' })));
                    },
                }), { headers: { 'Content-Type': 'text/event-stream' } }),
            }),
        });
        const err = await stalling.streamChat({ messages: [{ role: 'user', content: 'hi' }], modelId: 'm' }, {}).then(() => null, (e: unknown) => e);
        expect((err as ProviderError).code).toBe('UPSTREAM_TIMEOUT');
        expect(receivedTextOf(err)).toBe('앞부분');
        expect(JSON.stringify({ ...(err as object) })).not.toContain('앞부분');
    }, 5000);
});

it('스트림이 실패 이벤트로 끝나면 공급자의 글을 따로 꺼낼 수 있다', async () => {
    const failed = { type: 'response.failed', response: { error: { message: 'upstream down' } } };
    const err = await new ChatGPTOAuthProvider({
        session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
        transportFactory: () => ({
            baseURL: 'https://oauth.example.test/v1',
            fetch: async () => new Response(`event: response.failed\ndata: ${JSON.stringify(failed)}\n\n`, { headers: { 'content-type': 'text/event-stream' } }),
        }),
    }).streamChat({ messages: [{ role: 'user', content: 'hi' }], modelId: 'm' }, {}).then(() => null, (e: unknown) => e);
    expect((err as ProviderError).message).toBe('ChatGPT(Codex) 스트림 실패: upstream down');
    expect(upstreamErrorText(err)).toBe('upstream down');
});
