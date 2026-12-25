/** 새 비밀번호의 규칙 — 화면이 미리 보는 것(lib/password-rules)과 서버가 막는 것(PASSWORD_POLICY)이 같아야 한다 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { PasswordRule } from '@openmake/shared-types';

import { PASSWORD_POLICY } from '../../apps/api/src/config/runtime-limits-context';
import { missingPasswordRules, PASSWORD_MIN_LENGTH, PASSWORD_SYMBOLS } from '../../apps/web/lib/password-rules';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const server = (password: string): PasswordRule[] => [
  ...(password.length < PASSWORD_POLICY.MIN_LENGTH ? ['length' as const] : []),
  ...(PASSWORD_POLICY.UPPERCASE.test(password) ? [] : ['uppercase' as const]),
  ...(PASSWORD_POLICY.LOWERCASE.test(password) ? [] : ['lowercase' as const]),
  ...(PASSWORD_POLICY.DIGIT.test(password) ? [] : ['digit' as const]),
  ...(PASSWORD_POLICY.SPECIAL.test(password) ? [] : ['special' as const]),
];

test('글자마다 서버와 같게 센다', () => {
  // 서버에 규칙이 늘면 화면에도 더한다
  assert.deepEqual(Object.keys(PASSWORD_POLICY).sort(), ['DIGIT', 'LOWERCASE', 'MIN_LENGTH', 'SPECIAL', 'UPPERCASE']);
  for (let code = 0; code <= 0xffff; code += 1) {
    const char = String.fromCharCode(code);
    assert.deepEqual(missingPasswordRules(char), server(char), `U+${code.toString(16)}`);
  }
  // 안내에 적는 글자는 빠지거나 겹치지 않는다
  assert.equal(new Set(PASSWORD_SYMBOLS).size, PASSWORD_SYMBOLS.length);
});

test('길이의 경계와, 안내대로 적은 것 같지만 거절되는 비밀번호도 서버와 같다', () => {
  assert.equal(PASSWORD_MIN_LENGTH, PASSWORD_POLICY.MIN_LENGTH);
  for (const [password, missing] of [
    ['Abcde1!', ['length']], ['Abcdef1!', []], ['Abcd1!😀', []],
    ['Abcdefg1~', ['special']], ['Abcdefg1€', ['special']], ['Äbcdefg1!', ['uppercase']], ['ABCDEFG1ß!', ['lowercase']], ['Abcdefg１!', ['digit']],
  ] as const) {
    assert.deepEqual(missingPasswordRules(password), missing, password);
    assert.deepEqual(server(password), missing, password);
  }
});

test('도움말은 다섯 언어 모두 세는 글자를 그대로 적는다', () => {
  for (const { settings } of [ko, en, ja, zh, de]) {
    assert.match(settings.password.newHint, new RegExp(`${PASSWORD_MIN_LENGTH}.*\\{symbols\\}$`));
  }
  // 영문만 받는다고 적는다
  assert.match(ko.settings.password.newHint, /영문 대문자·소문자/);
  assert.match(ja.settings.password.newHint, /英大文字・英小文字/);
  assert.match(zh.settings.password.newHint, /英文大写字母、英文小写字母/);
  for (const { settings } of [en, de]) assert.match(settings.password.newHint, /\(A–Z\).*\(a–z\)/);
});
