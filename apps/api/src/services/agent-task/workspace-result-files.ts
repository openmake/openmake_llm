/**
 * 작업 공간에 남은 결과 파일 — 코드 산출물 검사가 실패했을 때 사용자가 받을 것이 코드인지 파일인지 가리는 근거.
 *
 * @module services/agent-task/workspace-result-files
 */
import { AGENT_TASK_RESULT_FILE_EXTS } from '../../config/agent-task-result-files';
import type { TaskRuntime } from '../task-sandbox/runtime';

/** 사용자가 올린 파일의 자리 — 결과물이 아니다 */
const UPLOADS_DIR = 'uploads/';
const RESULT_FILES_SHOWN = 10;

/** 작업 공간에 있는 결과 파일(문서·표·슬라이드·이미지·소리·영상) — 코드·중간 자료와 올린 파일은 뺀다. 조회하지 못하면 빈 목록. */
export async function workspaceResultFiles(runtime: TaskRuntime): Promise<string[]> {
    try {
        return (await runtime.listWorkspace())
            .filter((f) => !f.startsWith(UPLOADS_DIR) && AGENT_TASK_RESULT_FILE_EXTS.includes(f.slice(f.lastIndexOf('.') + 1).toLowerCase()))
            .slice(0, RESULT_FILES_SHOWN);
    } catch {
        return [];
    }
}
