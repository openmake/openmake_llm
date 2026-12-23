/**
 * 스킬 권한 — 조회(canViewSkill·assertAgentSkillsReadable)와 본문 변경/삭제(assertSkillMutationAllowed).
 *
 * 변경: 사용자 스킬은 소유자 또는 관리자, 시스템 스킬(createdBy NULL)은 관리자만.
 * skill_manifests.prompt_md 가 전 사용자 시스템 프롬프트 주입의 SoT 라 시스템 스킬 본문 변경은
 * 저장형 프롬프트 인젝션과 같다. (2026-09-02 보안 리뷰 H1: 종전엔 아무 인증 사용자가 통과했다)
 */
import { assertResourceOwnerOrAdmin } from '../../../auth/ownership';
import { canAccess } from '../../../runtime-ports/resource-access';
import { AuthorizationError } from '../../../utils/error-handler';

interface SkillActor { userId: string; userRole: string }

/** 개인 배정의 agent_id 접두사(`user:<id>`) — 산업 에이전트 id 와 같은 열을 쓴다 */
const PERSONAL_AGENT_PREFIX = 'user:';

/**
 * 볼 수 있는 스킬인가 — 공개·시스템(createdBy 없음)·본인 소유(본인이 설치한 확장의 스킬 포함)·관리자.
 * 스킬 조회(getSkillById)는 id 만으로 읽으므로, 본문이 응답이나 프롬프트로 나가는 길은 이 판정을 거친다(보안 점검 A1-3).
 */
export function canViewSkill(skill: { createdBy?: string | null; isPublic?: boolean }, actor: SkillActor): boolean {
    return !skill.createdBy || skill.isPublic === true || canAccess('generic', 'read', { ownerId: skill.createdBy }, { userId: actor.userId, role: actor.userRole });
}

/** 에이전트 배정 목록의 조회 권한 — 다른 사람의 개인 배정(`user:<id>`)은 관리자만 본다. 그 밖의 에이전트는 공용이다. */
export function assertAgentSkillsReadable(agentId: string, actor: SkillActor): void {
    if (agentId.startsWith(PERSONAL_AGENT_PREFIX)) {
        assertResourceOwnerOrAdmin(agentId.slice(PERSONAL_AGENT_PREFIX.length), actor.userId, actor.userRole);
    }
}

export function assertSkillMutationAllowed(createdBy: string | null | undefined, actor: SkillActor): void {
    if (createdBy) {
        assertResourceOwnerOrAdmin(createdBy, actor.userId, actor.userRole);
        return;
    }
    if (actor.userRole !== 'admin') {
        throw new AuthorizationError('시스템 스킬 변경은 관리자만 가능합니다');
    }
}
