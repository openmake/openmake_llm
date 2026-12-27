/**
 * buildManifestPrompt — 주입 합계 상한 (프롬프트 다이어트, 2026-09-05).
 *
 * 실측: backend-developer 는 배정 4개 합계 30.7K 자(≈9K 토큰)가 매 턴 실렸다.
 * priority 순으로 담다가 SKILL_MANIFEST_INJECT_MAX_CHARS 를 넘으면 나머지를 건너뛰되,
 * 첫 스킬은 상한과 무관하게 항상 주입한다.
 */
import { SkillManager } from '../skill-manager';

jest.mock('../../../config/runtime-limits', () => ({
    ...jest.requireActual('../../../config/runtime-limits'),
    SKILL_MANIFEST_INJECT_MAX_CHARS: 1000,
    SKILL_MANIFEST_PER_SKILL_MAX_CHARS: 700,
}));

const row = (id: string, chars: number) => ({
    id, name: `스킬 ${id}`, version: '1.0.0', assigned_to: 'backend-developer',
    prompt_md: `${id.toUpperCase()}:` + 'x'.repeat(chars),
    manifest_yaml: `name: ${id}\ncategory: technology`,
});

let rows: ReturnType<typeof row>[] = [];
jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ getPool: () => ({ query: async () => ({ rows }) }) }),
}));

function manager(): SkillManager {
    const mgr = new SkillManager();
    (mgr as unknown as { repo: unknown }).repo = {
        getUserSkills: async () => [],
        searchSkills: async () => ({ skills: rows, total: rows.length, limit: 200, offset: 0 }),
    };
    return mgr;
}

describe('buildManifestPrompt — 주입 합계 상한', () => {
    it('상한을 넘는 뒤쪽 스킬은 건너뛰고 skillNames 도 주입분만 남긴다', async () => {
        rows = [row('ecc-a', 600), row('ecc-b', 300), row('ecc-c', 300), row('sys', 50)];
        const out = await manager().buildManifestPrompt('backend-developer', undefined, 'technology');
        expect(out).not.toBeNull();
        // a(600)+b(300)=900 ≤ 1000, c 는 1200 초과로 건너뜀, sys(50) 는 950 이라 담김 (system 이 아닌 'sys' 는 priority 순)
        expect(out!.skillNames).toEqual(['ecc-a', 'ecc-b', 'sys']);
        expect(out!.prompt).toContain('ECC-A:');
        expect(out!.prompt).not.toContain('ECC-C:');
    });

    it('큰 스킬은 개별 상한으로 절단돼 뒤의 페르소나가 밀려나지 않는다', async () => {
        rows = [row('huge', 5000), row('system-skill-backend-developer', 100)];
        const out = await manager().buildManifestPrompt('backend-developer', undefined, 'technology');
        expect(out!.skillNames).toEqual(['system-skill-backend-developer', 'huge']);
        expect(out!.prompt).toContain('자 중 앞 700자)');
        expect(out!.prompt).toContain('SYSTEM-SKILL-BACKEND-DEVELOPER:');
    });

    it('페르소나는 priority 가 낮아도 먼저 담겨 상한에 밀려나지 않는다', async () => {
        rows = [row('ecc-a', 600), row('ecc-b', 350), row('system-skill-backend-developer', 100)];
        const out = await manager().buildManifestPrompt('backend-developer', undefined, 'technology');
        expect(out!.skillNames).toEqual(['system-skill-backend-developer', 'ecc-a']);
    });

    it('전역 시스템 스킬(karpathy 등)은 페르소나처럼 앞세우지 않는다 — 관련 스킬이 밀려나지 않게 (2026-09-11)', async () => {
        rows = [row('ecc-a', 650), row('system-skill-karpathy-guidelines', 300), row('system-skill-backend-developer', 100)];
        const out = await manager().buildManifestPrompt('backend-developer', undefined, 'technology');
        // 페르소나 → ecc-a 순으로 담고, karpathy 는 합계 상한을 넘어 건너뜀 (종전엔 karpathy 가 앞서 ecc-a 가 밀렸다)
        expect(out!.skillNames).toEqual(['system-skill-backend-developer', 'ecc-a']);
    });

    it('모델 선택 모드: 넘치면 페르소나만 싣고 나머지는 load_skill 후보 목록으로 넘긴다 (2026-09-11)', async () => {
        rows = [row('ecc-a', 650), row('system-skill-karpathy-guidelines', 300), row('system-skill-backend-developer', 100)];
        const out = await manager().buildManifestPrompt('backend-developer', undefined, 'technology', undefined, { offerOnOverflow: true });
        expect(out!.skillNames).toEqual(['system-skill-backend-developer']);
        expect(out!.prompt).toContain('SYSTEM-SKILL-BACKEND-DEVELOPER:');
        expect(out!.prompt).not.toContain('ECC-A:');
        expect(out!.prompt).toContain('<skill_offer>');
        // 후보도 load_skill 이 찾는 이름으로 적는다
        expect(out!.prompt).toContain('- 스킬 ecc-a (');
        expect(out!.prompt).toContain('- 스킬 system-skill-karpathy-guidelines (');
        expect(out!.prompt).toContain('load_skill');
    });

    it('합계가 상한 이내면 전부 주입한다', async () => {
        rows = [row('a', 100), row('b', 100), row('c', 100)];
        const out = await manager().buildManifestPrompt('backend-developer', undefined, 'technology');
        expect(out!.skillNames).toEqual(['a', 'b', 'c']);
    });
});
