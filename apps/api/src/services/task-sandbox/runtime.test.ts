// add-on 기여 도구 고정 — add-on 이 작업 도구(예: 토론)를 기여하면 도구 수가 늘어
// 아래 base 13종 단언이 깨진다. Base 계약을 검증하는 테스트이므로 통합을 0개로 고정해 env·add-on 과 무관하게 한다.
// (기여 도구의 노출 자체는 addons/discussion/__tests__/agent-task-tool.test.ts 가 검증)
import { __setChatTurnIntegrationsForTest } from '../chat-service/turn-integrations';

beforeAll(() => __setChatTurnIntegrationsForTest([]));
afterAll(() => __setChatTurnIntegrationsForTest(null));

import { toLLMTool, TaskRuntime, resultToString } from './runtime';
import * as approvalGate from './approval-gate';
import { getApprovalRegistry } from './approval-gate';
import { waitFor } from './__tests__/helpers/wait-for';
import { AgentTaskParked } from '../agent-task/types';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import { ASK_HUMAN_EMPTY_QUESTION_ERROR } from '../../prompts/agent-task-tools';
import type { MCPToolDefinition } from '../../tool-contract/types';

describe('toLLMTool 어댑터', () => {
    it('MCPToolDefinition → LLM ToolDefinition 변환', () => {
        const def: MCPToolDefinition = {
            tool: {
                name: 'bash',
                description: '셸 실행',
                inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] },
            },
            handler: async () => ({ content: [{ type: 'text', text: 'ok' }] }),
        };
        const t = toLLMTool(def);
        expect(t.type).toBe('function');
        expect(t.function.name).toBe('bash');
        expect(t.function.parameters.properties.command.type).toBe('string');
    });
});

describe('TaskRuntime 도구/게이트 (샌드박스 미생성 — 게이트 로직만)', () => {
    const cfgAll = { ...getTaskSandboxConfig(), approvalPolicy: 'all' as const };
    const cfgNone = { ...getTaskSandboxConfig(), approvalPolicy: 'none' as const };

    it('getLLMTools 15종 + isTaskTool', () => {
        const rt = new TaskRuntime('t1', 'u1', cfgNone);
        // 절차 스킬 도구(skill_save/skill_run)는 스킬 add-on 이 등록됐을 때만 실리므로 제외하고 base 11 검증.
        // memory_save 는 늘 등록되지만 모델에 보여 줄지는 턴 관문이 정한다(turn-gate 의 withMemorySaveExposure) — 여기서도 제외.
        const names = rt.getLLMTools().map((t) => t.function.name).filter((n) => n !== 'skill_save' && n !== 'skill_run' && n !== 'memory_save');
        expect(names).toEqual(['bash', 'python_execute', 'str_replace_editor', 'file_ops', 'grep_code', 'repo_map', 'analyze_image', 'vision_ocr', 'browser', 'plan_create', 'plan_update', 'plan_view', 'delegate', 'terminate', 'ask_human']);
        expect(rt.isTaskTool('bash')).toBe(true);
        expect(rt.isTaskTool('web_search')).toBe(false);
    });

    it('정책 all — bash 는 승인 대기, reject 시 거절 메시지', async () => {
        const rt = new TaskRuntime('t-approve', 'u1', cfgAll);
        let approvalId = '';
        const exec = rt.executeTaskTool('bash', { command: 'ls' }, {
            onApprovalPending: (p) => { approvalId = p.approvalId; },
        });
        // 승인 대기 진입 — 잠깐 양보 후 reject
        await waitFor(() => approvalId, '승인 대기 등록');
        expect(approvalId).toBeTruthy();
        getApprovalRegistry().reject(approvalId);
        const out = await exec;
        expect(out).toContain('승인하지 않았습니다');
    });

    it('거절 사유가 있으면 모델에 전달하고, 같은 결과를 다른 경로로 시도하지 말라고 한다', async () => {
        const rt = new TaskRuntime('t-reject-reason', 'u1', cfgAll);
        let approvalId = '';
        const exec = rt.executeTaskTool('bash', { command: 'rm -rf build' }, { onApprovalPending: (p) => { approvalId = p.approvalId; } });
        await waitFor(() => approvalId, '승인 대기 등록');
        getApprovalRegistry().reject(approvalId, 'u1', 'build 폴더는 지우지 마세요');
        const out = await exec;
        expect(out).toContain('build 폴더는 지우지 마세요');
        expect(out).toContain('같은 결과를 다른 경로');
        expect(out).not.toContain('다른 방법을 시도');
    });

    it('onBeforeExecute 는 승인 뒤·핸들러 앞에서 불리고, 거절이면 불리지 않는다', async () => {
        const before = jest.fn(async () => undefined);
        await new TaskRuntime('t-before', 'u1', cfgNone).executeTaskTool('terminate', { status: 'success', summary: 'done' }, { onBeforeExecute: before });
        expect(before).toHaveBeenCalledTimes(1);

        const rejectedBefore = jest.fn(async () => undefined);
        let approvalId = '';
        const exec = new TaskRuntime('t-before-rej', 'u1', cfgAll).executeTaskTool('bash', { command: 'ls' }, {
            onApprovalPending: (p) => { approvalId = p.approvalId; }, onBeforeExecute: rejectedBefore,
        });
        await waitFor(() => approvalId, '승인 대기 등록');
        getApprovalRegistry().reject(approvalId);
        await exec;
        expect(rejectedBefore).not.toHaveBeenCalled();
    });

    it('제어 시그널(terminate)은 승인 불요 — 즉시 실행', async () => {
        const rt = new TaskRuntime('t-term', 'u1', cfgAll);
        const out = await rt.executeTaskTool('terminate', { status: 'success', summary: 'done' });
        expect(out).toContain('__TASK_TERMINATE__');
    });

    it('ask_human 은 정책 none 이어도 항상 사용자 응답 대기 — approve 시 계속 진행 안내', async () => {
        const rt = new TaskRuntime('t-ask', 'u1', cfgNone);
        let approvalId = '';
        const exec = rt.executeTaskTool('ask_human', { question: '계속할까요?' }, {
            onApprovalPending: (p) => { approvalId = p.approvalId; },
        });
        await waitFor(() => approvalId, '승인 대기 등록');
        expect(approvalId).toBeTruthy();
        getApprovalRegistry().approve(approvalId);
        const out = await exec;
        expect(out).toContain('승인');
        expect(out).toContain('계속할까요?');
        expect(out).not.toContain('__TASK_ASK_HUMAN__'); // sentinel 이 대화로 새지 않음
    });

    it('ask_human 구조화 질문 — 승인 항목에 줄글 질문과 구조가 함께 실리고, 답변이 모델에 돌아간다', async () => {
        const rt = new TaskRuntime('t-ask-structured', 'u1', cfgNone);
        let pending: { approvalId: string; args?: Record<string, unknown> } | undefined;
        const exec = rt.executeTaskTool('ask_human', {
            questions: [{ question: '어느 리전을 쓸까요?', options: ['서울', '도쿄'], recommended: '서울' }, { question: '예산 상한은요?' }],
        }, { onApprovalPending: (p) => { pending = p; } });
        await waitFor(() => pending, '승인 대기 등록');
        expect(pending).toBeDefined();
        // 구조를 모르는 클라이언트(CLI·iOS)는 question 문자열만 읽는다 — 질문과 선택지가 줄글로 들어 있어야 한다
        expect(String(pending!.args?.question)).toContain('1) 어느 리전을 쓸까요?');
        expect(String(pending!.args?.question)).toContain('권장: 서울');
        expect(pending!.args?.questions).toEqual([
            { question: '어느 리전을 쓸까요?', options: ['서울', '도쿄'], recommended: '서울' },
            { question: '예산 상한은요?' },
        ]);
        getApprovalRegistry().answer(pending!.approvalId, '1) 서울; 2) 월 10만원');
        const out = await exec;
        expect(out).toContain('사용자 답변');
        expect(out).toContain('1) 서울; 2) 월 10만원');
        expect(out).toContain('어느 리전을 쓸까요?');
    });

    it('물을 내용 없는 ask_human 은 승인 대기를 만들지 않고 모델에게 오류로 되돌린다', async () => {
        const request = jest.spyOn(getApprovalRegistry(), 'request');
        const pending = jest.fn();
        try {
            const out = await new TaskRuntime('t-ask-empty', 'u1', cfgNone).executeTaskTool('ask_human', {}, { onApprovalPending: pending });
            expect(out).toBe(`Error: ${ASK_HUMAN_EMPTY_QUESTION_ERROR}`);
            expect(request).not.toHaveBeenCalled();
            expect(pending).not.toHaveBeenCalled();
        } finally {
            request.mockRestore();
        }
    });

    it('저장됐는지 몰라 묻지 못한 것은 사용자의 거절·무응답이라고 하지 않는다 — ask_human 과 승인 대상 도구 모두', async () => {
        const rt = new TaskRuntime('t-unsaved', 'u1', { ...cfgNone, approvalPolicy: 'all' });
        const spy = jest.spyOn(getApprovalRegistry(), 'request').mockResolvedValue({ decision: 'rejected', reason: 'unsaved', waitedMs: 0 });
        try {
            for (const [name, args] of [['ask_human', { question: '계속할까요?' }], ['bash', { command: 'ls' }]] as const) {
                const rejected = jest.fn();
                expect(await rt.executeTaskTool(name, args, { onApprovalRejected: rejected })).toMatch(/^Error: 승인 요청을 저장하지 못해 사용자에게 묻지 못했고/);
                expect(rejected).toHaveBeenCalledWith({ toolName: name, reason: 'unsaved' });
            }
        } finally { spy.mockRestore(); }
    });

    it('ask_human 만료가 주차(parked)면 결과 대신 AgentTaskParked 를 던진다(F16.7)', async () => {
        const rt = new TaskRuntime('t-ask-park', 'u1', cfgNone);
        const spy = jest.spyOn(approvalGate, 'getApprovalRegistry').mockReturnValue({
            request: async () => ({ decision: 'rejected', reason: 'parked', waitedMs: 3 }),
        } as unknown as ReturnType<typeof approvalGate.getApprovalRegistry>);
        const rejected = jest.fn();
        const waited = jest.fn();
        await expect(rt.executeTaskTool('ask_human', { question: 'q' }, { onApprovalRejected: rejected, onApprovalWaited: waited }))
            .rejects.toBeInstanceOf(AgentTaskParked);
        expect(waited).toHaveBeenCalledWith(3);
        expect(rejected).not.toHaveBeenCalled(); // 무응답 강등 카운트 대상이 아니다
        spy.mockRestore();
    });

    it('승인 필요 task 도구가 주차(parked)되면 결과 대신 AgentTaskParked 를 던지고, 주차 가능으로 요청한다', async () => {
        const rt = new TaskRuntime('t-tool-park', 'u1', cfgAll);
        const request = jest.fn(async () => ({ decision: 'rejected', reason: 'parked', waitedMs: 4 }));
        const spy = jest.spyOn(approvalGate, 'getApprovalRegistry').mockReturnValue({ request } as unknown as ReturnType<typeof approvalGate.getApprovalRegistry>);
        const rejected = jest.fn();
        await expect(rt.executeTaskTool('bash', { command: 'ls' }, { onApprovalRejected: rejected })).rejects.toBeInstanceOf(AgentTaskParked);
        expect(request).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'bash' }), expect.objectContaining({ parkable: true }));
        expect(rejected).not.toHaveBeenCalled();
        spy.mockRestore();
    });

    it('delegate 안에서 올라온 주차(AgentTaskParked)는 오류 문자열로 삼키지 않고 그대로 던진다', async () => {
        const delegate = jest.fn(async () => { throw new AgentTaskParked(); });
        const rt = new TaskRuntime('t-delegate-park', 'u1', cfgNone, delegate);
        await expect(rt.executeTaskTool('delegate', { subgoal: '조사' })).rejects.toBeInstanceOf(AgentTaskParked);
        // 일반 예외는 종전대로 오류 결과로 흡수한다
        delegate.mockImplementationOnce(async () => { throw new Error('boom'); });
        await expect(rt.executeTaskTool('delegate', { subgoal: '조사' })).resolves.toContain('boom');
    });

    it('ask_human 거절 시 대안 유도 메시지', async () => {
        const rt = new TaskRuntime('t-ask-rej', 'u1', cfgAll);
        let approvalId = '';
        const exec = rt.executeTaskTool('ask_human', { question: 'q' }, {
            onApprovalPending: (p) => { approvalId = p.approvalId; },
        });
        await waitFor(() => approvalId, '승인 대기 등록');
        getApprovalRegistry().reject(approvalId);
        const out = await exec;
        expect(out).toContain('거절');
    });
});

describe('도구 이름 교정 (P0-b)', () => {
    const cfgNone = { ...getTaskSandboxConfig(), approvalPolicy: 'none' as const };

    it('알 수 없는 도구 이름에 후보를 붙인다 — Claude Code 별칭', async () => {
        const rt = new TaskRuntime('t-alias', 'u1', cfgNone);
        const out = await rt.executeTaskTool('Read', {});
        expect(out).toContain('알 수 없는 task 도구 Read');
        expect(out).toContain('file_ops');
    });

    it('노출 도구 목록을 주입하면 MCP·내장 도구도 후보가 된다', async () => {
        const rt = new TaskRuntime('t-known', 'u1', cfgNone);
        rt.setKnownToolNames(['web_search', 'extract_webpage']);
        const out = await rt.executeTaskTool('web-search', {});
        expect(out).toContain('web_search');
    });

    it('후보가 없으면 종전 메시지 그대로 (fail-open)', async () => {
        const rt = new TaskRuntime('t-none', 'u1', cfgNone);
        const out = await rt.executeTaskTool('zzzzzzzzzzzz', {});
        expect(out).toBe('Error: 알 수 없는 task 도구 zzzzzzzzzzzz');
    });

    it('작업이 취소되면 실행 중인 샌드박스 명령을 중단시킨다(타임아웃까지 기다리지 않는다)', async () => {
        let finish: (r: unknown) => void = () => undefined;
        let started = false;
        const abortRunning = jest.fn(() => finish({ stdout: '', stderr: '', exitCode: 137, truncated: false, timedOut: false, durationMs: 1 }));
        const executor = { exec: () => new Promise((r) => { finish = r; started = true; }), abortRunning, isBrowserEnabled: false };
        const rt = new TaskRuntime('t-abort', 'u1', cfgNone, undefined, undefined, executor as never);
        const ac = new AbortController();
        const run = rt.executeTaskTool('bash', { command: 'sleep 999' }, { signal: ac.signal });
        await waitFor(() => started, '샌드박스 명령 시작');
        expect(abortRunning).not.toHaveBeenCalled();
        ac.abort();
        await run;
        expect(abortRunning).toHaveBeenCalledTimes(1);

        // 끝난 호출 뒤의 취소는 실행기를 건드리지 않는다
        const ac2 = new AbortController();
        await rt.executeTaskTool('terminate', { status: 'success', summary: 'done' }, { signal: ac2.signal });
        ac2.abort();
        expect(abortRunning).toHaveBeenCalledTimes(1);
    });
});

describe('resultToString — 상한을 넘는 결과', () => {
    it('셸 결과의 stderr 끝과 종료 코드 줄을 남기고 생략 표시를 넣는다', () => {
        const text = `[stdout]\n${'compiled module\n'.repeat(2000)}[stderr]\nTypeError: Cannot read properties of undefined\n[exit=1 1280ms]`;
        const out = resultToString({ content: [{ text }], isError: true }, 8000);
        expect(out.startsWith('Error: [stdout]')).toBe(true);
        expect(out).toContain('TypeError: Cannot read properties of undefined');
        expect(out.endsWith('[exit=1 1280ms]')).toBe(true);
        expect(out).toMatch(/가운데 \d+자 생략 — 전체 \d+자/);
    });

    it('상한 이하의 결과는 바꾸지 않는다', () => {
        expect(resultToString({ content: [{ text: '[stdout]\nok\n[exit=0 3ms]' }] }, 8000)).toBe('[stdout]\nok\n[exit=0 3ms]');
    });
});
