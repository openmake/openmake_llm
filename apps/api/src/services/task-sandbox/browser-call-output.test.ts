import { shapeRunResult } from './browser-call-output';

/** 주소가 없는 결과 — 주소 검사(DNS)를 거치지 않는다 */
const shotRun = () => ({
    ok: true,
    finalUrl: '',
    results: [
        { i: 0, type: 'snapshot', ok: true, status: 'done' },
        { i: 1, type: 'screenshot', ok: true, status: 'done', path: 'page.png', image: Buffer.from('png').toString('base64') },
    ],
});

describe('shapeRunResult — 스크린샷 파일 저장', () => {
    it('저장하면 경로만 남기고 전체 결과는 성공이다', async () => {
        const written: string[] = [];
        const { exec } = await shapeRunResult(shotRun(), { durationMs: 1, writeShot: async (name) => { written.push(name); } });
        expect(written).toEqual(['page.png']);
        expect(exec.exitCode).toBe(0);
        const out = JSON.parse(exec.stdout);
        expect(out.ok).toBe(true);
        expect(out.results[1]).toMatchObject({ status: 'done', path: 'page.png' });
        expect(out.results[1].image).toBeUndefined();
    });

    it('저장에 실패하면 그 액션만이 아니라 전체 결과와 종료 코드도 실패다', async () => {
        const { exec } = await shapeRunResult(shotRun(), {
            durationMs: 1,
            writeShot: async () => { throw new Error('작업 공간 할당량 초과'); },
        });
        expect(exec.exitCode).not.toBe(0);
        const out = JSON.parse(exec.stdout);
        expect(out.ok).toBe(false);
        expect(out.results[0]).toMatchObject({ status: 'done' });
        expect(out.results[1]).toMatchObject({ ok: false, status: 'failed' });
        expect(out.results[1].error).toContain('작업 공간 할당량 초과');
        expect(out.results[1].path).toBeUndefined();
    });
});
