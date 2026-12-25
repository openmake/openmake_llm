/** 새 비밀번호 칸의 도움말 — 규칙이 서버와 같은지는 apps/api/src/__tests__/web/password-rules.test.ts 가 실제 검사를 불러 견준다 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { PASSWORD_MIN_LENGTH } from '../../apps/web/lib/password-rules';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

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
