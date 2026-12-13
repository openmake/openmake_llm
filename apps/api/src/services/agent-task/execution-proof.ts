import { externalToolPolicy } from '../../config/runtime-limits';

/**
 * 실행 근거가 없어 완료를 막은 작업의 오류 코드(agent_tasks.error) — enforce 가 도구 경로를 바꾼 뒤(외부 모델이 도구 호출을 받지 않아
 * 내부 모델로 전환 등) 성공한 도구 실행을 확인하지 못했다. 화면 문구(원인·다음 행동)는 웹 messages 의 agentTasks.errorReason 에 있다.
 * 실패 분류(config/agent-task-failure-class)는 따로 두지 않아 unknown 그대로다.
 */
export const TOOL_EXECUTION_UNVERIFIED_ERROR = 'tool_execution_unverified';

/** 같은 작업의 최신 체크포인트에만 보관한다. 대화·모델 입력·fork 이력에는 싣지 않는다. */
export interface ExecutionProof { executedTool?: boolean; requireExecutionProof?: boolean }
export function proofFields(taskId: string, state?: ExecutionProof) {
    if (!state?.executedTool && !state?.requireExecutionProof) return {};
    return { executionProof: { taskId, executedTool: state.executedTool === true, required: state.requireExecutionProof === true } };
}

export function restoreExecutionProof(taskId: string, checkpoint: unknown, state: ExecutionProof): void {
    const proof = (checkpoint as { executionProof?: { taskId?: unknown; executedTool?: unknown; required?: unknown } } | null)?.executionProof;
    if (!proof || proof.taskId !== taskId) return;
    state.executedTool = proof.executedTool === true;
    state.requireExecutionProof = proof.required === true && externalToolPolicy().mode === 'enforce';
}
