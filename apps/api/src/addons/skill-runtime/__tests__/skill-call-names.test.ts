/**
 * 부르는 이름은 보이는 스킬 전체에서 하나뿐이고, 없는 이름이 다른 스킬을 열지 않는다 (2026-12-28 스테이징 검토).
 */
import { slugify } from '../../../chat/slash-command';
import { findByCallName, skillCallNames } from '../skill-call-names';
import type { AgentSkill } from '../data/skill-repository';

const skill = (id: string, name: string, extensionName?: string, over: Partial<AgentSkill> = {}): AgentSkill => ({
    id, name, description: '', content: `본문 ${id}`, category: 'general', isPublic: false, createdBy: 'me', status: 'active',
    createdAt: new Date(0), updatedAt: new Date(0), ...(extensionName ? { manifestMeta: { extensionName } } : {}), ...over,
});
const theirs = { createdBy: 'other', isPublic: true };
const ids = (skills: AgentSkill[], ...wanted: string[]): string[] => findByCallName(skills, wanted, slugify, 'me').map((s) => s.id);
/** 카탈로그에 보이는 이름 */
const shown = (skills: AgentSkill[]): Map<string, string> => {
    const names = skillCallNames(skills, 'me');
    return new Map(skills.map((s) => [s.id, names.get(s.id) ?? s.name.replace(/[<>"&]/g, '')]));
};
const orders = (skills: AgentSkill[]): AgentSkill[][] => [skills, [...skills].reverse(), [...skills.slice(1), skills[0]]];

/** 보이는 이름마다 그 스킬 하나만 열리고, 조회 순서가 달라도 이름이 같다 */
function expectEachCallable(skills: AgentSkill[]): Map<string, string> {
    const first = shown(skills);
    for (const list of orders(skills)) {
        const names = shown(list);
        for (const s of list) {
            expect([s.id, names.get(s.id)]).toEqual([s.id, first.get(s.id)]);
            expect([names.get(s.id), ids(list, names.get(s.id)!)]).toEqual([names.get(s.id), [s.id]]);
        }
    }
    return first;
}

describe('부르는 이름은 하나뿐이다', () => {
    it('id 로 가른 이름이 다른 스킬의 원래 이름과 같으면 다른 표기로 가르고, 원래 이름은 그대로 둔다', () => {
        const names = expectEachCallable([skill('a', 'witness'), skill('b', 'witness'), skill('c', 'witness [a]')]);
        expect(names.get('c')).toBe('witness [a]');
        expect(names.get('b')).toBe('witness [b]');
        expectEachCallable([skill('a', 'witness'), skill('b', 'witness'), skill('c', 'witness [a]'), skill('d', 'Witness [[a]]')]);
    });
    it('플러그인 이름으로 가른 것과 id 로 가른 것이 서로 같아져도 가른다', () => {
        expectEachCallable([
            skill('m', 'x [a]', 'p'), skill('n', 'x [a]', 'q'), // p:x [a]
            skill('a', 'p:x', undefined, theirs), skill('z', 'p:x', undefined, theirs), // p:x [a]
        ]);
    });
    it.each([
        ['대소문자', [skill('a', 'Witness'), skill('b', 'WITNESS')]],
        ['공백', [skill('a', 'code  review'), skill('b', ' code review ')]],
        ['빼는 글자', [skill('a', 'x<b>'), skill('b', 'x"b"'), skill('c', 'xb')]],
        ['대소문자만 다른 id', [skill('a', 'witness'), skill('A', 'witness')]],
        ['빼는 글자만 남은 이름', [skill('a', '<>'), skill('b', '&')]],
        ['한글', [skill('a', '코드 검토'), skill('b', '코드 검토'), skill('c', '번역')]],
        ['풀어 쓴 한글과 모아 쓴 한글', [skill('a', '검토'.normalize('NFD')), skill('b', '검토')]],
        ['빼는 글자뿐인 플러그인 이름', [skill('a', 'witness', '<>'), skill('b', 'witness', 'q')]],
        ['내 플러그인 이름과 남의 원래 이름', [skill('a', 'witness', 'p'), skill('b', 'witness', 'q'), skill('c', 'p:witness', undefined, theirs)]],
        ['플러그인 이름과 스킬 이름의 경계', [skill('a', 'c', 'x:b'), skill('b', 'c', 'y'), skill('c', 'b:c', 'x'), skill('d', 'b:c', 'z')]],
    ])('같아지는 이름을 가른다 — %s', (_, skills) => {
        const names = [...expectEachCallable(skills).values()].map((n) => n.normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim());
        expect(new Set(names).size).toBe(skills.length);
        expect(names).not.toContain('');
    });
});

describe('없는 이름은 없다고 한다', () => {
    it.each([
        ['old:witness', skill('x', 'old-witness')],
        ['witness [a]', skill('x', 'witness-a')],
        ['witness[a]', skill('x', 'witness-a')],
        ['witness [[a]]', skill('x', 'witness-a')],
        ['플러그인:검토', skill('x', '플러그인 검토')],
    ])('%s 로 모양이 비슷한 다른 스킬을 열지 않는다', (wanted, other) => {
        expect(ids([other], wanted)).toEqual([]);
        expect(ids([other], other.name)).toEqual(['x']);
    });
    it('원래 이름에 `:` 나 `[ ]` 가 든 스킬은 그 이름 그대로도, 평범하게 적은 이름으로도 연다', () => {
        const skills = [skill('x', 'Code: Review'), skill('y', 'pdf [beta]')];
        expect(ids(skills, 'code: review', 'PDF [Beta]')).toEqual(['x', 'y']);
        expect(ids(skills, 'code-review', 'pdf beta')).toEqual(['x', 'y']);
    });
    it('평범한 이름의 slug 찾기는 전처럼 된다', () => {
        expect(ids([skill('q', 'code-review')], 'Code Review')).toEqual(['q']);
        expect(ids([skill('q', 'Code Review')], 'code_review')).toEqual(['q']);
        expect(ids([skill('q', '번역')], '검토')).toEqual([]);
    });
    it('풀어 쓴 한글 이름의 스킬을 모아 쓴 이름으로 연다', () => {
        for (const wanted of ['코드 검토', '코드-검토']) expect([wanted, ids([skill('q', '코드 검토'.normalize('NFD'))], wanted)]).toEqual([wanted, ['q']]);
    });
});

describe('요청한 이름마다 따로 정한다', () => {
    const similar = [skill('p', 'Code Review'), skill('q', 'code-review')];
    it('같은 이름을 두 번 불러도 다른 스킬까지 열지 않는다', () => {
        expect(ids(similar, 'Code Review', 'Code Review')).toEqual(['p']);
        expect(ids(similar, 'code_review', 'CODE_REVIEW')).toEqual(['p']);
        expect(ids(similar, 'code-review', 'Code Review', 'code-review')).toEqual(['q', 'p']);
    });
    it('가른 이름과 가르지 않은 이름을 함께 불러도 한 이름이 하나만 연다 — 다른 후보는 알린다', () => {
        const two = [skill('a', 'witness', 'p'), skill('b', 'witness', 'q')];
        for (const wanted of [['p:witness', 'witness'], ['witness', 'p:witness'], ['witness', 'witness']]) {
            const found = findByCallName(two, wanted, slugify, 'me');
            expect(found.map((s) => [s.id, s.sameName])).toEqual([['a', ['q:witness']]]);
        }
        expect(findByCallName(two, ['p:witness', 'p:witness'], slugify, 'me')[0].sameName).toBeUndefined();
        expect(findByCallName(two, [' P:witness', '없는 것', 'p:witness'], slugify, 'me').map((s) => s.calledAs)).toEqual([[' P:witness', 'p:witness']]);
    });
});
