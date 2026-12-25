/**
 * RSI 가 부르는 모델 — 관리자 화면에서 배정한 것(DB)이 환경변수보다 먼저이고, 배정한 외부 모델을 쓸 수 없으면 다른 모델로 바꾸지 않는다.
 */
import type { Pool } from 'pg';
import { GlobalModelRolesRepository } from '../../data/repositories/global-model-roles-repo';
import * as llm from '../../llm';
import * as resolver from '../../services/model-role-resolver';
import { createRsiCall } from '../llm-json';
import { criticAssigned, criticIsIndependent, roleModel } from '../role-model';

const pool = {} as Pool;
const LIMITS = { MAX_OUTPUT_TOKENS: 10, TEMPERATURE: 0, TIMEOUT_MS: 5_000, MAX_RETRIES: 0 };
const ENV = ['OMK_JUDGE_MODEL', 'OMK_AGENT_MODEL', 'LLM_DEFAULT_MODEL'];
const before = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const assigned: Record<string, string> = {};
const list = jest.spyOn(GlobalModelRolesRepository.prototype, 'list')
    .mockImplementation(async () => Object.entries(assigned).map(([role, fullModelId]) => ({ role: role as 'judge', fullModelId, updatedAt: new Date(0) })));

beforeEach(() => {
    for (const k of ENV) delete process.env[k];
    for (const k of Object.keys(assigned)) delete assigned[k];
    resolver.clearGlobalRolesCache();
});
afterAll(() => {
    for (const k of ENV) if (before[k] === undefined) delete process.env[k]; else process.env[k] = before[k];
    list.mockRestore();
    resolver.clearGlobalRolesCache();
});

const send = (model: string) => createRsiCall({ pool, role: 'judge', model, feature: 'rsi_test', format: 'json', limits: LIMITS })({ system: 's', user: 'u' });

describe('배정을 읽는 순서', () => {
    it('관리자 화면에서 배정한 것 → 역할의 환경변수 → 기본 모델', async () => {
        expect([await roleModel(pool, 'judge'), await criticAssigned(pool)]).toEqual(['', false]);
        process.env.LLM_DEFAULT_MODEL = 'base';
        expect(await roleModel(pool, 'judge')).toBe('base');
        process.env.OMK_JUDGE_MODEL = 'from-env';
        expect(await roleModel(pool, 'judge')).toBe('from-env');
        assigned.judge = 'from-screen';
        resolver.clearGlobalRolesCache();
        expect([await roleModel(pool, 'judge'), await roleModel(pool, 'agent'), await criticAssigned(pool)]).toEqual(['from-screen', 'base', true]);
    });

    it('화면에서 비평 모델만 바꿔 배정해도 제안기와 다른 모델로 본다. 같은 로컬 모델은 적는 법이 달라도 같다', async () => {
        process.env.LLM_DEFAULT_MODEL = 'base';
        expect(await criticIsIndependent(pool)).toBe(false);
        assigned.judge = 'local-llm:base';
        resolver.clearGlobalRolesCache();
        expect(await criticIsIndependent(pool)).toBe(false);
        assigned.judge = 'local-llm:critic';
        resolver.clearGlobalRolesCache();
        expect([await criticIsIndependent(pool), await roleModel(pool, 'judge')]).toEqual([true, 'critic']);
    });
});

describe('부르기', () => {
    const chat = jest.fn(async () => ({ role: 'assistant' as const, content: '{}', metrics: { prompt_tokens: 30, completion_tokens: 4 } }));
    const createClient = jest.spyOn(llm, 'createClient');
    const resolve = jest.spyOn(resolver, 'resolveRoleClient');
    beforeEach(() => { chat.mockClear(); createClient.mockReset().mockReturnValue({ chat } as never); resolve.mockReset(); });
    afterAll(() => { createClient.mockRestore(); resolve.mockRestore(); });

    it('로컬 모델은 그 태그로 바로 부른다', async () => {
        await expect(send('critic')).resolves.toEqual({ content: '{}', tokens: 34 });
        expect(createClient).toHaveBeenCalledWith(expect.objectContaining({ model: 'critic', timeout: 5_000, maxRetries: 0, costContext: { feature: 'rsi_test' } }));
        expect(resolve).not.toHaveBeenCalled();
    });

    it('외부 모델은 서버 공용 키의 클라이언트로 부르고, 키의 사용량 훅을 덮지 않으며, 답에 실린 사용량으로 토큰을 센다', async () => {
        const derive = jest.fn(() => ({ chat }));
        resolve.mockResolvedValue({ client: { derive }, fullId: 'openrouter:vendor/critic' } as never);
        await expect(send('openrouter:vendor/critic')).resolves.toEqual({ content: '{}', tokens: 34 });
        expect(derive).toHaveBeenCalledWith({ timeout: 5_000, maxRetries: 0, costContext: { feature: 'rsi_test' } });
        // 사용자 한 명의 배정이나 키는 넘기지 않는다
        expect(Object.keys(resolve.mock.calls[0][1] ?? {}).sort()).toEqual(['globalRolesRepo', 'serverKeysRepo']);
        expect(createClient).not.toHaveBeenCalled();
    });

    it('배정한 외부 모델을 쓸 수 없으면 기본 모델로 내려가지 않고 던진다', async () => {
        const derive = jest.fn(() => ({ chat }));
        resolve.mockResolvedValue({ client: { derive }, fullId: 'local-llm:base', degraded: "'openrouter' 서버 키가 꺼져 있습니다" } as never);
        await expect(send('openrouter:vendor/critic')).rejects.toThrow('서버 키가 꺼져 있습니다');
        expect(chat).not.toHaveBeenCalled();
    });
});
