/**
 * manifest 주입 계획 (2026-09-11) — 합계 상한을 넘는 턴의 선택을 id 순이 아니라 모델에게 맡긴다.
 */
import { planManifestInjection, manifestYamlField } from '../manifest-injection-plan';

const row = (id: string, chars: number, assigned_to = 'backend-developer') => ({ id, assigned_to, prompt_md: 'x'.repeat(chars) });
const isPersona = (r: { id: string; assigned_to: string }) => r.id === `system-skill-${r.assigned_to}`;
const nameOf = (r: { id: string }) => r.id.toUpperCase();
const base = { maxChars: 1000, perSkillMaxChars: 700, isPersona, nameOf, canLoad: (_: { id: string }) => true };
// 페르소나 100 + ecc-a(700 절단 + 안내) + karpathy 300 > 1,000
const overflowRows = () => [row('ecc-a', 800), row('system-skill-karpathy-guidelines', 300), row('system-skill-backend-developer', 100)];

describe('planManifestInjection', () => {
    it('합계가 상한 안이면 모두 싣는다 — 고를 필요가 없다', () => {
        const p = planManifestInjection([row('a', 300), row('system-skill-backend-developer', 100)], { ...base, offerOnOverflow: true });
        expect(p.injected.map((r) => r.id)).toEqual(['system-skill-backend-developer', 'a']);
        expect(p.offered).toEqual([]);
    });

    it('넘치면(모델 선택) 페르소나만 싣고 나머지는 원본 그대로 후보로 넘긴다', () => {
        const p = planManifestInjection(overflowRows(), { ...base, offerOnOverflow: true });
        expect(p.injected.map((r) => r.id)).toEqual(['system-skill-backend-developer']);
        expect(p.offered.map((r) => r.id)).toEqual(['ecc-a', 'system-skill-karpathy-guidelines']);
        expect(p.offered[0].prompt_md).toHaveLength(800); // 절단 전 원본 — 목록의 크기 표시용
        expect(p.skipped).toEqual([]);
        expect(p.injectedChars).toBe(100);
    });

    it('모델 선택을 끄면 종전 결정적 규칙 — 페르소나 → 순서대로, 넘치는 뒤쪽은 건너뛰고 개별 절단', () => {
        const p = planManifestInjection(overflowRows(), { ...base, offerOnOverflow: false });
        expect(p.injected.map((r) => r.id)).toEqual(['system-skill-backend-developer', 'ecc-a']);
        expect(p.injected[1].prompt_md).toMatch(/^x{700}\n… \(전체 800자 중 앞 700자\)$/);
        expect(p.skipped.map((r) => r.id)).toEqual(['system-skill-karpathy-guidelines']);
        expect(p.offered).toEqual([]);
    });

    it('잘라 실은 스킬에는 전체를 보는 방법을 적는다 — 모델이 부를 수 없는 페르소나는 자른 사실만', () => {
        const only = (r: ReturnType<typeof row>) => planManifestInjection([r], { ...base, offerOnOverflow: true }).injected[0].prompt_md;
        expect(only(row('ecc-a', 800))).toMatch(/^x{700}\n… \(전체 800자 중 앞 700자 — 나머지는 load_skill 로 "ECC-A" 를 불러 확인하세요\)$/);
        expect(only(row('system-skill-backend-developer', 900))).toMatch(/^x{700}\n… \(전체 900자 중 앞 700자\)$/);
    });

    it('넘쳐도 load_skill 로 열 수 없는 것은 후보로 넘기지 않고, 상한 안에서 본문을 싣는다', () => {
        const canLoad = (r: { id: string }) => !r.id.startsWith('far');
        const p = planManifestInjection([row('ecc-a', 800), row('far-1', 800), row('far-2', 300), row('system-skill-backend-developer', 100)], { ...base, canLoad, offerOnOverflow: true });
        expect(p.offered.map((r) => r.id)).toEqual(['ecc-a']);
        expect(p.injected.map((r) => r.id)).toEqual(['system-skill-backend-developer', 'far-1']);
        expect(p.injected[1].prompt_md).toMatch(/^x{700}\n… \(전체 800자 중 앞 700자\)$/);
        expect(p.skipped.map((r) => r.id)).toEqual(['far-2']);
        expect(p.withheld.map((r) => r.id)).toEqual(['far-1', 'far-2']);
    });

    it('열 수 있는 것이 하나도 없으면 종전 결정적 규칙과 같다', () => {
        const none = planManifestInjection(overflowRows(), { ...base, canLoad: () => false, offerOnOverflow: true });
        const { injected, skipped, offered } = planManifestInjection(overflowRows(), { ...base, offerOnOverflow: false });
        expect(none).toMatchObject({ injected, skipped, offered });
        expect(none.withheld.map((r) => r.id)).toEqual(['ecc-a', 'system-skill-karpathy-guidelines']);
    });

    it('후보가 페르소나뿐이면 넘쳐도 목록 없이 싣는다 (첫 행은 항상)', () => {
        const p = planManifestInjection([row('system-skill-backend-developer', 1500)], { ...base, offerOnOverflow: true });
        expect(p.injected).toHaveLength(1);
        expect(p.offered).toEqual([]);
    });
});

describe('manifestYamlField', () => {
    it('fence 유무와 무관하게 최상위 키 값을 읽는다', () => {
        expect(manifestYamlField('---\nname: api-design\ndescription: "REST API"\n---\n', 'description')).toBe('REST API');
        expect(manifestYamlField('name: deck\ncategory: design', 'name')).toBe('deck');
        expect(manifestYamlField('name: deck', 'description')).toBeUndefined();
    });
});
