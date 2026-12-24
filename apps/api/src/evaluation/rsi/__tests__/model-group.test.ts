/** 모델군 — 배정을 읽는 순서, 이 프로세스 안에서만 바꾸는 실행 모델. */
import type { Pool } from 'pg';
import { GlobalModelRolesRepository } from '../../../data/repositories/global-model-roles-repo';
import type { AssignedModelRow } from '../../../data/repositories/model-assignments-repo';
import { UserModelRolesRepository } from '../../../data/repositories/user-model-roles-repo';
import { canRunChat, pinAgentModel, readAssignedModels } from '../model-group';

const ENV_KEYS = ['LLM_DEFAULT_MODEL', 'OMK_AGENT_MODEL', 'OMK_CHAT_MODEL', 'OMK_RESEARCH_MODEL', 'OMK_SPAWN_MODEL', 'OMK_JUDGE_MODEL'];
const reader = (rows: AssignedModelRow[]) => ({ listAssignedModels: jest.fn(async () => rows) });

describe('배정된 모델 읽기', () => {
    const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    beforeEach(() => { for (const k of ENV_KEYS) delete process.env[k]; });
    afterAll(() => { for (const k of ENV_KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; });

    test('서버 전체 배정이 없는 역할만 환경변수의 모델을 쓴다', async () => {
        process.env.LLM_DEFAULT_MODEL = 'base';
        process.env.OMK_SPAWN_MODEL = 'small';
        process.env.OMK_JUDGE_MODEL = 'judge-only';
        const r = reader([{ slot: 'agent', fullId: 'openrouter:vendor/big', systemWide: true }]);
        expect(await readAssignedModels(r)).toEqual([
            { modelId: 'base', fullId: 'base', roles: ['chat', 'research'], systemWide: true },
            { modelId: 'small', fullId: 'small', roles: ['spawn'], systemWide: true },
            { modelId: 'vendor/big', fullId: 'openrouter:vendor/big', roles: ['agent'], systemWide: true },
        ]);
        // 판정·요약 같은 역할의 슬롯은 묻지도 않는다
        expect(r.listAssignedModels).toHaveBeenCalledWith(['agent', 'chat', 'reasoning', 'spawn']);
    });

    test('일부 사용자만 고른 모델은 따로 표시하고, 서버 전체 배정과 겹치면 한 모델로 센다', async () => {
        process.env.LLM_DEFAULT_MODEL = 'base';
        const models = await readAssignedModels(reader([
            { slot: 'agent', fullId: 'local-llm:base', systemWide: false }, { slot: 'agent', fullId: 'openrouter:mine', systemWide: false },
        ]));
        expect(models).toEqual([
            { modelId: 'base', fullId: 'base', roles: ['agent', 'chat', 'research', 'spawn'], systemWide: true },
            { modelId: 'mine', fullId: 'openrouter:mine', roles: ['agent'], systemWide: false },
        ]);
    });

    test('아무 배정도 없으면 빈 목록이다', async () => {
        expect(await readAssignedModels(reader([]))).toEqual([]);
    });

    test('외부 provider 모델은 채팅 케이스를 돌릴 수 없다', () => {
        expect(['base', 'local-llm:base', 'openrouter:big'].map((fullId) => canRunChat({ fullId }))).toEqual([true, true, false]);
    });
});

describe('실행 모델 바꾸기', () => {
    const query = jest.fn(async () => ({
        rows: [{ scope: '__global__', slot: 'agent', full_id: 'assigned', params: null, updated_at: new Date(1) }, { scope: '__global__', slot: 'judge', full_id: 'judge', params: null, updated_at: new Date(1) }], rowCount: 2,
    }));
    const pool = { query } as unknown as Pool;
    const read = async () => ({
        user: await new UserModelRolesRepository(pool).getRoleModel('u', 'agent'),
        judge: await new UserModelRolesRepository(pool).getRoleModel('u', 'judge'),
        global: Object.fromEntries((await new GlobalModelRolesRepository(pool).list()).map((r) => [r.role, r.fullModelId])),
    });

    test('에이전트 역할만 바뀌고 다른 역할은 배정대로이며, 풀면 원래대로 돌아온다', async () => {
        const before = await read();
        const unpin = pinAgentModel('local-llm:other');
        try {
            expect(await read()).toEqual({ user: 'local-llm:other', judge: before.judge, global: { agent: 'local-llm:other', judge: 'judge' } });
        } finally {
            unpin();
        }
        expect(await read()).toEqual(before);
        expect(before.global.agent).toBe('assigned');
        // 배정 표에는 쓰지 않는다
        expect(query.mock.calls.every((c) => /^\s*SELECT/i.test(String((c as unknown[])[0])))).toBe(true);
    });
});
