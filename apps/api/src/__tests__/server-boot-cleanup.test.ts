/**
 * 서버의 부팅이 이전 서버가 남긴 작업을 언제 정리하는가 — start() 를 실제로 돌려 순서를 본다(DB 는 대역).
 * 스키마를 맞춘 뒤, 마이그레이션보다 먼저, 그리고 모델 검증보다 먼저다. 실제 DB 로 보는 것은 server-boot-cleanup.db.test.ts.
 */
import { BootExit, loadServer } from './helpers/server-boot';

const pool = { name: 'pool' };

/** 몇 차례 쉬었다 적는다. 앞 단계일수록 오래 쉬므로, 부팅이 기다리지 않으면 뒤의 단계가 먼저 적힌다 */
const slow = (trace: string[], name: string, turns: number) => async (): Promise<void> => {
    for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
    trace.push(name);
};

function mockDatabase(trace: string[]): { cleaned: jest.Mock } {
    const cleaned = jest.fn(slow(trace, '정리', 6));
    const db = { ensureReady: slow(trace, '스키마', 12), getPool: () => pool };
    jest.doMock('../data/models/unified-database', () => ({ getUnifiedDatabase: () => db, getPool: () => pool }));
    jest.doMock('../data/models/interrupted-work', () => ({ failInterruptedWork: cleaned }));
    jest.doMock('../data/conversation-db', () => ({ getConversationDB: () => ({ ensureReady: slow(trace, '대화 DB', 1) }) }));
    // 순서만 본다 — 마이그레이션에서 멈춰 뒤의 초기화와 포트 열기를 하지 않는다
    jest.doMock('../data/migrations/runner', () => ({ applyPendingWithLock: async () => { trace.push('마이그레이션'); throw new Error('여기까지'); } }));
    return { cleaned };
}

describe('서버의 부팅과 끊긴 작업의 정리', () => {
    beforeEach(() => { jest.resetModules(); });
    afterEach(() => { jest.restoreAllMocks(); });

    it('스키마를 맞춘 뒤 정리하고, 그다음에 모델을 확인하고 마이그레이션을 적용한다', async () => {
        const trace: string[] = [];
        const { cleaned } = mockDatabase(trace);
        await expect(loadServer({ trace }).start()).rejects.toThrow(BootExit);
        expect(trace).toEqual(['스키마', '정리', '대화 DB', '클러스터', '모델 검증', '마이그레이션', '종료 1']);
        expect(cleaned.mock.calls).toEqual([[pool]]);
    });

    it('모델 검증에서 죽는 부팅도 그 앞에서 정리를 마친다 — 되풀이해 죽어도 끊긴 작업이 실행 중으로 남지 않는다', async () => {
        const trace: string[] = [];
        mockDatabase(trace);
        await expect(loadServer({ trace, validateModels: async () => { throw new Error('등록되지 않은 모델'); } }).start()).rejects.toThrow(BootExit);
        expect(trace).toEqual(['스키마', '정리', '대화 DB', '클러스터', '모델 검증', '종료 1']);
    });
});
