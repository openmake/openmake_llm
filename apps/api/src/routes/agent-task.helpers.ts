/**
 * Agent Task 라우트 공용 헬퍼 — agent-task.routes.ts 에서 분리 (600줄 CI 가드).
 *
 * @module routes/agent-task.helpers
 */
import { Request, Response } from 'express';
import { basename, dirname, extname, sep } from 'path';
import { because, badRequest, notFound, error, type ApiErrorResponse } from '../utils/api-response';
import { WorkspaceFileReadError, WorkspacePathEscapeError } from '../services/task-sandbox/executor';
import { heldPath } from '../services/task-sandbox/held-dir';
import { withWorkspaceFile } from '../services/task-sandbox/sandbox-workspace-fs';
import { assertResourceOwnerOrAdmin } from '../auth/ownership';
import { getPool, getUnifiedDatabase } from '../data/models/unified-database';
import { AgentTaskParkRepository } from '../data/repositories/agent-task-park-repository';
import { getAgentTaskQueue } from '../services/agent-task/task-queue';
import { LOCAL_BRIDGE } from '../config/local-bridge';
import { getTaskSandboxConfig } from '../config/task-sandbox';
import { displayedApprovalPolicy } from '../services/agent-task/approval-policy-restore';
import { getLocalBridgeRegistry } from '../services/local-bridge/registry';
import type { AgentTaskInputFile } from '../services/AgentTaskService';
import { createLogger } from '../utils/logger';

const logger = createLogger('AgentTaskHelpers');

/**
 * executor='local' 작업 생성 전 검증 — 기능 게이트/디바이스 연결/폴더 선택(102).
 * folderRel 은 deviceId 지정 시에만 유효하며, 디바이스가 folders 열거로 스스로 보고한
 * 값만 통과(세션 캐시 검증) — 웹발 임의 경로가 디바이스로 내려가지 않는 불변식.
 * 문제가 있으면 400 으로 보낼 본문을, 정상이면 null 을 돌려준다.
 */
export function validateLocalExecutorInput(userId: string, deviceId?: string, folderRel?: string): ApiErrorResponse | null {
    if (!LOCAL_BRIDGE.ENABLED) return badRequest('로컬 실행 기능이 비활성화되어 있습니다 (LOCAL_EXECUTOR_ENABLED)', because('LOCAL_EXECUTOR_DISABLED'));
    if (!getLocalBridgeRegistry().getDevice(userId, deviceId)) {
        return badRequest(deviceId
            ? `지정한 디바이스(${deviceId.slice(0, 12)}…)가 연결되어 있지 않습니다 — 디바이스에서 폴더를 다시 연결하세요`
            : '연결된 로컬 디바이스가 없습니다 — 데스크톱 앱 또는 CLI 로 작업 폴더를 먼저 연결하세요', because('LOCAL_DEVICE_NOT_CONNECTED'));
    }
    if (folderRel) {
        if (!deviceId) return badRequest('folderRel 은 deviceId 와 함께 지정해야 합니다');
        if (!getLocalBridgeRegistry().isEnumeratedFolder(userId, deviceId, folderRel)) {
            return badRequest('디바이스가 보고하지 않은 폴더입니다 — 폴더 목록을 다시 조회한 뒤 선택하세요');
        }
    }
    return null;
}

/** 그 자리에 내려보낼 파일이 없다 — ELOOP 는 검사한 뒤 파일이 심링크로 바뀐 것이다 */
const MISSING_FILE_CODES: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ELOOP']);

/**
 * workspace 내 단일 파일을 첨부로 내려보낸다 — 경로 탈출이면 400, 파일이 없거나 점 파일이면 404.
 *
 * 컨테이너가 도는 동안에도 부른다. send 에 경로를 넘기면 검사한 뒤 중간 폴더나 파일 자신을 밖을 가리키는 심링크로 바꿔 놓을 수
 * 있어(실측: 2,032번 중 109번 — 보안 점검 H-9), 연 파일 자체를 가리키는 경로(heldPath)를 넘긴다. 다 보낼 때까지 열어 둔다.
 */
export async function sendWorkspaceFile(res: Response, wp: string, rel: string): Promise<void> {
    try {
        await withWorkspaceFile(wp, rel, async ({ handle, relPath }) => {
            // send 의 점 파일 거절은 넘기는 경로가 이 이름이 아니라서 걸리지 않는다 — 여기서 본다
            if (relPath.split(sep).some((part) => part.startsWith('.'))) throw new WorkspaceFileReadError('not_file', '점 파일은 내려보내지 않습니다');
            const opened = await heldPath(handle);
            // 전역 setupSecurity 가 /api 응답에 Content-Type: application/json 을 미리 박아 둔다. 넘기는 경로에는 확장자가 없으니 파일 이름으로 정한다.
            res.type(extname(relPath) || 'application/octet-stream');
            // root 를 주면 send 가 그 아래에서만 점 파일을 찾는다 — macOS 의 연 파일 경로(`/.vol/…`)는 점 폴더로 시작한다
            await new Promise<void>((done) => {
                res.download(basename(opened), basename(rel), { root: dirname(opened) }, (err: (Error & { status?: number }) | undefined) => {
                    if (err && !res.headersSent) replyDownloadError(res, err.status ?? 404);
                    done();
                });
            });
        });
    } catch (e) {
        const code = (e as NodeJS.ErrnoException).code ?? '';
        if (e instanceof WorkspacePathEscapeError || code === 'ERR_INVALID_ARG_VALUE') res.status(400).json(badRequest('잘못된 경로입니다.'));
        else if (e instanceof WorkspaceFileReadError || MISSING_FILE_CODES.has(code)) replyDownloadError(res, 404);
        else throw e;
    }
}

/** send 가 먼저 넣은 파일용 헤더를 지워 JSON 오류 응답에 남지 않게 하고, 416·412 등 send 의 상태 코드는 유지한다. */
function replyDownloadError(res: Response, status: number): void {
    for (const h of ['Content-Disposition', 'Content-Type', 'Content-Range']) res.removeHeader(h);
    if (status === 404) res.status(404).json(notFound('파일을 찾을 수 없습니다.'));
    else res.status(status).json(error(`HTTP_${status}`, '파일을 내려보낼 수 없습니다.'));
}

/** 소유권 검증 후 작업 반환 — 없거나 권한 없으면 응답 종료하고 undefined 반환 */
export async function loadOwnedTask(req: Request, res: Response, taskId: string) {
    const db = getUnifiedDatabase();
    const task = await db.getAgentTask(taskId);
    if (!task) {
        res.status(404).json(notFound('작업을 찾을 수 없습니다.'));
        return undefined;
    }
    assertResourceOwnerOrAdmin(String(task.user_id), String(req.user!.id), req.user!.role || 'user');
    return task;
}

/** 응답용 변환: 큰 checkpoint/input_files/input_images 본문 제거 + resumable 플래그(중단된 작업에 체크포인트 존재).
 *  input_files 는 내용(content/data)을 뺀 메타(name/type/size)만 노출 — 목록/상세 응답 팽창 방지. */
/**
 * 목록 필터 — CLI `openmake-code tasks` 가 "이 디바이스의 로컬 작업"만 보게 하려고 둔 부가 필터.
 * 본인(또는 admin viewAll) 범위 안에서만 거르므로 권한 변화가 없다. 값이 없으면 통과.
 * PURE: 라우트 밖에서 단위테스트 대상.
 */
export function filterTaskList<T extends { executor?: string | null; device_id?: string | null; status?: string }>(
    tasks: T[],
    q: { executor?: unknown; deviceId?: unknown; status?: unknown },
): T[] {
    const executor = typeof q.executor === 'string' && q.executor ? q.executor : null;
    const deviceId = typeof q.deviceId === 'string' && q.deviceId ? q.deviceId : null;
    // status 는 콤마 목록 허용 (예: failed,cancelled)
    const statuses = typeof q.status === 'string' && q.status
        ? new Set(q.status.split(',').map(s => s.trim()).filter(Boolean))
        : null;
    return tasks.filter(t =>
        (!executor || t.executor === executor) &&
        (!deviceId || t.device_id === deviceId) &&
        (!statuses || (t.status !== undefined && statuses.has(t.status))),
    );
}

/**
 * 대기 정보(Companion P1-7) — 목록·상세 응답에 덧붙인다.
 *   queuePosition : 대기열에서 몇 번째로 시작되는지(1 부터). 대기 중이 아니면 없다. 메모리 조회라 목록에도 쓴다.
 *   waitReason    : 멈춘 작업이 무엇을 기다리는지(device_wait = 로컬 기기 연결, hitl_parked = 사용자 답). DB 조회 — 상세는 waitReasonOf, 목록은 withWaitReasons(멈춘 작업만 한 문장).
 */
export function queuePositionOf(t: { id?: unknown; status?: unknown }): { queuePosition?: number } {
    if (t.status !== 'queued' || typeof t.id !== 'string') return {};
    const pos = getAgentTaskQueue().position(t.id);
    return pos === null ? {} : { queuePosition: pos };
}

export async function waitReasonOf(t: { id?: unknown; status?: unknown }): Promise<{ waitReason?: string }> {
    if (t.status !== 'paused' || typeof t.id !== 'string') return {};
    try {
        const reason = await new AgentTaskParkRepository(getPool()).getParkReason(t.id);
        return reason ? { waitReason: reason } : {};
    } catch { return {}; } // 표시용 — 조회 실패가 상세 응답을 막지 않는다
}

/** {@link waitReasonOf} 의 목록판 — 멈춘 작업만 한 번에 읽는다. 조회 실패면 목록을 그대로 돌려준다(표시용). */
export async function withWaitReasons<T extends { id: string; status?: unknown }>(tasks: T[]): Promise<Array<T & { waitReason?: string }>> {
    const paused = tasks.filter((t) => t.status === 'paused').map((t) => t.id);
    if (paused.length === 0) return tasks;
    const reasons = await new AgentTaskParkRepository(getPool()).getParkReasons(paused).catch((e) => {
        logger.warn(`[AgentTask] 목록 대기 사유 조회 실패(목록은 그대로): ${e instanceof Error ? e.message : String(e)}`);
        return new Map<string, string>();
    });
    return tasks.map((t) => (reasons.has(t.id) ? { ...t, waitReason: reasons.get(t.id) } : t));
}

export function toPublicTask(t: Record<string, unknown>) {
    const { checkpoint, input_files, input_images, create_idempotency_key, terminal_notify_pending, lease_owner, lease_until, in_flight_tool_call_id, schedule_id, ...rest } = t;
    void input_images; // dataURL 배열 — 응답에서 제외(팽창 방지)
    void create_idempotency_key; void terminal_notify_pending; // 내부 운영 컬럼(174) — 응답에서 제외
    void lease_owner; void lease_until; void in_flight_tool_call_id; // 내부 운영 컬럼(172·176) — 서버 이름이 드러난다
    void schedule_id; // 내부 연결 컬럼(235) — 다시 도는 실행이 예약을 찾는 데만 쓴다. 응답 계약을 바꾸지 않는다
    // 맡긴 대화의 자료(turnContext)는 사용자가 붙인 파일이 아니다 — 목록에 싣지 않고, 그것뿐이면 첨부가 없는 작업과 같다
    const attached = Array.isArray(input_files) ? (input_files as AgentTaskInputFile[]).filter((f) => !f?.turnContext) : [];
    const fileMetas = attached.length > 0 || (Array.isArray(input_files) && input_files.length === 0)
        ? attached.map((f) => ({ name: f?.name, type: f?.type, size: f?.size }))
        : undefined;
    // resume 라우트가 허용하는 범위와 일치 — failed/cancelled + checkpoint. (웹 Resume 버튼은 여기에
    // RESUMABLE_ERROR_CODES 를 추가로 거르므로 cancelled 포함이 웹 노출을 바꾸지 않는다.)
    // 화면용 승인 정책(AG3) — approval_policy(저장값)의 뜻은 그대로 두고, 기본값으로 돈 작업의 실제 정책을 따로 싣는다
    const effectivePolicy = displayedApprovalPolicy(t, { localExecutorEnabled: LOCAL_BRIDGE.ENABLED, sandboxDefault: getTaskSandboxConfig().approvalPolicy });
    return {
        ...rest,
        ...(fileMetas ? { input_files: fileMetas } : {}),
        resumable: !!checkpoint && (t.status === 'failed' || t.status === 'cancelled'),
        ...queuePositionOf(t),
        ...(effectivePolicy ? { effective_approval_policy: effectivePolicy } : {}),
    };
}

/**
 * 로컬 실행 작업 생성 감사 — 사용자 머신에서 도구가 실행되는 보안 관련 행위라 어느
 * 디바이스·폴더로 위임됐는지 이력을 남긴다 (축1 plan 6단계. CRITICAL_ACTIONS 미등록 =
 * 알림 없음·기록만). fire-and-forget — 실패는 생성 결과에 영향 없음.
 */
export async function auditLocalTaskCreate(
    userId: string, taskId: string, deviceId?: string, folderRel?: string,
): Promise<void> {
    try {
        const { getAuditService } = await import('../services/AuditService');
        await getAuditService().logAudit({
            action: 'agent_task_local_create',
            userId,
            resourceType: 'agent_task',
            resourceId: taskId,
            details: { deviceId, folderRel: folderRel ?? null },
        });
    } catch { /* 감사 실패가 작업 생성을 되돌리지 않는다 */ }
}
