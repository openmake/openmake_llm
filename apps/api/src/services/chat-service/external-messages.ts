/**
 * External Provider 메시지 배열 조립 — 시스템 프롬프트 + history + 현재 turn.
 *
 * external-provider 본체(600줄 CI 가드)에서 분리. 순수 함수 — 입력만으로 messages 를 만든다.
 *
 * @module services/chat-service/external-messages
 */
import { INSTALL_TOOL_NAME } from '../../config/install';
import { splitInstallAnswer } from '../../install/answer';
import { buildExternalSystemPromptParts } from './external-system-prompt';
import { isEmptyAnswerNotice } from '../../prompts/chat-empty-answer';
import { delegatedTurn } from './delegated-turn';
import type { ChatMessage } from '../../llm';
import type { ChatMessageRequest } from '../chat-service-types';
import type { ResolvedProvider } from '../../providers/provider-router';
import type { StreamFromExternalContext } from './external-provider-types';
import type { OrchestrationIntents } from './external-tool-plan';

/** 설치 답변을 낸 턴을 도구를 부른 턴으로 되살린다 — 이력에는 글만 남아 있다(install/answer `splitInstallAnswer`). 설치 답변이 아니면 null */
function installTurn(answer: string, at: number): ChatMessage[] | null {
    const split = splitInstallAnswer(answer);
    if (!split) return null;
    const id = (n: number): string => `call_history_${at}_${n}`;
    return [
        {
            role: 'assistant', content: '',
            tool_calls: split.told.map(({ asked }, n) => ({ type: 'function' as const, id: id(n), function: { name: INSTALL_TOOL_NAME, arguments: { ...asked } } })),
        },
        ...split.told.map(({ result }, n): ChatMessage => ({ role: 'tool', content: JSON.stringify(result), tool_name: INSTALL_TOOL_NAME, tool_call_id: id(n) })),
        ...(split.text ? [{ role: 'assistant' as const, content: split.text }] : []),
    ];
}

/** 요청 1건의 messages 배열을 조립한다. */
export function buildExternalMessages(params: {
    req: ChatMessageRequest;
    resolved: ResolvedProvider;
    /** 도구 호출을 이해하는 모델인가 — 아니면 이력은 글 그대로 둔다 */
    toolCalling: boolean;
    ctx: StreamFromExternalContext;
    /** 통합(add-on)이 이 턴에 넣는 시스템 프롬프트 조각 */
    integrationPromptParts: readonly string[];
    /** 통합(add-on)의 사용자별 고정 조각 */
    userPromptParts?: readonly string[];
    orchestration: OrchestrationIntents;
    wantsSpawn: boolean;
    /** 정적/가변 파트 관측(요청 지문 F24.2) — 조립 결과는 바꾸지 않는다 */
    onPromptParts?: (parts: { staticParts: string[]; dynamicParts: string[] }) => void;
}): ChatMessage[] {
    const { req, resolved, ctx, integrationPromptParts, userPromptParts, orchestration, wantsSpawn } = params;
    const messages: ChatMessage[] = [];

    // 시스템 프롬프트 조립(정적 헌법 → DYNAMIC → 가변)은 external-system-prompt 로 분리.
    const parts = buildExternalSystemPromptParts({ req, resolved, ctx, integrationPromptParts, userPromptParts, orchestration, wantsSpawn });
    params.onPromptParts?.(parts);
    const systemContent = [...parts.staticParts, ...parts.dynamicParts].join('\n\n');
    if (systemContent) {
        messages.push({ role: 'system', content: systemContent });
    }

    // history 에 섞인 system 은 배열에 두지 않고 맨 앞 system 에 병합한다 — 드롭하면
    // 호출자의 지시 계약이 사라지고(2026-08-20 실측), 배열에 남기면 두 번째 system 의
    // 수용 여부가 채팅 템플릿/provider 구현에 의존한다.
    // 근거 전문 + tools 요청 경로의 동일 대응: chat/external-tool-calling.ts
    const clientSystemParts: string[] = [];

    for (const [at, h] of (req.history ?? []).entries()) {
        if (h.role === 'system') {
            if (h.content) clientSystemParts.push(h.content);
            continue;
        }
        const role = h.role === 'user' || h.role === 'assistant'
            ? h.role
            : 'user';
        // 본문 없이 끝난 턴의 안내문은 모델이 쓴 글이 아니다 — 이력에 두면 흉내 낸다(하네스 C3, #2136)
        if (role === 'assistant' && isEmptyAnswerNotice(h.content)) continue;
        // 답이 시작되기 전에 중단된 턴(chat/interrupted-answer) — 빈 assistant 메시지를 거절하는 공급자가 있다
        if (role === 'assistant' && typeof h.content === 'string' && !h.content.trim() && !h.images?.length) continue;
        const installed = params.toolCalling && role === 'assistant' && typeof h.content === 'string' ? installTurn(h.content, at) : null;
        const restored = installed ?? (role === 'assistant' && typeof h.content === 'string'
            ? delegatedTurn({ answer: h.content, at, asked: req.history?.[at - 1], toolCalling: params.toolCalling })
            : null);
        if (restored) {
            messages.push(...restored);
            continue;
        }
        messages.push({
            role,
            content: h.content,
            ...(h.images ? { images: h.images } : {}),
        });
    }

    if (clientSystemParts.length > 0) {
        // 자체 system 이 없는 경우(systemContent 빈 값)엔 클라이언트 system 이 맨 앞 system 이 된다.
        if (messages[0]?.role === 'system') {
            messages[0].content = [messages[0].content, ...clientSystemParts].join('\n\n');
        } else {
            messages.unshift({ role: 'system', content: clientSystemParts.join('\n\n') });
        }
    }

    messages.push({
        role: 'user',
        content: ctx.enhancedMessage || req.message,
        ...(req.images ? { images: req.images } : {}),
    });

    return messages;
}
