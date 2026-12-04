/**
 * 오케스트레이션 자동 배정 (Stage 1) — 프리필터·도구 노출 게이트 단위 테스트.
 */

import { START_DISCUSSION_TOOL_NAME } from '../chat-integration';
import { detectOrchestrationIntents, buildExternalToolPlan } from '../../../services/chat-service/external-tool-plan';
import {
    DELEGATE_AGENT_TASK_TOOL_NAME,
    isOrchestrationTool,
} from '../../../services/chat-service/orchestration-dispatch';
import type { ChatMessageRequest } from '../../../services/chat-service-types';

function makeReq(message: string): ChatMessageRequest {
    return { message } as ChatMessageRequest;
}

describe('detectOrchestrationIntents (프리필터)', () => {
    it('토론 의도 매칭 — "찬반 토론해줘"', () => {
        const r = detectOrchestrationIntents('원격근무 찬반 토론해줘');
        expect(r.contributedTools).toContain(START_DISCUSSION_TOOL_NAME);
        expect(r.taskDelegate).toBe(false);
    });

    it('작업 위임 의도 매칭 — "엑셀로 만들어줘" / "백그라운드로"', () => {
        expect(detectOrchestrationIntents('이 데이터를 엑셀로 만들어줘').taskDelegate).toBe(true);
        expect(detectOrchestrationIntents('백그라운드 작업으로 처리해줘').taskDelegate).toBe(true);
    });

    it('단순 질문은 미매칭 — 오케스트레이션 도구 미노출 경로', () => {
        const r = detectOrchestrationIntents('오늘 날씨 어때?');
        expect(r.contributedTools).toEqual([]);
        expect(r.taskDelegate).toBe(false);
    });

    it('보고서 단독 의도는 위임 미매칭 (P1 인라인 파이프라인과 충돌 방지)', () => {
        expect(detectOrchestrationIntents('시장 분석 보고서 작성해줘').taskDelegate).toBe(false);
    });

    // ── 2026-08-01 벤치마크(32건 라벨셋) 회귀 케이스 ──
    // 초판 패턴이 놓쳤던 실제 어순(조사·중간 명사·표현 변형). 재현율 65%→100% 교정의 근거.
    it.each([
        '주 4일제 도입, 찬성과 반대 의견을 모두 들어보고 결론 내줘',
        '부동산 규제 강화가 효과적인지 다양한 관점으로 봐줘',
        '최저임금 인상의 장단점을 여러 시각에서 논의해줘',
        '원전 확대와 재생에너지 전환 중 어느 쪽이 나은지 알려줘',
    ])('토론 표현 변형 매칭: %s', (q) => {
        expect(detectOrchestrationIntents(q).contributedTools).toContain(START_DISCUSSION_TOOL_NAME);
    });

    it.each([
        '국가별 인구 통계를 정리한 xlsx 파일을 만들어줘',
        '로그 파일을 파싱하는 스크립트를 만들어서 돌려줘',
        '텍스트 파일로 회의록 템플릿을 생성해줘',
        '이 데이터를 분석하는 파이썬 스크립트를 작성하고 실행해줘',
        '시간이 오래 걸려도 되니 전체 파일 목록을 정리해서 저장해줘',
    ])('위임 표현 변형 매칭: %s', (q) => {
        expect(detectOrchestrationIntents(q).taskDelegate).toBe(true);
    });

    // 오탐 0 유지 — 패턴을 넓혔어도 조회·설명 질의는 배제되어야 한다.
    it.each([
        '자바스크립트에서 배열을 정렬하는 방법 알려줘',
        '커피와 차의 카페인 함량 차이가 뭐야?',
        '어제 회의 내용 요약해줘',
        '파이썬 리스트 컴프리헨션 예시 보여줘',
        '깃 브랜치 전략 중 git flow가 뭐야?',
    ])('일반 질의는 미노출 유지: %s', (q) => {
        const r = detectOrchestrationIntents(q);
        expect(r.contributedTools.length > 0 || r.taskDelegate).toBe(false);
    });
});

describe('buildExternalToolPlan (노출 게이트)', () => {
    const base = {
        allowedTools: [],
        toolCalling: true,
    };

    it('의도 매칭 시에만 오케스트레이션 도구 노출', () => {
        const plan = buildExternalToolPlan({
            ...base,
            req: makeReq('찬반 토론해줘'),
            orchestration: { contributedTools: [START_DISCUSSION_TOOL_NAME], taskDelegate: false },
        });
        const names = plan.tools.map((t) => t.function.name);
        expect(names).toContain(START_DISCUSSION_TOOL_NAME);
        expect(names).not.toContain(DELEGATE_AGENT_TASK_TOOL_NAME);
    });

    it('의도 미매칭이면 미노출 (상시 노출 금지 — 도구폭주 방지)', () => {
        const plan = buildExternalToolPlan({
            ...base,
            req: makeReq('안녕'),
            orchestration: { contributedTools: [], taskDelegate: false },
        });
        const names = plan.tools.map((t) => t.function.name);
        expect(names).not.toContain(START_DISCUSSION_TOOL_NAME);
        expect(names).not.toContain(DELEGATE_AGENT_TASK_TOOL_NAME);
    });

    it('toolCalling=false 모델이면 의도가 있어도 미노출', () => {
        const plan = buildExternalToolPlan({
            ...base,
            toolCalling: false,
            req: makeReq('찬반 토론해줘'),
            orchestration: { contributedTools: [START_DISCUSSION_TOOL_NAME], taskDelegate: true },
        });
        expect(plan.tools).toHaveLength(0);
    });
});

describe('isOrchestrationTool', () => {
    it('두 도구 이름만 참', () => {
        expect(isOrchestrationTool(START_DISCUSSION_TOOL_NAME)).toBe(true);
        expect(isOrchestrationTool(DELEGATE_AGENT_TASK_TOOL_NAME)).toBe(true);
        expect(isOrchestrationTool('web_search')).toBe(false);
    });
});

describe('배정 가이드 문구', () => {
    it('기여 도구와 위임 도구의 절을 이어 종전(v1.75)과 같은 문구를 만든다', () => {
        const { buildOrchestrationPromptGuide } = require('../../../services/chat-service/orchestration-dispatch');
        expect(buildOrchestrationPromptGuide()).toBe(
            '\n\n[오케스트레이션 배정]\n'
            + '- 이 턴에 제공된 오케스트레이션 도구는 사용자 요청 유형과 이미 일치한다고 판단되어 노출된 것입니다. '
            + '해당 도구가 다루는 작업이면 그 도구로 처리하고, 결과를 사용자에게 정리해 전달하세요.\n'
            + '- start_discussion 은 관점이 갈리는 주제의 결론을 만들 때, delegate_agent_task 는 파일 산출·코드 실행이 '
            + '필요할 때 사용합니다.\n'
            + '- 도구가 다루지 않는 요청이면 평소처럼 직접 답하세요.',
        );
    });

    it('한국어 외 판정 언어(en 지시문)면 기여 도구의 절도 영어로 이어 한글이 없다', () => {
        const { buildOrchestrationPromptGuide } = require('../../../services/chat-service/orchestration-dispatch');
        const guide: string = buildOrchestrationPromptGuide({ locale: 'en' });
        expect(guide).toBe(
            '\n\n[Orchestration assignment]\n'
            + '- The orchestration tools provided in this turn were exposed because they were judged to already match '
            + 'the type of the user\'s request. If the request is work that one of these tools handles, handle it with '
            + 'that tool and give the user an organized summary of the result.\n'
            + '- Use start_discussion to reach a conclusion on a topic where perspectives diverge, '
            + 'delegate_agent_task when the work requires producing files or running code.\n'
            + '- If no tool covers the request, answer directly as usual.',
        );
        expect(guide).not.toMatch(/[\uAC00-\uD7AF]/);
    });
});
