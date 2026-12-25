/**
 * 채팅 위임(delegate_agent_task)에 넘길 대화의 자료 — 프로젝트에 연결된 대화에서 맡긴 작업은 종전에 목표 문장만 받아,
 * 같은 대화의 답은 문서를 근거로 쓰는데 작업은 그 문서가 있는지도 몰랐다.
 *
 * - 채팅 턴이 받은 글을 옮기지 않고 같은 훅(collectTurnContexts)을 목표로 다시 부른다. 통합이 연결과 읽기 권한을 DB 에서 다시 보므로
 *   대화가 도는 사이 연결이 풀렸거나 권한을 잃었으면 넘기지 않는다. 또 "그걸로 표 만들어 줘" 같은 말보다 모델이 풀어 쓴 목표로 찾는 것이 맞다.
 * - 표시(turnContext)가 붙은 입력 파일 하나로 작업 행에 남는다 — 재시작 복구·처음부터 다시 실행·분기가 입력 파일을 그대로 싣는다.
 * - 표시는 전역 메모리에 쓰지 않는 작업이라는 뜻이기도 하다. 그 대화가 메모리 격리 세션이면(판정은 채팅과 같은 함수, 모르면 격리)
 *   검색이 실패해 넘길 글이 없어도 표시를 남긴다.
 * - 저장된 글은 작업이 돌 때마다 지금도 읽을 수 있는 자료인지 다시 보고 쓴다(recheckDelegateTurnContext).
 * - 던지지 않는다. 검색이 실패하거나 통합을 불러오지 못하면 작업은 자료 없이 시작한다.
 *
 * @module services/chat-service/delegate-turn-context
 */
import { turnContextOf, type AgentTaskInputFile, type AgentTaskRunInput } from '../agent-task/types';
import { buildTaskTurnContext, buildWithdrawnTurnContext, replaceTaskTurnContext } from '../../prompts/agent-task-turn-context';
import { detectLanguage } from '../../chat/language-policy';
import { createLogger } from '../../utils/logger';
import { collectContextSources, collectTurnContexts, isSessionMemoryIsolated } from './turn-integrations';

const logger = createLogger('DelegateTurnContext');

/** 작업 행에 남는 이름 — 이 이름으로 파일을 만들지 않고, 작업 응답의 input_files 에도 싣지 않는다 */
const TURN_CONTEXT_FILE_NAME = '대화에 연결된 자료.md';

/** 작업 행에 남기고 나중에 견주는 글 */
const sourceText = (sources: ReadonlyMap<string, string>): string => [...sources].map(([id, source]) => `${id}:${source}`).join(' ');

export async function collectDelegateTurnContext(p: { userId: string; sessionId?: string; goal: string; userLanguage?: string }): Promise<AgentTaskInputFile | undefined> {
    const { userId, sessionId } = p;
    if (!sessionId) return undefined;
    const userLang = p.userLanguage ?? detectLanguage(p.goal).language;
    const isolated = await isSessionMemoryIsolated(userId, sessionId).catch(() => true);
    let [content, source] = ['', ''];
    try {
        const sources = await collectContextSources(userId, sessionId);
        source = sourceText(sources);
        // 어느 자료인지 대지 못한 통합의 것은 넘기지 않는다 — 나중에 지금도 읽을 수 있는지 견줄 것이 없다
        if (sources.size > 0) {
            const { contextBlock, systemPromptPart } = await collectTurnContexts({ userId, sessionId, message: p.goal, userLang }, sources);
            content = buildTaskTurnContext({ evidence: contextBlock, instructions: systemPromptPart, userLang });
        }
    } catch (err) {
        logger.warn(`대화에 연결된 자료를 준비하지 못했다 — 자료 없이 맡긴다: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!content && !isolated) return undefined;
    return { name: TURN_CONTEXT_FILE_NAME, type: 'text/markdown', size: Buffer.byteLength(content), content, turnContext: { sessionId, source } };
}

/**
 * 작업이 돌기 전에(처음·처음부터 다시·이어 하기·분기·재시작 복구) 넘긴 자료를 지금도 읽을 수 있는지 다시 본다. 프로젝트가 지워졌거나, 권한을 잃었거나,
 * 대화가 다른 프로젝트로 옮겨 갔으면 — 확인하지 못해도 — 그 글을 이번 실행의 입력과 이어받은 대화에서 빼고 뺐다는 말로 바꾼다.
 * 표시는 남아 전역 메모리에 쓰지 않는 것은 그대로다. 그 글로 이미 만든 답과 파일은 되돌리지 못한다.
 */
export async function recheckDelegateTurnContext(input: AgentTaskRunInput): Promise<AgentTaskRunInput> {
    const held = turnContextOf(input.files);
    if (!held?.content || !held.turnContext) return input;
    const { sessionId, source } = held.turnContext;
    const now = await collectContextSources(input.userId, sessionId).then(sourceText).catch((err: unknown) => {
        logger.warn(`[${input.taskId}] 대화 자료의 접근을 확인하지 못했다: ${err instanceof Error ? err.message : String(err)}`);
        return null;
    });
    if (now === source) return input;
    logger.warn(`[${input.taskId}] 맡긴 대화의 자료를 더는 읽을 수 없다 — 이번 실행에서 뺀다`);
    const content = buildWithdrawnTurnContext(detectLanguage(input.goal).language);
    return {
        ...input,
        files: input.files?.map((f) => (f === held ? { ...held, content, size: Buffer.byteLength(content) } : f)),
        ...(input.resume ? {
            resume: {
                ...input.resume,
                conversation: input.resume.conversation.map((m) => (m.role === 'user' && typeof m.content === 'string' ? { ...m, content: replaceTaskTurnContext(m.content, content) } : m)),
            },
        } : {}),
    };
}
