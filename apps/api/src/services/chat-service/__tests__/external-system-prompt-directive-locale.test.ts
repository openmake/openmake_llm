/**
 * 메인 채팅 시스템 프롬프트의 고정 지시문 언어 (2026-12-05).
 *
 * 웹 검색 grounding·사용 중인 모델·기기 GPS 위치·오케스트레이션 배정·병렬 위임 지시가 판정 언어와
 * 상관없이 한국어로 실렸다. 같은 자리의 날짜·반환각·도구 능력 지시처럼 한국어 외에는 영어로 싣는다.
 * 프롬프트 뼈대에 한국어가 섞이면 입력에 한국어가 조금만 있어도 답이 한국어로 뒤집힌다(2026-09-14 선례) —
 * 그래서 한국어 외 판정이면 시스템 프롬프트 전체에 한글이 0자여야 한다.
 * 한국어 문구는 prefix 캐시를 위해 바이트 그대로, 위치도 그대로다.
 */
const isAddonEnabledSync = jest.fn((_id: string) => true);
jest.mock('../../addon/addon-state', () => ({ isAddonEnabledSync: (id: string) => isAddonEnabledSync(id) }));

import { buildExternalSystemPromptParts } from '../external-system-prompt';
import { __setChatTurnIntegrationsForTest } from '../turn-integrations';
import type { ChatMessageRequest } from '../../chat-service-types';
import type { ResolvedProvider } from '../../../providers/provider-router';

const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/;
const resolved = { fullId: 'local-llm:qwen3.6-35b-a3b' } as ResolvedProvider;

// 기여 오케스트레이션 도구 하나 — 절은 add-on 이 언어별로 준다
beforeEach(() => {
    __setChatTurnIntegrationsForTest([{
        id: 'fake-orchestration',
        orchestrationTool: {
            name: 'fake_tool', detectIntent: () => true, buildTool: () => ({}) as never,
            promptGuideClause: { ko: 'fake_tool 은 시험할 때', en: 'fake_tool when testing' },
            exposureLog: 'e', run: async () => 'r',
        },
    }]);
});
afterEach(() => __setChatTurnIntegrationsForTest(null));

/** 고정 지시문 다섯 개가 모두 실리는 턴 — 웹 검색 컨텍스트·기기 위치·배정·병렬 위임 */
function build(resolvedLanguage: string | undefined, opts: { direct?: boolean } = {}) {
    return buildExternalSystemPromptParts({
        req: {
            message: 'find cafes near me',
            webSearchContext: '\n\n## 🔍 Web search results\n[1] Example cafe',
            userLocation: { lat: 37.504487, lng: 127.048957 },
        } as ChatMessageRequest,
        resolved,
        ctx: { resolvedLanguage, ...(opts.direct ? {} : { enhancedMessage: 'find cafes near me' }) } as never,
        orchestration: { contributedTools: ['fake_tool'], taskDelegate: true },
        wantsSpawn: true,
    });
}

const KO = {
    grounding: '제공된 웹 검색 결과를 최우선 근거로 삼아 정확히 답변하세요. 검색 결과에 없는 사실'
        + '(특히 최신 인물·직위·날짜 등 시의성 정보)은 추측하지 말고, 확인되지 않으면 모른다고 답하세요.',
    model: '[현재 사용 중인 모델: local-llm:qwen3.6-35b-a3b] 사용자가 모델/provider 정보를 묻는 경우 위 식별자를 그대로 알려주세요.',
    location: '[사용자 현재 위치 — 기기 GPS] 위도 37.504487, 경도 127.048957. '
        + '"내 주변"·"근처"·"현재 위치" 류 질문은 이 좌표를 기준으로 답하세요. 좌표 값 자체를 답변 본문에 나열하지는 마세요.',
    orchestration: '[오케스트레이션 배정]\n'
        + '- 이 턴에 제공된 오케스트레이션 도구는 사용자 요청 유형과 이미 일치한다고 판단되어 노출된 것입니다. '
        + '해당 도구가 다루는 작업이면 그 도구로 처리하고, 결과를 사용자에게 정리해 전달하세요.\n'
        + '- fake_tool 은 시험할 때, delegate_agent_task 는 파일 산출·코드 실행이 필요할 때 사용합니다.\n'
        + '- 도구가 다루지 않는 요청이면 평소처럼 직접 답하세요.',
    spawn: '[병렬 위임]\n'
        + '- 이 요청은 독립 하위 작업 병렬 처리 의도로 판단됩니다. 서로 의존하지 않는 하위 작업 '
        + '2개 이상으로 나눌 수 있으면 spawn_agents 도구로 병렬 분담하세요 — 각 태스크는 '
        + '자기완결적으로 서술하고, 결과를 받은 뒤 직접 종합해 답하세요.\n'
        + '- 하위 작업으로 나눌 수 없는 순차 작업이면 평소처럼 직접 수행하세요.',
};

describe('buildExternalSystemPrompt — 고정 지시문 언어', () => {
    it.each(['en', 'ja', 'zh', 'es', 'de', 'fr', 'pt'])('%s 판정이면 시스템 프롬프트에 한글이 한 자도 없다', (lang) => {
        for (const direct of [false, true]) {
            const { staticParts, dynamicParts } = build(lang, { direct });
            const hangulLines = [...staticParts, ...dynamicParts].join('\n').split('\n').filter((l) => HANGUL.test(l));
            expect(hangulLines).toEqual([]);
        }
    });

    it('영어 지시문은 같은 내용을 싣는다', () => {
        const p = build('en').dynamicParts.join('\n\n');
        expect(p).toContain('treating the provided web search results as your primary source');
        expect(p).toContain('[Model in use: local-llm:qwen3.6-35b-a3b]');
        expect(p).toContain("[User's current location — device GPS] Latitude 37.504487, longitude 127.048957.");
        expect(p).toContain('- Use fake_tool when testing, delegate_agent_task when the work requires producing files or running code.');
        expect(p).toContain('[Parallel delegation]');
        expect(p).toContain('spawn_agents');
    });

    it('웹 검색 컨텍스트를 직접 싣는 경로도 영어 지시 뒤에 컨텍스트를 그대로 잇는다', () => {
        const parts = build('en', { direct: true }).dynamicParts;
        const grounding = parts.find((p) => p.startsWith('Answer precisely, treating the provided web search results'));
        expect(grounding).toMatch(/do not know\.\n\n\n\n## 🔍 Web search results\n\[1\] Example cafe$/);
    });

    it('한국어 지시문은 바이트 그대로다', () => {
        const parts = build('ko').dynamicParts;
        expect(parts).toEqual(expect.arrayContaining([KO.grounding, KO.model, KO.location, KO.orchestration, KO.spawn]));
    });

    it('언어 값이 비면 종전처럼 한국어다', () => {
        const parts = build(undefined).dynamicParts;
        expect(parts).toEqual(expect.arrayContaining([KO.grounding, KO.model, KO.location, KO.orchestration, KO.spawn]));
    });

    it('영어 지시문은 한국어 지시문과 같은 자리에 실린다', () => {
        const ko = build('ko').dynamicParts;
        const en = build('en').dynamicParts;
        expect(en).toHaveLength(ko.length);
        const at = (parts: string[], prefix: string) => parts.findIndex((p) => p.startsWith(prefix));
        expect(at(en, 'Answer precisely')).toBe(ko.indexOf(KO.grounding));
        expect(at(en, '[Model in use:')).toBe(ko.indexOf(KO.model));
        expect(at(en, "[User's current location")).toBe(ko.indexOf(KO.location));
        expect(at(en, '[Orchestration assignment]')).toBe(ko.indexOf(KO.orchestration));
        expect(at(en, '[Parallel delegation]')).toBe(ko.indexOf(KO.spawn));
        // 응답 언어 지시는 여전히 맨 끝
        expect(en[en.length - 1]).toContain('[REQUIRED] Response language');
    });
});
