/**
 * 보고서 생성 진행 보고 빈도 회귀 테스트.
 *
 * 2026-12-01 로컬 라이브: 보고서를 쓰는 동안 토큰마다(약 5자) 진행 콜백을 불러 진행 이벤트가
 * 한 번에 2,759개 나갔고, WS 이어받기 링(기본 2000)을 넘겼다. 누적 글자 수 간격
 * (`REPORT_PROGRESS_CHAR_STEP`)마다만 보고하는지 고정한다 — 되돌리면 실패한다.
 */
import { generateReport } from '../report-generator';
import { RESEARCH_DEFAULTS } from '../config';
import type { LLMClient } from '../../../llm';

jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ addResearchStep: jest.fn().mockResolvedValue(undefined) }),
}));

const TOKEN = '가나다라마';   // 라이브 관측과 같은 약 5자 토큰

function run(tokenCount: number, onReportProgress: (chars: number) => void) {
    const chat = jest.fn(async (_m: unknown, _o: unknown, onToken?: (t: string) => void) => {
        for (let i = 0; i < tokenCount; i++) onToken?.(TOKEN);
        return { role: 'assistant' as const, content: '## 요약\n본문 [출처 1]\n\n## 주요 발견사항\n1. 항목 [출처 1]' };
    });
    const client = { chat, derive: jest.fn(() => client) } as unknown as LLMClient;
    return generateReport({
        client,
        config: { language: 'ko' } as never,
        topic: '주제',
        findings: ['중간 합성 결과 [출처 1]'],
        sources: [{ title: '자료', url: 'https://example.com/a', snippet: '내용' }] as never,
        subTopics: [{ title: '서브', searchQueries: ['q'], importance: 3 }] as never,
        sessionId: 'sess-1',
        onReportProgress,
        throwIfAborted: () => { /* noop */ },
    });
}

describe('보고서 생성 진행 보고 빈도', () => {
    const step = RESEARCH_DEFAULTS.REPORT_PROGRESS_CHAR_STEP;

    it('토큰 2,759개(라이브 관측)에 진행 보고는 글자 수 간격마다만 나간다', async () => {
        const calls: number[] = [];
        await run(2759, (chars) => calls.push(chars));

        const totalChars = 2759 * TOKEN.length;
        expect(calls).toHaveLength(Math.floor(totalChars / step));
        expect(calls.length).toBeLessThan(100);
        // 누적 글자 수는 늘기만 하고, 이웃한 보고 사이 간격은 설정값 이상이다
        calls.forEach((chars, i) => expect(chars - (calls[i - 1] ?? 0)).toBeGreaterThanOrEqual(step));
    });

    it('간격에 못 미치는 짧은 출력은 진행 보고가 없다', async () => {
        const calls: number[] = [];
        await run(Math.floor((step - 1) / TOKEN.length), (chars) => calls.push(chars));
        expect(calls).toEqual([]);
    });
});
