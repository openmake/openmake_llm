/**
 * 설치 요청 판정 — 순수 함수. 규칙은 config/install-intent, 주소 해석은 install/address.
 *
 * 세 단계다: 설치 도구를 보인다(expose) → 대상이 확실해 그 인자로 먼저 부른다(calls) → 요청이 설치뿐이라 그 결과가 답이다(only).
 * 헷갈리면 아래 단계로 내려간다 — 어느 단계든 사람이 확인하기 전에는 아무것도 설치되지 않는다.
 *
 * @module services/chat-service/install-intent
 */
import { COMMAND_START_RE, FOREIGN_INSTALL_COMMANDS } from '../../config/install-address';
import { INSTALL_ADDRESS_MAX_CHARS } from '../../config/install';
import {
    GITHUB_OTHER_VIEW_RE, INSTALL_TARGET_PATTERNS, INSTALL_TOOL_USE_PATTERNS, INSTALL_BROAD_VERB_PATTERNS, INSTALL_COMMAND_IN_TEXT_RE, INSTALL_COMPONENT_WORD_RE, INSTALL_CONNECT_TO_PAGE_RE, INSTALL_CONNECT_VERB_PATTERNS, INSTALL_ELSEWHERE_RE, INSTALL_FILLER_RE,
    INSTALL_INTENT_EXCLUDE_PATTERNS, INSTALL_NUMBERED_LINE_RE, INSTALL_PHRASE_RE, INSTALL_PICK_ALL_RE, INSTALL_PICK_BOTH_RE, INSTALL_PICK_FILLER_RE,
    INSTALL_PICK_HINT_RE, INSTALL_PICK_JOINER_RE, INSTALL_PICK_MAX, INSTALL_PICK_NUMBER_RE, INSTALL_PICK_PUNCTUATION_RE, INSTALL_PICK_RANGE_RE,
    INSTALL_REQUEST_RE, INSTALL_TALK_LOOKBACK, INSTALL_TOOL_INTENT_PATTERNS, INSTALL_URL_RE, INSTALL_VERB_PATTERNS, MCP_ENDPOINT_URL_RE, TRAILING_SENTENCE_RE,
} from '../../config/install-intent';
import { installChoicesIn, isInstallAnswer, splitInstallAnswer, type OfferedChoices } from '../../install/answer';
import { addressPlace, parseInstallAddress, type InstallAddress } from '../../install/address';
import { looksLikePastedConfig } from '../../install/pasted-config';

export interface InstallIntent {
    /** 설치 도구를 보인다 */
    expose: boolean;
    /** 대상이 확실하다 — 모델을 거치지 않고 이 인자들로 먼저 부른다(후보에서 여럿을 고르면 하나씩) */
    calls: ReadonlyArray<{ address: string; choice?: string }>;
    /** 요청이 설치뿐이다 — 부른 결과가 그대로 답이다. 아니면 모델이 결과를 받아 나머지를 처리한다 */
    only: boolean;
}

/** 이 대화에서 이어지고 있는 설치 이야기 */
export interface InstallTalk {
    /** 답변에 적힌 후보 목록들 — 마지막에 낸 것부터 */
    lists: readonly OfferedChoices[];
    /** 마지막 목록에 답하는 중인가 — 그 뒤의 답변이 고른 것의 확인 카드뿐이다 */
    replying: boolean;
    /** 마지막 답변이 그 목록인가 */
    atList: boolean;
    /** 그 뒤에 다른 번호 목록이 나왔나 — 번호는 가장 가까운 목록의 것이다 */
    renumbered: boolean;
}

interface Target {
    /** 주소로 보이는 부분 */
    text: string;
    /** 주소를 뺀 문장 — 저장소 이름 속 단어(agent-skills·how-to…)가 판정을 흐리지 않게 한다 */
    rest: string;
    /** 주소임이 분명한 모양(URL·명령·설정) */
    plain: boolean;
    /** 문장 속의 실행 명령 */
    command?: boolean;
}

const NONE: InstallIntent = { expose: false, calls: [], only: false };
const EXPOSED: InstallIntent = { expose: true, calls: [], only: false };
const some = (patterns: readonly RegExp[], text: string): boolean => patterns.some((re) => re.test(text));

/** 문장에서 주소로 보이는 부분 하나 — 없거나 여럿이면 null */
function findTarget(text: string): Target | null {
    const fence = /```[\w-]*\n([\s\S]+?)\n?```/.exec(text);
    if (fence) return { text: fence[1].trim(), rest: text.replace(fence[0], ' '), plain: true };
    const open = text.indexOf('{');
    const close = text.lastIndexOf('}');
    if (open >= 0 && close > open) {
        const json = text.slice(open, close + 1);
        if (looksLikePastedConfig(json)) return { text: json, rest: `${text.slice(0, open)} ${text.slice(close + 1)}`, plain: true };
    }
    const command = INSTALL_COMMAND_IN_TEXT_RE.exec(text);
    if (command) {
        const line = command[1].replace(TRAILING_SENTENCE_RE, '').trim();
        return { text: line, rest: text.replace(line, ' '), plain: true, command: true };
    }
    const urls = [...new Set(text.match(INSTALL_URL_RE) ?? [])];
    if (urls.length > 0) return { text: urls.join(' '), rest: text.replace(INSTALL_URL_RE, ' '), plain: true };
    const tokens = text.split(/\s+/).filter((t) => /^[`'"(]?@?[A-Za-z0-9]/.test(t) && /[/:@]/.test(t));
    return tokens.length === 1 ? { text: tokens[0], rest: text.replace(tokens[0], ' '), plain: false } : null;
}

/** 이름만으로는 주소인지 확실하지 않은 것 — 무엇을 설치하는지 적혀 있을 때만 스스로 부른다 */
function needsComponentWord(a: InstallAddress, target: Target): boolean {
    if (a.kind === 'remote') return !/mcp/i.test(a.url);
    return !target.plain && (a.kind === 'git' || a.kind === 'named');
}

/** 설치를 뜻하는 어구와 설치할 것을 가리키는 말을 빼고 남은 것 */
const besidesInstall = (text: string): string => text.replace(INSTALL_PHRASE_RE, ' ').replace(INSTALL_FILLER_RE, ' ');

/** 문장 속의 이름 — 더 긴 이름·주소의 일부는 그 이름이 아니다 */
const nameRe = (name: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_@/.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_@/-]|\\.[A-Za-z0-9])`, 'giu');

const blank = (said: string): string => ' '.repeat(said.length);
const longestFirst = (a: string, b: string): number => b.length - a.length;

/** 이름의 마지막 조각(경로가 아니면 이름 그대로) → 그 조각으로 끝나는 이름들 */
function tailsOf(names: readonly string[]): Map<string, string[]> {
    const tails = new Map<string, string[]>();
    for (const name of names) {
        const tail = name.slice(name.lastIndexOf('/') + 1).toLowerCase();
        if (tail) tails.set(tail, [...(tails.get(tail) ?? []), name]);
    }
    return tails;
}

/** 후보의 이름을 말했나 — 이름의 마지막 조각이어도 */
const mentions = (text: string, { names }: OfferedChoices): boolean => [...names, ...tailsOf(names).keys()].some((name) => nameRe(name).test(text));

interface Picks {
    /** 고른 이름 — 말한 차례대로 */
    names: string[];
    /** 이름으로 가리킨 것이 있다 · 번호로 가리킨 것이 있다 */
    named: boolean;
    numbered: boolean;
    /** 고르는 말뿐이고 무엇을 골랐는지 분명하다 */
    only: boolean;
}

/** 문장이 후보 목록에서 가리키는 것 */
function picksIn(text: string, { names }: OfferedChoices): Picks {
    const said: Array<{ at: number; name: string | undefined }> = [];
    let left = text.replace(INSTALL_PICK_JOINER_RE, blank);
    // 읽은 자리는 같은 길이의 빈칸으로 덮는다 — 말한 차례가 남고, 긴 이름 속의 짧은 이름이나 이름 속의 번호를 다시 읽지 않는다
    const take = (re: RegExp, read: (m: RegExpExecArray) => ReadonlyArray<string | undefined>): void => {
        for (const m of left.matchAll(re)) said.push(...read(m).map((name) => ({ at: m.index, name })));
        left = left.replace(re, blank);
    };
    for (const name of [...names].sort(longestFirst)) take(nameRe(name), () => [name]);
    const tails = tailsOf(names);
    for (const tail of [...tails.keys()].sort(longestFirst)) {
        const owners = tails.get(tail) ?? [];
        take(nameRe(tail), () => (owners.length === 1 ? owners : [undefined]));
    }
    const byName = said.length;
    take(INSTALL_PICK_RANGE_RE, ([, from, to]) => (Number(from) >= 1 && Number(from) < Number(to) && Number(to) <= names.length ? names.slice(Number(from) - 1, Number(to)) : [undefined]));
    take(INSTALL_PICK_NUMBER_RE, ([, n]) => [names[Number(n) - 1]]);
    const byNumber = said.length - byName;
    if (said.length === 0) {
        take(INSTALL_PICK_BOTH_RE, () => (names.length === 2 ? names : [undefined]));
        take(INSTALL_PICK_ALL_RE, () => names);
    }
    const rest = [INSTALL_PICK_BOTH_RE, INSTALL_PICK_ALL_RE, INSTALL_PICK_FILLER_RE, INSTALL_PICK_PUNCTUATION_RE].reduce((t, re) => t.replace(re, ' '), besidesInstall(left));
    const chosen = [...new Set(said.sort((a, b) => a.at - b.at).map((s) => s.name))];
    return {
        names: chosen.filter((name): name is string => name !== undefined),
        named: byName > 0,
        numbered: byNumber > 0,
        only: chosen.length > 0 && !chosen.includes(undefined) && !/[\p{L}\p{N}?？]/u.test(rest),
    };
}

/** 앞 답변의 후보 목록에서 고르는 말 — 고르기뿐이면 바로 부르고, 고르는 이야기면 도구를 보인다 */
function pickFromTalk(text: string, talk: InstallTalk): InstallIntent | null {
    const [latest, ...earlier] = talk.lists;
    if (!latest) return null;
    const picks = picksIn(text, latest);
    // 다른 이야기가 끼었으면 번호는 그 이야기의 것일 수 있다 — 이름을 대며 설치해 달라고 할 때만 부른다
    const sure = talk.replying || (picks.named && !picks.numbered && some(INSTALL_VERB_PATTERNS, text));
    if (picks.only && sure && picks.names.length <= INSTALL_PICK_MAX) {
        return { expose: true, calls: picks.names.map((choice) => ({ address: latest.address, choice })), only: true };
    }
    const byNumber = picks.numbered && picks.names.length > 0 && !talk.renumbered;
    const about = picks.named || byNumber || earlier.some((list) => mentions(text, list)) || (talk.replying && INSTALL_PICK_HINT_RE.test(text));
    return talk.atList || about ? EXPOSED : null;
}

/** 답변에 이 후보들의 것이 아닌 번호 목록이 있나 */
function hasOtherNumbers(answer: string, list: OfferedChoices): boolean {
    const lines = answer.match(INSTALL_NUMBERED_LINE_RE) ?? [];
    return lines.length > 0 && !mentions(lines.join('\n'), list);
}

/** 대화 이력에서 이어지고 있는 설치 이야기 — 이력은 클라이언트가 보낸 값일 수 있어 모양을 믿지 않는다 */
export function installTalkOf(history: ReadonlyArray<{ role: string; content?: unknown }> | undefined): InstallTalk | undefined {
    const turns: ReadonlyArray<{ role?: string; content?: unknown } | null | undefined> = Array.isArray(history) ? history.slice(-INSTALL_TALK_LOOKBACK.MESSAGES) : [];
    const lists: OfferedChoices[] = [];
    // 마지막 목록 뒤에 나온 답변 — 확인 카드·그 밖의 것
    let cards = 0;
    const others: string[] = [];
    let latest = { replying: false, atList: false, renumbered: false };
    for (const turn of [...turns].reverse()) {
        if (turn?.role !== 'assistant' || typeof turn.content !== 'string') continue;
        const answer = turn.content.length <= INSTALL_TALK_LOOKBACK.ANSWER_CHARS ? turn.content : '';
        const list = installChoicesIn(answer);
        if (list) {
            if (lists.length === 0) latest = { replying: others.length === 0, atList: others.length === 0 && cards === 0, renumbered: others.some((other) => hasOtherNumbers(other, list)) };
            lists.push(list);
        } else if (isInstallAnswer(answer)) cards++;
        else if (others.push(answer) > INSTALL_TALK_LOOKBACK.OTHER_ANSWERS) break;
    }
    return lists.length > 0 || cards > 0 ? { lists, ...latest } : undefined;
}

/** 요청으로 읽을 글 — 긴 글은 붙여 넣은 자료라 설치 요청으로 보지 않는다 */
function requestText(message: string | undefined): string {
    const text = (message ?? '').trim();
    return text.length > INSTALL_ADDRESS_MAX_CHARS ? '' : text;
}

/** 주소를 뺀 나머지 말 */
function besidesAddress(message: string | undefined): string {
    const text = requestText(message);
    return findTarget(text)?.rest ?? text;
}

/** 사용자가 이 메시지에 주소로 적은 곳인가 */
export function wroteAddressOf(message: string | undefined, place: string): boolean {
    return requestText(message).match(INSTALL_URL_RE)?.some((address) => addressPlace(address) === place) ?? false;
}

/** 주소를 읽어 후보 목록이 나왔을 때 이어 부를 호출 — 나머지가 그 목록에서 고르는 말뿐일 때만 */
export function picksAfterReading(message: string | undefined, answer: string | undefined): InstallIntent['calls'] {
    const talk = installTalkOf([{ role: 'assistant', content: answer }]);
    return (talk ? pickFromTalk(besidesAddress(message), talk) : null)?.calls ?? [];
}

/**
 * 답에 실을 설치 결과 — 고르라는 목록 뒤에 같은 주소에서 사용자가 이 메시지에서 고른 것만 이어 나왔으면 그 목록은 뺀다(이미 답한 질문이다).
 * 모델이 스스로 고른 것이 있으면 남긴다 — 사용자가 나머지를 보고 다시 고른다.
 */
export function withoutAnsweredChoices(answers: readonly string[], message: string | undefined): string[] {
    const told = answers.map((answer) => splitInstallAnswer(answer)?.told ?? []);
    return answers.filter((_, i) => !told[i].some(({ asked: { address }, result: { choices: names } }) => {
        if (!names) return false;
        const chosen = told.slice(i + 1).flat().filter(({ asked }) => asked.address === address).map(({ asked }) => asked.choice ?? '');
        const said = picksIn(besidesAddress(message), { address, names }).names;
        return chosen.length > 0 && chosen.every((choice) => said.includes(choice));
    }));
}

export function detectInstallIntent(message: string | undefined, talk?: InstallTalk): InstallIntent {
    const text = (message ?? '').trim();
    if (!text) return NONE;
    // 주소 속 단어(…-mcp·…-plugin)는 무엇을 설치해 달라는 말이 아니다. 설치 이야기 중이면 "이것도 설치해줘" 만으로 충분하다
    const spoken = text.replace(INSTALL_URL_RE, ' ');
    let exposed = some(INSTALL_TOOL_INTENT_PATTERNS, spoken) || (talk && some(INSTALL_VERB_PATTERNS, spoken)) ? EXPOSED : NONE;
    if (text.length > INSTALL_ADDRESS_MAX_CHARS) return exposed;
    // 다른 도구의 설치 명령을 그대로 붙여 넣은 문장 — 명령이 곧 설치 요청이다
    if (!text.includes('\n') && (some(FOREIGN_INSTALL_COMMANDS, text) || (COMMAND_START_RE.test(text) && /\smcp\s+add/.test(text)))) {
        return parseInstallAddress(text).kind === 'unsupported' ? exposed : { expose: true, calls: [{ address: text }], only: true };
    }
    // 후보 이름에는 주소처럼 보이는 것(owner/skill)이 있다 — 고른 것인지를 먼저 본다
    const picked = talk ? pickFromTalk(text, talk) : null;
    if (picked && picked.calls.length > 0) return picked;
    exposed = picked ?? exposed;
    const target = findTarget(text);
    if (!target || GITHUB_OTHER_VIEW_RE.test(target.text)) return exposed;

    const named = INSTALL_COMPONENT_WORD_RE.test(target.rest);
    const address = parseInstallAddress(target.text);
    const explicit = some(INSTALL_VERB_PATTERNS, target.rest);
    // "표에 추가해줘"·"add … to my notes" 의 동사는 여기에 설치해 달라는 말이 아니다
    const rest = target.rest.replace(INSTALL_ELSEWHERE_RE, ' ');
    // 지우고 나면 앞에 남는 "추가하고" 가 설치 쪽의 동사다("MCP 추가하고 결과를 표에 추가해줘")
    const andThen = rest !== target.rest && /(?:추가|등록|연결|연동)\s*하고/.test(rest);
    const installs = explicit || (named && (andThen || some(INSTALL_BROAD_VERB_PATTERNS, rest)));
    // "https://mcp.example.com/mcp 연결해줘" — 주소 모양이 무엇을 붙이는지 말해 준다
    const connects = !installs && address.kind === 'remote' && MCP_ENDPOINT_URL_RE.test(address.url) && some(INSTALL_CONNECT_VERB_PATTERNS, rest);
    if (!installs && !connects) return exposed;
    if (address.kind === 'unsupported') return address.code === 'ADDRESS_AMBIGUOUS' ? EXPOSED : exposed;
    if (some(INSTALL_INTENT_EXCLUDE_PATTERNS, target.rest)) return INSTALL_REQUEST_RE.test(rest) ? EXPOSED : exposed;
    if (!named && needsComponentWord(address, target)) return EXPOSED;
    const only = !/[\p{L}\p{N}]/u.test(besidesInstall(target.rest));
    // 넓은 동사만으로 본 설치는, 구성요소가 도구로 쓰이거나 상태를 말하는 문장이면
    // 설치 이야기가 아니다("MCP 로 … 가져와"). 그 밖의 섞인 요청은 도구만 보이고
    // 모델이 고른다 — 스스로 부르는 것은 요청이 설치뿐일 때만이다.
    if (!explicit && address.kind === 'remote' && !MCP_ENDPOINT_URL_RE.test(address.url) && INSTALL_CONNECT_TO_PAGE_RE.test(text)) return exposed;
    if (!explicit && installs && !only && some(INSTALL_TARGET_PATTERNS, rest)) return EXPOSED;
    if (!explicit && installs && some(INSTALL_TOOL_USE_PATTERNS, rest)) return exposed;
    if (!explicit && installs && !only) return EXPOSED;
    // 명령·엔드포인트 옆에 다른 일이 적혀 있으면 그것을 설치하라는 말인지 알 수 없다
    if ((connects || (target.command && !named)) && !only) return EXPOSED;
    return { expose: true, calls: [{ address: target.text }], only };
}
