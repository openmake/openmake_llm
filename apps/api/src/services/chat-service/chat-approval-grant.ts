/**
 * 채팅 승인 — "이 대화에서 이 서버 계속 허용"(2026-12-21 사용자 결정).
 *
 * 승인은 호출 단위라 외부 서버 하나를 여러 번 부르면 같은 카드가 되풀이된다. 사용자가 카드에서 서버를 믿기로 하면 (대화, 사용자, 서버)
 * 기록을 남기고, 그 대화에서 그 서버의 호출은 다시 묻지 않는다. 도구별 예외 목록이 아니라 사용자가 고른 기록이다.
 *
 * 허용이 거두는 것은 **외부 서버 도구라서 묻는 승인 하나** 다:
 *  - 정책 all(조직 하한 포함)은 외부 서버 도구라서가 아니라 모든 호출을 묻는다 — 선택지를 보이지 않고, 기록이 있어도 묻는다. 정책 none 의 바닥 거절도 그대로다.
 *  - 위험 등급표(TOOL_RISK_OVERRIDES_JSON 포함)가 그 도구를 실행·삭제·네트워크로 올렸거나 다른 바닥에 걸리면 까닭이 하나 더 있는 것이라 묻는다.
 *  - 오염된 문맥(외부 내용을 본 뒤)에서도 거둔다. 그 서버의 첫 결과부터 문맥이 오염되므로 거두지 않으면 두 번째 호출부터 다시 묻게 되고, 카드가
 *    "쓰기를 포함한 모든 도구를 묻지 않고 실행한다" 고 알린 뒤 받은 선택이다. 다른 서버·내장 도구의 오염 판정은 그대로다.
 *  - 실행 게이트(역할·반출·서킷·인자 검사)는 승인과 따로 돌고 여기서 건드리지 않는다. 서브에이전트에 주는 도구도 넓히지 않는다.
 *
 * 같은 서버인지는 이름이 아니라 서버 id 로 본다. 어느 서버로 가는지는 도구 런타임이 실행과 같은 해석으로 알려 준다(resolveCallServer).
 * 서버를 못 찾거나 기록을 읽지 못하면 묻는다(fail-closed).
 *
 * @module services/chat-service/chat-approval-grant
 */
import type { TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import { classifyToolRisk, isThirdPartyTool, policyRequiresApproval } from '../../config/tool-policy';
import { deleteChatApprovalGrant, hasChatApprovalGrant, insertChatApprovalGrant, type ChatApprovalGrantKey } from '../../data/chat-approval-grants';
import { getToolRuntime, type ToolCallServer } from '../../runtime-ports/tool-runtime';
import { auditSecurityEvent } from '../../security/security-audit';
import { createLogger } from '../../utils/logger';
import { approvalFloorReason } from '../task-sandbox/approval-floor';
import { chatApprovalKey, getChatApprovalRegistry } from './chat-approval';

const logger = createLogger('ChatToolApproval');

/** 계속 허용할 수 있는 호출의 대상 — 이 대화의 이 사용자가 이 서버에 대해 */
export interface ChatGrantOffer extends ChatApprovalGrantKey {
    scopeLabel: string;
}

/** 승인을 기다리는 동안만 두는 선택지(approvalId → 대상). 결정 라우트는 클라이언트가 보낸 서버가 아니라 이것을 남긴다. */
const offers = new Map<string, ChatGrantOffer>();

/** 이 호출이 갈 외부 서버 — 아니거나 못 찾으면 null */
export async function callServerOf(userId: string, toolName: string, args: Record<string, unknown>): Promise<ToolCallServer | null> {
    try {
        return (await getToolRuntime().resolveCallServer?.(userId, toolName, args)) ?? null;
    } catch (e) {
        logger.warn(`도구 호출의 서버를 찾지 못했다 — 묻는다: ${toolName} (${e instanceof Error ? e.message : String(e)})`);
        return null;
    }
}

/**
 * PURE: 이 호출을 묻는 까닭이 "외부 서버 도구" 하나뿐인가. 모델이 부른 이름과 실제로 실행될 이름을 둘 다 본다 — 범용 실행기로 감싸면
 * 안쪽 도구의 등급이 보이지 않는다.
 */
export function asksOnlyForThirdParty(policy: TaskSandboxApprovalPolicy, toolName: string, args: Record<string, unknown>, server: ToolCallServer): boolean {
    if (policy !== 'high-risk' || !isThirdPartyTool(server.toolName)) return false;
    return [toolName, server.toolName].every((name) => {
        const floor = approvalFloorReason(name, args);
        return (floor === null || floor === 'third_party_tool') && !policyRequiresApproval(policy, classifyToolRisk(name, args));
    });
}

/** 이 호출에 계속 허용을 쓸 수 있으면 그 대상 — 저장된 대화의 로그인 사용자이고, 묻는 까닭이 외부 서버 도구 하나뿐일 때 */
export function grantOfferFor(p: {
    policy: TaskSandboxApprovalPolicy; sessionId: string | undefined; userId: string; role?: string;
    toolName: string; args: Record<string, unknown>; server: ToolCallServer | null;
}): ChatGrantOffer | null {
    if (!p.server || !p.sessionId || p.role === 'guest' || !asksOnlyForThirdParty(p.policy, p.toolName, p.args, p.server)) return null;
    return { sessionId: p.sessionId, userId: p.userId, scopeKey: p.server.serverId, scopeLabel: p.server.serverName };
}

/** 이 대화에서 이미 계속 허용한 대상인가 — 기록을 읽지 못하면 아니다(묻는다). 호출마다 읽어 취소가 바로 듣는다. */
export async function isGranted(offer: ChatGrantOffer): Promise<boolean> {
    try {
        return await hasChatApprovalGrant(offer);
    } catch (e) {
        logger.warn(`계속 허용 기록을 읽지 못했다 — 묻는다: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
}

/** 카드가 떠 있는 동안 선택지를 연다 */
export function openGrantOffer(approvalId: string, offer: ChatGrantOffer): void {
    offers.set(approvalId, offer);
}

export function closeGrantOffer(approvalId: string): void {
    offers.delete(approvalId);
}

export function hasGrantOffer(approvalId: string): boolean {
    return offers.has(approvalId);
}

/**
 * 승인하면서 그 서버를 이 대화에서 계속 허용한다. 기록을 먼저 남긴다 — 승인하면 도구 루프가 바로 이어져 다음 호출이 기록보다 먼저 판정될 수 있다.
 * 기록에 실패하면 던진다(대기는 그대로라 다시 누르거나 이번만 승인할 수 있다). 그 사이 대기가 끝났으면 방금 남긴 기록을 지우고 false.
 */
export async function approveWithGrant(approvalId: string, actorId: string): Promise<boolean> {
    const offer = offers.get(approvalId);
    if (!offer) return false;
    const created = await insertChatApprovalGrant(offer);
    if (!await getChatApprovalRegistry().approve(approvalId, actorId)) {
        if (created) await deleteChatApprovalGrant(offer);
        return false;
    }
    if (created) auditGrant('security.chat_server_allowed', offer, { approvalId });
    return true;
}

/** 허용을 거둔다 — 다음 호출부터 다시 묻는다. 기록이 없었으면 false. 남의 기록은 userId 조건에 걸려 없는 것과 같다. */
export async function revokeGrant(key: ChatApprovalGrantKey): Promise<boolean> {
    const scopeLabel = await deleteChatApprovalGrant(key);
    if (scopeLabel === null) return false;
    auditGrant('security.chat_server_allow_revoked', { ...key, scopeLabel });
    return true;
}

function auditGrant(action: 'security.chat_server_allowed' | 'security.chat_server_allow_revoked', offer: ChatGrantOffer, extra: Record<string, unknown> = {}): void {
    void auditSecurityEvent({
        action,
        userId: offer.userId,
        resourceType: 'chat',
        resourceId: chatApprovalKey(offer.sessionId),
        details: { serverId: offer.scopeKey, serverName: offer.scopeLabel, ...extra },
    }).catch(() => undefined);
}
