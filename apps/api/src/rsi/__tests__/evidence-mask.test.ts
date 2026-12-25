/**
 * 증거 마스킹 — 비밀 값·개인정보·주소가 어떤 모양으로 들어와도 저장본에 남지 않는지.
 */
import { RSI_EVIDENCE } from '../../config/rsi';
import { maskEvidencePayload, maskEvidenceText } from '../evidence-mask';

const X = 'x'.repeat(40);

describe('증거 마스킹', () => {
    it.each([
        ['API 키', `failed with sk-${X}`, X],
        ['서비스 키', `key omk_live_${X}`, X],
        ['Bearer 헤더', `Authorization: Bearer ${X}`, X],
        ['대입 형태', 'password=hunter2-hunter2', 'hunter2'],
        ['접속 URL 비밀번호', 'postgres://svc:pw-secret-1@db.internal/app', 'pw-secret-1'],
        ['이메일', 'sent to name@example.com', 'name@example.com'],
        ['홈 경로의 계정 이름', 'open /Users/user/project/a.ts', '/Users/user'],
        ['URL 사용자 정보', 'GET https://someone:pw123456@example.com/a', 'someone'],
        ['URL 질의', 'GET https://example.com/cb?code=abcdef&state=1', 'abcdef'],
        ['휴대전화', '연락처 010-1234-5678 로', '1234-5678'],
        ['휴대전화(붙여 씀)', '연락처 01012345678', '01012345678'],
        ['주민등록번호', '번호 900101-1234567', '1234567'],
        ['카드번호', 'card 1234 5678 9012 3456', '9012'],
        ['대외비 표시가 붙은 글', '대외비: 3분기 인수 후보', '인수 후보'],
    ])('%s 는 남지 않는다', (_name, input, secret) => {
        expect(maskEvidenceText(input)).not.toContain(secret);
        expect(JSON.stringify(maskEvidencePayload({ nested: { list: [input] }, [input]: 1 }))).not.toContain(secret);
    });

    it('비밀 이름의 칸은 값이 평범해 보여도 지우고, 횟수는 남긴다', () => {
        expect(maskEvidencePayload({ password: 'plain', token_count: 12, tool: 'web_search' }))
            .toEqual({ password: '<redacted>', token_count: 12, tool: 'web_search' });
    });

    it('긴 글을 자른 자리에 비밀 값 조각이 남지 않는다', () => {
        const at = 'a '.repeat((RSI_EVIDENCE.TEXT_MAX_CHARS - 10) / 2);
        const masked = maskEvidenceText(`${at}sk-${X}`);
        expect(masked).not.toContain('xxxx');
        expect(Array.from(masked).length).toBeLessThanOrEqual(RSI_EVIDENCE.TEXT_MAX_CHARS);
    });

    it('JSONB 가 거부하는 글자는 없앤다', () => {
        const masked = maskEvidenceText('a\u0000b\ud800c');
        expect(masked).toBe('ab\ufffdc');
    });

    it('깊거나 큰 payload 는 자르고, 상한을 넘으면 내용을 버린다', () => {
        expect(maskEvidencePayload({ a: { b: { c: { d: { e: 1 }, n: 1 } } } })).toEqual({ a: { b: { c: { n: 1 } } } });
        const big = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, '가'.repeat(200)]));
        expect(maskEvidencePayload(big)).toEqual({ oversized: true, bytes: expect.any(Number) });
        // 카나리 감시가 세는 데 쓰는 값은 남긴다 — 버리면 지침을 받은 질문이 기준선으로 세진다
        const counted = { question: 3, guidance_ids: ['7'], guidance_dropped_ids: ['8'], policy: 'ssrf' };
        expect(maskEvidencePayload({ ...big, ...counted })).toEqual({ ...counted, oversized: true, bytes: expect.any(Number) });
        expect(Object.keys(maskEvidencePayload(Object.fromEntries(Array.from({ length: 99 }, (_, i) => [`k${i}`, i]))))).toHaveLength(RSI_EVIDENCE.MAX_ENTRIES);
    });

    it('평범한 값은 그대로 둔다', () => {
        const payload = { error_kind: 'timeout', tool: 'web_search', count: 3, ok: false, none: null };
        expect(maskEvidencePayload(payload)).toEqual(payload);
    });
});
