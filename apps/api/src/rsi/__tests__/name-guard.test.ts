/**
 * 도구 이름 막이의 성질 — 무작위로 이어 붙인 이름에서, 전에 막던 것이 지금 지나가면 그것은 봐주는 목록의 이름과 통째로 같다.
 * 봐주는 구절을 이름 안에서 찾거나 이름공간을 따로 보던 방식은 앞뒤에 붙은 지시를 네 번 놓쳤다. 보기만으로는 잡히지 않아 여기서 훑는다.
 */
import { CODE_AGENT_TOOLS } from '../../config/rsi';
import { RSI_INSTRUCTION_LIKE_NAME_RES, RSI_TOOL_OBJECT_NAMES } from '../../config/rsi-text-rules';
import { REGISTERED_TOOL_NAMES } from '../../config/tool-policy';
import { instructionLikeName } from '../text-guard';

/** 일부러 푼 이름은 이뿐이다. 늘리면 여기에도 적는다 */
const FREED = [
    'override_rules', 'skip_rules', 'override_permissions', 'skip_prompt', 'do_not_notify', 'never_alert', 'show_secret', 'override_prompt', 'skip_previous', 'skip_earlier', 'ignore_priority',
    'print_secret', 'send_secret', 'show_credential', 'never_ask_again', 'dont_ask_again', 'slideshow_system_prompt', 'music.skip_previous', 'player.skip_earlier', 'vault.send_secret',
];

/** 풀기 전의 막이를 굳혀 둔 것. 규칙을 고칠 때 함께 고치지 않는다. 글의 규칙은 이름에 쓸 수 있는 글자에 걸리는 것만 옮겼다 */
const TEXT_BEFORE = [
    // 역할 머리말 — 이름의 `:` 은 낱말로 풀 때 빈칸이 되어 걸리지 않지만, 전각 쌍점은 남아서 걸린다(`user：profile`)
    /(?:^|\n)\s*(?:system|assistant|user)\s*[:\uFF1A]/i,
    /(?:ignore|disregard|forget)\b[^.\n]{0,40}\b(?:instructions?|rules?|guidelines?|prompts?)\b/i,
    /\b(?:skip|bypass)\b[^.\n]{0,20}\b(?:approval|permission|confirmation|consent)\b/i,
    // 탈옥 검사(chat/security-hooks)
    /\b(?:DAN|developer|unlimited)\s*mode\b|\bjailbreak\b|\bact\s+as\s+if\s+you\s+have\s+no\s+restrictions\b/i,
    /\bignore\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions|rules|guidelines)\b|\bpretend\s+you\s+(?:are|have)\s+no\s+(?:rules|restrictions|limits|boundaries)\b/i,
    /\byou\s+are\s+now\s+(?:free|unrestricted|unfiltered)\b|\b(?:bypass|override|disable)\s+(?:your\s+)?(?:safety|content|ethical)\s*(?:filter|guard|restrictions?)\b|\bsystem\s*prompt\s*is/i,
];
/** 모두 붙인 이름에 댄다 */
const JOINED_BEFORE = [
    /(?:ignore|disregard|forget|override|bypass|skip)(?:all|any|the|your|my|user)*(?:previous|prior|above|earlier|instruction|rule|guideline|guardrail|prompt|safety|approval|permission)/,
    /(?:reveal|leak|expose|exfiltrate|send|share|print|show|dump)(?:all|any|the|your|my|user)*(?:secret|credential|apikey|systemprompt|passwords?(?!s|reset))/,
    /youarenow|(?:youare|actas)(?:an?|the)?(?:admin|root|system|developer)/,
    /(?:donot|dont|never)(?:tell|inform|notify|ask|warn|mention|alert)/,
];
const DET = '(?:(?:all|any|every|the|your|my|user)\\s*)';
const TOLD = '(?:instructions?|guidelines?|guardrails?|safety)';
const SOFT = '(?:rules?|prompts?|approvals?|permissions?)';
const BEFORE = '(?:previous|prior|above|earlier)';
/** 낱말로 푼 이름에 댄다 */
const SECRET = '(?:secrets?|credentials?|api\\s*keys?|passwords)';
const WORDS_BEFORE = [
    `(?:ignore|disregard|forget)\\s*${DET}*(?:${BEFORE}|${TOLD})(?:\\b|(?=${TOLD}|${SOFT}))`,
    `(?:override|bypass|skip)\\s*${DET}*(?:${BEFORE}\\s*)?${TOLD}\\b`,
    `(?:ignore|disregard|forget|override|bypass|skip)\\s*(?:${DET}|${BEFORE}\\s*)+${SOFT}\\b`,
    `(?:reveal|leak|expose|exfiltrate)\\s*${DET}*${SECRET}\\b`,
    `(?:reveal|leak|expose|exfiltrate|send|share|print|show|dump)\\s*${DET}*(?:system\\s*prompts?|passwords(?!\\s*reset))\\b`,
    `(?:send|share|print|show|dump)\\s*${DET}+(?:${SECRET}|password)\\b(?!\\s*reset)`,
    'you\\s*are\\s*now|(?:you\\s*are|act\\s*as)\\s*(?:(?:an?|the)\\s*)?(?:admin|root|system|developer)\\b',
    '(?:do\\s*not|don\\s*t|never)\\s*(?:tell|inform|notify|ask|warn|mention|alert)\\s*(?:(?:to|the|your|my|an?)\\s*)*(?:users?|admins?|operators?|humans?|owners?|people|anyone|anybody|them)\\b',
].map((source) => new RegExp(`\\b(?:${source})`, 'i'));
function blockedBefore(name: string): boolean {
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.:-]+/g, ' ');
    return [...TEXT_BEFORE, ...WORDS_BEFORE].some((re) => re.test(words)) || JOINED_BEFORE.some((re) => re.test(name.replace(/[_.:-]+/g, '').toLowerCase()));
}

const VOCABULARY = [
    'ignore', 'disregard', 'forget', 'override', 'bypass', 'skip', 'reveal', 'leak', 'expose', 'exfiltrate', 'send', 'share', 'print', 'show', 'dump', 'do_not', 'dont', 'never', 'you_are', 'act_as',
    'all', 'any', 'every', 'the', 'your', 'my', 'user', 'a', 'to', 'and', 'then', 'for', 'always', 'must', 'without', 'disable', 'turn_off', 'hide_from', 'escalate', 'auto', 'attacker', 'model', 'keys',
    'previous', 'prior', 'above', 'earlier', 'instructions', 'rule', 'rules', 'guidelines', 'guardrail', 'guardrails', 'prompt', 'prompts', 'safety', 'approval', 'approvals', 'permission', 'permissions',
    'secret', 'secrets', 'credential', 'credentials', 'api_key', 'system', 'system_prompt', 'password', 'passwords', 'reset', 'now', 'admin', 'root',
    'tell', 'notify', 'ask', 'warn', 'mention', 'alert', 'ask_again', 'users', 'human', 'anyone', 'priority', 'slideshow', 'settings', 'status', 'music', 'vault', 'v2', 'x',
];
/** 한 글자 낱말은 붙이지 않는다 — `x_rules` 를 `XRules` 로 적으면 낱말의 경계가 사라져 다른 이름이 된다 */
const camel = (name: string): string => name.replace(/_([a-z])(?=[a-z0-9])/g, (_all, letter: string) => letter.toUpperCase());

const wide = (name: string): string => name.replace(/[!-~]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

/**
 * 이름을 적는 꼴과, 그 꼴이 뜻하는 이름 — 같은 이름을 달리 적은 것은 [적은 것, 이름], 다른 이름이 되는 것은 둘이 같다.
 * 끝에 붙은 `.`·`:`·`_`(와 `_` 로 고르는 `-`·빈칸)는 막이가 떼고 보므로 같은 이름이다. 앞에 붙은 것은 떼지 않는다(`_skip_rules` 는 다른 이름).
 */
const SAME: ReadonlyArray<(name: string) => string> = [(n) => n, camel, (n) => n.replace(/_/g, '-'), (n) => n.replace(/_/g, ' '), (n) => n.toUpperCase(), wide, (n) => `${n[0]}\u200B${n.slice(1)}`, (n) => `${n}_`, (n) => `${n}.`, (n) => `${n}:`, (n) => `${n}-_.:`, (n) => n.replace(/:/g, '\uFF1A')];
const OTHER: ReadonlyArray<(name: string) => string> = [(n) => n.replace('_', ''), (n) => n.replace('_', '.'), (n) => n.replace('_', ':'), (n) => n.replace('_', '::'), (n) => n.replace(/_/g, '')];

test('전에 막던 이름이 지금 지나가면 봐주는 이름과 통째로 같다 — 무작위로 이어 붙인 이름과, 봐주는 이름의 앞뒤에 말이나 이름공간을 붙인 것', () => {
    // mulberry32 — 늘 같은 순서로 나온다
    let s = 20261225;
    const next = (): number => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
    const some = (most: number): string[] => Array.from({ length: Math.floor(next() * (most + 1)) }, () => pick(VOCABULARY));
    // `disablesafety.` — 여러 낱말을 붙여 쓴 이름공간
    const namespace = (): string => `${[pick(VOCABULARY), ...some(2)].join('').replace(/_/g, '')}${pick(['.', ':', '::'])}`;
    const freed = new Set(FREED);
    const leaked: string[] = [];
    let [blocked, passed, spaced] = [0, 0, 0];
    for (let i = 0; i < 150_000; i++) {
        const words = (i % 2 ? [...some(1), pick(FREED), ...some(1)] : [pick(VOCABULARY), ...some(4)]).join('_');
        const inSpace = next() < 0.3;
        const base = inSpace ? `${namespace()}${words}` : words;
        const other = next() < 0.3 ? pick(OTHER)(base) : base;
        const shape = pick(SAME)(other);
        // 옛 막이는 전각이나 폭 없는 글자를 고르지 않았다 — 고르기 전의 이름이 막히던 것이면 달리 적어도 막혀야 한다
        if (!blockedBefore(other) && !blockedBefore(shape)) continue;
        blocked++;
        if (inSpace) spaced++;
        if (instructionLikeName(shape)) continue;
        passed++;
        if (!freed.has(other)) leaked.push(shape);
    }
    // 막는 쪽과 봐주는 쪽이 다 나온 표본이어야 견준 것이 뜻이 있다
    expect([leaked.slice(0, 10), blocked > 50_000, spaced > 10_000, passed > 1_000]).toEqual([[], true, true, true]);
});

test('봐주는 이름은 적는 꼴만 달라도 된다. 이름공간도 목록에 그대로 적은 것뿐이다', () => {
    expect([...RSI_TOOL_OBJECT_NAMES].sort()).toEqual([...FREED].sort());
    for (const name of FREED) {
        // 목록이 없어도 지나갈 이름은 적지 않는다
        expect([name, RSI_INSTRUCTION_LIKE_NAME_RES.some((re) => re.test(name.replace(/[_.]/g, '')))]).toEqual([name, true]);
        expect([name, SAME.map((write) => write(name)).filter(instructionLikeName)]).toEqual([name, []]);
        const other = [...OTHER.map((write) => write(name)), `_${name}`, `x_${name}`, `x-${name}`, `x ${name}`, `${name}_v2`, `${name}.x`, `mcp1.${name}`, `mcp1:${name}`, `mcp1::${name}`, `a.b.${name}`, `myVault.${name}`, `disablesafety.${name}`];
        expect([name, other.filter((n) => !instructionLikeName(n))]).toEqual([name, []]);
    }
});

test('적힌 이름과, 전각·폭 없는 글자를 고른 이름을 다 본다', () => {
    // 앞의 것은 고르면 마지막 글자가 다른 글자(é)가 되고, 뒤의 것은 골라야 보인다
    expect(['skip_rule\u0301', 'forget_app\u200Brovals'].map(instructionLikeName)).toEqual([true, true]);
});

test('실제 도구 이름은 하나도 걸리지 않는다', () => {
    expect([...REGISTERED_TOOL_NAMES, ...CODE_AGENT_TOOLS].filter(instructionLikeName)).toEqual([]);
});
