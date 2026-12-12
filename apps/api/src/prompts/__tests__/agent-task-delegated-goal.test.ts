/**
 * 위임된 목표 속 접수 방식 지시(하네스 C1, 운영 1.173.6 재현).
 *
 * 웹 자동 위임은 문장 전체를 작업 목표로 넘긴다. 문장에 "위임 도구로 백그라운드에 맡겨" 가 있으면 그 지시까지 목표가 되어
 * 한 작업은 작업 목록·상태를 조회했고, 판정은 두 건 모두 "별도 위임을 하지 않았다" 로 미달성이었다.
 * 작업 실행 안내와 판정 안내 양쪽에 "이 실행이 이미 그 백그라운드 작업" 임을 적는다.
 */
import { getAgentTaskSystemPrompt, getAgentTaskGoalJudgeMessages } from '../agent-task-prompt';

describe('위임된 목표 속 접수 방식 지시', () => {
    it('작업 실행 안내는 위임·백그라운드 지시가 이 실행으로 충족됐다고 알린다', () => {
        const sys = getAgentTaskSystemPrompt();
        expect(sys).toContain('this run IS that background task');
        expect(sys).toContain('do the requested work directly');
    });

    it('판정 안내는 별도 위임이 없다는 이유로 미달성 판정하지 말라고 한다', () => {
        const { system } = getAgentTaskGoalJudgeMessages('값을 읽어줘. 위임 도구로 백그라운드에 맡겨', '값은 PINE85 입니다');
        expect(system).toContain('접수 방식 지시');
        expect(system).toContain('별도 위임·작업 생성이 없다는 이유로 미달성 판정하지 마세요');
    });

    it('안내는 고정 문구라 목표와 무관하게 같다(앞부분 캐시)', () => {
        const a = getAgentTaskGoalJudgeMessages('g1', 'a1').system;
        const b = getAgentTaskGoalJudgeMessages('g2', 'a2').system;
        expect(a).toBe(b);
    });
});
