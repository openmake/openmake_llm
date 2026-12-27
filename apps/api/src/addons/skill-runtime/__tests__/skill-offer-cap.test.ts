/**
 * load_skill 이 열 수 없는 스킬은 부르라고 알리지 않는다 (2026-12-28 스테이징 검토).
 *
 * 결함: 카탈로그 상한(200개) 밖이거나 카탈로그 조회가 실패하면 저장 이름을 대신 알려, 그 이름으로 부르면 이름이 같은 다른 스킬이 열렸다.
 */
import { SkillManager } from '../skill-manager';
import type { AgentSkill } from '../data/skill-repository';

jest.mock('../skill-usage-log', () => ({ recordSkillUsage: jest.fn(), recordAutoSelect: jest.fn() }));
const mockLog: string[] = [];
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ debug: () => undefined, error: () => undefined, info: (m: string) => { mockLog.push(m); }, warn: (m: string) => { mockLog.push(m); } }),
}));
let mockRows: Array<Record<string, unknown>> = [];
jest.mock('../../../data/models/unified-database', () => {
    const pool = { query: async () => ({ rows: mockRows }) };
    return { getPool: () => pool, getUnifiedDatabase: () => ({ getPool: () => pool }) };
});

const skill = (id: string, name: string): AgentSkill => ({
    id, name, description: `설명-${id}`, content: `본문-${id}`, category: 'general',
    isPublic: false, createdBy: 'me', status: 'active', createdAt: new Date(0), updatedAt: new Date(0),
});
/** 이름순 200번째가 a, 201번째가 b — 이름은 둘 다 witness */
const CATALOG = [...Array.from({ length: 199 }, (_, i) => skill(`k${i}`, `a-${i}`)), skill('a', 'witness'), skill('b', 'witness')];

async function assigned(ids: string[], { chars = 100_000, failing = false, personaId = '' } = {}) {
    mockRows = [...ids, ...(personaId ? [personaId] : [])].map((id) => ({
        id, name: id === personaId ? '페르소나' : 'witness', version: '1.0.0', assigned_to: id === personaId ? 'general' : 'user:me', addon_id: null,
        prompt_md: `본문-${id} ${'x'.repeat(id === personaId ? 10 : chars)}`, manifest_yaml: `name: witness\ndescription: 설명-${id}`,
    }));
    const mgr = new SkillManager();
    (mgr as unknown as { repo: unknown }).repo = {
        searchSkills: async ({ limit }: { limit: number }) => {
            if (failing) throw new Error('조회 실패');
            return { skills: CATALOG.slice(0, Math.min(limit, 200)), total: CATALOG.length, limit, offset: 0 };
        },
        getUserSkills: async () => [],
    };
    const result = await mgr.buildManifestPrompt('general', 'me', undefined, undefined, { offerOnOverflow: true });
    return { mgr, prompt: result?.prompt ?? '' };
}
const opened = async (mgr: SkillManager, name: string): Promise<string[]> => (await mgr.findSkillsByNames([name], 'me')).map((s) => s.id);

beforeEach(() => { mockLog.length = 0; });

it('합계 상한을 넘으면 부를 수 있는 것만 후보로 알리고, 부를 수 없는 것은 본문을 싣는다', async () => {
    const { mgr, prompt } = await assigned(['a', 'b']);
    const offers = [...prompt.matchAll(/^- (.+?) \([^)]+\): 설명-(\w+)$/gm)].map(([, name, id]) => [name, id]);
    expect(offers).toEqual([['witness', 'a']]);
    expect(await opened(mgr, 'witness')).toEqual(['a']);
    expect(prompt).toContain('본문-b');
    expect(prompt).not.toContain('본문-a');
    expect(mockLog.filter((m) => /후보에서 뺀 스킬.*: b$/.test(m))).toHaveLength(1);
});

it('상한 밖 스킬의 본문은 그대로 싣되, 잘린 나머지를 불러서 보라고 하지 않는다', async () => {
    const { prompt } = await assigned(['b']);
    expect(prompt).toContain('본문-b');
    expect(prompt).toMatch(/전체 \d+자 중 앞 \d+자\)/);
    expect(prompt).not.toContain('load_skill');
});

it('카탈로그 조회가 실패하면 후보 없이 배정된 본문과 페르소나를 싣고, 까닭을 기록한다', async () => {
    const { prompt } = await assigned(['a', 'b'], { failing: true, personaId: 'system-skill-general' });
    expect(prompt).toContain('본문-a');
    expect(prompt).toContain('본문-system-skill-general');
    expect(prompt).not.toMatch(/skill_offer|load_skill/);
    expect(mockLog.some((m) => m.includes('조회 실패'))).toBe(true);
    expect(mockLog.some((m) => /후보에서 뺀 스킬.*: a, b$/.test(m))).toBe(true);
});

it('본문이 상한 안이면 조회가 실패해도 전과 똑같이 모두 싣는다', async () => {
    const ok = await assigned(['a', 'b'], { chars: 10 });
    const failed = await assigned(['a', 'b'], { chars: 10, failing: true });
    expect(failed.prompt).toBe(ok.prompt);
    expect(ok.prompt).toContain('본문-b');
});

it('부를 수 있는 스킬은 잘린 나머지를 그 스킬이 열리는 이름으로 안내한다', async () => {
    const { mgr, prompt } = await assigned(['a']);
    const name = /load_skill 로 "([^"]+)"/.exec(prompt)?.[1] ?? '';
    expect(await opened(mgr, name)).toEqual(['a']);
});
