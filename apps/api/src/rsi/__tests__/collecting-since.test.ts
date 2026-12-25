import type { Pool } from 'pg';

const NOW = new Date('2026-12-25T10:00:00Z');
let setting: { key: string; value: string; is_secret: boolean; updated_at: Date; updated_by: null } | null = null;
const query = jest.fn(async (sql: string) => ({ rows: sql.includes('system_settings') ? (setting ? [setting] : []) : [{ now: NOW }] }));
const pool = { query } as unknown as Pool;
const row = (value: string) => ({ key: 'RSI_ENABLED', value, is_secret: false, updated_at: new Date('2026-12-20T00:00:00Z'), updated_by: null });

/** 이 모듈은 프로세스가 켜 둔 때를 기억하므로 시험마다 새로 부른다 */
const load = async () => {
    jest.resetModules();
    return import('../collecting-since');
};

beforeEach(() => { setting = null; query.mockClear(); jest.spyOn(process, 'uptime').mockReturnValue(3600); });
afterEach(() => jest.restoreAllMocks());

describe('신호를 모으기 시작한 때', () => {
    it('관리자 화면에서 켰으면 그 설정을 바꾼 때다 — 서버를 다시 띄워도 같다', async () => {
        setting = row('true');
        const { collectingSince, noteCollectionOff } = await load();
        expect(await collectingSince(pool)).toEqual(new Date('2026-12-20T00:00:00Z'));
        noteCollectionOff();
        expect(await collectingSince(pool)).toEqual(new Date('2026-12-20T00:00:00Z'));
    });

    it('환경변수로 켰으면 이 프로세스가 뜬 때부터다', async () => {
        const { collectingSince } = await load();
        expect(await collectingSince(pool)).toEqual(new Date('2026-12-25T09:00:00Z'));
        jest.spyOn(process, 'uptime').mockReturnValue(7200);
        expect(await collectingSince(pool)).toEqual(new Date('2026-12-25T09:00:00Z'));
    });

    it('꺼진 것을 본 뒤에 켜졌으면 처음 켜진 것을 본 때부터다 — 껐다 켤 때마다 새로 잰다', async () => {
        const { collectingSince, noteCollectionOff } = await load();
        noteCollectionOff();
        expect(await collectingSince(pool)).toEqual(NOW);
        // 관리자 화면에서 껐던 행은 켠 때를 말해 주지 않는다 — 환경변수가 켠 것이다
        setting = row('false');
        expect(await collectingSince(pool)).toEqual(NOW);
    });
});
