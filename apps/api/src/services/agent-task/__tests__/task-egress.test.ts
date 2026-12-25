/** 작업의 반출 판정 — 실행 루프가 저장된 입력으로 한 번 내리고, 실행기 계획(executor-select)은 그 결과만 받는다. */
jest.mock('../../../config/local-bridge', () => ({ LOCAL_BRIDGE: { ENABLED: true } }));

import { EGRESS_POLICY } from '../../../config/egress-policy';
import { decideTaskEgress } from '../task-egress';

const policy = EGRESS_POLICY as { INTERNAL_ONLY_SENSITIVITY: string };
const before = policy.INTERNAL_ONLY_SENSITIVITY;
afterEach(() => { policy.INTERNAL_ONLY_SENSITIVITY = before; });

it('기준이 off 면 로컬 실행기만 내부 전용이다', () => {
    policy.INTERNAL_ONLY_SENSITIVITY = 'off';
    expect(decideTaskEgress({ executor: 'local', goal: '정리해줘' }).internalOnly).toBe(true);
    expect(decideTaskEgress({ executor: 'sandbox', goal: '[대외비] 정리' }).internalOnly).toBe(false);
});

it('기준이 있으면 목표나 첨부 어느 쪽이 걸려도 내부 전용이다', () => {
    policy.INTERNAL_ONLY_SENSITIVITY = 'confidential';
    expect(decideTaskEgress({ executor: 'sandbox', goal: '[대외비] 정리' }).internalOnly).toBe(true);
    expect(decideTaskEgress({ executor: 'sandbox', goal: '정리해줘', files: [{ name: 'a.txt', content: 'CONFIDENTIAL' }] }).internalOnly).toBe(true);
    expect(decideTaskEgress({ executor: 'sandbox', goal: '날씨' }).internalOnly).toBe(false);
});
