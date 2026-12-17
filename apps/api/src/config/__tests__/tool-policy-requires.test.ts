/**
 * 결과를 쓰려면 다른 도구가 필요한 도구(add-on 기여 toolRequires) — 필요 도구가 모두 막혔는지 이름으로 판정한다.
 * 적용 자리(조립 hideFloorDenied·HITL 강등 stripApprovalGatedTools)의 동작은 각 자리의 시험이 고정한다.
 */
// add-on 기여 대역 — 잘못된 값(빈 배열·배열 아님·문자열 아닌 원소)은 버려져야 한다
jest.mock('../../addon-host/contributions', () => ({
    ...jest.requireActual('../../addon-host/contributions'),
    contributedToolRequires: jest.fn(() => ({
        lister: ['runner'],
        two_needs: ['runner', 'other_runner'],
        empty_needs: [],
        not_array: 'runner',
        bad_item: ['runner', 3],
    })),
}));

import { requiredToolsAllBlocked } from '../tool-policy';
import { contributedToolRequires } from '../../addon-host/contributions';

const blocked = (...names: string[]) => (name: string) => names.includes(name);

describe('requiredToolsAllBlocked', () => {
    it('선언된 필요 도구가 모두 막혔으면 true', () => {
        expect(requiredToolsAllBlocked('lister', blocked('runner'))).toBe(true);
        expect(requiredToolsAllBlocked('two_needs', blocked('runner', 'other_runner'))).toBe(true);
    });

    it('하나라도 막히지 않았으면 false', () => {
        expect(requiredToolsAllBlocked('lister', blocked())).toBe(false);
        expect(requiredToolsAllBlocked('two_needs', blocked('runner'))).toBe(false);
    });

    it('선언이 없는 도구는 무엇이 막혀도 false — 객체 기본 속성 이름도 선언으로 보지 않는다', () => {
        const all = () => true;
        expect(requiredToolsAllBlocked('web_search', all)).toBe(false);
        expect(requiredToolsAllBlocked('constructor', all)).toBe(false);
        expect(requiredToolsAllBlocked('toString', all)).toBe(false);
    });

    it('잘못된 선언(빈 배열·배열 아님·문자열 아닌 원소)은 버린다 — 빈 배열이 "모두 막힘"으로 읽히지 않게', () => {
        const all = () => true;
        expect(requiredToolsAllBlocked('empty_needs', all)).toBe(false);
        expect(requiredToolsAllBlocked('not_array', all)).toBe(false);
        expect(requiredToolsAllBlocked('bad_item', all)).toBe(false);
    });

    it('기여는 첫 사용 때 한 번만 읽는다', () => {
        requiredToolsAllBlocked('lister', blocked('runner'));
        requiredToolsAllBlocked('two_needs', blocked());
        expect(contributedToolRequires).toHaveBeenCalledTimes(1);
    });
});
