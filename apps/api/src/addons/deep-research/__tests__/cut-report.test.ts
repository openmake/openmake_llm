/**
 * 도중에 잘린 답 — 보고서는 받은 데까지 쓰되 끝까지 쓰지 못했다고 알리고, 앞 단계(요약·분해·판단)는 실패로 다룬다.
 *
 * SDK 는 본문 도중의 중단을 오류 없이 끝낸다. 종전에는 시간 상한에 걸린 보고서의 앞부분이 완성본으로 저장됐고, 늘 스트림으로 받는 ChatGPT
 * 로그인 모델은 앞 단계의 잘린 요약도 끝난 답으로 쓰였다. 진짜 클라이언트를 가짜 서버에 붙여 본다.
 */
const addResearchStep = jest.fn().mockResolvedValue(undefined);
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addResearchStep }) }));
jest.mock('../config', () => {
    const actual = jest.requireActual('../config');
    return { ...actual, RESEARCH_TIMEOUTS: { ...actual.RESEARCH_TIMEOUTS, REPORT_GENERATION_MS: 500 } };
});

import { sseChunk, startLlmFixture, type FixtureReply, type LlmFixture } from '../../../__tests__/utils/llm-fixture-server';
import { createClient, type LLMClient } from '../../../llm';
import { ChatGPTOAuthProvider } from '../../../providers/chatgpt-oauth/provider';
import { createProviderRoleClient } from '../../../providers/chatgpt-oauth/role-client';
import { chatWithAbortTimeout } from '../chat-with-timeout';
import { SECTION_HEADERS, getResearchMessage } from '../prompts';
import { generateReport } from '../report-generator';

let reply: FixtureReply;
let fixture: LlmFixture;
beforeAll(async () => { fixture = await startLlmFixture(() => reply); });
afterAll(() => fixture.close());
beforeEach(() => addResearchStep.mockClear());

type End = 'stop' | 'length' | 'stall';
/** 한 모델의 클라이언트와 그 모델의 말로 쓴 답 */
interface Model { client: () => LLMClient; say: (text: string, end: End) => FixtureReply }
const internal: Model = {
    client: () => createClient({ model: 'm', baseUrl: fixture.baseURL.replace(/\/v1$/, '') }),
    say: (text, end) => ({
        kind: 'stream', chunks: [sseChunk({ content: text }), ...(end === 'stall' ? [] : [sseChunk({}, { finish_reason: end })])], ...(end === 'stall' && { stall: true }),
    }),
};
const oauth: Model = {
    client: () => createProviderRoleClient({
        modelId: 'm',
        provider: new ChatGPTOAuthProvider({
            session: { accessToken: 'a', refreshToken: 'r', expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
            transportFactory: () => ({ baseURL: fixture.baseURL, fetch: globalThis.fetch }),
        }),
    }),
    say: (text, end) => ({
        kind: 'stream', ...(end === 'stall' && { stall: true }),
        chunks: [
            { type: 'response.output_text.delta', delta: text },
            ...(end === 'stall' ? [] : [end === 'stop'
                ? { type: 'response.completed', response: { usage: { input_tokens: 3, output_tokens: 3 } } }
                : { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } } }]),
        ],
    }),
};
const MODELS: Array<[string, Model]> = [['내부 모델', internal], ['ChatGPT 로그인 모델', oauth]];

const NOTICE = getResearchMessage('reportCut', 'ko');
const report = (client: LLMClient, over: { language?: string; abortSignal?: AbortSignal; throwIfAborted?: () => void } = {}) => generateReport({
    client, config: { language: over.language ?? 'ko' } as never, topic: '주제', findings: ['중간 합성 결과 [출처 1]'],
    sources: [{ title: '자료', url: 'https://example.com/a', snippet: '내용' }] as never,
    subTopics: [{ title: '서브', searchQueries: ['q'], importance: 3 }] as never,
    sessionId: 's', abortSignal: over.abortSignal, throwIfAborted: over.throwIfAborted ?? (() => undefined),
});
const steps = () => addResearchStep.mock.calls.map(([s]) => s.query as string);

describe.each(MODELS)('보고서 — %s', (_name, model) => {
    it.each<[End, string]>([['stall', '시간 상한'], ['length', '길이 상한']])('%s 로 잘리면 받은 데까지 쓰고, 머리에 알린다', async (end, why) => {
        reply = model.say('## 종합 요약\n앞부분 [출처 1]\n\n## 주요 발견사항\n1. 첫째 [출처 1]\n2. 둘', end);
        const out = await report(model.client());
        expect(out.summary.startsWith(`> ${NOTICE}\n\n## 종합 요약\n앞부분 [출처 1]`)).toBe(true);
        expect(out.summary).toContain('2. 둘\n\n## 참고 자료\n\n[1] [자료 (example.com)](https://example.com/a)');
        expect(out.keyFindings).toEqual(['첫째 [출처 1]', '둘']);
        expect(out.reportFailed).toBeUndefined(); // 받은 내용이 있으므로 실패로 적지 않는다
        expect(steps()[0]).toBe(`최종 보고서 생성 (${why}에 잘림)`);
    });

    it('끝까지 쓴 보고서에는 알림이 없다', async () => {
        reply = model.say('## 종합 요약\n전부 [출처 1]', 'stop');
        const out = await report(model.client());
        expect(out.summary).toBe('## 종합 요약\n전부 [출처 1]\n\n## 참고 자료\n\n[1] [자료 (example.com)](https://example.com/a)');
        expect(steps()[0]).toBe('최종 보고서 생성');
    });

    it('참고문헌을 쓰다 잘렸으면 빠진 것이 없으므로 알리지 않는다', async () => {
        reply = model.say('## 종합 요약\n전부 [출처 1]\n\n## 참고 자료\n[1] 자', 'stall');
        expect((await report(model.client())).summary).not.toContain(NOTICE);
    });

    it('본문을 하나도 받지 못했으면 합성 결과로 만든 대체 보고서를 준다', async () => {
        reply = model.say('\n', 'stall');
        const out = await report(model.client());
        expect(out.summary).toContain('# 주제');
        expect(out.summary).toContain('중간 합성 결과 [출처 1]');
        expect(out.summary).not.toContain(NOTICE);
    });

    it('사용자가 중단했으면 앞부분을 보고서로 만들지 않는다', async () => {
        reply = model.say('## 종합 요약\n앞부분', 'stall');
        const controller = new AbortController();
        setTimeout(() => controller.abort(), 150);
        const out = report(model.client(), {
            abortSignal: controller.signal, throwIfAborted: () => { if (controller.signal.aborted) throw new Error('RESEARCH_ABORTED'); },
        });
        await expect(out.then((r) => r.summary)).resolves.not.toContain('앞부분');
    });

    it('앞 단계의 답이 시간 상한에 끊기면 받은 데까지를 돌려주지 않고 던진다', async () => {
        reply = model.say('요약의 앞부분만', 'stall');
        await expect(chatWithAbortTimeout(model.client(), [{ role: 'user', content: 'q' }], {}, 300)).rejects.toThrow();
        reply = model.say('온전한 요약', 'stop');
        if (model === oauth) expect((await chatWithAbortTimeout(model.client(), [{ role: 'user', content: 'q' }], {}, 5_000)).content).toBe('온전한 요약');
    });
});

it('코드 블록 안에서 잘렸으면 닫아, 참고문헌이 코드로 보이지 않는다', async () => {
    reply = internal.say('## 종합 요약\n```js\na\n```\n\n```js\nconst a', 'stall');
    expect((await report(internal.client())).summary).toContain('const a\n```\n\n## 참고 자료');
});

it.each(Object.keys(SECTION_HEADERS))('알림은 보고서의 언어로 쓴다 — %s', async (language) => {
    reply = internal.say('본문', 'length');
    const own = getResearchMessage('reportCut', language);
    expect((await report(internal.client(), { language })).summary.startsWith(`> ${own}\n\n본문`)).toBe(true);
    if (language !== 'en') expect(own).not.toBe(getResearchMessage('reportCut', 'en'));
});

it('잘린 보고서에 빈 줄이 아주 많아도 코드 블록이 열렸는지 금방 안다', async () => {
    reply = internal.say(`## 종합 요약\n\`\`\`js\nlet b${'\n'.repeat(100_000)}const a`, 'length');
    const started = performance.now();
    expect((await report(internal.client())).summary).toContain('const a\n```\n\n## 참고 자료');
    expect(performance.now() - started).toBeLessThan(2_000);
});
