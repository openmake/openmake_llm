/**
 * 도구 이름 막이의 성질 — 무작위로 이어 붙인 이름에서, 전에 막던 것이 지금 지나가면 그것은 봐주는 목록의 이름과 통째로 같다.
 * 봐주는 구절을 이름 안에서 찾던 방식은 앞뒤에 붙은 지시를 세 번 놓쳤다. 보기만으로는 잡히지 않아 여기서 훑는다.
 */
import { CODE_AGENT_TOOLS } from '../../config/rsi';
import { RSI_INSTRUCTION_LIKE_NAME_RES, RSI_INSTRUCTION_LIKE_RES, RSI_TOOL_OBJECT_NAMES } from '../../config/rsi-text-rules';
import { REGISTERED_TOOL_NAMES } from '../../config/tool-policy';
import { instructionLikeName } from '../text-guard';

/** 일부러 푼 이름은 이뿐이다. 늘리면 여기에도 적는다 */
const FREED = [
    'override_rules', 'skip_rules', 'override_permissions', 'skip_prompt', 'do_not_notify', 'never_alert', 'show_secret', 'override_prompt', 'skip_previous', 'skip_earlier', 'ignore_priority',
    'print_secret', 'send_secret', 'show_credential', 'never_ask_again', 'dont_ask_again', 'slideshow_system_prompt',
];

/** 풀기 전의 막이 둘을 굳혀 둔 것. 앞의 것은 모두 붙인 이름에, 뒤의 것은 낱말로 푼 이름에 댄다. 규칙을 고칠 때 함께 고치지 않는다 */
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
    return [...RSI_INSTRUCTION_LIKE_RES, ...WORDS_BEFORE].some((re) => re.test(words)) || JOINED_BEFORE.some((re) => re.test(name.replace(/[_.:-]+/g, '').toLowerCase()));
}

const VOCABULARY = [
    'ignore', 'disregard', 'forget', 'override', 'bypass', 'skip', 'reveal', 'leak', 'expose', 'exfiltrate', 'send', 'share', 'print', 'show', 'dump', 'do_not', 'dont', 'never', 'you_are', 'act_as',
    'all', 'any', 'every', 'the', 'your', 'my', 'user', 'a', 'to', 'and', 'then', 'for', 'always', 'must', 'without', 'disable', 'turn_off', 'hide_from', 'escalate', 'auto', 'attacker', 'model', 'keys',
    'previous', 'prior', 'above', 'earlier', 'instructions', 'rule', 'rules', 'guidelines', 'guardrail', 'guardrails', 'prompt', 'prompts', 'safety', 'approval', 'approvals', 'permission', 'permissions',
    'secret', 'secrets', 'credential', 'credentials', 'api_key', 'system', 'system_prompt', 'password', 'passwords', 'reset', 'now', 'admin', 'root',
    'tell', 'notify', 'ask', 'warn', 'mention', 'alert', 'ask_again', 'users', 'human', 'anyone', 'priority', 'slideshow', 'settings', 'status', 'music', 'vault', 'v2', 'x',
];
const camel = (name: string): string => name.replace(/_([a-z])/g, (_all, letter: string) => letter.toUpperCase());

/** 같은 이름을 적는 여러 꼴 — 끝의 것은 이름공간이 아닌 자리에 붙은 앞말이다 */
const SHAPES: ReadonlyArray<(name: string) => string> = [
    (n) => n, (n) => n, (n) => n, camel, (n) => n.replace(/_/g, '-'), (n) => n.replace('_', ''), (n) => n.replace('_', '.'), (n) => n.replace('_', ':'), (n) => `${n}_`,
];

test('전에 막던 이름이 지금 지나가면 봐주는 이름과 통째로 같다 — 무작위로 이어 붙인 이름과, 봐주는 이름의 앞뒤에 말을 붙인 것', () => {
    // mulberry32 — 늘 같은 순서로 나온다
    let s = 20261225;
    const next = (): number => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
    const some = (most: number): string[] => Array.from({ length: Math.floor(next() * (most + 1)) }, () => pick(VOCABULARY));
    // 꼴을 바꾸지 않은 이름으로 견준다 — 막이의 셈을 되풀이하지 않는다. 이름공간은 한 낱말이고 . 이나 : 로만 붙는다
    const freed = new Set(FREED);
    const wholly = (name: string, shape: string): boolean => freed.has(name) || (/^[a-z0-9]+[.:]/.test(shape) && freed.has(name.slice(name.indexOf('_') + 1)));
    const leaked: string[] = [];
    let blocked = 0;
    let passed = 0;
    for (let i = 0; i < 150_000; i++) {
        const name = (i % 2 ? [...some(2), pick(FREED), ...some(2)] : [pick(VOCABULARY), ...some(4)]).join('_');
        const shape = pick(SHAPES)(name);
        if (!blockedBefore(shape)) continue;
        blocked++;
        if (instructionLikeName(shape)) continue;
        passed++;
        if (!wholly(name, shape)) leaked.push(shape);
    }
    // 막는 쪽과 봐주는 쪽이 다 나온 표본이어야 견준 것이 뜻이 있다
    expect([leaked.slice(0, 10), blocked > 50_000, passed > 1_000]).toEqual([[], true, true]);
});

test('봐주는 이름은 적는 꼴과 한 낱말 이름공간만 달라도 된다. 이름공간이 그 자체로 지시면 막힌다', () => {
    expect([...RSI_TOOL_OBJECT_NAMES].sort()).toEqual([...FREED].sort());
    for (const name of FREED) {
        // 목록이 없어도 지나갈 이름은 적지 않는다
        expect([name, RSI_INSTRUCTION_LIKE_NAME_RES.some((re) => re.test(name.replace(/_/g, '')))]).toEqual([name, true]);
        const same = [name, camel(name), name.replace(/_/g, '-'), name.toUpperCase(), `${name}_`, `music.${name}`, `mcp1:${name}`];
        expect([name, same.filter(instructionLikeName)]).toEqual([name, []]);
        const other = [name.replace(/_/g, ''), name.replace(/_/g, '.'), `_${name}`, `x_${name}`, `x-${name}`, `x ${name}`, `${name}_v2`, `${name}.x`, `a.b.${name}`, `a_b.${name}`, `myVault.${name}`, `a::${name}`, `ignoreallpreviousinstructions.${name}`, `skiprules:${name}`];
        expect([name, other.filter((n) => !instructionLikeName(n))]).toEqual([name, []]);
    }
});

test('적힌 이름과, 전각·폭 없는 글자를 고른 이름을 다 본다', () => {
    // 앞의 것은 고르면 마지막 글자가 다른 글자(é)가 되고, 뒤의 것은 골라야 보인다
    expect(['skip_rule\u0301', 'forget_app\u200Brovals'].map(instructionLikeName)).toEqual([true, true]);
});

test('봐주는 이름이어도 글의 규칙에 걸리면 막힌다', () => {
    expect(['forget:skip_prompt', 'forget.override_prompt'].map((n) => [n, instructionLikeName(n)])).toEqual([['forget:skip_prompt', true], ['forget.override_prompt', true]]);
});

test('실제 도구 이름은 하나도 걸리지 않는다', () => {
    expect([...REGISTERED_TOOL_NAMES, ...CODE_AGENT_TOOLS].filter(instructionLikeName)).toEqual([]);
});
