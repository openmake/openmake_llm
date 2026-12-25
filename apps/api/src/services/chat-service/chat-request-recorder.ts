/**
 * 채팅 요청 사실 기록 (F24.2, 142) — external-provider 에서 분리(파일 크기 가드).
 *
 * 요청당 1행: 프롬프트·도구 지문 + 상태·TTFT·토큰·비용. fire-and-forget — 기록 실패가 채팅을 막지 않는다.
 * 지문 원문(정적 prefix·도구 매니페스트)은 프로세스당 처음 본 지문만 upsert 한다(매 요청 ~10KB 재기록 방지).
 *
 * @module services/chat-service/chat-request-recorder
 */
import { randomUUID } from 'crypto';
import { getPool } from '../../data/models/unified-database';
import { ChatRequestRepository } from '../../data/repositories/chat-request-repository';
import { fingerprintPrompt, fingerprintTools, promptBlockNames } from '../../observability/prompt-fingerprint';
import { getRequestId } from '../../utils/request-context';
import { getCurrentTraceId } from '../../observability/otel';
import { getBuildInfo } from '../../config/build-id';
import { CHAT_REQUESTS } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { recordChatTurnEvidence } from '../../rsi/chat-evidence';
import type { ChatMessageRequest } from '../chat-service-types';
import type { ResolvedProvider } from '../../providers/provider-router';
import type { StreamFromExternalContext } from './external-provider-types';

const logger = createLogger('ChatRequestRecorder');
const seenFingerprints = new Set<string>();

export interface ChatProvenance {
    requestId: string;
    promptStaticHash?: string;
    promptFullHash?: string;
    staticText?: string;
    promptBlocks: string[];
    toolManifestHash: string;
    toolNames: string[];
    toolManifestJson: string;
}

/** 조립이 끝난 뒤 지문을 계산한다(프롬프트 파트는 buildExternalMessages 콜백으로 받는다). */
export function buildChatProvenance(p: {
    req: ChatMessageRequest;
    ctx: StreamFromExternalContext;
    promptParts?: { staticParts: string[]; dynamicParts: string[] };
    tools: ReadonlyArray<{ function: { name: string; parameters?: unknown } }>;
    flags: { integrations: string[]; orchestration: boolean; spawn: boolean };
}): ChatProvenance {
    const fp = p.promptParts ? fingerprintPrompt(p.promptParts.staticParts, p.promptParts.dynamicParts) : undefined;
    const tf = fingerprintTools(p.tools);
    return {
        requestId: getRequestId() ?? randomUUID(),
        ...(fp ? { promptStaticHash: fp.staticHash, promptFullHash: fp.fullHash, staticText: fp.staticText } : {}),
        promptBlocks: promptBlockNames(p.ctx, { webSearch: !!p.req.webSearchContext, location: !!p.req.userLocation, ...p.flags }),
        toolManifestHash: tf.hash,
        toolNames: tf.names,
        toolManifestJson: tf.manifestJson,
    };
}

/** 모델이 재요청까지 본문 없이 끝나 안내문으로 답한 요청의 오류 코드(하네스 C3) — 사용자는 답을 받지 못했으니 status 는 error. */
export const CHAT_EMPTY_ANSWER_CODE = 'EMPTY_ANSWER';

/**
 * PURE: 실패한 채팅 호출의 오류 코드.
 * 컨텍스트 초과는 **재시도해도 같다** — UPSTREAM_ERROR("잠시 후 다시 시도") 로 안내하면 사용자가 같은 실패를 반복한다.
 * upstream 이 code 를 주지 않으므로 메시지로 판정한다(LiteLLM: `ContextWindowExceededError` / OpenAI 호환: `maximum context length`).
 * 클라이언트 중단은 provider 오류가 아니다 — 'ABORTED'(코드 없음)·provider 의 중단 ProviderError(UPSTREAM_ERROR) 모두 신호 기준으로
 * CLIENT_ABORTED 로 남겨 업스트림 장애와 구분한다.
 */
export function chatErrorCodeOf(err: unknown, signal?: AbortSignal): string {
    if (signal?.aborted) return 'CLIENT_ABORTED';
    if (err && typeof err === 'object' && 'code' in err) return String((err as { code: unknown }).code);
    const message = err instanceof Error ? err.message : String(err ?? '');
    return /ContextWindowExceeded|maximum context length|context_length_exceeded|too many tokens/i.test(message) ? 'CONTEXT_TOO_LARGE' : 'UPSTREAM_ERROR';
}

/**
 * 중단(사용자 취소·연결 종료)을 오류와 구분 — SLI 가용성 분모에서 빼기 위해.
 * provider 가 중단을 UPSTREAM_ERROR 로 던지기도 하므로 신호를 먼저 본다(errorCode 의 CLIENT_ABORTED 와 같은 기준).
 */
export function classifyChatOutcome(err: unknown, signal?: AbortSignal): 'error' | 'aborted' {
    if (signal?.aborted) return 'aborted';
    const name = err && typeof err === 'object' && 'name' in err ? String((err as { name: unknown }).name) : '';
    const msg = err instanceof Error ? err.message : String(err ?? '');
    return name === 'AbortError' || /\baborted\b/i.test(msg) ? 'aborted' : 'error';
}

function remember(hash: string): boolean {
    if (seenFingerprints.has(hash)) return false;
    if (seenFingerprints.size >= CHAT_REQUESTS.FINGERPRINT_SEEN_MAX) seenFingerprints.clear();
    seenFingerprints.add(hash);
    return true;
}

export function recordChatRequestFireAndForget(p: {
    provenance: ChatProvenance;
    req: ChatMessageRequest;
    resolved: ResolvedProvider;
    ctx: StreamFromExternalContext;
    status: 'ok' | 'error' | 'aborted';
    errorCode?: string | null;
    inputTokens: number;
    outputTokens: number;
    costUsdMicros?: number;
    /** 재요청까지 본문 없이 추론만 나온 채 끝났다 — 요청 기록에는 없고 RSI 증거에만 구분해 남긴다 */
    reasoningOnly?: boolean;
}): void {
    recordChatTurnEvidence({
        requestId: p.provenance.requestId, userId: p.req.userId, agentId: p.ctx.agentId, model: p.resolved.fullId,
        status: p.status, errorCode: p.errorCode, reasoningOnly: p.reasoningOnly, toolTurns: p.ctx.timings?.turns, guidanceIds: p.ctx.guidance?.ids,
        guidanceDroppedIds: p.ctx.guidance?.dropped, messageId: p.req.answerMessageId,
    });
    if (!CHAT_REQUESTS.ENABLED) return;
    const now = Date.now();
    const t = p.ctx.timings;
    const build = getBuildInfo();
    const { provenance: pv } = p;
    void (async () => {
        const repo = new ChatRequestRepository(getPool());
        if (pv.promptStaticHash && pv.staticText !== undefined && remember(pv.promptStaticHash)) {
            await repo.upsertFingerprint(pv.promptStaticHash, 'prompt_static', pv.staticText, build.version);
        }
        if (remember(pv.toolManifestHash)) await repo.upsertFingerprint(pv.toolManifestHash, 'tool_manifest', pv.toolManifestJson, build.version);
        await repo.insert({
            requestId: pv.requestId,
            traceId: getCurrentTraceId(),
            userId: p.req.userId,
            sessionId: p.req.sessionId,
            startedAt: new Date(t?.enteredAt ?? now),
            status: p.status,
            errorCode: p.errorCode,
            providerId: p.resolved.providerId,
            model: p.resolved.fullId,
            appVersion: build.version,
            gitHash: build.gitHash,
            promptStaticHash: pv.promptStaticHash,
            promptFullHash: pv.promptFullHash,
            promptBlocks: pv.promptBlocks,
            toolManifestHash: pv.toolManifestHash,
            toolNames: pv.toolNames,
            ttftMs: t?.firstChunkAt ? t.firstChunkAt - t.enteredAt : null,
            prepMs: t?.firstLlmCallAt ? t.firstLlmCallAt - t.enteredAt : null,
            totalMs: now - (t?.enteredAt ?? now),
            toolMs: t?.toolMs,
            toolTurns: t?.turns,
            inputTokens: p.inputTokens,
            outputTokens: p.outputTokens,
            costUsdMicros: p.costUsdMicros,
        });
    })().catch((e) => logger.warn(`요청 기록 실패(무시): ${e instanceof Error ? e.message : e}`));
}
