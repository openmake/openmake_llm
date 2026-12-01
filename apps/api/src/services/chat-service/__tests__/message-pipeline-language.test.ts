/**
 * message-pipeline ↔ 답변 언어 — 이번 메시지에 말이 드러나지 않으면("2") 대화의 말로 답한다.
 * 바깥 의존성(DB·LLM·에이전트 라우팅)만 가짜로 둔다.
 */
jest.mock('../../orchestrator/orchestrate', () => ({
    ...jest.requireActual('../../orchestrator/orchestrate'),
    runOrchestrator: async () => ({ mode: 'simple', mediaMarkdowns: [], plannerMs: 1 }),
}));
jest.mock('../../addon/addon-state', () => ({ ensureAddonStates: async () => undefined }));
jest.mock('../provider-gate', () => ({
    runProviderGate: async () => ({ providerId: 'local-llm', modelId: 'local-default', fullId: 'local-llm:local-default' }),
    servedModelLabel: (r: { fullId: string }) => r.fullId,
}));
jest.mock('../memory-policy', () => ({ resolveMemoryLearning: async () => false }));
jest.mock('../user-context-blocks', () => ({ buildUserContextBlocks: async () => ({ memoryBlock: '', customInstructionsBlock: '' }) }));
jest.mock('../artifact-guide-block', () => ({ buildArtifactGuideBlock: async () => '' }));
jest.mock('../turn-integrations', () => ({
    ...jest.requireActual('../turn-integrations'),
    getActiveChatTurnIntegrations: () => [],
    isSessionMemoryIsolated: async () => true,
}));

import { runMessagePipeline } from '../message-pipeline';
import { resolveLanguagePolicy } from '../language-resolver';

const KO = [
    { role: 'user', content: 'https://github.com/cloudflare/mcp-server-cloudflare 설치해줘' },
    { role: 'assistant', content: '설치할 것을 고르세요.\n1. docs\n2. blog' },
];

async function answerLanguage(req: Record<string, unknown>): Promise<string | undefined> {
    let language: string | undefined;
    const service = {
        providerRouter: {},
        client: { model: 'local-default' },
        buildUserContext: (userId: string) => ({ userId, role: 'user', tier: 'free' }),
        resolveLanguagePolicy: (text: string, preference?: string) => resolveLanguagePolicy(text, preference, { log: false }),
        resolveAgent: async () => ({ agentSelection: { primaryAgent: 'general' }, agentSystemMessage: '', selectedAgent: { id: 'general' } }),
        buildContextForLLM: async () => ({ finalEnhancedMessage: 'q' }),
        loadSkillBindings: async () => undefined,
        streamFromExternalProvider: async (_resolved: unknown, sent: { userLanguagePreference?: string }) => {
            language = sent.userLanguagePreference;
            return '답';
        },
        setDelegatedTasks: () => undefined,
        recordMetricsAndVerify: () => undefined,
    } as never;
    await runMessagePipeline(service, { userId: 'u1', userRole: 'user', ...req } as never, () => undefined);
    return language;
}

describe('runMessagePipeline — 답변 언어', () => {
    it('번호로 고른 턴은 대화의 말로 답한다', async () => {
        expect(await answerLanguage({ message: '2', history: KO })).toBe('ko');
        expect(await answerLanguage({ message: 'blog', history: KO })).toBe('ko');
    });

    it('말이 드러난 메시지와 사용자가 고른 언어가 먼저다', async () => {
        expect(await answerLanguage({ message: 'What does the blog server do?', history: KO })).toBe('en');
        expect(await answerLanguage({ message: '2', history: KO, userLanguagePreference: 'ja' })).toBe('ja');
    });

    it('대화에도 말이 없으면 종전 기본값', async () => {
        expect(await answerLanguage({ message: '2', history: [] })).toBe('en');
        expect(await answerLanguage({ message: '2' })).toBe('en');
    });
});
