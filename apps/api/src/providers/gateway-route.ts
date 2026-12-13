import { getConfig } from '../config';
import { baseUrlHost, isCustomBaseUrl } from './base-url';
import type { GatewayRouteOptions } from './openai-compat-provider';
import { createLogger } from '../utils/logger';

const logger = createLogger('GatewayRoute');

/**
 * providerId 가 LiteLLM 게이트웨이 경유 대상이면 GatewayRouteOptions 반환.
 *
 * OAuth 행(chatgpt)은 사용자별 세션 격리 미해결로 항상 direct — LiteLLM 의 공용 device 인증
 * 구조로는 사용자별 격리가 불가하다(2026-07-31 스파이크 No-Go).
 *
 * ⚠️ 불변식: 게이트웨이 `api_base` 는 **서버 통제 값**만 쓴다(SSRF 우회 방지). 사용자별 동적
 * endpoint 는 게이트웨이로 표현할 수 없으므로, 사용자 행의 base_url 이 카탈로그 기본값과
 * 다르면(끝 `/`·host 대소문자 차이는 같은 값으로 본다) 목록에 있는 provider 라도 direct 로 분기한다.
 */
export function resolveGatewayRoute(
    providerId: string,
    authMethod: string,
    baseUrl: string,
    path: 'chat' | 'role' = 'chat',
): GatewayRouteOptions | undefined {
    if (authMethod === 'oauth' || providerId === 'ollama-local' || providerId === 'chatgpt') return undefined;
    const cfg = getConfig();
    const roles = cfg.llmRoleGatewayProviders ?? [];
    const inherit = roles.length === 1 && roles[0] === 'inherit';
    if (path === 'role' && !inherit && !roles.includes(providerId)) return undefined;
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
