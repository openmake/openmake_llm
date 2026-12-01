/**
 * 설치 요청 판정 — 순수 함수. 규칙은 config/install-intent, 주소 해석은 install/address.
 *
 * 세 단계다: 설치 도구를 보인다(expose) → 첫 턴에 부르게 한다(force) → 요청이 설치 하나뿐이라 모델을 거치지 않고 부른다(call).
 * 헷갈리면 아래 단계로 내려간다 — 어느 단계든 사람이 확인하기 전에는 아무것도 설치되지 않는다.
 *
 * @module services/chat-service/install-intent
 */
import { COMMAND_START_RE, FOREIGN_INSTALL_COMMANDS } from '../../config/install-address';
import { INSTALL_ADDRESS_MAX_CHARS } from '../../config/install';
import {
    GITHUB_OTHER_VIEW_RE, INSTALL_BROAD_VERB_PATTERNS, INSTALL_COMMAND_IN_TEXT_RE, INSTALL_COMPONENT_WORD_RE, INSTALL_FILLER_RE,
    INSTALL_INTENT_EXCLUDE_PATTERNS, INSTALL_PHRASE_RE, INSTALL_REQUEST_RE, INSTALL_TOOL_INTENT_PATTERNS, INSTALL_URL_RE, INSTALL_VERB_PATTERNS, TRAILING_SENTENCE_RE,
} from '../../config/install-intent';
import { installChoicesIn } from '../../install/answer';
import { parseInstallAddress, type InstallAddress } from '../../install/address';
import { looksLikePastedConfig } from '../../install/pasted-config';

export interface InstallIntent {
    /** 설치 도구를 보인다 */
    expose: boolean;
    /** 대상이 하나로 확실하다 — 첫 턴에 설치 도구를 부르게 한다 */
    force: boolean;
    /** 요청이 설치 하나뿐이다 — 이 인자로 바로 부른다 */
    call: { address: string; choice?: string } | null;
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

const NONE: InstallIntent = { expose: false, force: false, call: null };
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

/** 문장에서 이름을 찾아 뺀 나머지 — 없으면 null. 더 긴 이름·주소의 일부는 그 이름이 아니다 */
function withoutName(text: string, name: string): string | null {
    const re = new RegExp(`(?<![\\p{L}\\p{N}_@/.-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_@/-]|\\.[A-Za-z0-9])`, 'iu');
    return name && re.test(text) ? text.replace(re, ' ') : null;
}

/** 앞 답변이 낸 후보 목록에서 고른 것 — 이름(경로로 된 이름은 마지막 조각만 말해도 된다)이나 번호 */
function pickFromChoices(text: string, previousAnswer: string | undefined): InstallIntent | null {
    const offered = installChoicesIn(previousAnswer);
    if (!offered) return null;
    const open: InstallIntent = { expose: true, force: false, call: null };
    const said = (how: (name: string) => string): Array<{ name: string; left: string }> => offered.names.flatMap((name) => {
        const left = withoutName(text, how(name));
        return left === null ? [] : [{ name, left }];
    });
    const whole = said((name) => name);
    const hits = whole.length > 0 ? whole : said((name) => name.split('/').pop() ?? '');
    // "pdf forms" 를 말했으면 "pdf" 를 고른 것이 아니다
    const named = hits.filter((h) => !hits.some((o) => o.name.length > h.name.length && o.name.toLowerCase().includes(h.name.toLowerCase())));
    const left = besidesInstall(named.length === 1 ? named[0].left : text).replace(/번(?:째)?(?:으로|을|를|로)?|[.!~,"'`]/g, ' ').trim();
    const choice = named.length === 1 ? (/[\p{L}\p{N}?？]/u.test(left) ? undefined : named[0].name)
        : named.length === 0 && /^\d{1,3}$/.test(left) ? offered.names[Number(left) - 1] : undefined;
    return choice ? { expose: true, force: true, call: { address: offered.address, choice } } : open;
}

export function detectInstallIntent(message: string | undefined, previousAnswer?: string): InstallIntent {
    const text = (message ?? '').trim();
    if (!text) return NONE;
    // 주소 속 단어(…-mcp·…-plugin)는 무엇을 설치해 달라는 말이 아니다
    const exposed: InstallIntent = some(INSTALL_TOOL_INTENT_PATTERNS, text.replace(INSTALL_URL_RE, ' ')) ? { expose: true, force: false, call: null } : NONE;
    if (text.length > INSTALL_ADDRESS_MAX_CHARS) return exposed;
    // 다른 도구의 설치 명령을 그대로 붙여 넣은 문장 — 명령이 곧 설치 요청이다
    if (!text.includes('\n') && (some(FOREIGN_INSTALL_COMMANDS, text) || (COMMAND_START_RE.test(text) && /\smcp\s+add/.test(text)))) {
        return parseInstallAddress(text).kind === 'unsupported' ? exposed : { expose: true, force: true, call: { address: text } };
    }
    // 후보 이름에는 주소처럼 보이는 것(owner/skill)이 있다 — 고른 것인지를 먼저 본다
    const picked = pickFromChoices(text, previousAnswer);
    if (picked?.call) return picked;
    const target = findTarget(text);
    if (!target && picked) return picked;
    if (!target || GITHUB_OTHER_VIEW_RE.test(target.text)) return exposed;

    const named = INSTALL_COMPONENT_WORD_RE.test(target.rest);
    if (!some(INSTALL_VERB_PATTERNS, target.rest) && !(named && some(INSTALL_BROAD_VERB_PATTERNS, target.rest))) return exposed;
    const address = parseInstallAddress(target.text);
    const onlyExposed: InstallIntent = { expose: true, force: false, call: null };
    if (address.kind === 'unsupported') return address.code === 'ADDRESS_AMBIGUOUS' ? onlyExposed : exposed;
    if (some(INSTALL_INTENT_EXCLUDE_PATTERNS, target.rest)) return INSTALL_REQUEST_RE.test(target.rest) ? onlyExposed : exposed;
    if (!named && needsComponentWord(address, target)) return onlyExposed;
    const only = !/[\p{L}\p{N}]/u.test(besidesInstall(target.rest));
    // 명령 옆에 다른 일이 적혀 있으면 그 명령이 설치할 것인지 알 수 없다
    if (target.command && !named && !only) return onlyExposed;
    return { expose: true, force: true, call: only ? { address: target.text } : null };
}

/** 직전 답변 — 후보 목록에서 고르는 턴인지 볼 때 쓴다 */
export function previousAnswerOf(history: ReadonlyArray<{ role: string; content?: unknown }> | undefined): string | undefined {
    const last = history && history.length > 0 ? history[history.length - 1] : undefined;
    return last?.role === 'assistant' && typeof last.content === 'string' ? last.content : undefined;
}
