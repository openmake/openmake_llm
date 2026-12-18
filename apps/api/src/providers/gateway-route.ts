import { getConfig } from '../config';
import { getProviderCatalogEntry } from '../config/external-providers';
import { baseUrlHost, isCustomBaseUrl } from './base-url';
import type { GatewayRouteOptions } from './openai-compat-provider';
import { createLogger } from '../utils/logger';

const logger = createLogger('GatewayRoute');

/**
 * providerId 가 LiteLLM 게이트웨이 경유 대상이면 GatewayRouteOptions 반환.
 * 채팅과 역할(Planner·Agent·Judge·Research·Spawn·Review·사용자 에이전트) 호출이 같은 규칙 하나를 쓴다 —
 * LLM_GATEWAY_PROVIDERS 에 있는 API 키 provider 는 어느 호출이든 게이트웨이를 거친다.
 * 2026-12-18 역할 전용 스위치(LLM_ROLE_GATEWAY_PROVIDERS·LLM_ROLE_GATEWAY_CANARY)를 없앴다 — 역할 호출이 그 목록 밖이라
 * provider 에 직결돼, 게이트웨이 기록에 남지 않은 채 provider 쪽 300초 504 로 끊겼다(운영 nvidia 에이전트 턴).
 *
 * OAuth 행·OAuth 전용 provider(카탈로그 authMethods 에 api_key 없음)는 사용자별 세션 격리 미해결로 항상 direct —
 * LiteLLM 의 공용 device 인증 구조로는 사용자별 격리가 불가하다(2026-07-31 스파이크 No-Go).
 * 카탈로그에 없는 provider(사용자별 동적 endpoint)도 게이트웨이 YAML 에 대응 경로가 없으므로 direct.
 *
 * ⚠️ 불변식: 게이트웨이 `api_base` 는 **서버 통제 값**만 쓴다(SSRF 우회 방지). 사용자별 동적
 * endpoint 는 게이트웨이로 표현할 수 없으므로, 사용자 행의 base_url 이 카탈로그 기본값과
 * 다르면(끝 `/`·host 대소문자 차이는 같은 값으로 본다) 목록에 있는 provider 라도 direct 로 분기한다.
 */
export function resolveGatewayRoute(
    providerId: string,
    authMethod: string,
    baseUrl: string,
): GatewayRouteOptions | undefined {
    if (authMethod === 'oauth' || !getProviderCatalogEntry(providerId)?.authMethods.includes('api_key')) return undefined;
    const cfg = getConfig();
    if (!cfg.llmGatewayProviders.includes(providerId)) return undefined;
    if (isCustomBaseUrl(providerId, baseUrl)) {
        logger.debug(
            `'${providerId}' base_url 이 카탈로그 기본값과 달라 게이트웨이를 우회(direct) — host=${baseUrlHost(baseUrl)}`,
        );
        return undefined;
    }
    return {
        url: cfg.llmBaseUrl,
        masterKey: cfg.llmApiKey,
        modelPrefix: providerId,
    };
}
