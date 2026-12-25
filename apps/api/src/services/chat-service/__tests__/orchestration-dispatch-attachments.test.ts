/**
 * delegate_agent_task — 채팅 턴 첨부를 위임 작업 입력으로 전달 (2026-10-15).
 *
 * 배경: 채팅 턴의 첨부는 fileContext 문자열로만 녹아, 백그라운드 작업 샌드박스 uploads/ 에는 파일이 없었다.
 * 이번 턴의 첨부(attachments)를 작업 생성(inputFiles·inputImages)과 실행(files·images)에 함께 넘긴다.
 */
const createAgentTask = jest.fn();
const findAgentTaskByCreateKey = jest.fn();
jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ createAgentTask, findAgentTaskByCreateKey }),
}));
const execute = jest.fn();
jest.mock('../../AgentTaskService', () => ({
    AgentTaskService: jest.fn().mockImplementation(() => ({ execute })),
}));
jest.mock('../../agent-task/task-queue', () => ({
    dispatchAgentTask: jest.fn(async (entry: { run: () => Promise<unknown> }) => { await entry.run(); return 'started'; }),
}));
const resolveDefaultMaxTurns = jest.fn();
jest.mock('../../agent-task/task-inputs', () => ({
    resolveDefaultMaxTurns: (...args: unknown[]) => resolveDefaultMaxTurns(...args),
    inputImageUploadName: jest.requireActual('../../agent-task/task-inputs').inputImageUploadName,
}));
const loadLatestUserMessageImages = jest.fn();
jest.mock('../../../data/message-images', () => ({
    loadLatestUserMessageImages: (...args: unknown[]) => loadLatestUserMessageImages(...args),
}));
// 이 시험의 대화는 프로젝트에 연결되지 않았다 — 메모리 격리를 판정하는 데이터 모듈이 없는 것으로 둔다
jest.mock('../../../addon-host/addon-data', () => ({ getAddonDataModules: () => [] }));
const claimDelegatedTaskDurable = jest.fn();
const releaseDelegatedTask = jest.fn();
jest.mock('../../agent-task/create-idempotency', () => ({
    claimDelegatedTaskDurable: (...args: unknown[]) => claimDelegatedTaskDurable(...args),
    releaseDelegatedTask: (...args: unknown[]) => releaseDelegatedTask(...args),
}));

import { runOrchestrationTool, buildDelegateAgentTaskTool } from '../orchestration-dispatch';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import type { ChatTurnAttachments } from '../../chat-service-types';

const userCtx = { userId: '3', role: 'user' } as never;

beforeEach(() => {
    jest.clearAllMocks();
    createAgentTask.mockResolvedValue(true);
    execute.mockResolvedValue(undefined);
    resolveDefaultMaxTurns.mockImplementation((_explicit: unknown, files?: unknown[]) => (files?.length ? 77 : AGENT_TASK_LIMITS.DEFAULT_MAX_TURNS));
    claimDelegatedTaskDurable.mockResolvedValue({ priorTaskId: undefined, createKey: undefined });
    loadLatestUserMessageImages.mockResolvedValue(null);
});

describe('runOrchestrationTool(delegate_agent_task) — 이번 턴 첨부 전달', () => {
    const attachments: ChatTurnAttachments = {
        files: [{ name: 'sales.csv', type: 'text/csv', size: 12, content: 'a,b\n1,2' }],
        images: ['data:image/png;base64,iVBORw0KGgo='],
    };

    it('첨부를 작업 생성의 inputFiles·inputImages 와 실행의 files·images 로 넘긴다', async () => {
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'sales.csv 분석' }, userCtx, attachments });
        expect(createAgentTask).toHaveBeenCalledWith(expect.objectContaining({
            goal: 'sales.csv 분석', inputFiles: attachments.files, inputImages: attachments.images,
        }));
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({
            files: attachments.files, images: attachments.images,
        }));
    });

    it('첨부가 없으면 종전처럼 입력 없이 만든다', async () => {
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '보고서' }, userCtx });
        const created = createAgentTask.mock.calls[0][0];
        expect(created.inputFiles).toBeUndefined();
        expect(created.inputImages).toBeUndefined();
        expect(created.maxTurns).toBe(AGENT_TASK_LIMITS.DEFAULT_MAX_TURNS);
        const run = execute.mock.calls[0][0];
        expect(run.files).toBeUndefined();
        expect(run.images).toBeUndefined();
    });

    it('max_turns 가 없으면 첨부 기준 기본 턴(resolveDefaultMaxTurns — 대형 첨부 상향)을 쓴다', async () => {
        const scan: ChatTurnAttachments = { files: [{ name: 'scan.pdf', type: 'application/pdf', size: 10, data: 'JVBERi0=' }] };
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'scan.pdf 요약' }, userCtx, attachments: scan });
        expect(resolveDefaultMaxTurns).toHaveBeenCalledWith(undefined, scan.files);
        expect(createAgentTask.mock.calls[0][0].maxTurns).toBe(77);
        expect(execute.mock.calls[0][0].maxTurns).toBe(77);
    });

    it('max_turns 인자가 있으면 첨부와 상관없이 그 값을 쓴다', async () => {
        const scan: ChatTurnAttachments = { files: [{ name: 'scan.pdf', type: 'application/pdf', size: 10, data: 'JVBERi0=' }] };
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g', max_turns: 3 }, userCtx, attachments: scan });
        expect(createAgentTask.mock.calls[0][0].maxTurns).toBe(3);
        expect(resolveDefaultMaxTurns).not.toHaveBeenCalled();
    });
});

/**
 * 하네스 C1 — 같은 이름에 내용만 바꾼 첨부를 같은 문장으로 다시 위임하면 첫 작업이 돌아왔다.
 * 중복 판정에 이번 턴 첨부(내용 지문)와 채팅 요청 id 를 넘겨, 바뀐 첨부·새 요청은 새 작업이 되게 한다.
 */
describe('runOrchestrationTool(delegate_agent_task) — 중복 판정 범위', () => {
    const attachments: ChatTurnAttachments = { files: [{ name: 'sample-audit.csv', type: 'text/csv', content: 'id,code\n1,LEAF42' }] };

    it('중복 판정에 이번 턴 첨부와 채팅 요청 id 를 넘긴다', async () => {
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '값 읽기' }, userCtx, attachments, requestId: 'req-abcdef-0001' });
        expect(claimDelegatedTaskDurable).toHaveBeenCalledWith(expect.objectContaining({
            goal: '값 읽기',
            attachments: { files: attachments.files, images: undefined },
            requestId: 'req-abcdef-0001',
        }));
    });

    it('위임이 실패하면 같은 범위로 풀어 다시 위임할 수 있게 한다', async () => {
        createAgentTask.mockRejectedValueOnce(new Error('db down'));
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '값 읽기' }, userCtx, attachments, requestId: 'req-abcdef-0001' });
        expect(out).toMatch(/^Error:/);
        expect(releaseDelegatedTask).toHaveBeenCalledWith('3', '값 읽기', expect.any(Number), {
            attachments: { files: attachments.files, images: undefined },
            requestId: 'req-abcdef-0001',
        });
    });
});

describe('buildDelegateAgentTaskTool — 첨부 안내', () => {
    it('도구 설명에 이번 턴 첨부가 uploads/ 로 전달된다는 안내가 있다', () => {
        const desc = buildDelegateAgentTaskTool().function.description ?? '';
        expect(desc).toContain('uploads/');
        expect(desc).toContain('즉시 말로 답할 수 있는 질문에는 사용하지 마세요.');
    });

    it('이전 턴은 저장된 이미지만 넘어가고 문서 파일은 넘어가지 않으며, 결과의 attachments 를 보라고 적는다', () => {
        const desc = buildDelegateAgentTaskTool().function.description ?? '';
        expect(desc).toContain('이 대화에 저장된 가장 최근 이미지');
        expect(desc).toContain('이전 턴의 문서 파일은 전달되지 않습니다');
        expect(desc).toContain('attachments');
    });
});

/**
 * 운영 2026-12-18(사용자 3, 같은 대화) — 악보 이미지를 붙인 턴의 위임은 이미지 1장을 받았지만, 다음 턴("다시 해 줘", 첨부 없음)의
 * 위임은 첨부 0 으로 시작해 uploads/ 를 찾아 헤매다 goal_incomplete 로 끝났다. 이번 턴 첨부가 없으면 같은 대화의 이전 사용자 메시지
 * 이미지를 넘기고, 무엇을 넘겼는지(또는 없다는 사실)를 도구 결과로 알린다.
 */
describe('runOrchestrationTool(delegate_agent_task) — 이전 턴 첨부', () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgo=';
    const JPEG = 'data:image/jpeg;base64,/9j/4AAQ';
    const prior = (over: Record<string, unknown> = {}) => ({
        messageId: 41,
        createdAt: new Date('2026-12-18T08:34:00.000Z'),
        content: '이 악보를 PPT 로 만들어 줘',
        images: [PNG],
        storedCount: 1,
        ...over,
    });
    const parse = (out: string) => JSON.parse(out) as {
        task_id: string; status: string;
        attachments: { source: string; count: number; files: string[]; from_message?: { id: number; sent_at?: string }; note: string };
    };

    it('이번 턴 첨부가 없으면 같은 대화의 이전 사용자 메시지 이미지를 작업 생성·실행에 넘긴다', async () => {
        loadLatestUserMessageImages.mockResolvedValue(prior());
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '악보 PPT 다시 만들기' }, userCtx, sessionId: 'sess-1' });
        expect(loadLatestUserMessageImages).toHaveBeenCalledWith('sess-1', '3');
        expect(createAgentTask).toHaveBeenCalledWith(expect.objectContaining({ inputImages: [PNG] }));
        expect(createAgentTask.mock.calls[0][0].inputFiles).toBeUndefined();
        expect(execute).toHaveBeenCalledWith(expect.objectContaining({ images: [PNG] }));
        const res = parse(out);
        expect(res.attachments).toEqual({
            source: 'previous_message',
            count: 1,
            files: ['image_1.png'],
            from_message: { id: 41, sent_at: '2026-12-18T08:34:00.000Z' },
            note: expect.stringContaining('이전 메시지(#41 · 2026-12-18T08:34:00.000Z "이 악보를 PPT 로 만들어 줘")에 붙었던 이미지 1장'),
        });
        expect(res.attachments.note).toContain('이전 턴의 문서 파일은 서버에 원본이 남지 않아 넘기지 못합니다');
    });

    it('이번 턴 첨부가 있으면 이전 메시지를 보지 않고 이번 턴 것만 넘긴다', async () => {
        loadLatestUserMessageImages.mockResolvedValue(prior());
        const current: ChatTurnAttachments = { files: [{ name: 'sales.csv', type: 'text/csv', content: 'a,b' }], images: [JPEG] };
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g' }, userCtx, attachments: current, sessionId: 'sess-1' });
        expect(loadLatestUserMessageImages).not.toHaveBeenCalled();
        expect(createAgentTask).toHaveBeenCalledWith(expect.objectContaining({ inputFiles: current.files, inputImages: [JPEG] }));
        const res = parse(out);
        expect(res.attachments).toEqual({
            source: 'current_turn', count: 2, files: ['sales.csv', 'image_1.jpg'],
            note: '이번 턴 첨부 2개를 작업 공간 uploads/ 에 넘겼습니다: sales.csv, image_1.jpg.',
        });
    });

    it('넘길 첨부가 없으면 작업은 입력 없이 시작하고 결과가 그 사실을 알린다(막지 않는다)', async () => {
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'uploads/ 의 악보로 PPT' }, userCtx, sessionId: 'sess-1' });
        expect(createAgentTask).toHaveBeenCalledTimes(1);
        expect(createAgentTask.mock.calls[0][0].inputImages).toBeUndefined();
        const res = parse(out);
        expect(res.status).toBe('started');
        expect(res.attachments.source).toBe('none');
        expect(res.attachments.count).toBe(0);
        expect(res.attachments.files).toEqual([]);
        expect(res.attachments.from_message).toBeUndefined();
        expect(res.attachments.note).toMatch(/^넘길 첨부가 없습니다 — 작업은 파일 없이 시작합니다\./);
        expect(res.attachments.note).toContain('다시 첨부해 달라고 하세요');
    });

    it('이전 메시지 조회는 요청 세션과 위임하는 사용자로만 한다 — 세션이 없으면 보지 않는다', async () => {
        loadLatestUserMessageImages.mockResolvedValue(prior());
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g' }, userCtx });
        expect(loadLatestUserMessageImages).not.toHaveBeenCalled();
        expect(createAgentTask.mock.calls[0][0].inputImages).toBeUndefined();

        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g2' }, userCtx: { userId: 7, role: 'admin' } as never, sessionId: 'sess-of-someone' });
        expect(loadLatestUserMessageImages).toHaveBeenCalledWith('sess-of-someone', '7');
    });

    it('남의 세션이면(소유자 불일치 → 조회 결과 없음) 아무것도 넘기지 않는다', async () => {
        loadLatestUserMessageImages.mockImplementation(async (sid: string, owner: string) => (sid === 'sess-1' && owner === '3' ? prior() : null));
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g' }, userCtx: { userId: '9', role: 'user' } as never, sessionId: 'sess-1' });
        expect(loadLatestUserMessageImages).toHaveBeenCalledWith('sess-1', '9');
        expect(createAgentTask.mock.calls[0][0].inputImages).toBeUndefined();
        expect(parse(out).attachments.source).toBe('none');
    });

    it('조회가 실패해도 위임은 진행한다 — 첨부 없음으로 알린다', async () => {
        loadLatestUserMessageImages.mockRejectedValue(new Error('db down'));
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g' }, userCtx, sessionId: 'sess-1' });
        expect(createAgentTask).toHaveBeenCalledTimes(1);
        expect(parse(out).attachments.source).toBe('none');
    });

    it('저장 이미지 일부를 읽지 못하면 읽은 것만 넘기고 빠진 장 수를 알린다', async () => {
        loadLatestUserMessageImages.mockResolvedValue(prior({ images: [JPEG], storedCount: 2 }));
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g' }, userCtx, sessionId: 'sess-1' });
        expect(createAgentTask.mock.calls[0][0].inputImages).toEqual([JPEG]);
        expect(parse(out).attachments.note).toContain('그 메시지의 저장 이미지 중 1장은 읽지 못해 빠졌습니다');
    });

    it('저장 이미지를 하나도 읽지 못하면 첨부 없이 시작하고 그 메시지를 알린다', async () => {
        loadLatestUserMessageImages.mockResolvedValue(prior({ images: [], storedCount: 1 }));
        const out = await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: 'g' }, userCtx, sessionId: 'sess-1' });
        expect(createAgentTask.mock.calls[0][0].inputImages).toBeUndefined();
        const res = parse(out);
        expect(res.attachments.source).toBe('none');
        expect(res.attachments.note).toContain('이전 메시지(#41');
        expect(res.attachments.note).toContain('1장은 읽지 못해 넘기지 못했습니다');
    });

    it('중복 판정·실패 시 풀기에 이전 메시지 이미지를 범위로 넘긴다 — 같은 요청의 반복 호출은 같은 첨부로 판정된다', async () => {
        loadLatestUserMessageImages.mockResolvedValue(prior());
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '값 읽기' }, userCtx, sessionId: 'sess-1', requestId: 'req-abcdef-0002' });
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '값 읽기' }, userCtx, sessionId: 'sess-1', requestId: 'req-abcdef-0002' });
        const scopes = claimDelegatedTaskDurable.mock.calls.map((c) => ({ attachments: c[0].attachments, requestId: c[0].requestId }));
        expect(scopes).toEqual([
            { attachments: { files: undefined, images: [PNG] }, requestId: 'req-abcdef-0002' },
            { attachments: { files: undefined, images: [PNG] }, requestId: 'req-abcdef-0002' },
        ]);

        createAgentTask.mockRejectedValueOnce(new Error('db down'));
        await runOrchestrationTool({ name: 'delegate_agent_task', args: { goal: '값 읽기' }, userCtx, sessionId: 'sess-1', requestId: 'req-abcdef-0002' });
        expect(releaseDelegatedTask).toHaveBeenCalledWith('3', '값 읽기', expect.any(Number), {
            attachments: { files: undefined, images: [PNG] },
            requestId: 'req-abcdef-0002',
        });
    });
});
