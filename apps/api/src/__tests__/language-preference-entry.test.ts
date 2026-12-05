/**
 * 요청의 설정 언어 입구 정규화(normalizeLanguagePreference) — 지원 언어 코드만 설정으로, 그 밖은 설정 없음.
 * 답변 파이프라인(resolveLanguagePolicy)이 설정으로 보는 값과 정확히 같아야 한다 — 그래야 입구에서 걸러도 답변 언어가 그대로다.
 */
import { normalizeLanguagePreference } from '../chat/language-policy';
import { supportedLanguageSchema } from '../config/env.schema';
import { resolveLanguagePolicy } from '../services/chat-service/language-resolver';

const SUPPORTED = supportedLanguageSchema.options;
const PROTOTYPE_KEYS = ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf', 'isPrototypeOf', 'toLocaleString'];
const VARIANTS = ['en-US', 'zh-CN', 'zh-Hans', 'KO', 'Ko', 'ko-KR', 'pt-BR', 'en_US'];
const UNKNOWN = ['xx', 'kor', 'english', 'ko ko'];
const NOT_STRINGS: unknown[] = [123, 0, true, null, { a: 1 }, ['ko'], { toString: () => 'ko' }];

describe('normalizeLanguagePreference', () => {
    it('지원 언어 코드는 그대로, 앞뒤 공백은 무시한다', () => {
        for (const code of SUPPORTED) {
            expect(normalizeLanguagePreference(code)).toBe(code);
            expect(normalizeLanguagePreference(` ${code}\t`)).toBe(code);
        }
    });

    it('프로토타입 키·변형·모르는 값·빈 글·문자열이 아닌 값은 설정 없음(undefined)', () => {
        for (const v of [...PROTOTYPE_KEYS, ...VARIANTS, ...UNKNOWN, '', '   ', undefined, ...NOT_STRINGS]) {
            expect(normalizeLanguagePreference(v)).toBeUndefined();
        }
    });

    it('답변 파이프라인이 설정으로 보는 값과 같다 — 거른 값은 파이프라인에서도 감지로, 남긴 값은 설정으로', () => {
        const text = '안녕하세요 오늘 날씨 어때요';
        const detected = resolveLanguagePolicy(text, undefined, { log: false })?.resolvedLanguage;
        for (const v of [...SUPPORTED, ...PROTOTYPE_KEYS, ...VARIANTS, ...UNKNOWN]) {
            const policy = resolveLanguagePolicy(text, v, { log: false });
            const kept = normalizeLanguagePreference(v);
            if (kept) expect(policy).toMatchObject({ resolvedLanguage: kept, reason: 'user_preference' });
            else expect(policy?.resolvedLanguage).toBe(detected);
        }
    });
});
