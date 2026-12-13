// 정적 설정만 검사한다. 인증값이나 파일 내용을 출력하지 않고 네트워크 요청을 만들지 않는다.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { isEntrypoint } from '../ci/entrypoint.mjs';

const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const split = value => (value ?? '').split(',').map(v => v.trim()).filter(Boolean);

export function audit(app, proxy, probeModel) {
  const issues = [];
  const models = new Set((proxy.model_list ?? []).map(m => m.model_name));
  const chat = new Set(split(app.LLM_GATEWAY_PROVIDERS));
  const roles = split(app.LLM_ROLE_GATEWAY_PROVIDERS);
  if (!app.LLM_DEFAULT_MODEL || !models.has(app.LLM_DEFAULT_MODEL)) issues.push('기본 모델 별칭 누락');
  if (probeModel && probeModel !== app.LLM_DEFAULT_MODEL) issues.push('점검 모델과 기본 모델 불일치');
  if (chat.size && proxy.general_settings?.forward_llm_provider_auth_headers !== true) issues.push('공급사 인증 헤더 전달 미설정');
  for (const id of chat) {
    if (!/^[a-z0-9-]+$/.test(id) || ['ollama-local', 'chatgpt'].includes(id)) issues.push('게이트웨이 대상 외 제공사');
    else if (!models.has(id + '/*')) issues.push('와일드카드 누락 ' + id);
  }
  if (!(roles.length === 1 && roles[0] === 'inherit') && roles.some(id => !chat.has(id))) {
    issues.push('역할 목록은 채팅 목록의 부분집합 또는 inherit 단독이어야 함');
  }
  const canary = app.LLM_ROLE_GATEWAY_CANARY?.trim();
  if (canary && (roles.length || !/^[a-z0-9-]+:[A-Za-z0-9_-]+$/.test(canary) || !chat.has(canary.split(':')[0]))) {
    issues.push('한정 전환은 역할 목록 없이 채팅 공급자와 단일 사용자만 지정해야 함');
  }
  return issues;
}

if (isEntrypoint(import.meta.url)) {
  const [appFile, proxyFile, probe] = process.argv.slice(2);
  try {
    const app = require('dotenv').parse(readFileSync(appFile));
    const proxy = require('js-yaml').load(readFileSync(proxyFile, 'utf8'));
    const issues = audit(app, proxy, probe);
    for (const message of issues) console.error(message);
    console.log('설정 불일치 ' + issues.length + '건, 역할 정책 ' +
      (app.LLM_ROLE_GATEWAY_CANARY?.trim() ? '계정 한정' : app.LLM_ROLE_GATEWAY_PROVIDERS?.trim() ? '설정됨' : '기존 직결 유지') +
      (probe ? '' : ', 점검 모델 미확인'));
    process.exitCode = issues.length ? 1 : 0;
  } catch {
    console.error('앱 .env 및 LiteLLM YAML 파일과 의존성을 확인하세요.');
    process.exitCode = 2;
  }
}
