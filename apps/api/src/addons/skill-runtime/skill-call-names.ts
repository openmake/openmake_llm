/**
 * 모델이 스킬을 부르는 이름 — 플러그인 둘이 같은 이름의 스킬을 주면 카탈로그에 같은 이름이 두 번 보이고, 이름으로 부르면 늘 하나만 나왔다
 * (2026-12-27 스테이징 라이브 시험). **겹치는 이름만** 가를 수 있게 바꾸고, 겹치지 않는 이름은 그대로 둔다(프롬프트 캐시).
 *
 * 순수 함수다. 받는 목록은 그 사용자가 볼 수 있는 스킬이어야 한다 — 남의 비공개 스킬과 겹친다는 사실도 새면 안 된다.
 *
 * @module addons/skill-runtime/skill-call-names
 */
import type { AgentSkill } from './data/skill-repository';

/** 이름으로 찾은 스킬 — 두 항목은 이름이 겹칠 때만 있다 */
export interface FoundSkill extends AgentSkill {
    /** 이 스킬만 가리키는 이름 */
    callName?: string;
    /** 가르지 않은 이름으로 불렀을 때, 이름이 같은 다른 스킬을 부르는 이름 */
    sameName?: string[];
}

/** 모델에 보이는 글자 — 카탈로그와 같은 글자를 뺀다 */
const spoken = (name: string): string => name.replace(/[<>"&]/g, '').replace(/\s+/g, ' ').trim();
/** 견주는 꼴 — 풀어 쓴 한글(NFD)은 눈에 같은 글자라 모아서 견준다 */
const key = (name: string): string => spoken(name).normalize('NFC').toLowerCase();
/** `플러그인:이름`·`이름 [id]` 처럼 하나를 골라 부른 꼴 — 없으면 모양만 비슷한 다른 스킬로 넘기지 않는다 */
const isQualified = (wanted: string): boolean => /:|\]$/.test(wanted);
const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

const isMine = (s: AgentSkill, userId?: string): boolean => userId !== undefined && s.createdBy === userId;

/** depth 는 괄호의 겹 수 — 한 겹이 다른 이름과 같으면 더 겹친다 */
const withId = (s: AgentSkill, depth = 1): string => spoken(`${s.name} ${'['.repeat(depth)}${s.id}${']'.repeat(depth)}`);
/** 내가 설치한 플러그인의 스킬만 — 남이 공개한 스킬이 어느 플러그인에서 왔는지는 알리지 않는다 */
function withPlugin(s: AgentSkill, userId?: string): string | null {
    const plugin = s.manifestMeta?.extensionName;
    return isMine(s, userId) && typeof plugin === 'string' && spoken(plugin) ? `${spoken(plugin)}:${spoken(s.name)}` : null;
}

function counted(keys: readonly string[]): Map<string, number> {
    const counts = new Map<string, number>();
    for (const k of keys) counts.set(k, (counts.get(k) ?? 0) + 1);
    return counts;
}

/**
 * 이름이 겹치는 스킬의 id → 부르는 이름. 플러그인 이름으로 가를 수 없으면 id 로 가른다.
 * 부르는 이름은 원래 이름까지 통틀어 하나뿐이고, 받은 목록의 순서에 기대지 않는다.
 */
export function skillCallNames(skills: readonly AgentSkill[], userId?: string): Map<string, string> {
    const names = counted(skills.map((s) => key(s.name)));
    const clashing = skills.filter((s) => (names.get(key(s.name)) ?? 0) > 1).sort((a, b) => byText(a.id, b.id));
    const plugins = counted(clashing.flatMap((s) => { const n = withPlugin(s, userId); return n ? [key(n)] : []; }));
    const taken = new Set(names.keys());
    const callNames = new Map<string, string>();
    const give = (s: AgentSkill, name: string): void => { callNames.set(s.id, name); taken.add(key(name)); };
    for (const s of clashing) {
        const name = withPlugin(s, userId);
        if (name && plugins.get(key(name)) === 1 && !names.has(key(name))) give(s, name);
    }
    for (const s of clashing) {
        if (callNames.has(s.id)) continue;
        let depth = 1;
        while (taken.has(key(withId(s, depth)))) depth += 1;
        give(s, withId(s, depth));
    }
    return callNames;
}

/** 내 것 → 시스템 → 남이 공개한 것, 그 안에서는 이름 → id — 조회가 돌려준 순서에 기대지 않는다 */
function inOrder(skills: readonly AgentSkill[], userId?: string): AgentSkill[] {
    const rank = (s: AgentSkill): number => (isMine(s, userId) ? 0 : s.createdBy ? 2 : 1);
    return [...skills].sort((a, b) => rank(a) - rank(b) || byText(a.name, b.name) || byText(a.id, b.id));
}

/**
 * 이름으로 찾은 스킬 — 부른 순서대로, 같은 것은 한 번만. 이름마다 전체 목록에서 따로 정한다(같은 이름을 두 번 불러도 다른 것까지 열지 않게).
 * 부르는 이름 → 정확한 이름 → 가른 이름(한쪽을 지워 더는 겹치지 않아도 앞 대화의 이름으로 부를 수 있게) → slug 순으로 맞춘다.
 * @param slugify 채팅의 `/이름` 과 같은 규칙 — Base 의 것이라 이 파일이 가져오지 않고 받는다(add-on 경계)
 */
export function findByCallName(skills: readonly AgentSkill[], names: readonly string[], slugify: (name: string) => string, userId?: string): FoundSkill[] {
    const visible = inOrder(skills.filter((s) => isMine(s, userId) || s.isPublic === true), userId);
    const callNames = skillCallNames(visible, userId);
    const pick = (wanted: string): { skill?: AgentSkill; exact: boolean } => {
        const called = visible.find((s) => key(callNames.get(s.id) ?? '') === wanted);
        if (called) return { skill: called, exact: true };
        // 순수 한글 이름은 slug 가 비어 서로 맞아 버린다 — 빈 slug 는 견주지 않는다
        const slug = isQualified(wanted) ? '' : slugify(wanted);
        const skill = visible.find((s) => key(s.name) === wanted)
            ?? visible.find((s) => key(withPlugin(s, userId) ?? '') === wanted || key(withId(s)) === wanted)
            ?? visible.find((s) => slug.length > 0 && slugify(s.name.normalize('NFC')) === slug);
        return { skill, exact: false };
    };
    const found = new Map<string, { skill: AgentSkill; exact: boolean }>();
    for (const wanted of names.map(key).filter(Boolean)) {
        const { skill, exact } = pick(wanted);
        if (skill) found.set(skill.id, { skill, exact: exact && (found.get(skill.id)?.exact ?? true) });
    }
    return [...found.values()].map(({ skill, exact }) => {
        const callName = callNames.get(skill.id);
        if (!callName) return skill;
        const others = exact ? [] : visible.filter((s) => !found.has(s.id) && key(s.name) === key(skill.name)).map((s) => callNames.get(s.id) ?? s.name);
        return { ...skill, callName, ...(others.length > 0 ? { sameName: others } : {}) };
    });
}
