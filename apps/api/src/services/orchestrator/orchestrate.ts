/**
 * @module services/orchestrator/orchestrate
 * @description 채팅 턴 진입점 — Planner → (multi 면) Executor → 종합용 컨텍스트 블록 + 미디어 산출물.
 *
 * 결과 계약(호출부 message-pipeline):
 *  - `simple`   : 계획이 텍스트 하나 → 종전 단일 경로 그대로(추가 호출 0)
 *  - `executed` : 작업 결과 블록을 enhancedMessage 에 덧붙이고, **성공한** 미디어만 결정적 첨부 목록으로 넘긴다
 *  - `fallback` : Planner 실패/타임아웃 → 종전 경로 + "이번 턴 미디어 기능 미실행" 노트(생성 완료로 오인 방지)
 *  - `cancelled`: 사용자 취소 → 호출부가 종전 경로도 시작하지 않는다
 * 셰도우(orchestrator_runs)는 fire-and-forget.
 */
import { ORCHESTRATOR, CAPABILITY_LABELS_KO, CAPABILITY_LABELS_EN, JOB_RESULT_INTENT_PATTERN, JOB_NOT_FOLLOWUP_PATTERN, MEDIA_DURATION_PATTERN, type Capability } from '../../config/capabilities';
import { getPool } from '../../data/models/unified-database';
import { OrchestratorRunsRepository } from '../../data/repositories/orchestrator-runs-repo';
import { ArtifactRepository } from '../../data/repositories/artifact-repository';
import { expandArtifactPlaceholders, findArtifactPlaceholderIds } from '../../llm/artifact-parser';
import type { ChatMessageRequest } from '../chat-service-types';
import { planRequest } from './planner';
import { gatesWithin, runMediaGateShadow, runSearchGateShadow, shouldSkipPlanner } from './media-gate';
import { MEDIA_GATE } from '../../config/decision';
import { connectedSourcesOf, type ConnectedSourcesInput } from './connected-sources';
import { validatePlan, type ValidatedPlan } from './plan-schema';
import { executePlan } from './executor';
import { preflightPlan } from './preflight';
import { admitCapability, ADMISSION_LABEL } from '../../capability-contract/admission';
import { getCapabilityRegistry } from '../../runtime-ports/capability-runtime';
import { OrchestratorJobsRepository } from '../../data/repositories/orchestrator-jobs-repo';
import { ExternalKeysRepository } from '../../data/repositories/external-keys-repo';
import { ServerExternalKeysRepository } from '../../data/repositories/server-external-keys-repo';
import { recordServerKeyUsage, settleServerKeyReservation } from '../server-key-quota';
import type { PreflightReservations } from './preflight';
import { recordLlmCost, recordCost } from '../cost/cost-ledger-service';
import { recordByokCallUsage } from '../cost/byok-usage';
import type { CostKind, CostUnit } from '../../config/cost-kinds';

/** TaskUsage.units.kind → 원장 kind/unit (audio_bytes 는 회계 단위가 없어 제외). */
const UNIT_COST_KIND: Partial<Record<'images' | 'chars' | 'audio_bytes' | 'video_seconds', { kind: CostKind; unit: CostUnit }>> = {
    images: { kind: 'media.image.generate', unit: 'image' },
    chars: { kind: 'media.audio.speech', unit: 'char' },
    video_seconds: { kind: 'media.video.generate', unit: 'second' },
};
import type { CapabilityTarget } from './capability-resolver';
import { recordUserUsage, settleUserQuota } from '../../llm/user-quota';
import { isExternalFullId } from '../../config/model-roles';
import { kindFromMime, mimeFromName } from './media-io';
import type { PlannerAttachmentMeta } from '../../prompts/orchestrator-planner';
import type { ExecContext, OrchestratorAttachment, OrchestratorProgressEvent, TaskMedia, TaskResult } from './types';
import { createLogger } from '../../utils/logger';
import { RESULT_BLOCK_LABELS } from '../../config/orchestrator-result-block';
import { WEB_SEARCH_TEMPLATES, getLocalizedTemplate } from '../../sockets/ws-chat-locales';
import { formatSearchSources, toSourceRefs } from '../../tools/web-search/format-sources';
import type { SearchSourceRef } from '../../tools/web-search/types';
import { stripInstructionNoise, searchQueryFromInstruction, withoutUrls } from '../../tools/web-search/query-cleaner';
import { messageUrls, URL_STRIPPED_QUERY_MIN_CHARS } from '../../config/message-urls';

const logger = createLogger('Orchestrator');

interface OrchestratorOutcome {
    mode: 'simple' | 'executed' | 'fallback' | 'cancelled';
    /** executed: 종합 모델에 넘길 작업 결과 블록 / fallback: 미실행 노트 */
    contextBlock?: string;
    /** executed: 성공한 작업의 미디어 마크다운(결정적 첨부) */
    mediaMarkdowns: string[];
    /** executed: 검색 작업의 출처(작업 1개 = 목록 1개, 번호는 sourceNumberBase 뒤) — 호출부가 턴 출처 번호표에 넣는다 */
    sources?: SearchSourceRef[][];
    plannerMs: number;
    execMs?: number;
}

const GENERATED_LINK_RE = /\((\/generated\/[A-Za-z0-9._-]+)\)/g;

/** 사용자 첨부(a*) + 직전 턴 생성 미디어(m*, history 의 /generated 링크) */
export function collectAttachments(req: ChatMessageRequest): Map<string, OrchestratorAttachment> {
    const map = new Map<string, OrchestratorAttachment>();
    let n = 0;
    for (const img of req.images ?? []) {
        n++;
        const m = /^data:([^;]+);base64,/.exec(img);
        map.set(`a${n}`, { id: `a${n}`, kind: 'image', name: `image-${n}`, mime: m?.[1] ?? 'image/png', base64: img });
    }
    // 명시 계약 req.mediaFiles(오디오·영상·이미지 원본 base64) — WS/REST 입력 검증 → request-handler 가 채운다
    for (const f of req.mediaFiles ?? []) {
        n++;
        const mime = f.type || mimeFromName(f.name);
        map.set(`a${n}`, { id: `a${n}`, kind: kindFromMime(mime), name: f.name, mime, base64: f.data });
    }
    // 직전 턴 생성 미디어 — 최근 assistant 메시지부터 역순, 중복 제거, 상한 8
    const seen = new Set<string>();
    let m = 0;
    for (const h of [...(req.history ?? [])].reverse()) {
        if (h.role !== 'assistant' || m >= 8) continue;
        for (const match of h.content.matchAll(GENERATED_LINK_RE)) {
            const urlPath = match[1];
            if (seen.has(urlPath)) continue;
            seen.add(urlPath); m++;
            const mime = mimeFromName(urlPath);
            map.set(`m${m}`, { id: `m${m}`, kind: kindFromMime(mime), name: urlPath.split('/').pop() ?? urlPath, mime, urlPath });
            if (m >= 8) break;
        }
    }
    return map;
}

/** 최근 미완료 비동기 작업(영상) → kind=job 첨부 — Planner 가 새 제출 대신 재조회를 계획할 수 있게 */
async function collectPendingJobs(userId: string | undefined, sessionId: string | undefined, map: Map<string, OrchestratorAttachment>): Promise<void> {
    if (!userId) return;
    try {
        const rows = await new OrchestratorJobsRepository(getPool()).listRecent(userId, ORCHESTRATOR.JOB_LOOKBACK_HOURS, ORCHESTRATOR.JOB_MAX_LISTED, sessionId ?? null);
        rows.forEach((r, i) => {
            const id = `j${i + 1}`;
            const done = r.status === 'completed' && !!r.resultPath;
            const state = done ? '완료·저장됨' : '진행 중';
            const sameConversation = (r.sessionId ?? null) === (sessionId ?? null);
            map.set(id, {
                id, kind: 'job', mime: '',
                name: `${r.capability} ${state}${sameConversation ? '' : ' (다른 대화)'} (${r.providerId} ${r.jobId}, ${r.createdAt.toISOString().slice(11, 16)}Z)`,
                ...(done && r.resultPath ? { urlPath: r.resultPath } : {}),
                job: { capability: r.capability as Capability, providerId: r.providerId, jobId: r.jobId, resultPath: done ? r.resultPath : null, sameConversation },
            });
        });
    } catch (err) {
        logger.debug(`pending job 조회 실패(무시): ${err instanceof Error ? err.message : String(err)}`);
    }
}

/**
 * 공통 Job 참조 보정(P08) — job 첨부가 있고 사용자가 **그 결과**를 묻는 발화일 때 Planner 계획을 재조회로 보정한다. 그 외엔 계획 그대로.
 * 주제어는 job capability 소유 handler 의 `jobFollowupTopic`(영상이면 "영상·video" 등), 결과 의도·새 생성 제외 패턴은 언어 공통.
 * - `simple` 을 냈으면 가장 최근 job 을 재조회하는 1작업 multi 로 바꾼다(저장본은 실행기가 즉시 반환 — provider 호출 없음).
 * - `multi` 로 그 capability 를 골랐는데 job 첨부 id 를 빠뜨렸으면 그 작업에 job 을 붙인다 — 그대로 두면 지시문으로 **새 작업을
 *   제출**한다(2026-09-15 실측: hasa exaone-4.0-32b planner 가 "아까 만든 영상 다시 보여줘" 에 attachments:[] 를 냈다).
 */
export function coerceJobFollowup(plan: ValidatedPlan, attachments: Map<string, OrchestratorAttachment>, message: string): ValidatedPlan {
    // 보정은 "기존 결과 조회" 의도에만 — 새 생성("만들어줘")·설명("압축 원리")·다른 대화의 job 은 Planner 판단을 그대로 둔다(Codex 검토 2)
    if (!JOB_RESULT_INTENT_PATTERN.test(message) || JOB_NOT_FOLLOWUP_PATTERN.test(message)) return plan;
    const registry = getCapabilityRegistry();
    const job = [...attachments.values()].find((a) => {
        if (a.kind !== 'job' || !a.job || a.job.sameConversation === false) return false;
        const topic = registry.get(a.job.capability)?.handler.jobFollowupTopic;
        return !!topic && topic.test(message);
    });
    if (!job?.job) return plan;
    const capability = job.job.capability;
    if (plan.complexity !== 'simple') {
        const orphan = plan.tasks.filter((t) => t.capability === capability && t.attachments.length === 0 && t.refs.length === 0);
        if (orphan.length === 1) {
            orphan[0].attachments = [job.id];
            logger.info(`[Orchestrator] ${capability} 에 빠진 job 첨부 보정 (${job.job.jobId})`);
        }
        return plan;
    }
    const v = validatePlan({ complexity: 'multi', language: plan.language, synthesis: true, tasks: [{ id: 't1', capability, input: { instruction: message.slice(0, 400), attachments: [job.id] } }] }, new Set(attachments.keys()));
    if (!v.ok) return plan;
    logger.info(`[Orchestrator] simple → ${capability} job 재조회로 보정 (${job.job.jobId})`);
    return v.plan;
}

/** 원문에 적힌 길이(초) 중 가장 큰 값 — "5분"·"3분 30초"·"90초"·"6-second"·"5 minutes". 없으면 undefined */
export function statedDurationSec(message: string): number | undefined {
    const secs = [...message.matchAll(MEDIA_DURATION_PATTERN)]
        .map((m) => (m[1] !== undefined ? Number(m[1]) * 60 + Number(m[2] ?? 0) : Number(m[3])))
        .filter((n) => Number.isFinite(n) && n > 0);
    return secs.length > 0 ? Math.round(Math.max(...secs)) : undefined;
}

/**
 * capability 소유자의 계획 인자 정규화 hook(`normalizePlanInput`, P06) — 원문 우선 보정 등 기능별 규칙은 Base 가 아니라 그 handler 가 갖는다.
 * 순수 함수라 실패는 그 작업만 원래대로 둔다.
 */
export function applyPlanInputHooks(plan: ValidatedPlan, message: string): ValidatedPlan {
    const registry = getCapabilityRegistry();
    plan.tasks = plan.tasks.map((t) => {
        const hook = registry.get(t.capability)?.handler.normalizePlanInput;
        if (!hook) return t;
        try { return hook(t, message); } catch (err) { logger.warn(`[Orchestrator] ${t.id} 계획 인자 hook 실패(무시): ${err instanceof Error ? err.message : String(err)}`); return t; }
    });
    plan.levels = plan.levels.map((level) => level.map((t) => plan.tasks.find((x) => x.id === t.id) ?? t));
    return plan;
}

/**
 * 사용자가 읽을 주소를 준 턴의 검색 작업 — Planner 가 적은 검색어에서 주소를 빼고, 빼고 나면 검색할 말이 없는 작업은 계획에서 뺀다.
 * 주소를 준 턴은 그 주소를 읽는 턴이다(URL 사전 분석·상시 노출 `extract_webpage`) — 주소 문자열을 검색어로 쓰면 검색 엔진이 슬러그를
 * 낱말로 풀어 무관한 문서가 턴 출처로 붙는다(2026-12-05 운영 v1.162.9: 포럼 글 주소 하나를 준 요약 요청에서 Planner 가 주소 자체를
 * `web.search` 검색어로 적어 bipm·icann·iso·arxiv 8건이 출처 1~8 로 등록됐다 — 로컬 Planner 로 같은 계획이 재현된다).
 * - 주소가 없는 메시지의 계획은 그대로다. 주소가 든 메시지라도 검색어에 주소가 없는 작업(`site:` 범위 검색·주제어 검색)은 그대로다.
 * - 검색어(비었으면 실행기가 쓰는 사용자 메시지)에 주소가 있으면 주소를 뺀 말로 바꾸고, 지시 문구를 걷으면 남는 말이 없으면 작업을 뺀다.
 *   `site:` 의 피연산자로 쓴 주소는 범위라 남긴다. 사용자가 "다른 자료도 찾아봐" 처럼 검색을 시킨 경우는 Planner 가 주제어를 적는다(그대로 검색).
 * - 뺀 작업을 참조하던 작업은 그 참조를 지운다. 남은 작업이 없거나 텍스트 하나뿐이면 simple — 종전 채팅 경로가 주소를 읽고 답한다.
 * LLM 호출 없는 결정적 보정이다(판단 경계 A형 추가 아님).
 */
export function withoutAddressSearches(plan: ValidatedPlan, message: string): ValidatedPlan {
    if (messageUrls(message).length === 0) return plan;
    const dropped = new Set<string>();
    const rewritten = new Map<string, string>();
    for (const t of plan.tasks) {
        if (t.capability !== 'web.search') continue;
        const { query, removed } = withoutUrls(t.instruction || message);
        if (removed === 0) continue; // 검색어에 주소가 없다 — Planner 의 검색어 그대로
        // 검색어를 비운 작업은 실행기가 사용자 메시지로 검색한다 — 주소를 준 턴의 그 메시지는 주소를 읽어 달라는 요청이라 검색어가 아니다
        if (!t.instruction || stripInstructionNoise(searchQueryFromInstruction(query)).length < URL_STRIPPED_QUERY_MIN_CHARS) {
            dropped.add(t.id);
        } else {
            rewritten.set(t.id, query);
        }
    }
    if (dropped.size === 0 && rewritten.size === 0) return plan;
    if (dropped.size > 0) logger.info(`[Orchestrator] 주소를 준 턴 — 주소만 든 검색 작업 ${dropped.size}개 뺌`);
    const kept = plan.tasks.filter((t) => !dropped.has(t.id));
    const fallbackSimple = (): ValidatedPlan => {
        const v = validatePlan({ complexity: 'simple', language: plan.language, synthesis: false, tasks: [{ id: 't1', capability: 'text.reason', input: { instruction: message.slice(0, ORCHESTRATOR.PLANNER_MESSAGE_MAX_CHARS) } }] }, new Set(), new Set(['text.reason']));
        return v.ok ? v.plan : plan;
    };
    if (kept.length === 0) return fallbackSimple();
    const raw = {
        complexity: kept.length === 1 && kept[0].capability.startsWith('text.') ? 'simple' : 'multi',
        language: plan.language,
        synthesis: plan.synthesis,
        tasks: kept.map((t) => ({
            id: t.id,
            capability: t.capability,
            input: {
                ...t.extra,
                instruction: rewritten.get(t.id) ?? t.instruction,
                ...(t.text ? { text: t.text } : {}),
                attachments: t.attachments,
                refs: t.refs.filter((r) => !dropped.has(r)),
            },
            depends_on: t.dependsOn.filter((d) => !dropped.has(d)),
        })),
    };
    // 이미 검증된 작업을 다시 검증해 레벨·의존을 새로 만든다 — 첨부·기능 집합은 계획에 있던 그대로
    const v = validatePlan(raw, new Set(kept.flatMap((t) => t.attachments)), new Set(kept.map((t) => t.capability)));
    if (!v.ok) {
        logger.warn(`[Orchestrator] 주소 검색 작업을 뺀 계획 재검증 실패(${v.reason}) — 종전 경로로`);
        return fallbackSimple();
    }
    return v.plan;
}

function toPlannerMeta(atts: Map<string, OrchestratorAttachment>): PlannerAttachmentMeta[] {
    return [...atts.values()].map((a) => ({ id: a.id, kind: a.kind, name: a.name, ...(a.urlPath ? { urlPath: a.urlPath } : {}) }));
}

function recentTurns(req: ChatMessageRequest): Array<{ role: string; content: string }> {
    const turns = (req.history ?? []).slice(-ORCHESTRATOR.PLANNER_HISTORY_TURNS * 2);
    return turns.map((h) => ({ role: h.role, content: h.content.replace(/\s+/g, ' ').slice(0, 400) }));
}

/**
 * 실행기용 최근 답변(최신 순). 답변 본문의 아티팩트는 `[[artifact:id]]` 표시로만 남으므로 같은 대화의 최신 내용으로 펼친다 —
 * "이 가사로 노래 만들어줘" 의 가사가 직전 답변의 아티팩트에 있던 경우(2026-09-26 실측). 조회 실패는 표시를 그대로 둔다(fail-open).
 */
export async function recentAssistantMessages(req: ChatMessageRequest): Promise<string[]> {
    const msgs = (req.history ?? []).filter((h) => h.role === 'assistant').slice(-ORCHESTRATOR.EXEC_RECENT_ASSISTANT_MESSAGES).reverse().map((h) => h.content);
    const ids = new Set(msgs.flatMap((m) => findArtifactPlaceholderIds(m)));
    const contents = new Map<string, string>();
    if (ids.size > 0 && req.sessionId) {
        try {
            for (const row of await new ArtifactRepository(getPool()).listLatestBySession(req.sessionId)) {
                if (ids.has(row.artifact_id)) contents.set(row.artifact_id, row.content);
            }
        } catch (e) {
            logger.debug(`최근 답변 아티팩트 조회 실패(표시 유지): ${e instanceof Error ? e.message : String(e)}`);
        }
    }
    return msgs.map((m) => expandArtifactPlaceholders(m, (id) => contents.get(id)).slice(0, ORCHESTRATOR.EXEC_RECENT_MESSAGE_MAX_CHARS));
}

/**
 * 종합 모델에 넘길 작업 결과 블록. 검색 작업의 출처는 사전 주입 검색과 같은 라벨형(`[출처 N]`)으로, 이 턴의 출처 번호 기준
 * (`sourceNumberBase`) 뒤 번호를 **작업 순서대로 이어서** 매긴다(병렬로 끝나도 결정적). 같은 번호의 구조화 출처를 작업당 목록 1개로
 * 돌려준다 — 호출부가 턴 출처 번호표에 넣는다. 번호표 밖 목록이면 모델이 블록 이름·작업 번호로 인용을 지어낸다(2026-11-16 라이브).
 */
export function buildResultBlock(results: TaskResult[], lang: string, sourceNumberBase = 0): { block: string; sources: SearchSourceRef[][] } {
    const ko = lang === 'ko';
    const tpl = getLocalizedTemplate(WEB_SEARCH_TEMPLATES, lang);
    const sources: SearchSourceRef[][] = [];
    let base = sourceNumberBase;
    const lines = results.map((r) => {
        const statusLabel = r.status === 'completed' ? (ko ? '완료' : 'done') : r.status === 'pending' ? (ko ? '진행 중(미완료)' : 'pending') : r.status === 'skipped' ? (ko ? '건너뜀' : 'skipped') : (ko ? '실패' : 'failed');
        // 한국어 라벨은 한국어 턴에만 — 영어 턴의 종합 컨텍스트에 한국어가 섞이지 않게. 작업 번호·식별자는 싣지 않는다(생각으로 사용자에게 보인다)
        const label = (ko ? CAPABILITY_LABELS_KO : CAPABILITY_LABELS_EN)[r.capability];
        const head = `### ${label ?? r.capability} — ${statusLabel}`;
        // 완료가 아닌 작업의 오류 문구에 실린 자기 식별자(`web.search: 검색어가 없습니다`)도 라벨로 — 절단 전에, 모든 출현
        const text = r.status !== 'completed' && label ? r.text.split(r.capability).join(label) : r.text;
        let body = text.length > ORCHESTRATOR.RESULT_MAX_CHARS ? `${text.slice(0, ORCHESTRATOR.RESULT_MAX_CHARS)}\n…(${ko ? '절단' : 'truncated'})` : text;
        if (r.ok && r.sources?.length) {
            // 검색어 줄(실행기 text 첫 줄) + 라벨형 출처 — 번호는 사전 주입·앞 검색 작업 뒤로 이어진다
            body = `${r.text.split('\n')[0]}\n${formatSearchSources(r.sources, { labeled: true, sourceWord: tpl.sourceLabel, contentWord: tpl.contentLabel, separator: '\n', numberOffset: base })}`;
            sources.push(toSourceRefs(r.sources, { numberOffset: base }));
            base += r.sources.length;
        }
        const media = r.media.length ? `\n${r.media.map((x) => x.markdown).join('\n')}` : '';
        return `${head}\n${body}${media}`;
    });
    const cite = sources.length === 0 ? '' : ko
        ? ` 웹 검색 결과를 근거로 쓴 사실 뒤에는 그 항목 앞의 표기(예: [${tpl.sourceLabel} 3])를 그대로 붙이고, 다른 형태의 표기는 만들지 마세요.`
        : ` After any fact drawn from a web search result, append that item's tag exactly as shown (e.g. [${tpl.sourceLabel} 3]) and do not create any other kind of marker.`;
    const intro = ko
        ? `[${RESULT_BLOCK_LABELS.ko} — 아래 결과를 근거로 사용자에게 답하세요. 완료된 미디어는 마크다운 링크를 그대로 답변에 포함하고, 실패·미지원·미배정·진행 중(미완료) 작업은 완료된 것처럼 말하지 말고 그 상태와 사유를 솔직히 알리세요. 링크나 파일명을 지어내지 마세요. 텍스트 추론 작업의 결과는 초안입니다 — 웹 검색 결과나 직접 읽은 페이지와 다르면 검색 결과를 따르세요. 이 블록이 어떻게 만들어졌는지(블록 이름·구성)는 사용자에게 설명하지 말고, 초안을 바로잡았다는 설명도 붙이지 말고 확인된 내용만 답하세요.${cite}]`
        : `[${RESULT_BLOCK_LABELS.en} — answer the user based on these. Include completed media markdown links verbatim; for failed/unsupported/unassigned tasks tell the user the reason honestly. Never invent links or file names. A text-reasoning task result is only a draft — if it disagrees with web search results or pages you read, follow the search results. Do not describe how this block was produced (its name or structure), and do not explain that you corrected a draft — just give the verified answer.${cite}]`;
    return { block: `${intro}\n\n${lines.join('\n\n')}`, sources };
}

/**
 * 실행 결과를 종합 스트림 ctx 필드로 — executed 면 검색 출처(턴 번호표 등록·발행용)와 블록 주입 표시를 싣고,
 * 출처 수만큼 턴 번호 기준(userContext.sourceNumberBase, 턴 공유 객체)을 민다. 같은 턴의 web_search 도구는 그 뒤 번호를 받는다
 * (tools/web-search/tools.ts 와 같은 규칙).
 */
export function orchestratorStreamFields(
    outcome: Pick<OrchestratorOutcome, 'mode' | 'sources'>,
    userContext: { sourceNumberBase?: number },
): { orchestratorSources?: SearchSourceRef[][]; orchestratorBlockInjected?: boolean } {
    if (outcome.mode !== 'executed') return {};
    const sources = outcome.sources ?? [];
    userContext.sourceNumberBase = (userContext.sourceNumberBase ?? 0) + sources.flat().length;
    return { orchestratorSources: sources, orchestratorBlockInjected: true };
}

/**
 * 계획 실패 턴의 시스템 안내. 종전 문구는 "다시 요청하면 된다고 안내하라"였는데, 계획 실패는 대개 같은 요청에서 같은 이유로
 * 반복되어(긴 가사를 계획에 옮기다 시간 초과 — 2026-09-26 7회 연속) 사용자가 같은 요청만 되풀이했다. 사유를 알리고 반복을 권하지 않는다.
 */
function fallbackNote(lang: string, reason: string): string {
    return lang === 'ko'
        ? `[시스템: 이번 턴에는 이미지·오디오·영상 등 미디어 기능이 실행되지 않았습니다 — 작업 계획 단계가 실패했습니다(사유: ${reason.slice(0, 120)}). 텍스트로만 답하고, 미디어를 만들었다고 말하거나 파일 링크를 지어내지 마세요. 텍스트로 답할 수 있는 요청에는 계획 실패나 미디어 미실행을 언급하지 말고 정상적으로 답하세요. 사용자가 미디어 생성을 요청한 경우에만 미디어가 만들어지지 않았다는 사실과 사유를 쉬운 말로 한 문장 알리세요. 그 경우 같은 요청을 그대로 다시 보내라고 권하지 마세요 — 같은 이유로 다시 실패할 수 있습니다. 사유가 시간 초과면 요청을 짧게 나누는 방법을, 그 밖이면 관리자에게 모델 배정 확인을 권하세요.]`
        : `[System: media capabilities (image/audio/video) did not run this turn — the task planning step failed (reason: ${reason.slice(0, 120)}). Answer in text only; do not claim media was generated or invent file links. For requests that can be answered in text, answer normally without mentioning planning or media failures. Only if the user requested media generation, tell the user in one plain sentence that no media was produced and why. In that case, do not suggest sending the same request again — it may fail for the same reason. If the reason is a timeout, suggest splitting the request into shorter parts; otherwise suggest asking an administrator to check the model assignment.]`;
}

/**
 * 사용량 관측 — 외부 BYOK 는 기존 external_provider_usage(비용 대시보드), 로컬은 per-user 토큰 쿼터에 누적.
 * provider 가 usage 를 안 주면 기록하지 않는다(0 으로 간주 금지). 비토큰 단위(이미지 수 등)는 셰도우 task_results 에만.
 */
export function recordUsage(userId: string | undefined, results: TaskResult[], targets?: Map<string, CapabilityTarget>, reservations?: PreflightReservations): void {
    if (!userId) return;
    const now = Date.now();
    let localTokens = 0;
    const local: Array<Pick<Parameters<typeof recordLlmCost>[0], 'model' | 'promptTokens' | 'completionTokens' | 'ctx'>> = [];
    // 예약(P04) 정산 — 서버 키: usage 를 준 작업만 실측으로 보정(없으면 예약분 유지 = unknown 을 무료로 정산하지 않는다)
    for (const r of results) {
        const res = reservations?.serverKeys.get(r.taskId);
        if (!res) continue;
        const u = r.usage;
        const tokens = u && (u.promptTokens !== undefined || u.completionTokens !== undefined) ? (u.promptTokens ?? 0) + (u.completionTokens ?? 0) : null;
        // 전송 전 실패(skipped·승인 거절)는 전액 환불, 응답 유실·usage 없음은 예약 유지(T25)
        void settleServerKeyReservation(res, r.status === 'skipped' || (r.status === 'failed' && /^\[(disabled|state_unknown|unapproved|expired|not_ready|unassigned|quota|budget|input)\]/.test(r.text)) ? 0 : tokens).catch(() => undefined);
    }
    for (const r of results) {
        const u = r.usage;
        // 비토큰 산출 단위(이미지 장수·합성 글자·영상 초) — 원장(F25 PR-4). 단가는 cost_rates(kind×모델), 없으면 0 으로 기록만.
        if (u?.units && r.model) {
            const owner = targets?.get(r.taskId)?.costOwner === 'server' ? 'server' : (isExternalFullId(r.model) ? 'byok' : 'user');
            const unitKind = UNIT_COST_KIND[u.units.kind];
            if (unitKind) recordCost({ userId, kind: unitKind.kind, unit: unitKind.unit, rateKey: r.model, quantity: u.units.count, costOwner: owner, ctx: { feature: `orchestrator:${r.capability}` } });
        }
        if (!u || !r.model || (u.promptTokens === undefined && u.completionTokens === undefined)) continue;
        const inTok = u.promptTokens ?? 0; const outTok = u.completionTokens ?? 0;
        if (isExternalFullId(r.model)) {
            const idx = r.model.indexOf(':');
            const providerId = r.model.slice(0, idx); const modelId = r.model.slice(idx + 1);
            // 비용 주체는 preflight 가 해석한 대상(target.costOwner)으로 — 서버 공용 키 호출을 사용자 BYOK 로 기록하지 않는다(Codex 검토 1)
            const owner = targets?.get(r.taskId)?.costOwner === 'server' ? 'server' : 'byok';
            const feature = `orchestrator:${r.capability}`;
            if (owner === 'server') {
                // 서버 키 사용량 표에는 금액 열이 없다 — 금액은 원장만
                void recordLlmCost({ userId, model: r.model, external: true, costOwner: owner, promptTokens: inTok, completionTokens: outTok, ctx: { feature } });
                void new ServerExternalKeysRepository(getPool()).recordUsage({ providerId, modelId, role: `capability:${r.capability}`, callerUserId: userId, inputTokens: inTok, outputTokens: outTok });
                // 예약이 있으면 위에서 정산했다 — 이중 계상 금지
                if (!reservations?.serverKeys.has(r.taskId)) void recordServerKeyUsage(providerId, inTok + outTok, now).catch(() => undefined);
            } else {
                // 원장 이벤트 1건 + 사용량 표 1행, 사용량 표 금액 = 원장이 매긴 값(채팅·역할 경로와 같은 단가 해석)
                void recordByokCallUsage(new ExternalKeysRepository(getPool()), { userId, providerId, modelId, inputTokens: inTok, outputTokens: outTok, durationMs: r.ms, feature }).catch(() => undefined);
            }
        } else {
            localTokens += inTok + outTok;
            local.push({ model: r.model, promptTokens: inTok, completionTokens: outTok, ctx: { feature: `orchestrator:${r.capability}` } });
        }
    }
    // 원장은 버킷을 정산한 뒤에 적는다(settleUserQuota)
    void (reservations?.user ? settleUserQuota(reservations.user, localTokens) : recordUserUsage(userId, localTokens, now)).then((onStored) => {
        for (const row of local) void recordLlmCost({ userId, external: false, costOwner: 'user', onStored, occurredAt: new Date(reservations?.user?.at ?? now), ...row });
    });
}

interface RunOrchestratorInput extends ConnectedSourcesInput {
    lang: string;
    requestId?: string;
    signal?: AbortSignal;
    onProgress?: (event: OrchestratorProgressEvent) => void;
    /** 이 턴에 이미 붙은 출처 수 — 검색 작업 출처 번호의 기준(UserContext.sourceNumberBase) */
    sourceNumberBase?: number;
}

export async function runOrchestrator(input: RunOrchestratorInput): Promise<OrchestratorOutcome> {
    const { req, lang, userId, onProgress } = input;
    const attachments = collectAttachments(req);
    // 아래 작업 조회와 나란히 돈다 — Planner 를 부르기 직전에 기다린다
    const connectedSources = connectedSourcesOf(input);
    await collectPendingJobs(userId, req.sessionId, attachments);
    onProgress?.({ type: 'orchestrator_status', phase: 'planning' });

    // 미디어 게이트(셰도우) — Planner 와 나란히 돌린다. 결과는 기록에만 쓰고 기다리지 않는다(답변 시작을 늦추지 않음).
    const gateInput = { message: req.message ?? '', attachmentKinds: [...attachments.values()].map((a) => a.kind), signal: input.signal };
    const gate = runMediaGateShadow(gateInput).catch(() => undefined);
    // 검색 게이트(기록 전용, config/decision.ts SEARCH_GATE) — 같은 자리에서 나란히 묻고 같은 행에 남긴다
    const searchGate = runSearchGateShadow(gateInput).catch(() => undefined);
    const record = (partial: Parameters<OrchestratorRunsRepository['insert']>[0]) => {
        if (!ORCHESTRATOR.SHADOW_ENABLED) return;
        void Promise.all([gate, searchGate]).then(([g, s]) => new OrchestratorRunsRepository(getPool()).insert({ ...partial, ...g, ...s }))
            .catch((e) => logger.debug(`셰도우 기록 실패: ${e instanceof Error ? e.message : String(e)}`));
    };
    // Planner 생략(기본 꺼짐, config/decision.ts) — 켜면 판정을 먼저 기다린다. 판정이 없거나 애매하면 종전대로 Planner 로 간다.
    // 판정은 정한 시간까지만 기다린다 — 늦으면 Planner 로 간다(엔진이 긴 입력을 읽는 동안 판정이 수 초 밀린다)
    if (MEDIA_GATE.SKIP_ENABLED && shouldSkipPlanner(...(await gatesWithin(gate, searchGate, MEDIA_GATE.SKIP_WAIT_MS)), attachments.size)) {
        logger.info('[Orchestrator] 미디어·검색 게이트: 둘 다 아님 — Planner 생략');
        record({ requestId: input.requestId, userId, plannerModel: 'gate-skip', plannerMs: 0, plannerOk: true, complexity: 'simple', taskCount: 0, outcome: 'simple' });
        return { mode: 'simple', mediaMarkdowns: [], plannerMs: 0 };
    }
    const planned = await planRequest({
        message: req.message ?? '', attachments: toPlannerMeta(attachments), recentTurns: recentTurns(req), lang, userId, signal: input.signal,
        connectedSources: await connectedSources,
    });

    if (planned.error === 'cancelled') {
        record({ requestId: input.requestId, userId, plannerModel: planned.model, plannerMs: planned.ms, plannerOk: false, plannerError: 'cancelled', outcome: 'fallback' });
        return { mode: 'cancelled', mediaMarkdowns: [], plannerMs: planned.ms };
    }
    if (!planned.plan) {
        logger.warn(`[Orchestrator] 계획 실패 → 종전 경로 (${planned.error})`);
        onProgress?.({ type: 'orchestrator_status', phase: 'skipped', detail: planned.error });
        record({ requestId: input.requestId, userId, plannerModel: planned.model, plannerMs: planned.ms, plannerOk: false, plannerError: planned.error, outcome: 'fallback' });
        return { mode: 'fallback', contextBlock: fallbackNote(lang, planned.error ?? 'unknown'), mediaMarkdowns: [], plannerMs: planned.ms };
    }
    // 주소 판정은 사용자 원문으로 — 슬래시 스킬이 펼친 글 속 주소는 사용자가 준 주소가 아니다
    const plan = withoutAddressSearches(
        applyPlanInputHooks(coerceJobFollowup(planned.plan, attachments, req.message ?? ''), req.message ?? ''),
        req.originalMessage ?? req.message ?? '',
    );
    onProgress?.({ type: 'orchestrator_plan', complexity: plan.complexity, tasks: plan.tasks.map((t) => ({ id: t.id, capability: t.capability, instruction: t.instruction.slice(0, 160) })) });

    if (plan.complexity === 'simple') {
        onProgress?.({ type: 'orchestrator_status', phase: 'done', detail: 'simple' });
        record({ requestId: input.requestId, userId, plannerModel: planned.model, plannerMs: planned.ms, plannerOk: true, complexity: 'simple', plan, taskCount: 1, outcome: 'simple' });
        return { mode: 'simple', mediaMarkdowns: [], plannerMs: planned.ms };
    }

    onProgress?.({ type: 'orchestrator_status', phase: 'executing' });
    const ctx: ExecContext = {
        userId, lang, userMessage: req.message ?? '', recentAssistantMessages: await recentAssistantMessages(req),
        attachments, results: new Map(), signal: input.signal, onProgress, sessionId: req.sessionId,
    };
    // 실행 승인 경계 — 배정·키·어댑터·입력 종류·로컬 쿼터를 실행 전에 확정(거절 작업은 호출·과금 없음). 승인된 대상은 그대로 실행 대상
    const pre = await preflightPlan(plan, ctx);
    ctx.targets = pre.targets;
    ctx.handles = pre.handles;
    for (const [id, reason] of pre.rejected) {
        const t = plan.tasks.find((x) => x.id === id)!;
        ctx.results.set(id, { taskId: id, capability: t.capability, ok: false, status: 'failed', text: reason, media: [], ms: 0, error: reason });
    }
    const summary = await executePlan(plan, ctx);
    const media: TaskMedia[] = summary.results.filter((r) => r.ok).flatMap((r) => r.media);
    recordUsage(userId, summary.results, pre.targets, pre.reservations);
    onProgress?.({ type: 'orchestrator_status', phase: summary.cancelled ? 'skipped' : 'synthesizing', detail: `${summary.ok}/${summary.results.length}` });
    record({
        requestId: input.requestId, userId, plannerModel: planned.model, plannerMs: planned.ms, plannerOk: true, complexity: 'multi', plan,
        taskCount: summary.results.length, tasksOk: summary.ok, tasksFailed: summary.failed + summary.skipped, tasksPending: summary.pending, execMs: summary.ms,
        taskResults: summary.results.map((r) => ({ id: r.taskId, capability: r.capability, model: r.model, ms: r.ms, ok: r.ok, status: r.status, error: r.error, usage: r.usage ?? null })),
        outcome: 'executed',
    });
    if (summary.cancelled) return { mode: 'cancelled', mediaMarkdowns: [], plannerMs: planned.ms, execMs: summary.ms };
    logger.info(`[Orchestrator] 실행 완료 ok=${summary.ok} failed=${summary.failed} skipped=${summary.skipped} media=${media.length} (${summary.ms}ms)`);
    const built = buildResultBlock(summary.results, lang, input.sourceNumberBase ?? 0);
    return { mode: 'executed', contextBlock: built.block, mediaMarkdowns: media.map((m) => m.markdown), sources: built.sources, plannerMs: planned.ms, execMs: summary.ms };
}

/**
 * Planner 없이 capability 1개를 **공통 실행 경계**(preflight 승인 → executor 게이트·데드라인·취소 → 사용량 계상)로 실행한다.
 * 이미지 모드 토글처럼 사용자가 명시한 단일 작업용 — Planner 만 생략하고 실행 정책은 자동 경로와 같다(Codex 검토 5).
 * attachments — 그 작업이 쓸 첨부(이미지 이해·OCR 처럼 입력이 필요한 capability). internalOnly — 반출 내부 전용(ExecContext.internalOnly).
 * systemPrompt — 이 호출만의 system prompt(ExecContext.systemPrompt). 계획(validatePlan)을 거치지 않고 실행 문맥으로만 간다.
 */
export async function runSingleCapabilityTask(input: {
    capability: Capability; instruction: string; userId?: string; lang: string; sessionId?: string; signal?: AbortSignal;
    attachments?: readonly OrchestratorAttachment[]; internalOnly?: boolean; systemPrompt?: string;
}): Promise<TaskResult> {
    // 승인 판정을 먼저 — Registry 에 없으면(소유 add-on OFF) 계획 검증 이전에 같은 사유([disabled])로 거절한다(T23)
    const admission = await admitCapability(input.capability);
    if (!admission.ok) throw new Error(`[${ADMISSION_LABEL[admission.code]}] ${admission.reason}`);
    const attachments = new Map((input.attachments ?? []).map((a) => [a.id, a]));
    const attachmentIds = [...attachments.keys()];
    const v = validatePlan({
        complexity: 'multi', synthesis: false,
        tasks: [{ id: 't1', capability: input.capability, input: { instruction: input.instruction, ...(attachmentIds.length > 0 ? { attachments: attachmentIds } : {}) } }],
    }, new Set(attachmentIds));
    if (!v.ok) throw new Error(`계획 검증 실패: ${v.reason}`);
    const ctx: ExecContext = {
        userId: input.userId, lang: input.lang, userMessage: input.instruction, attachments, results: new Map(), signal: input.signal, sessionId: input.sessionId,
        ...(input.internalOnly ? { internalOnly: true } : {}),
        ...(input.systemPrompt ? { systemPrompt: input.systemPrompt } : {}),
    };
    const pre = await preflightPlan(v.plan, ctx);
    const rejected = pre.rejected.get('t1');
    if (rejected) throw new Error(rejected);
    ctx.targets = pre.targets;
    ctx.handles = pre.handles;
    const summary = await executePlan(v.plan, ctx);
    recordUsage(input.userId, summary.results, pre.targets, pre.reservations);
    const r = summary.results[0];
    if (!r) throw new Error('실행 결과가 없습니다');
    return r;
}
