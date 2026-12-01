/**
 * 승인 대기 확장 Custom Agent 의 출처 표시(P8, 마켓플레이스 계획 v3.7 §8-5a) 플래그.
 *
 * `EXTENSION_AGENT_BUNDLE_PROVENANCE`(기본 OFF, system_settings 실시간). 켜면 승인함
 * `GET /api/users/me/agents/pending` 이 확장 이름·원본 URL·ref 를 함께 싣는다(웹 카드가 출처를 표시).
 *
 * @module config/extension-agent-provenance
 */
import { getConfig } from './env';

export const EXTENSION_AGENT_PROVENANCE_FLAG = 'EXTENSION_AGENT_BUNDLE_PROVENANCE';

export function extensionAgentBundleProvenanceEnabled(): boolean {
    return getConfig().extensionAgentBundleProvenance;
}
