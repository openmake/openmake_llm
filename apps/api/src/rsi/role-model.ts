/**
 * RSI 가 부르는 역할의 모델 — 제안·합치기는 'agent', 루브릭·비평·검토·이슈와 평가의 결과 예측은 'judge'.
 *
 * 서버 전체 배정만 본다: 관리자 화면(DB) → 환경변수(OMK_AGENT_MODEL·OMK_JUDGE_MODEL) → 기본 모델. 에이전트 작업의 역할과 같은 순서(services/model-role-resolver)이되,
 * 사용자가 자기 것으로 고른 모델은 보지 않는다 — RSI 는 서버의 일이다.
 * 배정한 외부 모델을 쓸 수 없으면(서버 공용 키가 없거나 꺼졌거나 한도를 넘었거나) 기본 모델로 내려가지 않고 던진다 —
 * 기록에 적은 모델과 실제로 답한 모델이 달라지고, 제안한 모델이 제 글을 비평하게 될 수 있다.
 *
 * @module rsi/role-model
 */
import type { Pool } from 'pg';
import { isExternalFullId, toLocalModelTag } from '../config/model-roles';
import { GlobalModelRolesRepository } from '../data/repositories/global-model-roles-repo';
import { ServerExternalKeysRepository } from '../data/repositories/server-external-keys-repo';
import { createClient, type LLMClient } from '../llm';
import type { LLMConfig } from '../llm/types';
import { assignedGlobalModel, resolveRoleClient } from '../services/model-role-resolver';

export type RsiRole = 'agent' | 'judge';

/** 이 역할에 배정된 모델의 이름 — 로컬 모델은 태그, 외부 모델은 `제공자:모델`. 배정도 기본 모델도 없으면 빈 문자열 */
export async function roleModel(pool: Pool, role: RsiRole): Promise<string> {
    const assigned = await assignedGlobalModel(role, new GlobalModelRolesRepository(pool));
    return toLocalModelTag(assigned) ?? assigned;
}

/** 비평할 모델이 배정돼 있는가 */
export const criticAssigned = async (pool: Pool): Promise<boolean> => (await roleModel(pool, 'judge')) !== '';

/** 제안기와 비평가가 다른 모델로 풀리는가 — 같으면 사이클을 돌리지 않는다(rsi/cycle 의 cycleBlockedBy) */
export async function criticIsIndependent(pool: Pool): Promise<boolean> {
    const [critic, proposer] = await Promise.all([roleModel(pool, 'judge'), roleModel(pool, 'agent')]);
    return critic !== proposer;
}

/** 이 모델을 부를 클라이언트. 외부 모델은 서버 공용 키로 부르고, 쓸 수 없으면 던진다 */
export async function roleClient(pool: Pool, role: RsiRole, model: string, config: Pick<LLMConfig, 'timeout' | 'maxRetries' | 'costContext' | 'onUsage'>): Promise<LLMClient> {
    if (!isExternalFullId(model)) return createClient({ ...config, model });
    const resolved = await resolveRoleClient(role, { serverKeysRepo: new ServerExternalKeysRepository(pool), globalRolesRepo: new GlobalModelRolesRepository(pool) });
    if (resolved.fullId !== model) throw new Error(`'${role}' 역할에 배정한 외부 모델 '${model}' 을 쓸 수 없습니다 — ${resolved.degraded ?? '그사이 배정이 바뀌었습니다'}`);
    // 사용량을 서버 키의 한도에 더하는 훅(onUsage)은 그대로 둔다
    return resolved.client.derive({ timeout: config.timeout, maxRetries: config.maxRetries, costContext: config.costContext });
}
