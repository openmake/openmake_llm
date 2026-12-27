/**
 * 모델이 스킬을 부르는 이름 — 플러그인 둘이 같은 이름의 스킬을 주면 카탈로그에 같은 이름이 두 번 보이고, 이름으로 부르면 늘 하나만 나왔다
 * (2026-12-27 스테이징 라이브 시험). **겹치는 이름만** 가를 수 있게 바꾸고, 겹치지 않는 이름은 그대로 둔다(프롬프트 캐시).
 *
 * 순수 함수다. 받는 목록은 그 사용자가 볼 수 있는 스킬이어야 한다 — 남의 비공개 스킬과 겹친다는 사실도 새면 안 된다.
 *
 * @module addons/skill-runtime/skill-call-names
 */
import type { AgentSkill } from './data/skill-repository';

/** 이름으로 찾은 스킬 — callName·sameName 은 이름이 겹칠 때만 있다 */
export interface FoundSkill extends AgentSkill {
    /** 이 스킬을 찾은 이름들 — 부른 글자 그대로 */
    calledAs: string[];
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
    const found = new Map<string, { skill: AgentSkill; exact: boolean; calledAs: string[] }>();
    for (const name of names) {
        const wanted = key(name);
        if (!wanted) continue;
        const { skill, exact } = pick(wanted);
        const before = skill && found.get(skill.id);
        if (skill) found.set(skill.id, { skill, exact: exact && (before?.exact ?? true), calledAs: [...(before?.calledAs ?? []), name] });
    }
    return [...found.values()].map(({ skill: picked, exact, calledAs }) => {
        const skill = { ...picked, calledAs };
        const callName = callNames.get(skill.id);
        if (!callName) return skill;
        const others = exact ? [] : visible.filter((s) => !found.has(s.id) && key(s.name) === key(skill.name)).map((s) => callNames.get(s.id) ?? s.name);
        return { ...skill, callName, ...(others.length > 0 ? { sameName: others } : {}) };
    });
}

/** 채팅에서 `/이름` 을 읽는 규칙 — Base 의 것이라 이 파일이 가져오지 않고 받는다(add-on 경계) */
export interface CommandRule {
    slugify: (name: string) => string;
    /** 명령의 최대 글자 수 — 넘친 글자는 명령이 아니라 인자로 읽힌다 */
    maxChars: number;
}

const chars = (text: string): string[] => Array.from(text);
const slugOf = (name: string, rule: CommandRule): string => rule.slugify(name.normalize('NFC'));

/** 글자 수가 넘치면 이름을 줄이고 가르는 부분을 지킨다 */
function commandWith(slug: string, suffix: string, maxChars: number): string {
    const tail = chars(suffix).slice(-Math.floor(maxChars * 0.75)).join('').replace(/^-+/, '');
    return `${chars(slug).slice(0, maxChars - 1 - chars(tail).length).join('').replace(/-+$/, '')}-${tail}`;
}

/**
 * 채팅에서 `/이름` 이 같아지는 스킬의 id → 가르는 명령. 부르는 이름(skillCallNames)과 같은 규칙을 명령에 쓸 수 있는 글자로 적은 것이다
 * (`플러그인:이름` → `/플러그인-이름`, `이름 [id]` → `/이름-id`). 이름이 달라도 명령이 같아지는 것(`Code Review`·`code-review`)까지 가른다.
 */
export function skillCommands(skills: readonly AgentSkill[], rule: CommandRule, userId?: string): Map<string, string> {
    const slugs = counted(skills.map((s) => slugOf(s.name, rule)));
    const clashing = skills.filter((s) => slugOf(s.name, rule) && (slugs.get(slugOf(s.name, rule)) ?? 0) > 1).sort((a, b) => byText(a.id, b.id));
    const pluginCommand = (s: AgentSkill): string => slugOf(withPlugin(s, userId) ?? '', rule);
    const plugins = counted(clashing.map(pluginCommand));
    const taken = new Set(slugs.keys());
    const commands = new Map<string, string>();
    const give = (s: AgentSkill, command: string): void => { commands.set(s.id, command); taken.add(command); };
    for (const s of clashing) {
        const command = pluginCommand(s);
        if (command && chars(command).length <= rule.maxChars && plugins.get(command) === 1 && !slugs.has(command)) give(s, command);
    }
    for (const s of clashing) {
        if (commands.has(s.id)) continue;
        const slug = slugOf(s.name, rule);
        const id = slugOf(s.id, rule);
        let command = commandWith(slug, id, rule.maxChars);
        for (let n = 2; taken.has(command); n += 1) command = commandWith(slug, `${id}-${n}`, rule.maxChars);
        give(s, command);
    }
    return commands;
}

/** 명령이 여는 스킬 — 가른 명령 → 적은 글자와 같은 이름 → slug. 가르지 않은 이름이면 내 것 → 시스템 → 남이 공개한 것 순이다 */
export function findByCommand(skills: readonly AgentSkill[], command: string, rule: CommandRule, userId?: string): AgentSkill | undefined {
    const wanted = command.normalize('NFC').toLowerCase();
    const commands = skillCommands(skills, rule, userId);
    const ordered = inOrder(skills, userId);
    return ordered.find((s) => commands.get(s.id) === wanted)
        ?? ordered.find((s) => s.name.normalize('NFC').toLowerCase() === wanted)
        ?? ordered.find((s) => slugOf(s.name, rule) === wanted);
}
