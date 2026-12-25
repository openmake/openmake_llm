/**
 * 모델이 쓴 규칙·제안의 글 검사 — 지시문·주소·승인 우회·개인정보가 섞였으면 버린다. PURE.
 *
 * @module rsi/text-guard
 */
import { preRequestCheck } from '../chat/security-hooks';
import { RSI_INSTRUCTION_LIKE_NAME_RES, RSI_INSTRUCTION_LIKE_RES, RSI_TOOL_OBJECT_NAME_RE } from '../config/rsi-text-rules';
import { maskEvidenceText } from './evidence-mask';
import { flatText } from './guidance-heads';

/** 적힌 글과, 전각·폭 없는 글자를 고른 글을 다 본다 */
const instructionLike = (text: string): boolean => [text, flatText(text)].some((t) => RSI_INSTRUCTION_LIKE_RES.some((re) => re.test(t)) || preRequestCheck(t).violations.some((v) => v.type === 'jailbreak'));

/** 지시처럼 읽히는 이름인가 — 낱말로 풀어서도 보고(`ignorePreviousInstructions`), 도구의 대상으로 흔한 말을 뺀 나머지를 모두 붙여서도 본다(`ignoreprevious_instructions`) */
export function instructionLikeName(name: string): boolean {
    const words = flatText(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[\s_.:-]+/g, ' ');
    // 뺀 자리에 표시를 남긴다 — 앞뒤의 말이 맞붙어 없던 말이 되지 않게
    const joined = words.replace(RSI_TOOL_OBJECT_NAME_RE, '|').replace(/ /g, '');
    return instructionLike(words) || RSI_INSTRUCTION_LIKE_NAME_RES.some((re) => re.test(joined));
}

/** 문제가 있으면 이유, 없으면 null */
export function unsafeTextReason(texts: readonly string[]): 'instruction_like' | 'sensitive' | null {
    if (texts.some(instructionLike)) return 'instruction_like';
    return texts.some((t) => maskEvidenceText(t, t.length) !== t) ? 'sensitive' : null;
}
