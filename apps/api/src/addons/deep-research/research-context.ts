/**
 * ============================================================
 * 딥리서치 컨텍스트 — 스킬 지식 + MCP 도구 근거 수집
 * ============================================================
 *
 * 딥리서치는 웹검색·스크래핑 전용 결정적 파이프라인이라 **MCP 도구도 스킬도
 * 전달되지 않았다**(2026-07-26 점검). 채팅·에이전트 작업은 둘 다 쓰는데 리서치만
 * 사내 데이터·전문 지식에 접근할 수 없었다.
 *
 * 이 모듈이 두 가지를 붙인다:
 *   ① 스킬 지식 — 활성 스킬 매니페스트를 프롬프트 앞에 주입 (분해·합성·보고서)
 *   ② MCP 근거 — 도구를 1회 호출해 얻은 결과를 SearchResult 로 변환, 웹 소스와
 *      동일하게 합성·인용 파이프라인에 태운다
 *
 * 도구폭주 방지: 전체 카탈로그(~150)를 넘기면 vLLM 문법 컴파일이 폭주한다(실측
 * 101s). 목표 관련성 top-K 로 캡하고 턴 수도 제한한다.
 *
 * @module services/deep-research/research-context
 */
import type { ChatMessage, LLMClient, ToolCall, ToolDefinition } from '../../llm';
import type { SearchResult } from '../../tools/web-search';
import { getToolRuntime } from '../../runtime-ports/tool-runtime';
import { getSkillRuntime } from '../../runtime-ports/skill-runtime';
import { selectRelevantToolsEmbedding } from '../../services/agent-task/tool-selector-embedding';
import { filterRestrictedTools } from '../../services/chat-service/tool-restrictions';
import { RESEARCH_CONTEXT } from './config';
import { createLogger } from '../../utils/logger';
import { brokenEvidenceCallResult, DEEP_RESEARCH_MCP_EVIDENCE_SYSTEM_PROMPT, EVIDENCE_CALL_DONE_RESULT } from './mcp-evidence-prompt';

const logger = createLogger('DeepResearch:Context');

/**
 * 딥리서치의 스킬 스코프 sentinel — 산업 agent 페르소나를 우회하므로
 * `__global__` + `user:{userId}` 스킬만 매칭된다 (agent-task 의 `__agent_task__` 관행).
 */
const RESEARCH_SKILL_AGENT_ID = '__deep_research__';

/** MCP 도구 결과를 소스로 표시할 때 쓰는 스킴 — 스크래핑 대상에서 제외된다. */
const MCP_SOURCE_SCHEME = 'mcp://';

/**
 * 활성 스킬 지식 블록. 실패/부재 시 '' — 리서치 흐름을 막지 않는다.
 */
export async function buildResearchSkillBlock(userId?: string): Promise<string> {
    if (!userId || userId === 'guest') return '';
    try {
        const block = await getSkillRuntime().buildManifestPrompt(RESEARCH_SKILL_AGENT_ID, userId);
        if (block) logger.info(`[DeepResearch] 스킬 지식 주입 [${block.skillNames.join(', ')}]`);
        return block?.prompt ?? '';
    } catch (e) {
        logger.debug(`스킬 주입 실패 — 무시: ${e instanceof Error ? e.message : e}`);
        return '';
    }
}

/** 프롬프트 앞에 스킬 블록을 붙인다 (블록이 비면 원본 그대로). */
export function withSkillContext(prompt: string, skillBlock: string): string {
    return skillBlock ? `${skillBlock}\n\n---\n\n${prompt}` : prompt;
}

/** 근거 도구 한 번을 부르는 데 쓰는 것 */
interface EvidenceCallContext { userId: string; userRole?: 'admin' | 'user' | 'guest'; abortSignal?: AbortSignal }

/** 도구 호출 하나를 실행해 근거로 바꾼다. 근거가 되지 못하면(오류·중단·짧은 결과·실행 실패) null. index 는 출처 주소의 번호다. */
async function runEvidenceCall(call: ToolCall, index: number, p: EvidenceCallContext): Promise<SearchResult | null> {
    const name = call.function.name;
    try {
        const args = (call.function.arguments ?? {}) as Record<string, unknown>;
        const ctx = { userId: p.userId, role: p.userRole ?? 'user' } as const;
        const mcp = getToolRuntime();
        const out = p.abortSignal ? await mcp.executeTool(name, args, ctx, { signal: p.abortSignal }) : await mcp.executeTool(name, args, ctx);
        // 실행 중 중단 — 그 결과(중단 안내 문구)는 근거가 아니다. 부르는 쪽이 앞서 모은 근거만 두고 멈춘다.
        if (p.abortSignal?.aborted) return null;
        // 도구 오류 결과는 길어도 근거가 아니다(오류·교정 안내 문구가 출처로 인용되지 않게)
        if (out.isError) {
            logger.info(`[DeepResearch] MCP 도구 '${name}' 오류 결과 — 근거에서 제외`);
            return null;
        }
        // MCPToolResult → 텍스트 (content 배열의 text 파트 결합)
        const text = (out.content ?? [])
            .map((c) => (typeof c === 'object' && c && 'text' in c ? String((c as { text?: unknown }).text ?? '') : ''))
            .join('\n')
            .trim();
        if (!text || text.length < RESEARCH_CONTEXT.MCP_MIN_RESULT_CHARS) return null;
        logger.info(`[DeepResearch] MCP 근거 확보: ${name} (${text.length}자)`);
        return {
            title: `MCP 도구 결과: ${name}`,
            // 스크래핑 대상에서 제외되도록 별도 스킴을 쓴다 (호출자가 scrapedUrls 에 등록)
            url: `${MCP_SOURCE_SCHEME}${name}/${index}`,
            snippet: text.slice(0, RESEARCH_CONTEXT.MCP_SNIPPET_CHARS),
            fullContent: text.slice(0, RESEARCH_CONTEXT.MCP_RESULT_CHAR_CAP),
            source: `mcp/${name}`,
        };
    } catch (e) {
        logger.warn(`[DeepResearch] MCP 도구 '${name}' 실행 실패 — 건너뜀: ${e instanceof Error ? e.message : e}`);
        return null;
    }
}

const callKey = (call: ToolCall): string => `${call.function.name}:${JSON.stringify(call.function.arguments ?? {})}`;

/**
 * MCP 도구로 추가 근거를 수집해 SearchResult 로 변환한다.
 *
 * 웹으로는 닿지 않는 자료(사내 DB·노트북·설치한 MCP 서버)를 리서치에 포함시키는 것이
 * 목적이다. 실패·미지원·도구 없음은 모두 빈 배열 — 리서치 본류를 막지 않는다.
 *
 * 인자가 깨진 호출(출력 절단 등)은 빈 인자로 실행하지 않고 모델에게 돌려주어 다시 받는다(MCP_BROKEN_CALL_RETRIES 번).
 * 다시 물을 때도 도구가 낸 글은 모델에게 보이지 않는다 — 외부 글이 다음 도구를 고르지 못하게.
 */
export async function gatherMcpEvidence(params: {
    client: LLMClient;
    topic: string;
    userId?: string;
    userRole?: 'admin' | 'user' | 'guest';
    abortSignal?: AbortSignal;
}): Promise<SearchResult[]> {
    const { client, topic, userId, userRole, abortSignal } = params;
    if (!RESEARCH_CONTEXT.MCP_EVIDENCE_ENABLED) return [];
    if (!userId || userId === 'guest') return [];

    let tools: ToolDefinition[] = [];
    try {
        const all = filterRestrictedTools(
            await getToolRuntime().listLLMTools({ userId }),
            userRole ?? 'user',
        );
        // 목표 관련성 top-K 만 — 전체 카탈로그 전달은 문법 컴파일 폭주를 유발한다.
        tools = await selectRelevantToolsEmbedding(topic, all, {
            budget: RESEARCH_CONTEXT.MCP_TOOL_BUDGET,
            exclude: new Set(RESEARCH_CONTEXT.MCP_EXCLUDED_TOOLS),
            costUserId: userId,
        });
    } catch (e) {
        logger.debug(`도구 선별 실패 — MCP 근거 수집 생략: ${e instanceof Error ? e.message : e}`);
        return [];
    }
    if (tools.length === 0) return [];

    logger.info(
        `[DeepResearch] MCP 근거 수집 — 관련 도구 ${tools.length}종: `
        + tools.map((t) => t.function.name).join(', '),
    );

    const results: SearchResult[] = [];
    const messages: ChatMessage[] = [
        { role: 'system', content: DEEP_RESEARCH_MCP_EVIDENCE_SYSTEM_PROMPT },
        { role: 'user', content: `리서치 주제: ${topic}` },
    ];
    const ran = new Set<string>();
    let executed = 0;
    try {
        for (let retries = 0; ; retries++) {
            const response = await client.chat(messages, { num_predict: RESEARCH_CONTEXT.MCP_MAX_TOKENS }, undefined,
                { tools, tool_choice: 'auto', think: false, ...(abortSignal ? { signal: abortSignal } : {}) });
            const calls = (response.tool_calls ?? []).slice(0, RESEARCH_CONTEXT.MCP_MAX_CALLS - executed);
            if (calls.length === 0) {
                if (retries === 0) logger.info('[DeepResearch] MCP 도구 호출 없음 — 웹 소스만 사용');
                return results;
            }
            // 앞 물음에서 이미 실행한 호출은 되풀이하지 않는다
            const fresh = calls.filter((c) => !c.argumentsInvalid && !ran.has(callKey(c)));
            for (const call of fresh) {
                // 리서치가 중단되면 남은 도구 호출을 시작하지 않는다(#1474) — 이미 모은 근거는 그대로 돌려준다.
                if (abortSignal?.aborted) return results;
                const found = await runEvidenceCall(call, ++executed, { userId, ...(userRole && { userRole }), ...(abortSignal && { abortSignal }) });
                if (found) results.push(found);
            }
            fresh.forEach((c) => ran.add(callKey(c)));
            const broken = calls.filter((c) => c.argumentsInvalid);
            if (broken.length === 0 || abortSignal?.aborted) return results;
            const again = retries < RESEARCH_CONTEXT.MCP_BROKEN_CALL_RETRIES && executed < RESEARCH_CONTEXT.MCP_MAX_CALLS;
            logger.info(`[DeepResearch] 인자가 깨진 MCP 도구 호출 ${broken.length}건 — ${again ? '모델에게 돌려주고 다시 받음' : '실행하지 않고 건너뜀'}`);
            if (!again) return results;
            messages.push(
                { role: 'assistant', content: response.content ?? '', tool_calls: calls, ...(response.reasoning_details && { reasoning_details: response.reasoning_details }) },
                ...calls.map((c): ChatMessage => ({
                    role: 'tool', tool_name: c.function.name, ...(c.id && { tool_call_id: c.id }),
                    content: c.argumentsInvalid ? brokenEvidenceCallResult(c.function.name) : EVIDENCE_CALL_DONE_RESULT,
                })),
            );
        }
    } catch (e) {
        logger.warn(`[DeepResearch] MCP 근거 수집 실패 — 모은 근거 ${results.length}건과 웹 소스로 계속: ${e instanceof Error ? e.message : e}`);
        return results;
    }
}
