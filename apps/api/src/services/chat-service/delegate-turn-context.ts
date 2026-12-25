/**
 * 채팅 위임(delegate_agent_task)에 넘길 대화의 자료 — 프로젝트에 연결된 대화에서 맡긴 작업은 종전에 목표 문장만 받아,
 * 같은 대화의 답은 문서를 근거로 쓰는데 작업은 그 문서가 있는지도 몰랐다.
 *
 * - 채팅 턴이 받은 글을 옮기지 않고 같은 훅(collectTurnContexts)을 목표로 다시 부른다. 통합이 연결과 읽기 권한을 DB 에서 다시 보므로
 *   대화가 도는 사이 연결이 풀렸거나 권한을 잃었으면 넘기지 않는다. 또 "그걸로 표 만들어 줘" 같은 말보다 모델이 풀어 쓴 목표로 찾는 것이 맞다.
 * - 표시(turnContext)가 붙은 입력 파일 하나로 작업 행에 남는다 — 재시작 복구·처음부터 다시 실행·분기가 입력 파일을 그대로 싣는다.
 * - 던지지 않는다. 검색이 실패하거나 통합을 불러오지 못하면 작업은 자료 없이 시작한다.
 *
 * @module services/chat-service/delegate-turn-context
 */
import type { AgentTaskInputFile } from '../agent-task/types';
import { buildTaskTurnContext } from '../../prompts/agent-task-turn-context';
import { detectLanguage } from '../../chat/language-policy';
import { createLogger } from '../../utils/logger';
import { collectTurnContexts } from './turn-integrations';

const logger = createLogger('DelegateTurnContext');

/** 작업 응답의 input_files 에 보이는 이름 — 이 이름으로 파일을 만들지는 않는다 */
const TURN_CONTEXT_FILE_NAME = '대화에 연결된 자료.md';

export async function collectDelegateTurnContext(p: { userId: string; sessionId?: string; goal: string; userLanguage?: string }): Promise<AgentTaskInputFile | undefined> {
    if (!p.sessionId) return undefined;
    const userLang = p.userLanguage ?? detectLanguage(p.goal).language;
    let content: string;
    try {
        const { contextBlock, systemPromptPart } = await collectTurnContexts({ userId: p.userId, sessionId: p.sessionId, message: p.goal, userLang });
        content = buildTaskTurnContext({ evidence: contextBlock, instructions: systemPromptPart, userLang });
    } catch (err) {
        logger.warn(`대화에 연결된 자료를 준비하지 못했다 — 자료 없이 맡긴다: ${err instanceof Error ? err.message : String(err)}`);
        return undefined;
    }
    if (!content) return undefined;
    return { name: TURN_CONTEXT_FILE_NAME, type: 'text/markdown', size: Buffer.byteLength(content), content, turnContext: true };
}
