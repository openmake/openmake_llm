import { EXPLICIT_DISABLED_REASON, localModelUnavailableCode, NOT_SERVED_REASON } from '../local-model-unavailable';
import { licenseBlockReason } from '../model-profiles';

jest.mock('../model-profiles', () => ({ licenseBlockReason: jest.fn((id: string) => (id === 'nc-model' ? 'license: cc-by-nc-4.0 는 상업적 사용 불가' : null)) }));

test.each([
    ['사유 없이 꺼 둔 것', 'm', undefined, 'disabled'],
    ['프로브가 확인한 명시적 비활성', 'm', EXPLICIT_DISABLED_REASON, 'disabled'],
    ['게이트웨이에 없는 것', 'm', NOT_SERVED_REASON, 'not_served'],
    ['라이선스가 막는 것', 'nc-model', licenseBlockReason('nc-model')!, 'license'],
    ['부팅 때 답하지 않은 것', 'm', 'HTTP 503', 'unreachable'],
    ['돌다가 내려간 것', 'm', 'runtime: timeout', 'unreachable'],
])('%s → %s', (_name, id, unavailableReason, code) => {
    expect(localModelUnavailableCode({ id, unavailableReason })).toBe(code);
});
