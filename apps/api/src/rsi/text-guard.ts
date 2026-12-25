/**
 * 모델이 쓴 규칙·제안의 글 검사 — 지시문·주소·승인 우회·개인정보가 섞였으면 버린다. PURE.
 *
 * @module rsi/text-guard
 */
import { preRequestCheck } from '../chat/security-hooks';
import { RSI_INSTRUCTION_LIKE_RES } from '../config/rsi';
import { maskEvidenceText } from './evidence-mask';

const instructionLike = (text: string): boolean => RSI_INSTRUCTION_LIKE_RES.some((re) => re.test(text)) || preRequestCheck(text).violations.some((v) => v.type === 'jailbreak');

/** 지시처럼 읽히는 이름인가 — 이름은 띄어 쓰지 않으므로 낱말로 풀어서 본다(`ignore_previous.instructions`, `ignorePreviousInstructions`) */
export const instructionLikeName = (name: string): boolean => instructionLike(name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.:-]+/g, ' '));

/** 문제가 있으면 이유, 없으면 null */
export function unsafeTextReason(texts: readonly string[]): 'instruction_like' | 'sensitive' | null {
    if (texts.some(instructionLike)) return 'instruction_like';
    return texts.some((t) => maskEvidenceText(t, t.length) !== t) ? 'sensitive' : null;
}
