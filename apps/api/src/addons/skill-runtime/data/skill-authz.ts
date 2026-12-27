/**
 * 스킬 권한 — 조회(canViewSkill·assertAgentSkillsReadable)와 본문 변경/삭제(assertSkillMutationAllowed).
 *
 * 변경: 사용자 스킬은 소유자 또는 관리자, 시스템 스킬(createdBy NULL)은 관리자만.
 * 개인 배정: 배정한 뒤에 비공개로 바뀔 수 있어 읽을 때마다 다시 본다(canAssignPersonally·assignmentVisibleSql).
 * skill_manifests.prompt_md 가 전 사용자 시스템 프롬프트 주입의 SoT 라 시스템 스킬 본문 변경은
 * 저장형 프롬프트 인젝션과 같다. (2026-09-02 보안 리뷰 H1: 종전엔 아무 인증 사용자가 통과했다)
 */
import { assertResourceOwnerOrAdmin } from '../../../auth/ownership';
import { canAccess } from '../../../runtime-ports/resource-access';
import { AuthorizationError } from '../../../utils/error-handler';
import type { AgentSkill } from './skill-repository-types';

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

/**
 * 자기에게 배정해 쓸 수 있는 스킬인가 — 볼 수 있는 것과 같되 **관리자 역할은 보지 않는다**. 관리자가 남의 비공개 스킬을 열어 볼 수는
 * 있어도, 그 본문이 관리자 자신의 모든 대화에 실리면 안 된다(남이 쓴 지침이 관리자 권한의 도구와 만난다).
 */
export function canAssignPersonally(skill: { createdBy?: string | null; isPublic?: boolean }, userId: string): boolean {
    return canViewSkill(skill, { userId, userRole: 'user' });
}

/**
 * 배정에서 시작하는 조회에 거는 조건 — 개인 배정이면 canAssignPersonally 와 같은 규칙을 **지금의** 스킬 행으로 다시 본다.
 * 만든 사람이 공개를 거두면 배정 행은 남고 조회에서만 빠져, 다시 공개하면 되살아난다. 관리자가 에이전트·`__global__` 에 한 배정은 그대로 통과한다.
 * @param a agent_skill_assignments 의 별칭
 * @param s agent_skills 의 별칭
 */
export const assignmentVisibleSql = (a: string, s: string): string =>
    `(${a}.agent_id NOT LIKE '${PERSONAL_AGENT_PREFIX}%' OR ${s}.created_by IS NULL OR ${s}.is_public = TRUE OR ${a}.agent_id = '${PERSONAL_AGENT_PREFIX}' || ${s}.created_by)`;

/** 개인 배정(`user:<id>`)인가 — 아니면 모두가 함께 쓰는 에이전트다 */
export const isPersonalAgent = (agentId: string): boolean => agentId.startsWith(PERSONAL_AGENT_PREFIX);

/** 에이전트 배정 목록의 조회 권한 — 다른 사람의 개인 배정(`user:<id>`)은 관리자만 본다. 그 밖의 에이전트는 공용이다. */
export function assertAgentSkillsReadable(agentId: string, actor: SkillActor): void {
    if (isPersonalAgent(agentId)) {
        assertResourceOwnerOrAdmin(agentId.slice(PERSONAL_AGENT_PREFIX.length), actor.userId, actor.userRole);
    }
}

/**
 * 목록에 싣는 모양 — 남이 만든 스킬이면 어느 플러그인·저장소에서 왔는지를 뺀다(그 사람이 무엇을 설치했는지가 드러난다).
 * 화면은 이 값을 쓰지 않는다. 내 것·시스템 스킬과 관리자에게는 그대로 준다.
 */
export function forViewer(skill: AgentSkill, actor: SkillActor): AgentSkill {
    if (!skill.createdBy || canAccess('generic', 'read', { ownerId: skill.createdBy }, { userId: actor.userId, role: actor.userRole })) return skill;
    return { ...skill, manifestMeta: undefined, sourceRepo: undefined, sourcePath: undefined };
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
