/**
 * 기기 GPS 위치 컨텍스트 주입 (폰 기능 2단계, 2026-08-21).
 * userLocation 이 오면 system 프롬프트에 좌표를 넣되 폐기된 지도 도구는 안내하지 않는다.
 */
import { buildExternalSystemPrompt } from '../external-system-prompt';
import { collectIntegrationSystemPromptParts } from '../turn-integrations';
import type { ChatMessageRequest } from '../../chat-service-types';
import type { ResolvedProvider } from '../../../providers/provider-router';

const resolved = { fullId: 'local-llm:qwen3.6-35b-a3b' } as ResolvedProvider;

function build(req: Partial<ChatMessageRequest>, ctx: object = {}) {
    return buildExternalSystemPrompt({
        req: { message: '내 주변 카페 찾아줘', ...req } as ChatMessageRequest,
        resolved,
        ctx: { resolvedLanguage: 'ko', ...ctx } as never,
        integrationPromptParts: collectIntegrationSystemPromptParts({ message: '지도에서 위치 알려줘' }),
        orchestration: { contributedTools: [], taskDelegate: false },
    });
}

describe('buildExternalSystemPrompt — userLocation 주입', () => {
    it('위치가 오면 주변 검색용 좌표는 유지하고 폐기된 지도 도구는 안내하지 않는다', () => {
        const p = build({ userLocation: { lat: 37.504487, lng: 127.048957 } });
        expect(p).toContain('위도 37.504487');
        expect(p).toContain('경도 127.048957');
        expect(p).not.toContain('x(경도)');
        expect(p).not.toContain('y(위도)');
        expect(p).not.toContain('kakaomap');
        expect(p).toContain('내 주변');
    });

    it('위치가 없으면 위치 블록이 없다', () => {
        const p = build({});
        expect(p).not.toContain('기기 GPS');
        expect(p).not.toContain('위도 ');
    });
});

it('승격된 지침(RSI) 구획은 통합 조각 바로 뒤에 싣고, 나머지 글은 그대로다', () => {
    const req = { turnSystemPromptPart: '소유자 지침' };
    const withGuidance = build(req, { guidance: { block: '<reference_guidance>\n참고\n</reference_guidance>', ids: ['3'] } });
    expect(withGuidance).toContain('소유자 지침\n\n<reference_guidance>\n참고\n</reference_guidance>');
    expect(withGuidance.replace('\n\n<reference_guidance>\n참고\n</reference_guidance>', '')).toBe(build(req));
});
