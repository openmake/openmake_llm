/**
 * 이번 실행이 작업 공간에 남긴 결과 파일 — 코드 산출물 검사가 실패했을 때 사용자가 받을 것이 코드인지 파일인지 가리는 근거.
 *
 * 서버 샌드박스에서만 본다. 로컬 실행기의 작업 폴더는 사용자의 폴더라, 전부터 있던 파일로 실패를 넘기게 된다.
 *
 * @module services/agent-task/workspace-result-files
 */
import { AGENT_TASK_RESULT_FILE_EXTS } from '../../config/agent-task-result-files';
import type { TaskRuntime } from '../task-sandbox/runtime';

/** 사용자가 올린 파일의 자리 — 결과물이 아니다 */
const UPLOADS_DIR = 'uploads/';
const RESULT_FILES_SHOWN = 10;
/** 실행을 시작한 때 — 작업 공간 밖(컨테이너의 /tmp)에 두어 산출물에 섞이지 않고, 시각을 컨테이너 안에서 견준다 */
const RUN_MARK = '/tmp/.omk-run-started';

const inSandbox = (runtime: TaskRuntime): boolean => typeof runtime.localWorkdir === 'string';

/** 실행을 시작할 때 표시해 둔다(재개한 실행이 같은 컨테이너를 쓰면 처음 것을 둔다). 던지지 않는다 — 표시가 없으면 결과 파일이 없는 것으로 본다. */
export async function markRunStart(runtime: TaskRuntime): Promise<void> {
    if (!inSandbox(runtime)) return;
    try { await runtime.execRaw(`[ -e ${RUN_MARK} ] || : > ${RUN_MARK}`); } catch { /* 표시 없음 = 결과 파일 없음 */ }
}

/** 이번 실행에서 만들거나 고친 결과 파일(문서·표·슬라이드·이미지·소리·영상) — 코드·중간 자료, 올린 파일, 전부터 있던 파일은 뺀다. 알 수 없으면 빈 목록. */
export async function workspaceResultFiles(runtime: TaskRuntime): Promise<string[]> {
    if (!inSandbox(runtime)) return [];
    try {
        const names = AGENT_TASK_RESULT_FILE_EXTS.map((ext) => `-iname '*.${ext}'`).join(' -o ');
        const found = await runtime.execRaw(`[ -e ${RUN_MARK} ] && find . -type f -newer ${RUN_MARK} \\( ${names} \\) -printf '%P\\n'`);
        const recent = new Set(found.stdout.split('\n'));
        return (await runtime.listWorkspace()).filter((f) => recent.has(f) && !f.startsWith(UPLOADS_DIR)).slice(0, RESULT_FILES_SHOWN);
    } catch {
        return [];
    }
}
