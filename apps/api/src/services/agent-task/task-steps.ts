/**
 * Agent Task 스텝 영속·도구 실행 결과 처리 — AgentTaskService 에서 분리 (파일 크기 가드).
 * @module services/agent-task/task-steps
 */
import { getUnifiedDatabase } from '../../data/models/unified-database';
import type { ToolRuntime } from '../../runtime-ports/tool-runtime';
import { resolvedCallOptions, type ApprovedDestination } from '../../tool-contract/canonical-tool-name';
import type { MCPToolResult, ToolPolicyDenial, UserContext } from '../../tool-contract/types';
import type { ExtractedArtifact } from '../../llm/artifact-parser';
import type { ArtifactKind } from '../../data/repositories/artifact-repository';
import type { JudgeFailure } from './goal-judge';
import { takeReportSource } from '../chat-service/report-block';
import { AGENT_TASK_LIMITS, TOOL_RESULT_TRUNCATION } from '../../config/runtime-limits';
import { toolResultMaxChars } from '../../tools/tool-results';
import { truncateToolResult } from './tool-result-truncate';
import { toolContentToText } from '../../tool-contract/tool-content-text';
import { copyToolPolicyDenial } from '../../tool-contract/tool-denial';
import { recordToolResultTruncation } from '../tool-result-truncation-recorder';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskService');

/** tool name 이 검색/정보수집류인지 (키워드 포함 여부) — 검색 폭주 하드 제한용 */
export function isSearchTool(name: string): boolean {
    const n = name.toLowerCase();
    return AGENT_TASK_LIMITS.SEARCH_TOOL_KEYWORDS.some((k) => n.includes(k));
}

/**
 * Agent Task 아티팩트의 합성 session_id — 채팅 세션과 네임스페이스를 분리한다.
 * artifacts 테이블은 session_id NOT NULL 이고 (session_id, artifact_id, version) 이 유니크라,
 * task 별로 고유한 값을 주면 스키마 변경 없이 같은 저장소를 공유할 수 있다.
 */
function taskArtifactSessionId(taskId: string): string {
    return `task:${taskId}`;
}

/**
 * 최종 답변에서 추출한 deliverable 아티팩트를 영속화한다 — 두 곳에 저장한다:
 *
 *   1. agent_task_steps(step_type='artifact') — 작업 타임라인 표시용(기존 동작).
 *   2. artifacts 테이블 — 채팅 산출물과 같은 아티팩트 갤러리에 노출.
 *
 * 2가 없던 동안 에이전트 작업 산출물은 갤러리에 아예 나타나지 않아, 작업 상세 모달의
 * 스텝 타임라인에서 원시 JSON 을 4,000자만 잘라 보는 것 외에는 확인할 방법이 없었다.
 * listLatestByUser 가 user_id 기준이라 합성 session_id 로도 갤러리에 정상 노출된다.
 *
 * 저장 실패는 작업을 실패시키지 않는다 (result 본문은 이미 보존됨). 두 저장은 서로
 * 독립적으로 try 한다 — 갤러리 저장이 실패해도 타임라인 스텝은 남는다.
 */
export async function persistArtifactSteps(
    taskId: string,
    artifacts: ExtractedArtifact[],
    stepNumber: number,
    userId?: string,
): Promise<number> {
    const db = getUnifiedDatabase();
    for (const artifact of artifacts) {
        // 보고서 아티팩트면 reportdata 원본을 함께 보존 — docx 등 구조 기반 export 용.
        // take 는 1회 회수(렌더 대기열 pendingReportSources 정리를 겸함)라 루프 선두에서
        // 한 번만 꺼내 스텝 JSON 과 갤러리 row 양쪽에 쓴다.
        const sourceData = takeReportSource(artifact.id);
        try {
            await db.addAgentTaskStep({
                taskId,
                stepNumber: stepNumber++,
                stepType: 'artifact',
                toolName: artifact.kind,
                content: JSON.stringify(sourceData ? { ...artifact, sourceData } : artifact),
            });
        } catch (e) {
            logger.warn(`[AgentTask] 아티팩트 스텝 저장 실패: ${taskId} — ${e}`);
        }

        // 갤러리 노출용 — 스텝 저장과 독립. 20MB 초과(ArtifactSizeError) 등은 warn 만 남긴다.
        try {
            const { ArtifactRepository } = await import('../../data/repositories/artifact-repository');
            const { getPool } = await import('../../data/models/unified-database');
            // artifacts.session_id 는 conversation_sessions(id) 를 참조하는 FK 다 — 합성 세션 행을
            // 먼저 만들어 두지 않으면 insert 가 통째로 실패한다. 메시지가 없는 세션이라
            // 채팅 목록에는 뜨지 않는다(getSessionsByUserId 가 conversation_messages EXISTS 로 거른다).
            await getPool().query(
                `INSERT INTO conversation_sessions (id, user_id, title)
                 VALUES ($1, $2, $3) ON CONFLICT (id) DO NOTHING`,
                [taskArtifactSessionId(taskId), userId ?? null, `[task] ${artifact.title}`.slice(0, 200)],
            );
            await new ArtifactRepository(getPool()).insertArtifact({
                artifactId: artifact.id,
                sessionId: taskArtifactSessionId(taskId),
                userId: userId ?? null,
                // 채팅 경로(request-handler)와 동일 — 파서의 kind 는 string 이라 캐스팅한다.
                kind: artifact.kind as ArtifactKind,
                title: artifact.title,
                language: artifact.lang ?? null,
                content: artifact.content,
                ...(sourceData ? { sourceData } : {}),
            });
        } catch (e) {
            logger.warn(`[AgentTask] 아티팩트 갤러리 저장 실패: ${taskId} — ${e}`);
        }
    }
    return stepNumber;
}

/** 단일 도구 실행 — sandbox 는 executeToolWithContext 가 처리. 실패는 문자열로 흡수 */
export async function runTool(
    mcp: ToolRuntime,
    name: string,
    args: Record<string, unknown>,
    userCtx: UserContext,
    /** 상한을 넘는 결과를 작업 공간 파일로 보관(TaskRuntime.spillLargeResult) — 없거나 null 을 돌려주면 종전대로 절단한다. */
    spill?: (toolName: string, raw: string, cap: number) => Promise<string | null>,
    /** (2026-10-22 R4) 작업 중단 신호 — 외부 MCP 호출까지 내려가 진행 중 요청을 끊는다. */
    signal?: AbortSignal,
    /** 사용자에게 그대로 보일 조각(tool-answers) */
    onAnswer?: (answer: string) => void,
    /** 도구가 낸 구조화 출처(검색 결과 주소 등) — 채팅 서브에이전트가 오염 전 검색 결과 주소를 모으는 데 쓴다(chat-taint-rules). */
    onSources?: (sources: NonNullable<MCPToolResult['sources']>) => void,
    /**
     * 정책이나 서킷이 막아 실행하지 않은 호출(실패 결과의 denial — 거절한 자리가 싣는다) — 작업 스텝이 "거절됨"(서킷은 "일시 차단")으로 남긴다(step-denial).
     * 결과 글로 되짚지 않는다. 돌려주는 글은 표지와 무관하게 종전 그대로다.
     */
    onDenial?: (denial: ToolPolicyDenial) => void,
    /** 승인을 묻기 전에 정한 이 호출의 서버(callServerOf) — 기다리는 동안 다른 서버로 바뀌었으면 부르지 않는다. */
    to?: ApprovedDestination | null,
): Promise<string> {
    try {
        // 이름은 도구 루프가 먼저 풀었다(canonicalizeToolNames) — 승인을 판정한 이름과 서버로만 부른다
        const r = await mcp.executeTool(name, args, userCtx, resolvedCallOptions(signal, to));
        if (r.answer) onAnswer?.(r.answer);
        if (r.sources?.length) onSources?.(r.sources);
        // 문자열/JSON 양쪽 모두 캡 적용 — 대형 결과가 통째로 대화에 들어가면
        // 컨텍스트·체크포인트가 부풀어 token_limit abort 로 작업이 실패한다.
        const raw = toolContentToText(r.content);
        const cap = toolResultMaxChars(name);
        // G3 셰도우 계측 — 절단 발생률/폭 실측 (chunk-요약 도입 판단 게이트, fire-and-forget)
        recordToolResultTruncation({
            path: 'agent_task', toolName: name, rawChars: raw.length, capChars: cap,
        });
        const text = (await spill?.(name, raw, cap)) ?? truncateToolResult(raw, cap, TOOL_RESULT_TRUNCATION.HEAD_RATIO);
        if (r.isError && r.denial) onDenial?.(copyToolPolicyDenial(r.denial)); // 종류와 서킷의 남은 차단 시간만
        return r.isError ? `Error: ${text}` : text;
    } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        logger.warn(`[AgentTask] 도구 실행 실패 (${name}): ${msg}`);
        return `Error: ${msg}`;
    }
}

/**
 * judge 판정을 스텝으로 영속 — 사후 규명용. 종전엔 라벨(judge_verdict)만 남아 오판 원인을
 * 복원할 수 없었다. 실패해도 완료 흐름을 막지 않는다(fail-open, 관측 전용).
 *
 * `opts.shadow` 는 **적용되지 않은** 판정(아티팩트가 있어 완료가 이미 확정된 경우)이다.
 * step_type 을 'judge_shadow' 로 갈라 집계에서 섞이지 않게 하고, 본문 첫 줄에 반영되지
 * 않았음을 명시한다 — 상세 화면에 그대로 보이므로 "미달성인데 완료" 로 읽히면 안 된다.
 */
/** PURE: 판정 호출 실패 한 줄 — "판정 호출 실패 — HTTP 403 · 모델"(하네스 V1). */
export function describeJudgeFailure(f: JudgeFailure): string {
    if (f.kind === 'parse_error') return `응답 파싱 실패${f.model ? ` · ${f.model}` : ''}`;
    const what = f.status !== undefined ? `HTTP ${f.status}` : f.code ?? '연결 오류';
    return `판정 호출 실패 — ${what}${f.denial ? ` (${f.denial})` : ''}${f.model ? ` · ${f.model}` : ''}`;
}

/**
 * PURE: 판정 스텝의 사유 줄 — 사유가 있으면 그대로, 호출 실패면 그 원인(종전엔 무조건 "(파싱 실패)" 라 403 이 파싱 실패로 보였다),
 * 응답을 읽지 못했을 때만 "(파싱 실패)" 와 응답 앞부분.
 */
export function judgeReasonLine(reason: string, raw: string, failure?: JudgeFailure): string {
    if (reason) return `사유: ${reason}`;
    if (failure?.kind === 'call_error') return `사유: (${describeJudgeFailure(failure)}) ${raw}`;
    if (failure?.kind === 'parse_error' || !raw.trim()) return `사유: (파싱 실패) ${raw}`;
    return '사유: (사유 없음)';
}

export async function persistJudgeStep(
    taskId: string,
    stepNumber: number,
    verdict: string,
    reason: string,
    raw: string,
    executionContext: string,
    opts: { shadow?: boolean; failure?: JudgeFailure; retriedFrom?: JudgeFailure } = {},
): Promise<number> {
    const content = [
        ...(opts.shadow ? ['[셰도우 계측 — 완료 여부에 반영되지 않음]'] : []),
        `판정: ${verdict}`,
        ...(opts.retriedFrom ? [`재판정: ${describeJudgeFailure(opts.retriedFrom)} → 내부 판정 모델로 다시 판정`] : []),
        judgeReasonLine(reason, raw, opts.failure),
        `입력 요약:\n${executionContext}`,
    ].join('\n');
    try {
        await getUnifiedDatabase().addAgentTaskStep({
            taskId, stepNumber, stepType: opts.shadow ? 'judge_shadow' : 'judge', content,
        });
        return stepNumber + 1;
    } catch (e) {
        logger.warn(`[AgentTask] judge 스텝 영속 실패(무시): ${taskId} — ${e instanceof Error ? e.message : e}`);
        return stepNumber;
    }
}

/**
 * 검증 건너뜀 기록 — 검증 실패가 재시도 상한을 넘으면 완료 관문은 그 검증을 다시 돌리지 않고 완료시킨다
 * (무한루프 방지). 종전엔 흔적이 없어 검증된 완료와 구분되지 않았다. 완료 흐름은 그대로 두고(fail-open)
 * 어떤 검증을 건너뛰었는지만 스텝으로 남긴다 — 상세 화면에 그대로 보인다.
 * message 를 주면 그 문구를 쓴다(턴 상한에서 꺼낸 보류 답변처럼 사유가 다른 미검증 완료).
 */
export async function persistVerifySkippedStep(taskId: string, stepNumber: number, gates: readonly string[], message?: string): Promise<number> {
    try {
        await getUnifiedDatabase().addAgentTaskStep({
            taskId, stepNumber, stepType: 'verify_skipped', content: message ?? verifySkippedMessage(gates),
        });
        return stepNumber + 1;
    } catch (e) {
        logger.warn(`[AgentTask] 검증 건너뜀 스텝 영속 실패(무시): ${taskId} — ${e instanceof Error ? e.message : e}`);
        return stepNumber;
    }
}

/**
 * PURE: 수정 한도를 다 쓴 검증 실패 안내문(하네스 A1) — 마지막 제출을 다시 검사했지만 통과하지 못했다.
 * 스텝 유형은 verify_skipped 그대로(집계·감사 목록이 읽는 이름), 문두로 구분한다(guard-stats-markers verify_exhausted).
 */
export function verifyExhaustedMessage(gates: readonly string[]): string {
    return `검증 실패: 수정 요청 한도에 닿아 마지막 제출을 다시 검사했지만 통과하지 못했습니다 (통과하지 못한 검증: ${gates.join(', ')}). 결과를 직접 확인하세요.`;
}

/** PURE: 검증 건너뜀 안내문(종전 기록 해석용 — 이제 검사를 건너뛰지 않는다) — 스텝 본문과 WS 알림이 같은 문장을 쓴다. */
export function verifySkippedMessage(gates: readonly string[]): string {
    return `미검증 완료: 검증 실패가 재시도 상한을 넘어 다시 검증하지 않고 완료했습니다 (건너뛴 검증: ${gates.join(', ')}). 결과를 직접 확인하세요.`;
}
