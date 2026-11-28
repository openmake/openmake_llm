/**
 * 병렬 분담 안내 — 문구 계약.
 */
import { getAgentTaskParallelGuide, getAgentTaskSystemPrompt } from '../../../prompts/agent-task-prompt';

describe('getAgentTaskParallelGuide', () => {
    it('더 싼 병렬 수단(한 턴 다중 도구 호출)을 먼저 권한다', () => {
        const g = getAgentTaskParallelGuide();
        // 실측: 독립 단발 조회 3건에서 모델은 spawn 대신 web_search 3개를 한 턴에 냈고 그쪽이 싸다.
        const cheap = g.indexOf('ONE turn');
        const spawn = g.indexOf('spawn_agents');
        expect(cheap).toBeGreaterThanOrEqual(0);
        expect(spawn).toBeGreaterThan(cheap);
    });

    it('spawn 의 이득 경계(갈래마다 여러 턴)를 명시한다', () => {
        const g = getAgentTaskParallelGuide();
        expect(g).toContain('spawn_agents');
        expect(g).toMatch(/MULTIPLE steps/);
        // 남용 경계가 빠지면 순차 작업까지 병렬로 쪼개려 든다.
        expect(g).toMatch(/depend on each other in sequence/);
        // 서브는 부모 컨텍스트를 못 보므로 자기완결 지시가 필수라는 사실.
        expect(g).toMatch(/self-contained/);
    });
});

it('기본 작업 프롬프트에는 병렬 언급이 없다(안내는 별도 블록으로만)', () => {
    expect(getAgentTaskSystemPrompt()).not.toContain('spawn_agents');
});
