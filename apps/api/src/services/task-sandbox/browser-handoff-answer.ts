/**
 * 브라우저를 돌려주며 함께 보낸 답 — 에이전트가 조작을 부탁한 질문(ask_human + handoff:'browser')을 끝낸다.
 *
 * 답을 저장소에 저장한 것을 확인한 뒤에만 기다리는 쪽을 깨운다. 응답이 유실돼 다시 보내도 답은 한 번만 저장되고
 * (pending 조건), 앞 결과를 그대로 알려 준다. 던지지 않는다 — 반환은 이미 끝났으므로 실패도 'failed' 로 알린다.
 *
 * @module services/task-sandbox/browser-handoff-answer
 */
import type { BrowserReleaseResult } from '@openmake/shared-types';
import { getPool } from '../../data/models/unified-database';
import { AgentTaskApprovalRepository, isBrowserHandoffQuestion } from '../../data/repositories/agent-task-approval-repository';
import { createLogger } from '../../utils/logger';
import { getApprovalRegistry } from './approval-gate';

const logger = createLogger('SharedBrowser');

export interface HandoffAnswerPorts {
    repo: Pick<AgentTaskApprovalRepository, 'getForTask' | 'answerBrowserHandoff'>;
    wake: (approvalId: string, text: string, actorId: string) => boolean;
    /** 주차된 작업의 재개 — 실제로 재개했을 때만 true */
    resume: (taskId: string) => Promise<boolean>;
}

const defaultPorts = (): HandoffAnswerPorts => ({
    repo: new AgentTaskApprovalRepository(getPool()),
    wake: (approvalId, text, actorId) => getApprovalRegistry().wakeAnswered(approvalId, text, actorId),
    resume: async (taskId) => (await import('../agent-task/hitl-park')).resumeParkedTask(taskId),
});

type HandoffAnswer = Pick<BrowserReleaseResult, 'answer' | 'resumed'>;

export async function answerHandoffQuestion(
    input: { taskId: string; approvalId: string; text: string; actorId: string }, ports: HandoffAnswerPorts = defaultPorts(),
): Promise<HandoffAnswer> {
    const { taskId, approvalId, text, actorId } = input;
    const resume = () => ports.resume(taskId).catch((e: unknown) => {
        // 답은 저장됐다 — 주차 점검이 다시 재개한다
        logger.warn(`[${taskId}] 돌려주기 뒤 재개 실패(주차 점검이 다시 시도): ${e instanceof Error ? e.message : String(e)}`);
        return false;
    });
    try {
        if (await ports.repo.answerBrowserHandoff(approvalId, taskId, text, actorId)) {
            return { answer: 'answered', resumed: ports.wake(approvalId, text, actorId) ? false : await resume() };
        }
        const row = await ports.repo.getForTask(approvalId, taskId);
        if (row?.status !== 'approved' || !isBrowserHandoffQuestion(row.tool_name, row.args)) return { answer: 'expired', resumed: false };
        // 글 없이 닫힌 질문(일반 승인 경로) — 저장된 답이 없으니 '이미 답함'이 아니라 답을 받을 수 없게 닫힌 것이다
        if (!row.answer_text?.trim()) return { answer: 'expired', resumed: false };
        // 앞선 요청이 답을 저장했다 — 아직 쓰이지 않았으면 그때 못 한 재개를 마저 한다
        return { answer: 'already_answered', resumed: row.consumed_at ? false : await resume() };
    } catch (e) {
        logger.warn(`[${taskId}] 돌려주기 답변 저장 실패: ${e instanceof Error ? e.message : String(e)}`);
        return { answer: 'failed', resumed: false };
    }
}
