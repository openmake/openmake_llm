import { externalToolPolicy } from '../../config/runtime-limits';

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
