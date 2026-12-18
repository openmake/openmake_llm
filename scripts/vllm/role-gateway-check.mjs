// 정적 설정만 검사한다. 인증값이나 파일 내용을 출력하지 않고 네트워크 요청을 만들지 않는다.
// 채팅과 역할(Planner·Agent·Judge 등) 호출이 LLM_GATEWAY_PROVIDERS 하나를 따른다 — 역할 전용 목록·카나리는 2026-12-18 폐기.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isEntrypoint } from '../ci/entrypoint.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const split = value => (value ?? '').split(',').map(v => v.trim()).filter(Boolean);
/** 앱이 더는 읽지 않는 역할 전용 스위치 — 남아 있으면 안내만 한다(불일치로 세지 않는다) */
export const RETIRED_ROLE_KEYS = ['LLM_ROLE_GATEWAY_PROVIDERS', 'LLM_ROLE_GATEWAY_CANARY'];

export function audit(app, proxy, probeModel) {
  const issues = [];
  const models = new Set((proxy.model_list ?? []).map(m => m.model_name));
  const chat = new Set(split(app.LLM_GATEWAY_PROVIDERS));
  if (!app.LLM_DEFAULT_MODEL || !models.has(app.LLM_DEFAULT_MODEL)) issues.push('기본 모델 별칭 누락');
  if (probeModel && probeModel !== app.LLM_DEFAULT_MODEL) issues.push('점검 모델과 기본 모델 불일치');
  if (chat.size && proxy.general_settings?.forward_llm_provider_auth_headers !== true) issues.push('공급사 인증 헤더 전달 미설정');
  for (const id of chat) {
    if (!/^[a-z0-9-]+$/.test(id) || ['ollama-local', 'chatgpt'].includes(id)) issues.push('게이트웨이 대상 외 제공사');
    else if (!models.has(id + '/*')) issues.push('와일드카드 누락 ' + id);
  }
  return issues;
}

/** .env 에 남은 폐기 스위치 이름(값은 보지 않는다) */
export function retiredRoleKeys(app) {
  return RETIRED_ROLE_KEYS.filter(k => Object.hasOwn(app, k));
}

if (isEntrypoint(import.meta.url)) {
  const [appFile, proxyFile, probe] = process.argv.slice(2);
  try {
    const app = require('dotenv').parse(readFileSync(appFile));
    const proxy = require('js-yaml').load(readFileSync(proxyFile, 'utf8'));
    const issues = audit(app, proxy, probe);
    for (const message of issues) console.error(message);
    const leftover = retiredRoleKeys(app);
    console.log('설정 불일치 ' + issues.length + '건, 채팅·역할 게이트웨이 경유 ' + split(app.LLM_GATEWAY_PROVIDERS).length + '개 제공사' +
      (leftover.length ? ', 읽지 않는 옛 줄 ' + leftover.join('·') : '') +
      (probe ? '' : ', 점검 모델 미확인'));
    process.exitCode = issues.length ? 1 : 0;
  } catch {
    console.error('앱 .env 및 LiteLLM YAML 파일과 의존성을 확인하세요.');
    process.exitCode = 2;
  }
}
