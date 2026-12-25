/**
 * 프로젝트에 연결된 대화에서 맡긴 작업은 그 대화의 근거와 지침을 받는다.
 * 위임 도구부터 이 add-on 의 실제 채팅 통합을 지나 작업의 목표 메시지까지 태우고, 연결 조회(resolveBoundSpace)·검색·DB·실행만 가짜로 둔다.
 */
const createAgentTask = jest.fn();
const findAgentTaskByCreateKey = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({
    ...jest.requireActual('../../../data/models/unified-database'),
    getUnifiedDatabase: () => ({ createAgentTask, findAgentTaskByCreateKey }),
}));
const execute = jest.fn();
jest.mock('../../../services/AgentTaskService', () => ({ AgentTaskService: jest.fn().mockImplementation(() => ({ execute })) }));
jest.mock('../../../services/agent-task/task-queue', () => ({
    dispatchAgentTask: jest.fn(async (entry: { run: () => Promise<unknown> }) => { await entry.run(); return 'started'; }),
}));
jest.mock('../../../services/agent-task/org-approval-floor', () => ({ withOrgApprovalFloor: jest.fn(async (_u: string, p: unknown) => p) }));
jest.mock('../../../data/message-images', () => ({ loadLatestUserMessageImages: jest.fn(async () => null) }));
jest.mock('../../../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));
jest.mock('../conversations/binding-service', () => ({
    // DB 의 연결은 u1 의 bound-session 하나뿐이다
    resolveBoundSpace: jest.fn(async (userId: string, sessionId: string) => (userId === 'u1' && sessionId === 'bound-session'
        ? { spaceId: 'sA', name: 'A', icon: null, instructions: '항상 표로 답하라', configProfileId: null } : null)),
    listBoundSessionIdsForUser: jest.fn(),
}));
jest.mock('../config/scope-policy', () => ({ actorFor: jest.fn(async () => ({ userId: 'u1', activeOrg: null, orgWriteRoles: [] })) }));
jest.mock('../spaces/repository', () => ({ touchSpace: jest.fn(async () => undefined) }));
jest.mock('../retrieval/service', () => ({ retrieve: jest.fn() }));
jest.mock('../config/profiles', () => ({ resolveSpaceProfiles: jest.fn(async () => ({ limits: { maxInstructionTokens: 2000, maxMemoryTokens: 1500, maxMemoryItems: 100, maxMemoryCharsPerItem: 2000 } })) }));
jest.mock('../memories/repository', () => ({ listMemoryRows: jest.fn(async () => [{ id: 'm1', content: '팀 규칙: 존댓말' }]) }));

import type { ChatMessage } from '../../../llm/types';
import type { AgentTaskInputFile } from '../../../services/agent-task/types';
import { injectTaskInputs } from '../../../services/agent-task/task-inputs';
import { resetCreateIdempotencyForTest } from '../../../services/agent-task/create-idempotency';
import { runOrchestrationTool } from '../../../services/chat-service/orchestration-dispatch';
import * as turnIntegrations from '../../../services/chat-service/turn-integrations';
import { decideTaskEgress } from '../../../services/agent-task/task-egress';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import { knowledgeChatIntegration } from '../chat-integration';
import { retrieve } from '../retrieval/service';

const GOAL = '휴가 규정을 표로 정리한 엑셀 파일 만들기';
const CSV = { name: 'a.csv', type: 'text/csv', size: 3, content: 'a,b' };

type Extra = { sessionId?: string; userId?: string; goal?: string; attachments?: { files: Array<typeof CSV> }; requestId?: string; userLanguage?: string };
async function delegate({ userId = 'u1', goal = GOAL, ...rest }: Extra = {}): Promise<{ result: Record<string, unknown>; files?: AgentTaskInputFile[] }> {
    const text = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal }, userCtx: { userId, role: 'user' } as never, ...rest });
    return { result: JSON.parse(text), files: createAgentTask.mock.calls.at(-1)?.[0].inputFiles };
}
/** 작업이 처음 시작할 때 모델이 받는 목표 메시지 */
async function goalMessage(files: AgentTaskInputFile[] | undefined): Promise<string> {
    const conversation: ChatMessage[] = [{ role: 'system', content: 's' }, { role: 'user', content: GOAL }];
    await injectTaskInputs({ files }, conversation, null);
    return conversation[1].content;
}

beforeEach(() => {
    jest.clearAllMocks();
    resetCreateIdempotencyForTest();
    createAgentTask.mockResolvedValue(true);
    findAgentTaskByCreateKey.mockResolvedValue(undefined);
    execute.mockResolvedValue(undefined);
    (retrieve as jest.Mock).mockReset().mockResolvedValue({ contextBlock: '<근거>[1] 휴가 규정: 연차는 15일</근거>', sources: [{ n: 1, title: '휴가 규정', url: '' }], hadEvidence: true });
    turnIntegrations.__setChatTurnIntegrationsForTest([knowledgeChatIntegration]);
});
afterAll(() => { turnIntegrations.__setChatTurnIntegrationsForTest(null); });

describe('프로젝트에 연결된 대화에서 맡긴 작업', () => {
    it('목표로 찾은 근거와 그 프로젝트의 지침·메모리가 작업의 목표 메시지에 실린다', async () => {
        const { files, result } = await delegate({ sessionId: 'bound-session' });
        expect(retrieve).toHaveBeenCalledTimes(1);
        expect(retrieve).toHaveBeenCalledWith(expect.objectContaining({ spaceIds: ['sA'], query: GOAL, userLang: 'ko' }));
        const message = await goalMessage(files);
        expect(message.startsWith(GOAL)).toBe(true);
        for (const part of ['연차는 15일', '항상 표로 답하라', '팀 규칙: 존댓말']) expect(message).toContain(part);
        expect(result.note).toContain('연결된 자료');
    });

    it('작업 행에 남긴 것과 실행에 넘긴 것이 같다 — 다시 도는 실행이 같은 자료를 받는다', async () => {
        const { files } = await delegate({ sessionId: 'bound-session' });
        expect(files).toHaveLength(1);
        expect(execute.mock.calls[0][0].files).toEqual(files);
    });

    it.each([
        ['연결되지 않은 대화', { sessionId: 'plain-session' }],
        ['대화 id 가 없는 호출', {}],
        ['남의 대화', { sessionId: 'bound-session', userId: 'u2' }],
    ])('%s에는 아무것도 붙지 않는다', async (_name, extra) => {
        const { files, result } = await delegate(extra);
        expect(retrieve).not.toHaveBeenCalled();
        expect(files).toBeUndefined();
        expect(execute.mock.calls[0][0].files).toBeUndefined();
        expect(result.note).not.toContain('연결된 자료');
    });

    it('검색이 실패해도 작업은 자료 없이 시작한다', async () => {
        (retrieve as jest.Mock).mockRejectedValue(new Error('검색 실패'));
        const { files, result } = await delegate({ sessionId: 'bound-session' });
        expect(result.status).toBe('started');
        expect(files).toBeUndefined();
    });

    it('통합을 불러오지 못해도 작업은 자료 없이 시작한다', async () => {
        const broken = jest.spyOn(turnIntegrations, 'collectTurnContexts').mockRejectedValue(new Error('불러오기 실패'));
        const { files, result } = await delegate({ sessionId: 'bound-session' });
        broken.mockRestore();
        expect(result.status).toBe('started');
        expect(files).toBeUndefined();
    });

    it('작업을 밖의 모델로 보내도 되는지는 넘긴 자료의 글까지 보고 정한다', async () => {
        (retrieve as jest.Mock).mockResolvedValue({ contextBlock: '<근거>[대외비] 인수 계획</근거>', sources: [], hadEvidence: true });
        const { files } = await delegate({ sessionId: 'bound-session' });
        expect(decideTaskEgress({ goal: GOAL }).sensitivity).toBe('normal');
        expect(decideTaskEgress({ goal: GOAL, files }).sensitivity).toBe('confidential');
    });

    it('사용자가 붙인 파일과 함께 가고, 결과의 첨부 안내와 턴 예산은 붙인 파일만 센다', async () => {
        const { files, result } = await delegate({ sessionId: 'bound-session', attachments: { files: [CSV] } });
        expect(files!.map((f) => f.name)).toEqual(['a.csv', expect.stringContaining('연결된 자료')]);
        expect(result.attachments).toMatchObject({ count: 1, files: ['a.csv'] });
        expect(createAgentTask.mock.calls[0][0].maxTurns).toBe(AGENT_TASK_LIMITS.DEFAULT_MAX_TURNS);
    });

    it('찾은 근거가 달라져도 같은 위임은 한 작업이다', async () => {
        const first = await delegate({ sessionId: 'bound-session', requestId: 'req-abcdef-0001' });
        (retrieve as jest.Mock).mockResolvedValue({ contextBlock: '<근거>다른 근거</근거>', sources: [], hadEvidence: true });
        const again = await delegate({ sessionId: 'bound-session', requestId: 'req-abcdef-0001' });
        expect(again.result).toMatchObject({ status: 'duplicate', task_id: first.result.task_id });
        expect(createAgentTask).toHaveBeenCalledTimes(1);
        expect(retrieve).toHaveBeenCalledTimes(1);
    });

    it('안내 글은 사용자의 언어를 따른다', async () => {
        const { files } = await delegate({ sessionId: 'bound-session', userLanguage: 'en' });
        expect(retrieve).toHaveBeenCalledWith(expect.objectContaining({ userLang: 'en' }));
        expect(await goalMessage(files)).toContain('Material connected to the conversation');
    });
});
