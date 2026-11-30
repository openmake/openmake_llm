/**
 * 설치가 저장하는 Custom Agent — `user_agents` 쓰기. 호출자의 트랜잭션 연결로 나간다.
 *
 * @module install/agent-store
 */
import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { INSTALL_PLAN } from '../config/install';

type Db = Pick<PoolClient, 'query'>;

/** 지운 에이전트가 잡은 이름을 비운다 — UNIQUE(user_id, name) 은 지운 행에도 걸린다 */
const FREED_NAME_SQL = `left(name, ${INSTALL_PLAN.AGENT_NAME_MAX - 20}) || '-removed-' || substr(md5(random()::text), 1, 6)`;

export interface AgentInput {
    extensionId: string;
    userId: string;
    name: string;
    description: string;
    systemPrompt: string;
    /** false 면 사용자가 승인함에서 켠다(사용자 확인 없이 들어온 설치) */
    approved: boolean;
}

export interface LinkedAgent { id: string; name: string; active: boolean; approved: boolean }

/** 비어 있는 이름 — 지운 행이 잡고 있으면 그 행을 비켜 주고, 쓰는 중이면 번호를 붙인다 */
async function claimName(db: Db, userId: string, base: string): Promise<string> {
    for (let n = 1; ; n += 1) {
        const suffix = n === 1 ? '' : `-${n}`;
        const name = `${base.slice(0, INSTALL_PLAN.AGENT_NAME_MAX - suffix.length)}${suffix}`;
        const row = (await db.query<{ id: string; is_active: boolean }>(
            `SELECT id, is_active FROM user_agents WHERE user_id = $1 AND name = $2 FOR UPDATE`, [userId, name],
        )).rows[0];
        if (!row) return name;
        if (row.is_active) continue;
        await db.query(`UPDATE user_agents SET name = ${FREED_NAME_SQL}, updated_at = NOW() WHERE id = $1`, [row.id]);
        return name;
    }
}

export async function lockLinkedAgents(db: Db, extensionId: string): Promise<LinkedAgent[]> {
    const r = await db.query<{ id: string; name: string; is_active: boolean; approval_status: string }>(
        `SELECT id, name, is_active, approval_status FROM user_agents WHERE extension_id = $1 ORDER BY name FOR UPDATE`, [extensionId],
    );
    return r.rows.map((x) => ({ id: x.id, name: x.name, active: x.is_active, approved: x.approval_status === 'approved' }));
}

export async function insertAgent(db: Db, input: AgentInput): Promise<{ id: string; name: string }> {
    const id = randomUUID();
    const name = await claimName(db, input.userId, input.name);
    await db.query(
        `INSERT INTO user_agents (id, user_id, name, description, system_prompt, allowed_tools, allowed_skills, extension_id, approval_status)
         VALUES ($1, $2, $3, $4, $5, '[]'::jsonb, '[]'::jsonb, $6, $7)`,
        [id, input.userId, name, input.description, input.systemPrompt, input.extensionId, input.approved ? 'approved' : 'pending'],
    );
    return { id, name };
}

/** 제자리 교체 — id·이름·사용자가 정한 모델과 도구 범위를 유지한다 */
export async function replaceAgent(db: Db, row: LinkedAgent, input: AgentInput): Promise<{ id: string; name: string }> {
    const name = row.active ? row.name : await claimName(db, input.userId, input.name);
    await db.query(
        `UPDATE user_agents
            SET name = $2, description = $3, system_prompt = $4, is_active = TRUE, extension_id = $5, approval_status = $6, updated_at = NOW()
          WHERE id = $1`,
        [row.id, name, input.description, input.systemPrompt, input.extensionId, input.approved ? 'approved' : 'pending'],
    );
    return { id: row.id, name };
}

/** 지우고 이름을 비운다. `unlink` 면 확장 링크도 끊는다(새 판에 없거나 선택을 푼 것) — 확장 제거는 기록으로 남긴다 */
export async function archiveAgents(db: Db, ids: readonly string[], opts: { unlink: boolean }): Promise<void> {
    if (ids.length === 0) return;
    await db.query(
        `UPDATE user_agents
            SET is_active = FALSE, name = CASE WHEN is_active THEN ${FREED_NAME_SQL} ELSE name END, updated_at = NOW()${opts.unlink ? ', extension_id = NULL' : ''}
          WHERE id = ANY($1::text[])`,
        [[...ids]],
    );
}
