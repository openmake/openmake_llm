/**
 * 연결 관측 — 연결이 끝난 뒤 한 번 부른다. 협상 관측(MCP-1)과 서버 소개 기록을 함께 돌린다.
 * 둘 다 기다리지 않아도 되고 reject 하지 않는다 — 연결·도구 호출에 영향이 없다.
 *
 * @module addons/mcp-runtime/connection-observer
 */
import { observeNegotiation, type NegotiationAuthSource, type NegotiationServerRef, type NegotiationSource } from './negotiation-observer';
import { recordIntroduction, type IntroductionSource } from './server-introduction';

export async function observeConnection(
    config: NegotiationServerRef,
    source: NegotiationSource & IntroductionSource,
    auth: NegotiationAuthSource | undefined,
    tools: readonly { name: string }[],
): Promise<void> {
    await Promise.all([observeNegotiation(config, source, auth), recordIntroduction(config, source, tools)]);
}
