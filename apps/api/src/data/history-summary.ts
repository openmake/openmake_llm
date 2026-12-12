/**
 * 대화 기록 총계 — 기록 화면 머리의 "대화 312 · 에이전트 작업 28 · 폴더 3"(시안 v2 H3, 2026-12-13).
 * 저장된 행을 세기만 하는 읽기 전용 집계다. 목록 API 는 상한(대화 100 · 작업 20)이 있어 배열 길이가 총계가 아니다.
 *
 * 세는 규칙은 각 목록과 같다.
 *   - 대화: 메시지가 1건 이상인 내 세션(getSessionsByUserId 와 같은 EXISTS — 본문 없이 세션 행만 남은 껍데기는 뺀다)
 *   - 에이전트 작업: 내 작업 행 전부(getUserAgentTasks 와 같은 범위)
 *   - 폴더: 내 폴더 전부(listFolders 와 같은 범위)
 *
 * @module data/history-summary
 */
import { getPool } from './models/unified-database';

export interface HistorySummary {
    conversations: number;
    agentTasks: number;
    folders: number;
}

interface HistorySummaryRow { conversations: string | number; agent_tasks: string | number; folders: string | number }

export async function getHistorySummary(userId: string): Promise<HistorySummary> {
    const r = await getPool().query<HistorySummaryRow>(
        `SELECT
            (SELECT count(*) FROM conversation_sessions cs
              WHERE cs.user_id = $1
                AND EXISTS (SELECT 1 FROM conversation_messages m WHERE m.session_id = cs.id)) AS conversations,
            (SELECT count(*) FROM agent_tasks t WHERE t.user_id = $1) AS agent_tasks,
            (SELECT count(*) FROM conversation_folders f WHERE f.user_id = $1) AS folders`,
        [userId],
    );
    const row = r.rows[0];
    return {
        conversations: Number(row?.conversations ?? 0),
        agentTasks: Number(row?.agent_tasks ?? 0),
        folders: Number(row?.folders ?? 0),
    };
}
