/**
 * 이미 스텝이 있는 작업에 이어서 남길 다음 스텝 번호 — 재개(라우트·주차·부팅 복구)와 종료 정리가 함께 쓴다.
 *
 * 저장된 스텝의 개수로 정하지 않는다. 스텝 저장이 실패하면 번호만 올라가고 행은 남지 않아 개수가 마지막 번호보다 작아지고,
 * 스텝 목록 조회는 1,000개에서 잘린다 — 그 수로 이어 쓰면 (task_id, step_number) 가 겹쳐 새 스텝을 잃거나 재개가 실패한다.
 *
 * @module services/agent-task/step-number
 */
import { getUnifiedDatabase } from '../../data/models/unified-database';

export async function nextAgentTaskStepNumber(taskId: string): Promise<number> {
    const latest = await getUnifiedDatabase().getLatestAgentTaskStep(taskId);
    return latest ? latest.step_number + 1 : 0;
}
