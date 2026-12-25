/** 새 비밀번호의 규칙 — 화면이 미리 보는 것(apps/web/lib/password-rules)과 서버의 실제 검사(validatePasswordComplexity)가 글자 하나까지 같아야 한다. */
import type { PasswordRule } from '@openmake/shared-types';
import { SCHEMA_LIMITS } from '../../config/http-data-limits';
import { PASSWORD_POLICY } from '../../config/runtime-limits';
import { validatePasswordComplexity } from '../../services/AuthService';

// 화면 문구를 고르는 쪽은 여기서 보지 않는다 — 웹의 문구 쪽 모듈은 api Jest 가 읽지 못한다
jest.mock('next-intl', () => ({ useTranslations: jest.fn() }));
jest.mock('../../../../web/lib/server-error-text', () => ({ useServerText: jest.fn() }));

// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
const { missingPasswordRules, PASSWORD_MIN_LENGTH, PASSWORD_SYMBOLS } = require('../../../../web/lib/password-rules') as {
    missingPasswordRules: (password: string) => PasswordRule[];
    PASSWORD_MIN_LENGTH: number;
    PASSWORD_SYMBOLS: string;
};

/** 서버가 실제로 부르는 검사의 답 */
const server = (password: string): PasswordRule[] => {
    const { valid, details } = validatePasswordComplexity(password);
    const rules = (details as { rules?: PasswordRule[] }).rules ?? [];
    expect(valid).toBe(rules.length === 0);
    return rules;
};

it('글자마다 서버와 같게 센다', () => {
    // 서버에 규칙이 늘면 화면에도 더한다 — 여기 적은 글자와 길이만으로는 새 규칙을 알아채지 못한다
    expect(Object.keys(PASSWORD_POLICY).sort()).toEqual(['DIGIT', 'LOWERCASE', 'MIN_LENGTH', 'SPECIAL', 'UPPERCASE']);
    const wrong: string[] = [];
    for (let code = 0; code <= 0xffff; code += 1) {
        const char = String.fromCharCode(code);
        const { details } = validatePasswordComplexity(char);
        if (String(missingPasswordRules(char)) !== String((details as { rules?: PasswordRule[] }).rules)) wrong.push(`U+${code.toString(16)}`);
    }
    expect(wrong).toEqual([]);
    // 안내에 적는 글자는 빠지거나 겹치지 않는다
    expect(new Set(PASSWORD_SYMBOLS).size).toBe(PASSWORD_SYMBOLS.length);
});

it('최소 길이는 화면·서버의 검사·요청 형식이 모두 같다', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(PASSWORD_POLICY.MIN_LENGTH);
    expect(SCHEMA_LIMITS.auth.PASSWORD_MIN).toBe(PASSWORD_POLICY.MIN_LENGTH);
});

it.each([
    ['Abcde1!', ['length']], ['Abcdef1!', []], ['Abcd1!😀', []],
    ['Abcdefg1~', ['special']], ['Abcdefg1€', ['special']], ['Äbcdefg1!', ['uppercase']], ['ABCDEFG1ß!', ['lowercase']], ['Abcdefg１!', ['digit']],
    ['', ['length', 'uppercase', 'lowercase', 'digit', 'special']],
] as Array<[string, PasswordRule[]]>)('%s — 길이의 경계와, 안내대로 적은 것 같지만 거절되는 것도 서버와 같다', (password, missing) => {
    expect(server(password)).toEqual(missing);
    expect(missingPasswordRules(password)).toEqual(missing);
});
