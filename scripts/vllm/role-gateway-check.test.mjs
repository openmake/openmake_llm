import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audit } from './role-gateway-check.mjs';

const app = { LLM_DEFAULT_MODEL: 'chat', LLM_GATEWAY_PROVIDERS: 'one,two', LLM_ROLE_GATEWAY_PROVIDERS: 'inherit' };
const proxy = {
  general_settings: { forward_llm_provider_auth_headers: true },
  model_list: ['chat', 'one/*', 'two/*'].map(model_name => ({ model_name })),
};

test('모델 별칭과 두 제공사가 있으면 전체 편입 가능', () => {
  assert.deepEqual(audit(app, proxy), []);
});
test('명시적 예외를 역할 목록으로 우회할 수 없다', () => {
  assert.ok(audit({ ...app, LLM_ROLE_GATEWAY_PROVIDERS: 'chatgpt' }, proxy).length);
  assert.ok(audit({ ...app, LLM_ROLE_GATEWAY_PROVIDERS: 'inherit,one' }, proxy).length);
});
test('헤더 전달 누락, 모델 누락, 경로 누락, 모니터링 모델 불일치를 모두 보고한다', () => {
  const errors = audit(app, { model_list: [{ model_name: 'one/*' }] }, 'obsolete');
  assert.equal(errors.length, 4);
  assert.ok(errors.some(msg => msg.includes('two')));
});
