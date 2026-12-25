/**
 * 채팅 위임 도구(delegate_agent_task — services/chat-service/orchestration-dispatch)의 설명과, 도구 결과에 싣는 첨부 전달 안내.
 * 채팅 모델이 읽는다. 무엇을 작업에 넘겼는지(또는 못 넘겼는지)를 사실대로 알려, 모델이 넘어가지 않은 첨부를 전제로 목표를 쓰거나
 * 사용자에게 "첨부를 넘겼다"고 말하지 않게 한다(운영 2026-12-18 — 다음 턴 위임이 uploads/ 를 찾지 못해 goal_incomplete).
 *
 * @module prompts/chat-delegate-task
 */

/** 위임 도구 설명 — 첨부 전달 범위(이번 턴 우선·이전 턴은 저장된 이미지만)를 사실대로 적는다 */
export const DELEGATE_AGENT_TASK_DESCRIPTION = '파일을 만들거나 코드를 실행해야 하는 요청에 사용합니다 — 백그라운드 에이전트가 '
    + '샌드박스에서 작업을 수행하고 산출물을 남깁니다(위험 도구는 사용자 승인을 거칩니다). '
    + '엑셀·CSV·스크립트·텍스트 파일 생성 요청이면 이 도구로 위임하세요. '
    + '이번 턴에 첨부된 파일·이미지는 작업 공간 uploads/ 로 함께 전달되므로 goal 에 파일명을 언급하면 됩니다. '
    + '이번 턴에 첨부가 없으면 이 대화에 저장된 가장 최근 이미지가 대신 전달되고, 이전 턴의 문서 파일은 전달되지 않습니다 — '
    + '실제로 전달된 것은 결과의 attachments 로 확인하세요. '
    + '즉시 말로 답할 수 있는 질문에는 사용하지 마세요.';

/**
 * 시간·횟수가 다해 도구를 끈 턴에 위임 도구만 남겼을 때 넣는 말 — "시간이 초과됐다"고 적으면 모델이 그 말을 사용자에게 옮기고,
 * 짧게 다시 보내라는 없는 해결책을 지어낸다(운영 2026-12-26 — 채팅에서는 어떤 길이로 보내도 파일이 나오지 않는다).
 */
export const CLOSING_HANDOFF_NUDGE = '이 답변에서 정보를 더 모으는 단계는 끝났고, 지금 쓸 수 있는 도구는 delegate_agent_task 하나입니다. '
    + '사용자가 파일(pptx·xlsx·docx·pdf·csv 등)을 만들어 달라고 했다면 그 파일은 이 답변 안에서 만들 수 없습니다 — 답변을 쓰지 말고 '
    + 'delegate_agent_task 를 불러 맡기세요. goal 에는 사용자가 정한 조건을 빠짐없이 옮기고, 첨부 파일이 있으면 파일명을 적습니다. '
    + '파일을 만드는 요청이 아니면 지금까지 모은 정보로 답변을 완성하고, 확인하지 못한 것은 확인하지 못했다고 밝히세요. '
    + '"시간이 초과됐다"거나 "짧게 다시 보내 달라"고 답하지 마세요.';

/** 위임 결과의 note 에 잇는 말 — 대화에 연결된 자료를 함께 넘겼을 때 */
export const DELEGATE_TURN_CONTEXT_NOTE = ' 이 대화에 연결된 자료에서 목표로 찾은 근거와 안내도 함께 넘겼습니다.';

/** 작업에 넘긴 첨부의 출처 — 이번 턴 / 같은 대화의 이전 사용자 메시지 / 없음 */
export type DelegateAttachmentSource = 'current_turn' | 'previous_message' | 'none';

/** 이전 메시지를 모델이 알아볼 단서 — 대화 기록의 그 메시지와 맞춰 볼 수 있게 */
export interface DelegateAttachmentMessageRef {
    id: number;
    /** ISO 시각 — 없으면 뺀다 */
    sentAt?: string;
    /** 그 메시지 본문 앞부분(공백 정리) */
    excerpt: string;
}

const describeMessage = (m: DelegateAttachmentMessageRef): string =>
    `#${m.id}${m.sentAt ? ` · ${m.sentAt}` : ''}${m.excerpt ? ` "${m.excerpt}"` : ''}`;

const PRIOR_FILES_NOT_KEPT = '이전 턴의 문서 파일은 서버에 원본이 남지 않아 넘기지 못합니다';

/**
 * 도구 결과의 attachments.note — 넘긴 첨부 수·이름·출처, 또는 넘길 것이 없다는 사실.
 * names 는 작업 공간 uploads/ 아래 이름(파일은 원래 이름, 이미지는 image_N.<확장자>).
 * unreadable 은 저장돼 있었지만 읽지 못해 빠진 이미지 수(이전 메시지에서 찾은 경우).
 */
export function getDelegateAttachmentsNote(r: {
    source: DelegateAttachmentSource;
    names: readonly string[];
    fromMessage?: DelegateAttachmentMessageRef;
    unreadable?: number;
}): string {
    const unreadable = r.unreadable ?? 0;
    if (r.source === 'current_turn') {
        return `이번 턴 첨부 ${r.names.length}개를 작업 공간 uploads/ 에 넘겼습니다: ${r.names.join(', ')}.`;
    }
    if (r.source === 'previous_message' && r.fromMessage) {
        return `이번 턴에는 첨부가 없어, 이 대화의 이전 메시지(${describeMessage(r.fromMessage)})에 붙었던 이미지 ${r.names.length}장을 `
            + `작업 공간 uploads/ 에 넘겼습니다: ${r.names.join(', ')}.`
            + (unreadable > 0 ? ` 그 메시지의 저장 이미지 중 ${unreadable}장은 읽지 못해 빠졌습니다.` : '')
            + ` ${PRIOR_FILES_NOT_KEPT} — 작업에 그 파일이 필요하면 사용자에게 다시 첨부해 달라고 하세요.`;
    }
    return '넘길 첨부가 없습니다 — 작업은 파일 없이 시작합니다.'
        + (r.fromMessage && unreadable > 0
            ? ` 이전 메시지(${describeMessage(r.fromMessage)})의 저장 이미지 ${unreadable}장은 읽지 못해 넘기지 못했습니다.`
            : '')
        + ` ${PRIOR_FILES_NOT_KEPT}. 작업에 파일이 필요하면 사용자에게 그렇게 알리고 다시 첨부해 달라고 하세요.`;
}
