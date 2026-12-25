/**
 * 모델군 — 지금 역할에 배정된 모델을 설정에서 읽고, 평가 프로세스 안에서만 실행 모델을 바꾼다.
 *
 * 배정은 바뀐다. 한 모델에서 좋아진 지침이 다음에 배정된 모델에서도 좋은지 모르면, 배정을 바꾼 날 지침이 해가 될 수 있다.
 *
 * @module evaluation/rsi/model-group
 */
import { getModelForRole, isExternalFullId, toLocalModelTag, type ModelRole } from '../../config/model-roles';
import { ROLE_SLOT } from '../../config/model-slots';
import { GlobalModelRolesRepository } from '../../data/repositories/global-model-roles-repo';
import type { AssignedModelRow } from '../../data/repositories/model-assignments-repo';
import { UserModelRolesRepository } from '../../data/repositories/user-model-roles-repo';
import { clearGlobalRolesCache } from '../../services/model-role-resolver';

/** 작업을 직접 수행하는 역할 — 판정·검토·요약·계획처럼 한 번 묻고 끝나는 역할의 모델에는 지침이 들어가지 않는다 */
export const TASK_ROLES = ['agent', 'chat', 'research', 'spawn'] as const satisfies readonly ModelRole[];

export interface AssignedModel {
    /** 평가 기록이 쓰는 이름(rsi_evaluations.model_id) — provider 앞머리가 없다 */
    modelId: string;
    /** 배정에 적힌 이름 */
    fullId: string;
    roles: ModelRole[];
    /** 서버 전체 배정인가 — 아니면 일부 사용자만 고른 모델이라 그 사람의 키 없이는 재지 못할 수 있다 */
    systemWide: boolean;
}

export interface AssignmentReader { listAssignedModels(slots: readonly string[]): Promise<AssignedModelRow[]> }

/** PURE: 배정에 적힌 이름 → 평가 기록이 쓰는 이름 */
export const toModelId = (fullId: string): string => toLocalModelTag(fullId) ?? fullId.slice(fullId.indexOf(':') + 1);

/** 작업 역할에 배정된 모델 — DB 배정을 먼저 보고, 서버 전체 배정이 없는 역할은 환경변수의 값을 쓴다(services/model-role-resolver 와 같은 순서) */
export async function readAssignedModels(reader: AssignmentReader): Promise<AssignedModel[]> {
    const roleOf = new Map(TASK_ROLES.map((role) => [ROLE_SLOT[role], role]));
    const rows = await reader.listAssignedModels([...roleOf.keys()]);
    const entries = rows.map((r) => ({ role: roleOf.get(r.slot)!, fullId: r.fullId, systemWide: r.systemWide }));
    for (const role of TASK_ROLES) {
        const fallback = getModelForRole(role);
        if (fallback && !entries.some((e) => e.role === role && e.systemWide)) entries.push({ role, fullId: fallback, systemWide: true });
    }
    const models = new Map<string, AssignedModel>();
    for (const { role, fullId, systemWide } of entries) {
        const modelId = toModelId(fullId);
        const seen = models.get(modelId) ?? { modelId, fullId, roles: [], systemWide: false };
        models.set(modelId, {
            ...seen, fullId: systemWide ? fullId : seen.fullId, systemWide: seen.systemWide || systemWide,
            roles: TASK_ROLES.filter((r) => r === role || seen.roles.includes(r)),
        });
    }
    return [...models.values()].sort((a, b) => (a.modelId < b.modelId ? -1 : 1));
}

/** 채팅 평가는 서버의 모델 게이트웨이로만 부른다 — 외부 provider 모델은 에이전트 작업만 잴 수 있다 */
export const canRunChat = (model: Pick<AssignedModel, 'fullId'>): boolean => !isExternalFullId(model.fullId);

/**
 * 이 프로세스의 에이전트 작업이 부를 모델을 정한다. 배정 표는 고치지 않으므로 같은 DB 를 쓰는 서버에는 영향이 없다.
 * 외부 모델은 실행 계정의 키, 서버 공용 키 순서로 찾고, 둘 다 없으면 기본 모델로 내려간다 — 다른 모델이 답한 짝은 쌍 평가가 뺀다.
 */
export function pinAgentModel(fullId: string): () => void {
    const original = { user: UserModelRolesRepository.prototype.getRoleModel, global: GlobalModelRolesRepository.prototype.list };
    UserModelRolesRepository.prototype.getRoleModel = function (this: UserModelRolesRepository, userId, role) {
        return role === 'agent' ? Promise.resolve(fullId) : original.user.call(this, userId, role);
    };
    GlobalModelRolesRepository.prototype.list = async function (this: GlobalModelRolesRepository) {
        const rows = (await original.global.call(this)).filter((r) => r.role !== 'agent');
        return [...rows, { role: 'agent', fullModelId: fullId, updatedAt: new Date(0) }];
    };
    // 바꾸기 전에 읽어 둔 배정이 남아 있으면 이 모델이 아니라 그것이 쓰인다
    clearGlobalRolesCache();
    return () => {
        clearGlobalRolesCache();
        UserModelRolesRepository.prototype.getRoleModel = original.user;
        GlobalModelRolesRepository.prototype.list = original.global;
    };
}
