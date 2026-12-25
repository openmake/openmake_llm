/**
 * toPublicTask — 응답에 실어 보내는 작업 정보. 내부 운영 컬럼(174: 생성 멱등 키·종료 알림 표식)은 내보내지 않는다.
 * (2026-10-02 라이브 검증에서 작업 조회 응답에 Idempotency-Key 가 그대로 실려 나가는 것을 확인.)
 */
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({}) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
jest.mock('../../services/local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({}) }));

import { toPublicTask } from '../agent-task.helpers';

const row = {
    id: 't1', user_id: 'u1', goal: 'g', status: 'failed',
    checkpoint: { conversation: [] }, input_files: [{ name: 'a.txt', type: 'text/plain', size: 3, content: '비밀', data: 'AAAA' }], input_images: ['data:image/png;base64,AAAA'],
    create_idempotency_key: '3f2b8c1e-0000-4000-8000-aaaaaaaaaaaa', terminal_notify_pending: true,
    lease_owner: 'host-a:0', lease_until: '2026-10-02T00:00:00Z', in_flight_tool_call_id: 'c1',
};

describe('toPublicTask', () => {
    it('생성 멱등 키와 종료 알림 표식을 내보내지 않는다', () => {
        const pub = toPublicTask(row) as Record<string, unknown>;
        expect(pub).not.toHaveProperty('create_idempotency_key');
        expect(pub).not.toHaveProperty('terminal_notify_pending');
        expect(JSON.stringify(pub)).not.toContain('3f2b8c1e');
    });

    it('실행 소유권·실행 중 표식(서버 이름이 드러나는 내부 컬럼)을 내보내지 않는다', () => {
        const pub = toPublicTask(row) as Record<string, unknown>;
        expect(pub).not.toHaveProperty('lease_owner');
        expect(pub).not.toHaveProperty('lease_until');
        expect(pub).not.toHaveProperty('in_flight_tool_call_id');
    });

    it('작업의 예약 id(235 — 다시 도는 실행이 예약을 찾는 내부 연결 칸)를 내보내지 않는다 — 응답 계약이 그대로다', () => {
        const pub = toPublicTask({ ...row, unattended_origin: 'schedule', schedule_id: 'sch-1' }) as Record<string, unknown>;
        expect(pub).not.toHaveProperty('schedule_id');
        expect(pub).toHaveProperty('unattended_origin', 'schedule'); // 233 은 종전대로 실린다(이번에 바꾸지 않음)
    });

    it('종전 계약은 그대로 — 체크포인트·이미지·첨부 본문 제외, 첨부 메타와 resumable 포함', () => {
        const pub = toPublicTask(row) as Record<string, unknown>;
        expect(pub).not.toHaveProperty('checkpoint');
        expect(pub).not.toHaveProperty('input_images');
        expect(pub.input_files).toEqual([{ name: 'a.txt', type: 'text/plain', size: 3 }]);
        expect(pub.resumable).toBe(true);
        expect(pub).toMatchObject({ id: 't1', user_id: 'u1', goal: 'g', status: 'failed' });
    });

    it('맡긴 대화의 자료는 붙인 파일이 아니라 첨부 목록에 싣지 않는다 — 그것뿐이면 첨부가 없는 작업과 같다', () => {
        const material = { name: '대화에 연결된 자료.md', type: 'text/markdown', size: 6, content: '근거', turnContext: { sessionId: 's1', source: 'p:sA' } };
        const both = toPublicTask({ ...row, input_files: [...row.input_files, material] }) as Record<string, unknown>;
        expect(both.input_files).toEqual([{ name: 'a.txt', type: 'text/plain', size: 3 }]);
        const only = toPublicTask({ ...row, input_files: [material] });
        expect(only).toEqual(toPublicTask({ ...row, input_files: null }));
        expect(JSON.stringify([both, only])).not.toMatch(/연결된 자료|sA/);
        expect(toPublicTask({ ...row, input_files: [] })).toHaveProperty('input_files', []);
    });

    it('worktree 격리 상태(200)를 그대로 내보낸다', () => {
        const isolation = { state: 'worktree', branch: 'omk-task/abcd1234', worktreeRel: '.openmake/worktrees/t1', outcome: 'kept' };
        expect((toPublicTask({ ...row, isolation }) as Record<string, unknown>).isolation).toEqual(isolation);
    });

    it('화면용 승인 정책(AG3) — 저장값 approval_policy 는 그대로 두고 effective_approval_policy 를 따로 싣는다', () => {
        const prev = process.env.TASK_SANDBOX_APPROVAL_POLICY;
        process.env.TASK_SANDBOX_APPROVAL_POLICY = 'high-risk';
        try {
            const started = toPublicTask({ ...row, executor: 'sandbox', approval_policy: null, progress: 30 }) as Record<string, unknown>;
            expect(started.approval_policy).toBeNull();
            expect(started.effective_approval_policy).toBe('high-risk');
            const chosen = toPublicTask({ ...row, approval_policy: 'none', progress: 0 }) as Record<string, unknown>;
            expect(chosen.approval_policy).toBe('none');
            expect(chosen.effective_approval_policy).toBe('none');
            // 아직 시작 전 — 필드를 싣지 않는다
            expect(toPublicTask({ ...row, approval_policy: null, progress: 0 })).not.toHaveProperty('effective_approval_policy');
        } finally {
            if (prev === undefined) delete process.env.TASK_SANDBOX_APPROVAL_POLICY; else process.env.TASK_SANDBOX_APPROVAL_POLICY = prev;
        }
    });

    it('검증 결과 4상태(verification_status)를 그대로 내보낸다 — 웹 뱃지·관측의 근거(하네스 V1)', () => {
        for (const v of ['passed', 'not_run', 'inconclusive', 'failed', null]) {
            expect((toPublicTask({ ...row, status: 'completed', verification_status: v }) as Record<string, unknown>).verification_status).toBe(v);
        }
    });
});
