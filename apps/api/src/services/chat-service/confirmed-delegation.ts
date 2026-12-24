/**
 * 위임이 확정된 턴 — 문서 파일(pptx·xlsx·docx·pdf·csv)을 만들어 달라는 요청은 모델의 선택에 맡기지 않고 에이전트 작업으로 보낸다.
 *
 * 채팅 모델에게 위임 도구를 보이기만 하면 생각만 하다 끝나는 턴이 나왔다(본문 0자·도구 0회). 설치 턴(install-intent)과 같은 방식으로
 * 서버가 정해진 호출을 먼저 실행한다. 할 일이 정해졌으므로 사전 웹 검색(ws-chat-handler)과 오케스트레이터(message-pipeline)도 건너뛴다.
 * 웹소켓 처리부도 읽으므로 작업 서비스를 불러오는 모듈(orchestration-dispatch 등)을 가져오지 않는다.
 * 네 곳(사전 검색·작업 제안·오케스트레이터·도구 계획)이 같은 요청에서 같은 답을 얻도록 요청 필드만 본다.
 *
 * @module services/chat-service/confirmed-delegation
 */
import { isFileDeliverableRequest } from '@openmake/config';
import { isArtifactIntentTurn } from './artifact-intent-turn';
import { detectInstallIntent, installTalkOf } from './install-intent';
import type { ChatMessageRequest } from '../chat-service-types';

export const DELEGATE_AGENT_TASK_TOOL_NAME = 'delegate_agent_task';

/**
 * goalFrom — 작업 목표를 누가 쓰는가.
 *  - message: 이 메시지만으로 목표가 된다(첫 메시지이거나 이번 턴에 첨부가 있다) — 모델을 부르지 않고 바로 위임한다.
 *  - model: "위 내용을 엑셀로" 처럼 앞 대화나 고정한 자료를 가리킬 수 있다. 작업은 대화를 보지 못하므로 모델이 목표를 쓰게 하고 도구만 강제한다.
 */
export interface ConfirmedDelegation {
    goalFrom: 'message' | 'model';
}

export type ConfirmedDelegationInput = Pick<ChatMessageRequest,
    'message' | 'originalMessage' | 'userId' | 'artifactMode' | 'imageMode' | 'modes' | 'enabledTools' | 'history' | 'attachments' | 'images' | 'contextRefs'>;

/** PURE: 이 턴의 위임이 확정됐는가 — 아니면 null(종전대로 모델이 고른다) */
export function confirmedDelegationOf(req: ConfirmedDelegationInput): ConfirmedDelegation | null {
    const said = (req.originalMessage ?? req.message ?? '').trim();
    if (!req.userId || req.userId === 'guest' || !isFileDeliverableRequest(said)) return null;
    // 사용자가 다른 길을 직접 골랐다 — 위임 도구를 껐거나("채팅으로 다시 보내기"), 모드·스킬(`/이름`)을 켰다
    if (req.enabledTools?.[DELEGATE_AGENT_TASK_TOOL_NAME] === false) return null;
    if (req.imageMode === true || Object.values(req.modes ?? {}).some(Boolean)) return null;
    if ((req.message ?? '').trim() !== said) return null;
    // 아티팩트·보고서 의도가 위임보다 먼저다(external-tool-plan 의 노출 규칙과 같다). 설치 요청은 설치 턴이 맡는다.
    if (isArtifactIntentTurn(req) || detectInstallIntent(req.message, installTalkOf(req.history)).calls.length > 0) return null;
    const hasAttachments = !!(req.attachments?.files?.length || req.attachments?.images?.length || req.images?.length);
    const pointsElsewhere = Object.keys(req.contextRefs ?? {}).length > 0 || (!hasAttachments && (req.history?.length ?? 0) > 0);
    return { goalFrom: pointsElsewhere ? 'model' : 'message' };
}
