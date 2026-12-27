/**
 * 모델이 스킬을 부르는 이름 — 플러그인 둘이 같은 이름의 스킬을 주면 카탈로그에 같은 이름이 두 번 보이고, 이름으로 부르면 늘 하나만 나왔다
 * (2026-12-27 스테이징 라이브 시험). **겹치는 이름만** 가를 수 있게 바꾸고, 겹치지 않는 이름은 그대로 둔다(프롬프트 캐시).
 *
 * 순수 함수다. 받는 목록은 그 사용자가 볼 수 있는 스킬이어야 한다 — 남의 비공개 스킬과 겹친다는 사실도 새면 안 된다.
 *
 * @module addons/skill-runtime/skill-call-names
 */
import { slugify } from '../../chat/slash-command';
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
const key = (name: string): string => spoken(name).toLowerCase();

const isMine = (s: AgentSkill, userId?: string): boolean => userId !== undefined && s.createdBy === userId;

const withId = (s: AgentSkill): string => `${spoken(s.name)} [${s.id}]`;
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

/** 이름이 겹치는 스킬의 id → 부르는 이름. 플러그인 이름으로 가를 수 없으면 id 로 가른다 */
export function skillCallNames(skills: readonly AgentSkill[], userId?: string): Map<string, string> {
    const names = counted(skills.map((s) => key(s.name)));
    const clashing = skills.filter((s) => (names.get(key(s.name)) ?? 0) > 1);
    const plugins = counted(clashing.flatMap((s) => { const n = withPlugin(s, userId); return n ? [key(n)] : []; }));
    return new Map(clashing.map((s) => {
        const name = withPlugin(s, userId);
        return [s.id, name && plugins.get(key(name)) === 1 && !names.has(key(name)) ? name : withId(s)];
    }));
}

/** 내 것 → 시스템 → 남이 공개한 것, 그 안에서는 이름 → id — 조회가 돌려준 순서에 기대지 않는다 */
function inOrder(skills: readonly AgentSkill[], userId?: string): AgentSkill[] {
    const rank = (s: AgentSkill): number => (isMine(s, userId) ? 0 : s.createdBy ? 2 : 1);
    const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
    return [...skills].sort((a, b) => rank(a) - rank(b) || compare(a.name, b.name) || compare(a.id, b.id));
}

/**
 * 이름으로 찾은 스킬 — 부른 순서대로, 같은 것은 한 번만.
 * 부르는 이름 → 정확한 이름 → 가른 이름(한쪽을 지워 더는 겹치지 않아도 앞 대화의 이름으로 부를 수 있게) → slug 순으로 맞춘다.
 */
export function findByCallName(skills: readonly AgentSkill[], names: readonly string[], userId?: string): FoundSkill[] {
    const visible = inOrder(skills.filter((s) => isMine(s, userId) || s.isPublic === true), userId);
    const callNames = skillCallNames(visible, userId);
    const found = new Map<string, { skill: AgentSkill; exact: boolean }>();
    for (const wanted of names.map(key).filter(Boolean)) {
        const called = visible.find((s) => key(callNames.get(s.id) ?? '') === wanted);
        if (called) {
            found.set(called.id, { skill: called, exact: true });
            continue;
        }
        const rest = visible.filter((s) => !found.has(s.id));
        // 순수 한글 이름은 slug 가 비어 서로 맞아 버린다 — 빈 slug 는 견주지 않는다
        const slug = slugify(wanted);
        const hit = rest.find((s) => key(s.name) === wanted)
            ?? rest.find((s) => key(withPlugin(s, userId) ?? '') === wanted || key(withId(s)) === wanted)
            ?? rest.find((s) => slug.length > 0 && slugify(s.name) === slug);
        if (hit) found.set(hit.id, { skill: hit, exact: false });
    }
    return [...found.values()].map(({ skill, exact }) => {
        const callName = callNames.get(skill.id);
        if (!callName) return skill;
        const others = exact ? [] : visible.filter((s) => !found.has(s.id) && key(s.name) === key(skill.name)).map((s) => callNames.get(s.id) ?? s.name);
        return { ...skill, callName, ...(others.length > 0 ? { sameName: others } : {}) };
    });
}
