import { displayedApprovalPolicy, effectiveApprovalPolicy, policyToPersist } from '../approval-policy-restore';

describe('effectiveApprovalPolicy — 재개 때 처음의 승인 정책을 되살린다', () => {
    it('요청이 정책을 주면 그대로 쓴다(저장값보다 앞선다)', () => {
        expect(effectiveApprovalPolicy({ approvalPolicy: 'high-risk', resume: {} }, 'none')).toBe('high-risk');
    });

    it('재개인데 요청에 정책이 없으면 저장된 정책을 쓴다', () => {
        expect(effectiveApprovalPolicy({ resume: {} }, 'none')).toBe('none');
    });

    it('새 시작은 저장값을 보지 않는다', () => {
        expect(effectiveApprovalPolicy({}, 'none')).toBeUndefined();
    });

    it('저장값이 없거나 모르는 값이면 정하지 않는다(실행기 기본값으로)', () => {
        expect(effectiveApprovalPolicy({ resume: {} }, null)).toBeUndefined();
        expect(effectiveApprovalPolicy({ resume: {} }, 'whatever')).toBeUndefined();
    });
});

describe('policyToPersist — 처음 시작할 때만 저장한다', () => {
    it('새 시작 + 정책 지정이면 저장할 값을 돌려준다', () => {
        expect(policyToPersist({ approvalPolicy: 'none' })).toBe('none');
    });

    it('재개이거나 정책이 없으면 저장하지 않는다(처음 값을 덮지 않는다)', () => {
        expect(policyToPersist({ approvalPolicy: 'all', resume: {} })).toBeNull();
        expect(policyToPersist({})).toBeNull();
    });
});

describe('displayedApprovalPolicy — 작업 화면에 보일 실제 승인 정책(시안 v2 AG3)', () => {
    const defaults = { localExecutorEnabled: true, sandboxDefault: 'high-risk' as const };

    it('저장값이 있으면 그대로(실행 전이어도)', () => {
        expect(displayedApprovalPolicy({ approval_policy: 'none', progress: 0 }, defaults)).toBe('none');
        expect(displayedApprovalPolicy({ approval_policy: 'all', executor: 'sandbox', progress: 100 }, defaults)).toBe('all');
    });

    it('저장값 없이 시작한 작업 — 서버 샌드박스는 운영 기본값, 로컬 실행기는 all', () => {
        expect(displayedApprovalPolicy({ approval_policy: null, executor: 'sandbox', progress: 40 }, defaults)).toBe('high-risk');
        expect(displayedApprovalPolicy({ approval_policy: null, executor: 'local', progress: 40 }, defaults)).toBe('all');
    });

    it('로컬 실행기가 꺼진 서버의 local 작업은 서버 샌드박스 규칙(resolveExecutorPlan 과 같다)', () => {
        expect(displayedApprovalPolicy({ executor: 'local', progress: 5 }, { ...defaults, localExecutorEnabled: false })).toBe('high-risk');
    });

    it('아직 시작하지 않은 작업(생성만·대기열)은 비워 둔다 — 요청 정책을 남기기 전일 수 있다', () => {
        expect(displayedApprovalPolicy({ approval_policy: null, executor: 'sandbox', progress: 0 }, defaults)).toBeUndefined();
        expect(displayedApprovalPolicy({ executor: 'sandbox' }, defaults)).toBeUndefined();
    });

    it('모르는 저장값은 저장값이 없는 것과 같다', () => {
        expect(displayedApprovalPolicy({ approval_policy: 'whatever', executor: 'sandbox', progress: 10 }, defaults)).toBe('high-risk');
        expect(displayedApprovalPolicy({ approval_policy: 'whatever', progress: 0 }, defaults)).toBeUndefined();
    });
});
