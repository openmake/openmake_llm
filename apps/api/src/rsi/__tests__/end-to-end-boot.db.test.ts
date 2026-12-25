/** 준비가 DB 의 잠금을 기다리다 멈추면 무엇을 누가 막았는지 남는다. TEST_DATABASE_URL(일회용 DB 전용)이 없으면 skip. */
import { Client } from 'pg';
import { bootOrExplain, bootStage } from './helpers/end-to-end-boot';

const CONN = process.env.TEST_DATABASE_URL;

(CONN ? it : it.skip)('기다리던 질의와 막고 있는 연결을 오류에 적는다', async () => {
    const key = process.pid;
    const [holder, waiter] = [new Client({ connectionString: CONN }), new Client({ connectionString: CONN })];
    let waiting: Promise<unknown> | undefined;
    try {
        await Promise.all([holder.connect(), waiter.connect()]);
        await holder.query('SELECT pg_advisory_lock($1)', [key]);
        const pid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0].pid;
        const work = async (): Promise<void> => {
            bootStage('마이그레이션');
            waiting = waiter.query('SELECT pg_advisory_lock($1)', [key]);
            await waiting;
        };
        await expect(bootOrExplain(CONN!, work, 300)).rejects.toThrow(new RegExp(`'마이그레이션' 에서 멈췄다[\\s\\S]*active Lock/advisory 막은 쪽=\\{${pid}\\}[\\s\\S]*pg_advisory_lock`));
    } finally {
        await holder.end();
        await waiting;
        await waiter.end();
    }
});
