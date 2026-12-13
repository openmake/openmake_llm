/**
 * OpenAI 호환 어댑터의 실제 도구 요청 모양 — 외부 도구 판정(llm/external-tool-policy)이 "무엇을 보냈는가" 를 이 값으로 안다.
 * openai-compat-provider 에서 분리(600줄 가드).
 *
 * 이 어댑터의 streamChat 은 기본적으로 요청에 `tool_choice` 를 싣지 않는다 — 도구가 있으면 실제 전송 방식은 implicit-auto 다.
 * 예외는 하나: 호출자가 `sendToolChoice` 를 켜고(외부 도구 정책 enforce 의 첫 턴 강제), 넘긴 값이 이름 지정(named)이며,
 * 모델 프로필 `namedToolChoice` 가 그 모델의 지원을 실측으로 확정한 경우에만 named tool_choice 를 싣는다.
 * 요청 조립이 바뀌면 이 함수와 openai-compat-tool-wire 시험을 함께 고친다.
 *
 * @module providers/openai-compat-tool-wire
 */
import { CHAT_COMPLETIONS_PATH, keyRefOf, wireToolChoice } from '../llm/external-tool-policy';
import { resolveModelProfile } from '../config/model-profiles';
import type { ChatStreamOptions, ProviderToolWire } from './i-provider';
import type { GatewayRouteOptions } from './openai-compat-provider';

export type CompatToolWireBase = Omit<ProviderToolWire, 'toolCount' | 'choice'>;
type NamedToolChoice = { type: 'function'; function: { name: string } };
type WireOpts = Pick<ChatStreamOptions, 'tools' | 'tool_choice'> & Partial<Pick<ChatStreamOptions, 'modelId' | 'sendToolChoice'>>;

/** 생성 시 1회 — 키는 지문으로만 남긴다. 게이트웨이 경유면 게이트웨이 주소와 경로 접두어가 엔드포인트다. */
export function compatToolWireBase(opts: { apiKey: string; baseUrl: string; gateway?: GatewayRouteOptions }): CompatToolWireBase {
    return {
        keyRef: keyRefOf({ key: opts.apiKey }),
        endpoint: opts.gateway ? `${opts.gateway.url}#${opts.gateway.modelPrefix}` : opts.baseUrl,
        pathVersion: CHAT_COMPLETIONS_PATH,
        via: opts.gateway ? 'gateway' : 'direct',
    };
}

/**
 * PURE(프로필 조회): 이 요청에 실제로 실을 tool_choice — 위 세 조건을 모두 만족할 때의 named 값, 아니면 undefined.
 * 'required'·'auto' 같은 문자열 값은 싣지 않는다(지원 근거를 따로 확인한 적이 없다).
 */
export function compatSendableToolChoice(providerId: string, opts: WireOpts): NamedToolChoice | undefined {
    if (opts.sendToolChoice !== true || !opts.tools?.length) return undefined;
    const choice = opts.tool_choice;
    if (!choice || typeof choice !== 'object' || choice.type !== 'function' || !choice.function?.name) return undefined;
    // 이번 요청에 실린 도구만 지정한다 — 없는 도구를 지정하면 공급사가 요청 전체를 거절한다
    if (!opts.tools.some((t) => t.function.name === choice.function.name)) return undefined;
    return resolveModelProfile(opts.modelId, providerId).namedToolChoice === true ? choice : undefined;
}

export function compatDescribeToolWire(base: CompatToolWireBase, providerId: string, opts: WireOpts): ProviderToolWire {
    const toolCount = opts.tools?.length ?? 0;
    return { ...base, toolCount, choice: wireToolChoice(toolCount, compatSendableToolChoice(providerId, opts)) };
}
