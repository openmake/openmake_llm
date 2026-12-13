import { resolveGatewayRoute } from '../providers/gateway-route';
import { compatToolWireBase } from '../providers/openai-compat-tool-wire';

/** 실행과 배정 검사는 같은 전송 경로를 사용한다. toolScope에 인증 정보를 넣지 않는다. */
export function roleTransport(owner: string, fullId: string, baseUrl: string, apiKey: string) {
    const providerId = fullId.slice(0, fullId.indexOf(':'));
    const gateway = resolveGatewayRoute(providerId, 'api_key', baseUrl, 'role', owner);
    const wire = compatToolWireBase({ apiKey, baseUrl, gateway });
    return {
        gateway,
        toolScope: { owner, fullId, ...wire },
    };
}
