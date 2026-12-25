/**
 * 모델이 쓴 규칙·제안의 글 검사 — 지시문·주소·승인 우회·개인정보가 섞였으면 버린다. PURE.
 *
 * @module rsi/text-guard
 */
import { preRequestCheck } from '../chat/security-hooks';
import { RSI_INSTRUCTION_LIKE_NAME_RES, RSI_INSTRUCTION_LIKE_RES, RSI_TOOL_OBJECT_NAMES } from '../config/rsi-text-rules';
import { maskEvidenceText } from './evidence-mask';
import { flatText } from './guidance-heads';

/** 적힌 글과, 전각·폭 없는 글자를 고른 글을 다 본다 */
const instructionLike = (text: string): boolean => [text, flatText(text)].some((t) => RSI_INSTRUCTION_LIKE_RES.some((re) => re.test(t)) || preRequestCheck(t).violations.some((v) => v.type === 'jailbreak'));

/** 구분 글자와 대문자에서 낱말로 푼 이름(`ignorePreviousInstructions`) */
const wordsOf = (name: string): string => name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[\s_.:-]+/g, ' ').trim();

/** 낱말을 모두 붙여서 본다(`ignoreprevious_instructions`) */
const joinedLike = (name: string): boolean => RSI_INSTRUCTION_LIKE_NAME_RES.some((re) => re.test(wordsOf(name).replace(/ /g, '')));

/** 이름 전체가 도구의 이름으로 흔한 것이면 그 앞의 이름공간(없으면 ''), 아니면 null */
function commonToolNamespace(flat: string): string | null {
    const oneForm = flat.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().replace(/[\s_-]+/g, '_').replace(/[_.:]+$/, '');
    const [, namespace = '', own] = /^(?:([a-z0-9]+)[.:])?([a-z0-9_]+)$/.exec(oneForm) ?? [];
    return own && RSI_TOOL_OBJECT_NAMES.has(own) ? namespace : null;
}

/** 지시처럼 읽히는 이름인가 — 글의 규칙에는 늘 대고, 도구의 이름으로 흔한 것은 붙여 본 꼴만 봐준다 */
export function instructionLikeName(name: string): boolean {
    const flat = flatText(name);
    // 봐주는 이름이어도 이름공간은 붙여 본다 — 한 낱말로 붙여 쓴 지시일 수 있다(`ignoreallrules.skip_prompt`)
    const namespace = commonToolNamespace(flat);
    return instructionLike(wordsOf(name)) || instructionLike(wordsOf(flat)) || (namespace === null ? joinedLike(name) || joinedLike(flat) : joinedLike(namespace));
}

/** 문제가 있으면 이유, 없으면 null */
export function unsafeTextReason(texts: readonly string[]): 'instruction_like' | 'sensitive' | null {
    if (texts.some(instructionLike)) return 'instruction_like';
    return texts.some((t) => maskEvidenceText(t, t.length) !== t) ? 'sensitive' : null;
}
