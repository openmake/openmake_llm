/**
 * 모델이 쓴 규칙·제안의 글 검사 — 지시문·주소·승인 우회·개인정보가 섞였으면 버린다. PURE.
 *
 * @module rsi/text-guard
 */
import { preRequestCheck } from '../chat/security-hooks';
import { RSI_INSTRUCTION_LIKE_RES } from '../config/rsi';
import { maskEvidenceText } from './evidence-mask';

/** 문제가 있으면 이유, 없으면 null */
export function unsafeTextReason(texts: readonly string[]): 'instruction_like' | 'sensitive' | null {
    if (texts.some((t) => RSI_INSTRUCTION_LIKE_RES.some((re) => re.test(t)) || preRequestCheck(t).violations.some((v) => v.type === 'jailbreak'))) return 'instruction_like';
    return texts.some((t) => maskEvidenceText(t, t.length) !== t) ? 'sensitive' : null;
}
