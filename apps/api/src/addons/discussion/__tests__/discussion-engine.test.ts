/**
 * discussion-engine.test.ts
 * createDiscussionEngine 팩토리 함수 단위 테스트
 * 외부 의존성(agents/index, discussion-context, input-sanitizer)은 모두 mock으로 격리
 */

import type { Agent } from '../../../agents/index';

// ============================================================
// Mock 선언 (import 전 최상단)
// ============================================================

const mockGetRelatedAgentsForDiscussion = jest.fn();
const mockGetAgentById = jest.fn();
const mockRouteToAgent = jest.fn();

jest.mock('../recommender', () => ({
    getRelatedAgentsForDiscussion: (...args: unknown[]) => mockGetRelatedAgentsForDiscussion(...args),
}));

jest.mock('../../../agents/index', () => ({
    getAgentById: (...args: unknown[]) => mockGetAgentById(...args),
    routeToAgent: (...args: unknown[]) => mockRouteToAgent(...args),
    AGENTS: {}
}));

const mockBuildFullContext = jest.fn().mockReturnValue('');
const mockGetImageContexts = jest.fn().mockReturnValue([]);

jest.mock('../context', () => ({
    createContextBuilder: jest.fn().mockReturnValue({
        buildFullContext: () => mockBuildFullContext(),
        getImageContexts: () => mockGetImageContexts()
    })
}));

jest.mock('../../../utils/input-sanitizer', () => ({
    sanitizePromptInput: jest.fn((v: string) => v),
    validatePromptInput: jest.fn().mockReturnValue({ valid: true })
}));

jest.mock('../../../chat/language-policy', () => ({
    resolvePromptLocale: (lang: string) => {
        const map: Record<string, string> = { ko: 'ko', en: 'en', ja: 'ja', zh: 'zh', es: 'es', de: 'de' };
        return map[lang] || 'en';
    },
}));

// ============================================================
// Import after mocks
// ============================================================

import { createDiscussionEngine } from '../engine';
import type { DiscussionProgress } from '../engine';
import { DISCUSSION_CONCURRENCY } from '../config';
import { DISCUSSION_PERSPECTIVES, DISCUSSION_SYSTEM_PROMPTS } from '../discussion-locales';

// ============================================================
// 공통 픽스처
// ============================================================

const mockAgents: Agent[] = [
    {
        id: 'agent-1',
        name: '에이전트A',
        emoji: '🤖',
        description: '전문가 A 설명',
        systemPrompt: '',
        isSpecialized: false,
        maxContextLength: 4096,
        temperature: 0.7,
        capabilities: [],
        tags: []
    } as unknown as Agent,
    {
        id: 'agent-2',
        name: '에이전트B',
        emoji: '💻',
        description: '전문가 B 설명',
        systemPrompt: '',
        isSpecialized: false,
        maxContextLength: 4096,
        temperature: 0.7,
        capabilities: [],
        tags: []
    } as unknown as Agent
];

/** generateResponse mock: 즉시 고정 문자열 반환 */
function makeGenerateResponse(response = '테스트 응답입니다.') {
    return jest.fn().mockResolvedValue(response);
}

/** generateResponse mock: 항상 throw */
function makeFailingGenerateResponse() {
    return jest.fn().mockRejectedValue(new Error('LLM 연결 실패'));
}

beforeEach(() => {
    jest.clearAllMocks();
    mockGetRelatedAgentsForDiscussion.mockResolvedValue([...mockAgents]);
    mockGetAgentById.mockReturnValue(null);
    mockBuildFullContext.mockReturnValue('');
});

// ============================================================
// describe: selectExpertAgents()
// ============================================================

describe('selectExpertAgents()', () => {
    test('2명 이상 에이전트가 정상 반환됨', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse());
        const experts = await engine.selectExpertAgents('AI 기술 트렌드');

        expect(experts).toHaveLength(2);
        expect(experts[0].id).toBe('agent-1');
        expect(experts[1].id).toBe('agent-2');
    });

    test('getRelatedAgentsForDiscussion에 주제 전달됨', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse());
        await engine.selectExpertAgents('블록체인 미래');

        expect(mockGetRelatedAgentsForDiscussion).toHaveBeenCalledWith(
            '블록체인 미래',
            expect.any(Number),
            expect.any(String)
        );
    });

    test('에이전트 0명이면 기본 토론 관점으로 채운다 (사용자 언어)', async () => {
        mockGetRelatedAgentsForDiscussion.mockResolvedValue([]);
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxAgents: 3, userLanguage: 'ko' });
        const experts = await engine.selectExpertAgents('테스트 주제');

        expect(experts.map(e => e.id)).toEqual(['perspective-opportunity', 'perspective-risk', 'perspective-feasibility']);
        expect(experts[0].name).toBe('기회·가치 분석');
    });

    test('상한이 1이어도 최소 2명으로 토론이 성립한다', async () => {
        mockGetRelatedAgentsForDiscussion.mockResolvedValue([]);
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxAgents: 1 });
        expect(await engine.selectExpertAgents('주제')).toHaveLength(2);
    });

    test('add-on 에이전트가 1명뿐이면 그 뒤를 기본 관점으로 채운다', async () => {
        mockGetRelatedAgentsForDiscussion.mockResolvedValue([mockAgents[0]]);
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxAgents: 2 });
        expect((await engine.selectExpertAgents('테스트 주제')).map(e => e.id)).toEqual(['agent-1', 'perspective-opportunity']);
    });

    test('모든 언어의 기본 관점은 같은 id·순서를 가진다', () => {
        const ids = DISCUSSION_PERSPECTIVES.ko.map(p => p.id);
        expect(ids.length).toBeGreaterThanOrEqual(2);
        for (const list of Object.values(DISCUSSION_PERSPECTIVES)) expect(list.map(p => p.id)).toEqual(ids);
    });

    test('maxAgents=0 → agentLimit=20으로 설정됨', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxAgents: 0 });
        await engine.selectExpertAgents('주제');

        expect(mockGetRelatedAgentsForDiscussion).toHaveBeenCalledWith(
            '주제',
            20,
            expect.any(String)
        );
    });

    test('컨텍스트가 있으면 buildFullContext 결과가 전달됨', async () => {
        mockBuildFullContext.mockReturnValue('문서 컨텍스트 내용');

        const engine = createDiscussionEngine(makeGenerateResponse(), {
            documentContext: '문서 컨텍스트 내용'
        });
        await engine.selectExpertAgents('주제');

        expect(mockGetRelatedAgentsForDiscussion).toHaveBeenCalledWith(
            '주제',
            expect.any(Number),
            '문서 컨텍스트 내용'
        );
    });
});

// ============================================================
// describe: startDiscussion() - 기본 플로우
// ============================================================

describe('startDiscussion() - 기본 플로우', () => {
    test('정상 플로우: opinions 수집 → crossReview → finalAnswer 반환', async () => {
        const generateResponse = makeGenerateResponse('전문가 의견');
        const engine = createDiscussionEngine(generateResponse, { maxRounds: 1 });

        const result = await engine.startDiscussion('AI의 미래');

        expect(result.finalAnswer).toBeDefined();
        expect(result.participants).toHaveLength(2);
        expect(result.opinions.length).toBeGreaterThan(0);
        expect(result.factChecked).toBe(false);
        expect(result.totalTime).toBeGreaterThanOrEqual(0);
    });

    test('opinions 수집됨: agentId/agentName/agentEmoji/confidence/timestamp 필드 포함', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse('의견 텍스트'), { maxRounds: 1 });
        const result = await engine.startDiscussion('주제');

        const opinion = result.opinions[0];
        expect(opinion.agentId).toBe('agent-1');
        expect(opinion.agentName).toBe('에이전트A');
        expect(opinion.agentEmoji).toBe('🤖');
        expect(opinion.confidence).toBeGreaterThanOrEqual(0.6);
        expect(opinion.confidence).toBeLessThanOrEqual(1.0);
        expect(opinion.timestamp).toBeInstanceOf(Date);
    });

    test('discussionSummary에 에이전트 수와 라운드 수 포함됨', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxRounds: 2 });
        const result = await engine.startDiscussion('주제');

        expect(result.discussionSummary).toContain('2');
    });

    test('2라운드: round>0 일 때 이전 opinions이 generateAgentOpinion에 전달됨', async () => {
        const generateResponse = makeGenerateResponse('의견');
        const engine = createDiscussionEngine(generateResponse, { maxRounds: 2 });

        const result = await engine.startDiscussion('주제');

        // 2라운드 × 2명 = 4개 opinion
        expect(result.opinions).toHaveLength(4);
        // round=1 시 generateResponse에 이전 의견들이 contextMessage에 포함됨
        // generateResponse 호출 수: 2(라운드1) + 2(라운드2) + 1(crossReview) + 1(consistencyScore) + 1(finalAnswer) = 7
        expect(generateResponse).toHaveBeenCalledTimes(7);
    });
});

// ============================================================
// describe: startDiscussion() - 조기 종료 (opinions 0개)
// ============================================================

describe('startDiscussion() - opinions 0개 시 조기 종료', () => {
    test('모든 generateResponse 실패 시 빈 opinions + 실패 메시지 반환', async () => {
        const engine = createDiscussionEngine(makeFailingGenerateResponse(), { maxRounds: 1 });
        const result = await engine.startDiscussion('주제');

        expect(result.opinions).toHaveLength(0);
        expect(result.finalAnswer).toContain('AI model server');
        expect(result.factChecked).toBe(false);
        // 2026-08-02 계약 변경: participants 는 *실제로 의견을 낸* 전문가만 담는다.
        // 종전에는 선택된 전문가를 그대로 내보내, 아무도 의견을 못 냈는데도
        // "참여 전문가: A, B" 로 표시되는 오표시가 있었다.
        expect(result.participants).toHaveLength(0);
    });

    test('조기 종료 시 complete progress 콜백 호출됨', async () => {
        const progressEvents: DiscussionProgress[] = [];
        const engine = createDiscussionEngine(
            makeFailingGenerateResponse(),
            { maxRounds: 1 },
            (p) => progressEvents.push(p)
        );

        await engine.startDiscussion('주제');

        const completeEvent = progressEvents.find(e => e.phase === 'complete');
        expect(completeEvent).toBeDefined();
        expect(completeEvent?.progress).toBe(100);
    });
});

// ============================================================
// describe: startDiscussion() - enableCrossReview
// ============================================================

describe('startDiscussion() - enableCrossReview 설정', () => {
    test('enableCrossReview=true (기본) → crossReview 단계 실행됨', async () => {
        const generateResponse = makeGenerateResponse('응답');
        const engine = createDiscussionEngine(generateResponse, {
            maxRounds: 1,
            enableCrossReview: true
        });

        await engine.startDiscussion('주제');

        // crossReview + finalAnswer 포함되어 generateResponse 추가 호출됨
        // 1라운드 × 2명 = 2 + crossReview=1 + finalAnswer=1 = 4
        expect(generateResponse).toHaveBeenCalledTimes(4);
    });

    test('enableCrossReview=false → crossReview 단계 스킵됨', async () => {
        const generateResponse = makeGenerateResponse('응답');
        const engine = createDiscussionEngine(generateResponse, {
            maxRounds: 1,
            enableCrossReview: false
        });

        await engine.startDiscussion('주제');

        // crossReview 없음: 1라운드 × 2명 = 2 + finalAnswer=1 = 3
        expect(generateResponse).toHaveBeenCalledTimes(3);
    });

    test('enableCrossReview=true + opinions 1개 → crossReview 스킵됨 (opinions > 1 조건)', async () => {
        // 의견을 내는 데 성공한 참여자가 1명뿐이면 교차 검토를 하지 않는다
        const generateResponse = jest.fn(async (system: string) => {
            if (DISCUSSION_PERSPECTIVES.en.some(p => system.startsWith(`# ${p.emoji} ${p.name}`))) throw new Error('실패');
            return '응답';
        });
        mockGetRelatedAgentsForDiscussion.mockResolvedValue([mockAgents[0]]);
        const engine = createDiscussionEngine(generateResponse, { maxRounds: 1, enableCrossReview: true });

        const result = await engine.startDiscussion('주제');

        expect(result.opinions).toHaveLength(1);
        const systems = generateResponse.mock.calls.map(([system]) => system);
        expect(systems).not.toContain(DISCUSSION_SYSTEM_PROMPTS.en.crossReview);
    });
});

// ============================================================
// describe: startDiscussion() - enableFactCheck
// ============================================================

describe('startDiscussion() - enableFactCheck 설정', () => {
    test('enableFactCheck=true + webSearchFn 제공 → factChecked=true + 결과가 합성 컨텍스트에 주입', async () => {
        const webSearchFn = jest.fn().mockResolvedValue([{ title: '검색 결과', url: 'https://example.com', snippet: '근거 스니펫' }]);
        const generateResponse = makeGenerateResponse();

        const engine = createDiscussionEngine(generateResponse, {
            maxRounds: 1,
            enableFactCheck: true
        });

        const result = await engine.startDiscussion('주제', webSearchFn);

        expect(webSearchFn).toHaveBeenCalledWith('주제', { maxResults: expect.any(Number), minTermRelevance: expect.any(Number) });
        expect(result.factChecked).toBe(true);

        // 합성(generateResponse) 호출 중 하나에 검색 결과가 근거 자료로 포함되어야 함
        const injected = generateResponse.mock.calls.some(
            ([, contextMessage]: [string, string]) =>
                contextMessage.includes('https://example.com') && contextMessage.includes('근거 스니펫')
        );
        expect(injected).toBe(true);
    });

    test('enableFactCheck=true + 검색 결과 0건 → factChecked=false (주입 없음)', async () => {
        const webSearchFn = jest.fn().mockResolvedValue([]);

        const engine = createDiscussionEngine(makeGenerateResponse(), {
            maxRounds: 1,
            enableFactCheck: true
        });

        const result = await engine.startDiscussion('주제', webSearchFn);

        expect(result.factChecked).toBe(false);
    });

    test('enableFactCheck=true + webSearchFn 없음 → factChecked=false', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse(), {
            maxRounds: 1,
            enableFactCheck: true
        });

        const result = await engine.startDiscussion('주제');

        expect(result.factChecked).toBe(false);
    });

    test('enableFactCheck=false (기본) → webSearchFn 있어도 호출 안 됨', async () => {
        const webSearchFn = jest.fn().mockResolvedValue([]);

        const engine = createDiscussionEngine(makeGenerateResponse(), {
            maxRounds: 1,
            enableFactCheck: false
        });

        await engine.startDiscussion('주제', webSearchFn);

        expect(webSearchFn).not.toHaveBeenCalled();
    });

    test('webSearchFn 실패 시 factChecked=false + 에러 없이 계속 진행', async () => {
        const webSearchFn = jest.fn().mockRejectedValue(new Error('검색 실패'));

        const engine = createDiscussionEngine(makeGenerateResponse(), {
            maxRounds: 1,
            enableFactCheck: true
        });

        const result = await engine.startDiscussion('주제', webSearchFn);

        expect(result.factChecked).toBe(false);
        expect(result.finalAnswer).toBeDefined();
    });
});

// ============================================================
// describe: startDiscussion() - onProgress 콜백
// ============================================================

describe('startDiscussion() - onProgress 콜백', () => {
    test('selecting → discussing → reviewing → synthesizing → complete 순서로 호출됨', async () => {
        const progressEvents: DiscussionProgress[] = [];
        const engine = createDiscussionEngine(
            makeGenerateResponse(),
            { maxRounds: 1, enableCrossReview: true },
            (p) => progressEvents.push(p)
        );

        await engine.startDiscussion('주제');

        const phases = progressEvents.map(e => e.phase);
        expect(phases[0]).toBe('selecting');
        expect(phases).toContain('discussing');
        expect(phases).toContain('reviewing');
        expect(phases).toContain('synthesizing');
        expect(phases[phases.length - 1]).toBe('complete');
    });

    test('complete 이벤트의 progress=100', async () => {
        const progressEvents: DiscussionProgress[] = [];
        const engine = createDiscussionEngine(
            makeGenerateResponse(),
            { maxRounds: 1 },
            (p) => progressEvents.push(p)
        );

        await engine.startDiscussion('주제');

        const completeEvent = progressEvents.find(e => e.phase === 'complete');
        expect(completeEvent?.progress).toBe(100);
    });

    test('discussing 이벤트에 currentAgent와 agentEmoji 포함됨', async () => {
        const progressEvents: DiscussionProgress[] = [];
        const engine = createDiscussionEngine(
            makeGenerateResponse(),
            { maxRounds: 1 },
            (p) => progressEvents.push(p)
        );

        await engine.startDiscussion('주제');

        const discussingEvent = progressEvents.find(e => e.phase === 'discussing' && e.currentAgent);
        expect(discussingEvent?.currentAgent).toBe('에이전트A');
        expect(discussingEvent?.agentEmoji).toBe('🤖');
    });

    test('discussing 이벤트에 roundNumber, totalRounds 포함됨', async () => {
        const progressEvents: DiscussionProgress[] = [];
        const engine = createDiscussionEngine(
            makeGenerateResponse(),
            { maxRounds: 2 },
            (p) => progressEvents.push(p)
        );

        await engine.startDiscussion('주제');

        const discussingEvent = progressEvents.find(e => e.phase === 'discussing');
        expect(discussingEvent?.roundNumber).toBe(1);
        expect(discussingEvent?.totalRounds).toBe(2);
    });

    test('onProgress 미제공 시 에러 없이 실행됨', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxRounds: 1 });
        await expect(engine.startDiscussion('주제')).resolves.toBeDefined();
    });
});

// ============================================================
// describe: DiscussionResult 구조 검증
// ============================================================

describe('DiscussionResult 구조', () => {
    test('모든 필수 필드가 포함된 결과 반환됨', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse('최종 답변'), { maxRounds: 1 });
        const result = await engine.startDiscussion('주제');

        expect(result).toMatchObject({
            discussionSummary: expect.any(String),
            finalAnswer: expect.any(String),
            participants: expect.arrayContaining([expect.any(String)]),
            opinions: expect.any(Array),
            totalTime: expect.any(Number),
        });
    });

    test('participants는 에이전트 이름 배열', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxRounds: 1 });
        const result = await engine.startDiscussion('주제');

        expect(result.participants).toContain('에이전트A');
        expect(result.participants).toContain('에이전트B');
    });

    test('totalTime은 0 이상의 숫자', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse(), { maxRounds: 1 });
        const result = await engine.startDiscussion('주제');

        expect(result.totalTime).toBeGreaterThanOrEqual(0);
    });
});

// ============================================================
// describe: createDiscussionEngine config 기본값
// ============================================================

describe('createDiscussionEngine config 기본값', () => {
    test('config 미제공 시 기본값으로 동작', async () => {
        const engine = createDiscussionEngine(makeGenerateResponse());
        const result = await engine.startDiscussion('기본값 테스트');

        expect(result.finalAnswer).toBeDefined();
        // maxAgents 기본값 10 → getRelatedAgentsForDiscussion에 10 전달
        expect(mockGetRelatedAgentsForDiscussion).toHaveBeenCalledWith(
            '기본값 테스트',
            10,
            expect.any(String)
        );
    });

    test('enableDeepThinking=true (기본) → generateResponse 시스템 프롬프트에 Deep Thinking 지침 포함', async () => {
        const generateResponse = makeGenerateResponse('응답');
        const engine = createDiscussionEngine(generateResponse, {
            maxRounds: 1,
            enableDeepThinking: true
        });

        await engine.startDiscussion('주제');

        const [systemPrompt] = generateResponse.mock.calls[0];
        expect(systemPrompt).toContain('Deep Thinking');
    });

    test('enableDeepThinking=false → 시스템 프롬프트에 Deep Thinking 없음', async () => {
        const generateResponse = makeGenerateResponse('응답');
        const engine = createDiscussionEngine(generateResponse, {
            maxRounds: 1,
            enableDeepThinking: false
        });

        await engine.startDiscussion('주제');

        const [systemPrompt] = generateResponse.mock.calls[0];
        expect(systemPrompt).not.toContain('Deep Thinking');
    });
});

// ============================================================
// describe: startDiscussion() - fan-out 동시성 상한 (DISCUSSION_CONCURRENCY)
// ============================================================

describe('startDiscussion() - fan-out 동시성 상한', () => {
    /** N명의 에이전트 픽스처 생성 */
    function makeNAgents(n: number): Agent[] {
        return Array.from({ length: n }, (_, i) => ({
            id: `agent-${i + 1}`,
            name: `에이전트${i + 1}`,
            emoji: '🤖',
            description: `전문가 ${i + 1} 설명`,
            systemPrompt: '',
            isSpecialized: false,
            maxContextLength: 4096,
            temperature: 0.7,
            capabilities: [],
            tags: []
        } as unknown as Agent));
    }

    /** 동시 in-flight 호출 수의 peak를 측정하는 generateResponse mock */
    function makeConcurrencyTrackingResponse() {
        const tracker = { inFlight: 0, peak: 0 };
        const fn = jest.fn().mockImplementation(async () => {
            tracker.inFlight++;
            tracker.peak = Math.max(tracker.peak, tracker.inFlight);
            await new Promise(resolve => setTimeout(resolve, 5));
            tracker.inFlight--;
            return '의견';
        });
        return { fn, tracker };
    }

    test('에이전트 수 > 상한이어도 라운드 내 동시 in-flight는 MAX_PARALLEL_AGENTS 이하', async () => {
        const CAP = DISCUSSION_CONCURRENCY.MAX_PARALLEL_AGENTS;
        const N = CAP + 3; // 상한 초과 인원
        mockGetRelatedAgentsForDiscussion.mockResolvedValue(makeNAgents(N));

        const { fn, tracker } = makeConcurrencyTrackingResponse();
        // maxAgents=0 → 엔진이 N명 전원 선택 (과거 회귀 경로). cap이 동시성을 제한해야 함.
        const engine = createDiscussionEngine(fn, {
            maxRounds: 1,
            maxAgents: 0,
            enableCrossReview: false
        });

        await engine.startDiscussion('주제');

        // 동시 호출 peak가 상한을 절대 초과하지 않음 (핵심 검증)
        expect(tracker.peak).toBeLessThanOrEqual(CAP);
        // N > CAP 이므로 상한까지는 가득 채워 병렬 처리됨 (cap이 병렬성을 죽이지 않음)
        expect(tracker.peak).toBe(CAP);
    });

    test('에이전트 수 < 상한이면 동시성은 에이전트 수로 제한됨 (min 적용)', async () => {
        const CAP = DISCUSSION_CONCURRENCY.MAX_PARALLEL_AGENTS;
        const N = Math.max(2, CAP - 2); // 상한 미만
        mockGetRelatedAgentsForDiscussion.mockResolvedValue(makeNAgents(N));

        const { fn, tracker } = makeConcurrencyTrackingResponse();
        const engine = createDiscussionEngine(fn, {
            maxRounds: 1,
            enableCrossReview: false
        });

        await engine.startDiscussion('주제');

        // 에이전트가 상한보다 적으면 그 수만큼만 병렬 (Math.min)
        expect(tracker.peak).toBeLessThanOrEqual(N);
        expect(tracker.peak).toBe(N);
    });
});

describe('합의 평가의 JSON', () => {
    // 합의는 세 사람 이상일 때만 잰다
    beforeEach(() => mockGetRelatedAgentsForDiscussion.mockResolvedValue([...mockAgents, { ...mockAgents[0], id: 'agent-3', name: '에이전트C' }]));
    const scoreOf = async (reply: string) => (await createDiscussionEngine(makeGenerateResponse(reply), { maxRounds: 1 }).startDiscussion('주제')).consistencyScore;

    test('앞뒤에 말이 붙어도 consensus · conflicts 를 차례로 담은 JSON 을 읽고, 아니면 기본값을 쓴다', async () => {
        expect(await scoreOf('평가입니다. {"consensus":["a","b","c"],"conflicts":["d"]} 이상입니다.')).toBe(0.75);
        for (const reply of ['{"conflicts":["d"],"consensus":["a"]}', '{"consensus":["a"]}', '"consensus" "conflicts"', '{"consensus"conflicts"}']) expect([reply, await scoreOf(reply)]).toEqual([reply, 0.7]);
    });

    test('여는 괄호나 키가 아주 많이 되풀이돼도 금방 끝난다', async () => {
        for (const unit of ['{', '{"consensus"', '"consensus"']) {
            const started = performance.now();
            await scoreOf(`{${unit.repeat(Math.ceil(100_000 / unit.length))}`);
            expect([unit, performance.now() - started < 2_000]).toEqual([unit, true]);
        }
    });
});
