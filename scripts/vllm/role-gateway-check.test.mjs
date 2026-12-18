import { test } from 'node:test';
import assert from 'node:assert/strict';
import { audit, retiredRoleKeys } from './role-gateway-check.mjs';

const app = { LLM_DEFAULT_MODEL: 'chat', LLM_GATEWAY_PROVIDERS: 'one,two' };
const proxy = {
  general_settings: { forward_llm_provider_auth_headers: true },
  model_list: ['chat', 'one/*', 'two/*'].map(model_name => ({ model_name })),
};

test('모델 별칭과 두 제공사가 있으면 채팅·역할 모두 게이트웨이 경유 가능', () => {
  assert.deepEqual(audit(app, proxy), []);
});
test('명시적 예외(OAuth·사용자별 주소)는 게이트웨이 목록에 넣을 수 없다', () => {
  assert.ok(audit({ ...app, LLM_GATEWAY_PROVIDERS: 'one,chatgpt' }, proxy).length);
  assert.ok(audit({ ...app, LLM_GATEWAY_PROVIDERS: 'one,ollama-local' }, proxy).length);
});
test('헤더 전달 누락, 모델 누락, 경로 누락, 모니터링 모델 불일치를 모두 보고한다', () => {
  const errors = audit(app, { model_list: [{ model_name: 'one/*' }] }, 'obsolete');
  assert.equal(errors.length, 4);
  assert.ok(errors.some(msg => msg.includes('two')));
});
test('폐기된 역할 스위치 줄은 불일치로 세지 않고 이름만 알린다', () => {
  const leftover = { ...app, LLM_ROLE_GATEWAY_PROVIDERS: 'inherit', LLM_ROLE_GATEWAY_CANARY: '' };
  assert.deepEqual(audit(leftover, proxy), []);
  assert.deepEqual(retiredRoleKeys(leftover), ['LLM_ROLE_GATEWAY_PROVIDERS', 'LLM_ROLE_GATEWAY_CANARY']);
  assert.deepEqual(retiredRoleKeys(app), []);
});
