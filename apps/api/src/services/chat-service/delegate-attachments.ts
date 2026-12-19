/**
 * ============================================================
 * 채팅 위임(delegate_agent_task)에 넘길 첨부 고르기
 * ============================================================
 *
 * 종전엔 이번 턴 첨부(turn-attachments)만 작업 입력으로 넘겨, 이미지를 붙인 다음 턴에 "다시 해 줘" 로 위임하면 작업이
 * uploads/ 없이 시작해 첨부를 찾아 헤매다 goal_incomplete 로 끝났다(운영 2026-12-18 — 모델은 첨부가 넘어간다고 믿고 목표를 썼다).
 *
 * - 이번 턴에 첨부가 있으면 종전대로 그것만 넘긴다.
 * - 없으면 같은 대화(요청 세션)에서 이미지가 저장된 **가장 최근 사용자 메시지의 이미지 전부**를 넘긴다
 *   (data/message-images loadLatestUserMessageImages — 세션 id 와 소유자(위임하는 사용자)를 함께 확인, 첨부 상한 안).
 *   문서 파일은 서버에 원본이 남지 않아(fileContext·첨부 캐시는 추출 텍스트뿐) 이전 턴 것은 넘기지 않는다 — 결과 안내가 그 사실을 알린다.
 * - 무엇을 넘겼는지(출처·이름·어느 메시지) 또는 넘길 것이 없다는 사실을 도구 결과로 알린다(prompts/chat-delegate-task).
 * - 조회 실패는 위임을 막지 않는다 — 첨부 없이 시작하고 안내는 "없음" 이다.
 *
 * @module services/chat-service/delegate-attachments
 */
import type { ChatTurnAttachments } from '../chat-service-types';
import { loadLatestUserMessageImages } from '../../data/message-images';
import { inputImageUploadName } from '../agent-task/task-inputs';
import { ORCHESTRATION_DISPATCH } from '../../config/runtime-limits';
import {
    getDelegateAttachmentsNote,
    type DelegateAttachmentMessageRef,
    type DelegateAttachmentSource,
} from '../../prompts/chat-delegate-task';
import { createLogger } from '../../utils/logger';

const logger = createLogger('DelegateAttachments');

export interface DelegateAttachmentResolution {
    /** 작업 입력으로 넘길 첨부 — 없으면 undefined */
    attachments?: ChatTurnAttachments;
    source: DelegateAttachmentSource;
    /** 작업 공간 uploads/ 아래 이름 — 파일은 원래 이름, 이미지는 image_N.<확장자> */
    names: string[];
    /** 이전 메시지에서 찾았을 때 그 메시지 */
    fromMessage?: DelegateAttachmentMessageRef;
    /** 저장돼 있었지만 읽지 못해 빠진 이미지 수 */
    unreadable: number;
}

/** 도구 결과의 attachments 필드 — 모델이 읽는다 */
export interface DelegateAttachmentsResult {
    source: DelegateAttachmentSource;
    count: number;
    files: string[];
    from_message?: { id: number; sent_at?: string };
    note: string;
}

const hasAny = (a?: ChatTurnAttachments): a is ChatTurnAttachments => !!(a?.files?.length || a?.images?.length);

/** PURE: 넘길 첨부의 uploads/ 이름 — 파일 다음 이미지(작업 공간 기록 순서와 같다) */
export function delegateAttachmentNames(a?: ChatTurnAttachments): string[] {
    const files = (a?.files ?? []).map((f) => f.name);
    const images = (a?.images ?? []).flatMap((img, i) => {
        const name = inputImageUploadName(img, i);
        return name ? [name] : [];
    });
    return [...files, ...images];
}

/** PURE: 메시지 본문 앞부분 — 공백을 한 칸으로 줄이고 상한에서 자른다 */
function excerptOf(content: string): string {
    const flat = content.replace(/\s+/g, ' ').trim();
    const max = ORCHESTRATION_DISPATCH.PRIOR_ATTACHMENT_EXCERPT_CHARS;
    return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/**
 * 위임에 넘길 첨부를 고른다. 이번 턴 첨부가 있으면 그것, 없으면 같은 대화(sessionId — 소유자 userId 확인)의 이전 사용자 메시지 이미지.
 * sessionId 가 없으면(세션 밖 호출) 이전 메시지를 보지 않는다. 던지지 않는다.
 */
export async function resolveDelegateAttachments(opts: {
    current?: ChatTurnAttachments;
    sessionId?: string;
    userId: string;
}): Promise<DelegateAttachmentResolution> {
    if (hasAny(opts.current)) {
        return { attachments: opts.current, source: 'current_turn', names: delegateAttachmentNames(opts.current), unreadable: 0 };
    }
    const none: DelegateAttachmentResolution = { source: 'none', names: [], unreadable: 0 };
    if (!opts.sessionId || !opts.userId) return none;
    let latest: Awaited<ReturnType<typeof loadLatestUserMessageImages>>;
    try {
        latest = await loadLatestUserMessageImages(opts.sessionId, opts.userId);
    } catch (err) {
        logger.warn(`이전 메시지 첨부 조회 실패 — 첨부 없이 위임 (session=${opts.sessionId}): ${err instanceof Error ? err.message : String(err)}`);
        return none;
    }
    if (!latest) return none;
    const fromMessage: DelegateAttachmentMessageRef = {
        id: latest.messageId,
        ...(latest.createdAt ? { sentAt: new Date(latest.createdAt).toISOString() } : {}),
        excerpt: excerptOf(latest.content),
    };
    const unreadable = Math.max(0, latest.storedCount - latest.images.length);
    if (latest.images.length === 0) return { ...none, fromMessage, unreadable };
    const attachments: ChatTurnAttachments = { images: latest.images };
    return { attachments, source: 'previous_message', names: delegateAttachmentNames(attachments), fromMessage, unreadable };
}

/** PURE: 도구 결과에 싣는 attachments 필드 */
export function delegateAttachmentsResult(r: DelegateAttachmentResolution): DelegateAttachmentsResult {
    return {
        source: r.source,
        count: r.names.length,
        files: r.names,
        ...(r.source === 'previous_message' && r.fromMessage
            ? { from_message: { id: r.fromMessage.id, ...(r.fromMessage.sentAt ? { sent_at: r.fromMessage.sentAt } : {}) } }
            : {}),
        note: getDelegateAttachmentsNote(r),
    };
}

/** PURE: 위임 로그의 출처 표기 — 이번 턴 / 이전 메시지 #id / 없음 */
export function delegateAttachmentSourceLabel(r: DelegateAttachmentResolution): string {
    if (r.source === 'current_turn') return '이번 턴';
    if (r.source === 'previous_message') return `이전 메시지 #${r.fromMessage?.id ?? '?'}`;
    return r.unreadable > 0 ? `없음(이전 메시지 #${r.fromMessage?.id ?? '?'} 이미지 ${r.unreadable}장 읽기 실패)` : '없음';
}
