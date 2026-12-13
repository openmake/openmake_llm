import { monthRange, currentMonth, statementToCsv } from '../statement-service';
import { csvCell } from '../../../utils/csv';

describe('statement-service (PURE)', () => {
    test('monthRange: UTC 월 경계, 형식 오류 null', () => {
        const r = monthRange('2026-09')!;
        expect(r.periodStart).toBe('2026-09-01'); expect(r.periodEnd).toBe('2026-10-01');
        expect(monthRange('2026-13')).toBeNull(); expect(monthRange('nope')).toBeNull();
    });
    test('currentMonth', () => { expect(currentMonth(Date.UTC(2026, 8, 17))).toBe('2026-09'); });
    test('statementToCsv: 헤더·라인·합계, 수식 접두 방어', () => {
        const csv = statementToCsv({ subjectType: 'user', subjectId: 'u', periodStart: '2026-09-01', periodEnd: '2026-10-01', totalUsdMicros: 1_500_000, materialized: false,
            lines: [{ kind: 'llm.local', rateKey: '=evil', unit: 'token_in', quantity: 10, usdMicros: 1_500_000, unpricedQuantity: 0 }] }, csvCell);
        expect(csv.split('\n')[0]).toBe('kind,rate_key,unit,quantity,usd,unpriced_quantity');
        expect(csv).toContain("'=evil");
        expect(csv).toContain('TOTAL');
        expect(csv).toContain('1.500000');
    });
    test('statementToCsv: 미등록 수량은 라인 끝 열, 근거 미기록(null)은 빈칸, 합계 행은 빈칸', () => {
        const csv = statementToCsv({ subjectType: 'user', subjectId: 'u', periodStart: '2026-12-01', periodEnd: '2027-01-01', totalUsdMicros: 0, materialized: true,
            lines: [
                { kind: 'llm.external', rateKey: 'hasa:m', unit: 'token_in', quantity: 300, usdMicros: 0, unpricedQuantity: 300 },
                { kind: 'llm.external', rateKey: 'gemini:m', unit: 'token_in', quantity: 7, usdMicros: 0, unpricedQuantity: null },
            ] }, csvCell);
        const [, hasa, gemini, total] = csv.trim().split('\n');
        expect(hasa).toBe('"llm.external","hasa:m","token_in","300","0.000000","300"');
        expect(gemini).toBe('"llm.external","gemini:m","token_in","7","0.000000",""');
        expect(total).toBe('"TOTAL","","","","0.000000",""');
    });
});
