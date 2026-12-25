import { localModelUnavailableCode, markAvailable, markUnavailable, type LocalModelAvailability } from '../local-model-unavailable';

test('내릴 때 적은 코드를 주고, 아무도 적지 않았으면 운영자의 카탈로그가 꺼 둔 것이다', () => {
    const entry: LocalModelAvailability = { available: false, unavailableReason: '점검 중' };
    expect(localModelUnavailableCode(entry)).toBe('disabled');
    markUnavailable(entry, 'license', '모델의 라이선스가 막는다');
    expect(entry).toEqual({ available: false, unavailableReason: '모델의 라이선스가 막는다', unavailableCode: 'license' });
    expect(localModelUnavailableCode(entry)).toBe('license');
});

test('되살리면 사유와 코드를 함께 지운다 — 다음에 내려갈 때 옛 코드가 남지 않는다', () => {
    const entry: LocalModelAvailability = {};
    markUnavailable(entry, 'unreachable', 'HTTP 503');
    markAvailable(entry);
    expect(entry.available).toBe(true);
    expect([entry.unavailableReason, entry.unavailableCode]).toEqual([undefined, undefined]);
});
