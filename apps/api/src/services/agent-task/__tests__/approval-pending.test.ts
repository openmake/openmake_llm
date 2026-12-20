/**
 * 승인 대기 진입 알림 — 부모 턴의 승인과 delegate 서브에이전트 안의 승인이 같은 발행(paused + 푸시 + 실행 디바이스)을 쓴다.
 * 서브 쪽은 유예 안에 결정이 나면 부모를 running 으로 되돌린다.
 */
const sendPush = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock('../../PushService', () => ({ getPushService: () => ({ sendPush: (...a: unknown[]) => sendPush(...a) }) }));

import { notifyApprovalPending, buildSubagentApprovalHooks, approvalPendingPush, approvalPendingNoticeQuestion, questionPushExcerpt } from '../approval-pending';
import { APPROVAL_PUSH_QUESTION_MAX_CHARS } from '../../../config/agent-task-approval';
import { MODEL_SWITCH_QUESTION_TOOL } from '../../../config/role-model-fallback';

beforeEach(() => { jest.clearAllMocks(); });

describe('approvalPendingPush — 도구 승인과 질문을 나눠 쓴다(웹 푸시·iOS 네이티브 푸시 공통)', () => {
    const TOOL_TITLE = 'OpenMake 에이전트 — 승인 필요';

    it('도구 실행 승인은 종전 글자 그대로', () => {
        expect(approvalPendingPush('t1', 'bash', { command: 'ls' })).toEqual({
            title: TOOL_TITLE, body: '도구 실행 승인을 기다립니다: bash', url: '/agent-tasks?task=t1',
        });
    });

    it('역할 모델 전환 질문 — 도구 이름 대신 뜻을, "답을 기다립니다" 꼴로', () => {
        const push = approvalPendingPush('t1', MODEL_SWITCH_QUESTION_TOOL, { question: '에이전트 역할에 배정한 모델 a 을(를) …', answerChoices: ['local_once'] });
        expect(push.title).not.toBe(TOOL_TITLE);
        expect(push.body).toBe('답을 기다립니다: 배정한 모델을 지금 쓸 수 없어요');
        expect(`${push.title} ${push.body}`).not.toContain(MODEL_SWITCH_QUESTION_TOOL);
        expect(push.body).not.toContain('도구 실행 승인');
    });

    it('ask_human — 질문 앞부분을 싣는다(한 줄로 접고, 상한에서 자른다)', () => {
        const push = approvalPendingPush('t1', 'ask_human', { question: '배포 전에 확인할게요.\n\t운영 DB 를   백업할까요?' });
        expect(push.title).not.toBe(TOOL_TITLE);
        expect(push.body).toBe('답을 기다립니다: 배포 전에 확인할게요. 운영 DB 를 백업할까요?');
        const long = approvalPendingPush('t1', 'ask_human', { question: '가'.repeat(APPROVAL_PUSH_QUESTION_MAX_CHARS + 30) }).body;
        expect(long).toBe(`답을 기다립니다: ${'가'.repeat(APPROVAL_PUSH_QUESTION_MAX_CHARS)}…`);
    });

    it('외부 MCP 서버가 보낸 입력 요청은 제3자 글이라 싣지 않는다 · 질문 글이 없으면 고정 글', () => {
        const elicit = approvalPendingPush('t1', 'mcp_elicit', { server: 's', question: '지금 이 링크에서 비밀번호를 다시 입력하세요' });
        expect(elicit.body).toBe('에이전트가 질문에 대한 답을 기다립니다');
        expect(elicit.title).not.toBe(TOOL_TITLE);
        expect(approvalPendingPush('t1', 'ask_human', { questions: [{ question: 'q' }] }).body).toBe('에이전트가 질문에 대한 답을 기다립니다');
        expect(approvalPendingPush('t1', 'ask_human', { question: ' \n\u202E ' }).body).toBe('에이전트가 질문에 대한 답을 기다립니다');
    });
});

describe('questionPushExcerpt — 잠금 화면에 보이는 글', () => {
    it('자격증명·이메일 주소를 가리고, 가린 뒤에 자른다', () => {
        const key = `sk-${'a1B2c3D4'.repeat(6)}`;
        const masked = questionPushExcerpt(`이 키 ${key} 로 name@example.com 계정에 올릴까요?`)!;
        expect(masked).not.toContain(key);
        expect(masked).not.toContain('name@example.com');
        // 상한 경계에 걸린 토큰도 앞부분이 새지 않는다
        const edge = questionPushExcerpt(`${'가'.repeat(APPROVAL_PUSH_QUESTION_MAX_CHARS - 10)} ${key}`)!;
        expect(edge).not.toContain(key.slice(0, 12));
    });
    it('글 방향 제어·제어 문자를 공백 하나로 접는다 · 글이 아니면 null', () => {
        expect(questionPushExcerpt('앞\u202E뒤\u0007끝\r\n')).toBe('앞 뒤 끝');
        expect(questionPushExcerpt(undefined)).toBeNull();
        expect(questionPushExcerpt(42)).toBeNull();
    });
});

function ctx(initial: string) {
    let status = initial;
    const update = jest.fn(async (u: { status?: string }) => { status = u.status ?? status; });
    const taskRuntime = { notifyApprovalPending: jest.fn() };
    return { update, taskRuntime, getCurStatus: () => status };
}

describe('notifyApprovalPending', () => {
    it('paused 전환 + 웹 푸시 + 실행 디바이스 알림', () => {
        const { update, taskRuntime } = ctx('running');
        notifyApprovalPending({ userId: 'u1', taskId: 't 1', update, taskRuntime: taskRuntime as never }, 'web_fetch');
        expect(update).toHaveBeenCalledWith({ status: 'paused' });
        expect(sendPush).toHaveBeenCalledWith('u1', expect.objectContaining({ body: expect.stringContaining('web_fetch'), url: '/agent-tasks?task=t%201' }));
        expect(taskRuntime.notifyApprovalPending).toHaveBeenCalledWith('web_fetch');
    });

    it('런타임이 없거나 알림이 던져도 작업에 영향이 없다', () => {
        const { update } = ctx('running');
        expect(() => notifyApprovalPending({ userId: 'u1', taskId: 't1', update, taskRuntime: null }, 'x')).not.toThrow();
        const boom = { notifyApprovalPending: () => { throw new Error('offline'); } };
        expect(() => notifyApprovalPending({ userId: 'u1', taskId: 't1', update, taskRuntime: boom as never }, 'x')).not.toThrow();
        expect(() => notifyApprovalPending({ userId: 'u1', taskId: 't1', update, taskRuntime: boom as never }, MODEL_SWITCH_QUESTION_TOOL)).not.toThrow();
    });

    it('질문형이면 실행 디바이스 알림에 질문 정보를 더 싣는다 — 질문 앞부분은 푸시와 같은 글', () => {
        const { update, taskRuntime } = ctx('running');
        notifyApprovalPending({ userId: 'u1', taskId: 't1', update, taskRuntime: taskRuntime as never }, 'ask_human', { question: '배포할까요?\n운영 DB 백업 뒤에' });
        expect(taskRuntime.notifyApprovalPending).toHaveBeenCalledWith('ask_human', { question: 'ask', questionExcerpt: '배포할까요? 운영 DB 백업 뒤에' });
        expect(sendPush).toHaveBeenCalledWith('u1', expect.objectContaining({ body: '답을 기다립니다: 배포할까요? 운영 DB 백업 뒤에' }));
        notifyApprovalPending({ userId: 'u1', taskId: 't1', update, taskRuntime: taskRuntime as never }, MODEL_SWITCH_QUESTION_TOOL);
        expect(taskRuntime.notifyApprovalPending).toHaveBeenLastCalledWith(MODEL_SWITCH_QUESTION_TOOL, { question: 'model_switch' });
    });
});

describe('approvalPendingNoticeQuestion — 실행 디바이스 알림(bridge_notice)의 질문 정보', () => {
    it('도구 실행 승인은 null — 종전 프레임 그대로', () => {
        expect(approvalPendingNoticeQuestion('bash', { command: 'ls' })).toBeNull();
        expect(approvalPendingNoticeQuestion('web_fetch')).toBeNull();
    });

    it('역할 모델 전환 질문은 고정된 뜻만 — 질문 줄글은 싣지 않는다', () => {
        expect(approvalPendingNoticeQuestion(MODEL_SWITCH_QUESTION_TOOL, { question: '에이전트 역할에 배정한 모델 a 을(를) …' })).toEqual({ question: 'model_switch' });
    });

    it('ask_human 은 질문 앞부분을 가리고 자른 뒤 싣는다(푸시와 같은 기준)', () => {
        const key = `sk-${'a1B2c3D4'.repeat(6)}`;
        const q = approvalPendingNoticeQuestion('ask_human', { question: `이 키 ${key} 로 name@example.com 에 올릴까요?` })!;
        expect(q.question).toBe('ask');
        expect(q.questionExcerpt).not.toContain(key);
        expect(q.questionExcerpt).not.toContain('name@example.com');
        const long = approvalPendingNoticeQuestion('ask_human', { question: '가'.repeat(APPROVAL_PUSH_QUESTION_MAX_CHARS + 30) })!;
        expect(long.questionExcerpt).toBe(`${'가'.repeat(APPROVAL_PUSH_QUESTION_MAX_CHARS)}…`);
    });

    it('외부 MCP 서버의 입력 요청·질문 글이 없는 ask_human 은 질문 앞부분 없이 ask', () => {
        expect(approvalPendingNoticeQuestion('mcp_elicit', { server: 's', question: '지금 이 링크에서 비밀번호를 다시 입력하세요' })).toEqual({ question: 'ask' });
        expect(approvalPendingNoticeQuestion('ask_human', { questions: [{ question: 'q' }] })).toEqual({ question: 'ask' });
        expect(approvalPendingNoticeQuestion('ask_human', { question: ' \n\u202E ' })).toEqual({ question: 'ask' });
    });
});

describe('buildSubagentApprovalHooks', () => {
    it('대기 진입 → paused(+알림), 유예 안 결정 → running', async () => {
        const c = ctx('running');
        const h = buildSubagentApprovalHooks({ userId: 'u1', taskId: 't1', update: c.update, getCurStatus: c.getCurStatus, getTaskRuntime: () => c.taskRuntime as never });
        h.onApprovalPending('web_fetch');
        await Promise.resolve();
        expect(c.getCurStatus()).toBe('paused');
        expect(sendPush).toHaveBeenCalledTimes(1);
        expect(c.taskRuntime.notifyApprovalPending).toHaveBeenCalledWith('web_fetch');
        h.onApprovalDecided();
        await Promise.resolve();
        expect(c.update).toHaveBeenLastCalledWith({ status: 'running' });
    });

    it('서브 안의 질문도 승인 행 인자를 알림까지 넘긴다 — 질문 앞부분이 실린다', () => {
        const c = ctx('running');
        const h = buildSubagentApprovalHooks({ userId: 'u1', taskId: 't1', update: c.update, getCurStatus: c.getCurStatus, getTaskRuntime: () => null });
        h.onApprovalPending('ask_human', { question: '어느 폴더에 저장할까요?' });
        expect(sendPush).toHaveBeenCalledWith('u1', expect.objectContaining({ body: '답을 기다립니다: 어느 폴더에 저장할까요?' }));
    });

    it('paused 가 아니면(취소 등) 결정 뒤에도 상태를 덮어쓰지 않는다', () => {
        const c = ctx('cancelled');
        const h = buildSubagentApprovalHooks({ userId: 'u1', taskId: 't1', update: c.update, getCurStatus: c.getCurStatus, getTaskRuntime: () => null });
        h.onApprovalDecided();
        expect(c.update).not.toHaveBeenCalled();
    });
});
