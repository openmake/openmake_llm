/**
 * OpenAI 호환 어댑터의 실제 도구 요청 모양 — 외부 도구 판정(llm/external-tool-policy)이 "무엇을 보냈는가" 를 이 값으로 안다.
 * openai-compat-provider 에서 분리(600줄 가드).
 *
 * 이 어댑터의 streamChat 은 요청에 `tool_choice` 를 싣지 않는다(첫 턴 강제도 외부로는 나가지 않는다) — 도구가 있으면
 * 실제 전송 방식은 항상 implicit-auto 다. 요청 조립이 바뀌면 이 함수와 openai-compat-tool-wire 시험을 함께 고친다.
 *
 * @module providers/openai-compat-tool-wire
 */
import { CHAT_COMPLETIONS_PATH, keyRefOf, wireToolChoice } from '../llm/external-tool-policy';
import type { ChatStreamOptions, ProviderToolWire } from './i-provider';
import type { GatewayRouteOptions } from './openai-compat-provider';

export type CompatToolWireBase = Omit<ProviderToolWire, 'toolCount' | 'choice'>;

/** 생성 시 1회 — 키는 지문으로만 남긴다. 게이트웨이 경유면 게이트웨이 주소와 경로 접두어가 엔드포인트다. */
export function compatToolWireBase(opts: { apiKey: string; baseUrl: string; gateway?: GatewayRouteOptions }): CompatToolWireBase {
    return {
        keyRef: keyRefOf({ key: opts.apiKey }),
        endpoint: opts.gateway ? `${opts.gateway.url}#${opts.gateway.modelPrefix}` : opts.baseUrl,
        pathVersion: CHAT_COMPLETIONS_PATH,
        via: opts.gateway ? 'gateway' : 'direct',
    };
}

export function compatDescribeToolWire(base: CompatToolWireBase, opts: Pick<ChatStreamOptions, 'tools' | 'tool_choice'>): ProviderToolWire {
    const toolCount = opts.tools?.length ?? 0;
    // tool_choice 는 요청에 싣지 않으므로 opts.tool_choice 와 무관하게 생략으로 본다
    return { ...base, toolCount, choice: wireToolChoice(toolCount, undefined) };
}
