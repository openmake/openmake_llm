/**
 * 위임이 확정된 턴 — 문서 파일(pptx·xlsx·docx·pdf·csv)을 만들어 달라는 요청은 모델의 선택에 맡기지 않고 에이전트 작업으로 보낸다.
 *
 * 채팅 모델에게 위임 도구를 보이기만 하면 생각만 하다 끝나는 턴이 나왔다(본문 0자·도구 0회). 설치 턴(install-intent)과 같은 방식으로
 * 서버가 정해진 호출을 먼저 실행한다. 할 일이 정해졌으므로 사전 웹 검색(ws-chat-handler)과 오케스트레이터(message-pipeline)도 건너뛴다.
 * 판정은 웹소켓 처리부가 한 번 하고 결과(TurnDelegation)를 요청에 실어 보낸다 — 뒤 단계는 그 값만 본다. 작업 카드를 그리는 웹 채팅이 아니면
 * (API 키 호출자·iOS·REST) 확정하지 않는다: 정해진 안내와 카드가 닿지 않는다.
 * 확정했는데 맡기지 못하면(도구를 못 쓰는 모델·작업 생성 실패) DelegationNotMadeError 로 알리고, message-pipeline 이 미룬 사전 작업까지 하고
 * 일반 경로로 답한다.
 * 웹소켓 처리부가 읽으므로 작업 서비스를 불러오는 모듈(orchestration-dispatch 등)을 가져오지 않는다.
 *
 * @module services/chat-service/confirmed-delegation
 */
import { isFileDeliverableRequest } from '@openmake/config';
import { isArtifactIntentTurn } from './artifact-intent-turn';
import { detectInstallIntent, installTalkOf } from './install-intent';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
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

/** 요청에 실어 보내는 확정 — 판정과, 맡기지 못했을 때 할 일 */
export interface TurnDelegation extends ConfirmedDelegation {
    /** 사용자가 웹 검색을 켠 턴인가 — 이 턴은 검색하지 않으므로 답변이 그 사실을 알린다 */
    webSearchOn: boolean;
    /** 미뤄 둔 사전 작업(주소 읽기·웹 검색)을 지금 하고, 요청에 덮어 쓸 값을 돌려준다 */
    prepare(): Promise<Pick<ChatMessageRequest, 'webSearchContext' | 'fileContext' | 'injectedSearchResultUrls' | 'preSearch' | 'sourceNumberBase'>>;
}

/** 확정한 위임을 하지 못했다 — 사용자에게 나간 글은 아직 없다. thinkingCut: 추론만 이어져 끊은 턴이면 다시 답할 때 추론을 끈다 */
export class DelegationNotMadeError extends Error {
    constructor(reason: string, readonly thinkingCut = false) {
        super(`확정한 위임을 하지 못했다: ${reason}`);
        this.name = 'DelegationNotMadeError';
    }
}

export type ConfirmedDelegationInput = Pick<ChatMessageRequest,
    'taskCards' | 'message' | 'originalMessage' | 'userId' | 'artifactMode' | 'imageMode' | 'modes' | 'enabledTools' | 'history' | 'attachments' | 'contextRefs'>;

/** 서버가 바로 맡길 때 쓰는 목표 — 사용자가 친 글 그대로다 */
export const typedGoalOf = (req: Pick<ChatMessageRequest, 'message' | 'originalMessage'>): string => (req.originalMessage ?? req.message ?? '').trim();

/** 맡기는 목표가 사용자가 친 글 그대로인가 — 확정한 위임이어도 모델이 목표를 썼으면 아니다(앞 턴에서 읽은 글이 목표를 빚었을 수 있다) */
export const isTypedGoal = (req: Pick<ChatMessageRequest, 'message' | 'originalMessage' | 'delegation'>, goal: unknown): boolean =>
    req.delegation?.goalFrom === 'message' && goal === typedGoalOf(req);

/** 이 턴의 위임이 확정됐는가 — 아니면 null(종전대로 모델이 고른다) */
export function confirmedDelegationOf(req: ConfirmedDelegationInput): ConfirmedDelegation | null {
    const said = typedGoalOf(req);
    if (req.taskCards !== true || !getTaskSandboxConfig().enabled) return null; // 카드를 못 그리는 클라이언트·파일을 만들 샌드박스가 없는 서버
    const hasAttachment = !!(req.attachments?.files?.length || req.attachments?.images?.length); // 작업에 실제로 넘길 것(turn-attachments)만
    if (!req.userId || req.userId === 'guest' || !isFileDeliverableRequest(said, { hasAttachment })) return null;
    // 사용자가 다른 길을 직접 골랐다 — 위임 도구를 껐거나("채팅으로 다시 보내기"), 모드·스킬(`/이름`)을 켰다
    if (req.enabledTools?.[DELEGATE_AGENT_TASK_TOOL_NAME] === false) return null;
    if (req.imageMode === true || Object.values(req.modes ?? {}).some(Boolean)) return null;
    if ((req.message ?? '').trim() !== said) return null;
    // 아티팩트·보고서 의도가 위임보다 먼저다(external-tool-plan 의 노출 규칙과 같다). 설치 요청은 설치 턴이 맡는다.
    if (isArtifactIntentTurn(req) || detectInstallIntent(req.message, installTalkOf(req.history)).calls.length > 0) return null;
    const pointsElsewhere = Object.keys(req.contextRefs ?? {}).length > 0 || (!hasAttachment && (req.history?.length ?? 0) > 0);
    return { goalFrom: pointsElsewhere ? 'model' : 'message' };
}
