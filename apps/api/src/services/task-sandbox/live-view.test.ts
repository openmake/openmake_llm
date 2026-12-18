/**
 * 실시간 작업 화면 읽기 — 터미널은 에이전트가 작업 폴더의 숨김 파일을 마음대로 바꿀 수 있으므로 없음·심링크 탈출·크기 초과·
 * 깨진 JSON·틀린 타입이 모두 null 로 떨어져야 한다. 브라우저 화면은 공유 브라우저에서 오고, 사용자가 넘겨받은 동안에는 없다.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { execFileSync } from 'child_process';
import { readLiveView } from './live-view';
import { readLiveBrowserControl, readLiveBrowserFrame, resetLiveFramesForTest, type LiveBrowserFrame, type LiveFramePorts } from './live-browser-frame';
import type { BrowserSessionRow } from '../../data/repositories/agent-task-browser-repository';
import { LIVE_VIEW } from '../../config/agent-task-live-view';

let dir: string;
let outside: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'omk-live-'));
    outside = mkdtempSync(join(tmpdir(), 'omk-live-out-'));
    resetLiveFramesForTest();
});
afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
});

const FRAME: LiveBrowserFrame = { image: '/9j/4A==', url: 'https://example.com/', title: '예시', at: 1700000000000 };
const TERMINAL = { command: 'ls', output: 'a\nb\n', truncatedHead: false, startedAt: 1, endedAt: 2, exitCode: 0 };
const noFrame = async () => ({ browserControl: 'none' as const, frame: null });
const withFrame = async () => ({ browserControl: 'agent' as const, frame: FRAME });
const read = (opts: { frameAt?: number } = {}, frame: typeof readLiveBrowserFrame = noFrame) => readLiveView('t1', dir, opts, frame);

describe('터미널 파일', () => {
    it('파일이 없으면 null', async () => {
        expect(await read()).toEqual({ browserControl: 'none', browser: null, terminal: null });
    });

    it('있으면 화면과 함께 준다', async () => {
        writeFileSync(join(dir, LIVE_VIEW.TERMINAL_FILE), JSON.stringify(TERMINAL));
        expect(await read({}, withFrame)).toEqual({ browserControl: 'agent', browser: FRAME, terminal: TERMINAL });
    });

    it('밖을 가리키는 심링크면 null', async () => {
        writeFileSync(join(outside, 't.json'), JSON.stringify(TERMINAL));
        symlinkSync(join(outside, 't.json'), join(dir, LIVE_VIEW.TERMINAL_FILE));
        expect((await read()).terminal).toBeNull();
    });

    it('깨진 JSON 은 null', async () => {
        writeFileSync(join(dir, LIVE_VIEW.TERMINAL_FILE), 'not json');
        expect((await read()).terminal).toBeNull();
    });

    it('필드 타입이 틀리면 null', async () => {
        writeFileSync(join(dir, LIVE_VIEW.TERMINAL_FILE), JSON.stringify({ ...TERMINAL, exitCode: 'x' }));
        expect((await read()).terminal).toBeNull();
    });

    it('숨김 파일이 폴더면 null', async () => {
        mkdirSync(join(dir, LIVE_VIEW.TERMINAL_FILE));
        expect((await read()).terminal).toBeNull();
    });

    it('숨김 파일이 FIFO 여도 기다리지 않고 null', async () => {
        execFileSync('mkfifo', [join(dir, LIVE_VIEW.TERMINAL_FILE)]);
        expect((await read()).terminal).toBeNull();
    });

    it('크기 상한을 넘는 파일은 읽지 않는다', async () => {
        writeFileSync(join(dir, LIVE_VIEW.TERMINAL_FILE), JSON.stringify({ ...TERMINAL, output: 'x'.repeat(1024 * 1024) }));
        expect((await read()).terminal).toBeNull();
    });

    it('output 은 TERMINAL_TAIL_CHARS 로 자른다', async () => {
        const output = 'x'.repeat(LIVE_VIEW.TERMINAL_TAIL_CHARS) + 'END';
        writeFileSync(join(dir, LIVE_VIEW.TERMINAL_FILE), JSON.stringify({ ...TERMINAL, output, endedAt: null, exitCode: null }));
        const t = (await read()).terminal!;
        expect(t.output).toHaveLength(LIVE_VIEW.TERMINAL_TAIL_CHARS);
        expect(t.output.endsWith('END')).toBe(true);
        expect(t.truncatedHead).toBe(true);
        expect(t.endedAt).toBeNull();
    });

    it('command 는 앞 2000자만 남긴다', async () => {
        writeFileSync(join(dir, LIVE_VIEW.TERMINAL_FILE), JSON.stringify({ ...TERMINAL, command: 'c'.repeat(2500) }));
        expect((await read()).terminal?.command).toBe('c'.repeat(2000));
    });
});

describe('frameAt — 같은 화면은 이미지를 다시 보내지 않는다', () => {
    it('frameAt 이 화면 시각과 같으면 image null · unchanged true', async () => {
        expect((await read({ frameAt: FRAME.at }, withFrame)).browser).toEqual({ ...FRAME, image: null, unchanged: true });
    });
    it('frameAt 이 다르면 image 를 보낸다(unchanged 필드 없음)', async () => {
        expect((await read({ frameAt: FRAME.at - 1 }, withFrame)).browser).toEqual(FRAME);
    });
});

it('작업 폴더의 이전 판 화면 파일은 읽지 않는다 — 에이전트가 쓴 그림이 브라우저 화면으로 보이지 않게', async () => {
    writeFileSync(join(dir, '.live-frame.jpg'), Buffer.from([0xff, 0xd8]));
    writeFileSync(join(dir, '.live-frame.json'), JSON.stringify({ url: 'https://bank.example/', title: '가짜', at: 1 }));
    expect((await read()).browser).toBeNull();
});

it('제어권을 읽지 못하면 화면을 주지 않는다', async () => {
    expect(await read({}, async () => { throw new Error('db'); })).toMatchObject({ browser: null });
});

describe('공유 브라우저에서 찍는 화면', () => {
    const row = (over: Partial<BrowserSessionRow> = {}): BrowserSessionRow => ({
        task_id: 't1', control: 'agent', epoch: 1, owner_generation: '1', instance_id: 'i1', ...over,
    } as BrowserSessionRow);
    const setup = (rows: Array<BrowserSessionRow | undefined>, reply: Record<string, unknown> = {}) => {
        let now = 1000;
        const send = jest.fn<ReturnType<LiveFramePorts['send']>, Parameters<LiveFramePorts['send']>>(async () => ({
            kind: 'reply', reply: { ok: true, protocol: 1, ownerGeneration: '1', instanceId: 'i1', epoch: 1, image: 'QUJD', url: 'https://a.example/', title: 'A', ...reply },
        } as Awaited<ReturnType<LiveFramePorts['send']>>));
        const getSession = jest.fn(async () => (rows.length > 1 ? rows.shift() : rows[0]));
        return { ports: { repo: { getSession }, send, now: () => now } as LiveFramePorts, send, advance: (ms: number) => { now += ms; } };
    };

    it('세션이 없으면 none, 에이전트가 쓰는 중이면 화면을 준다', async () => {
        expect(await readLiveBrowserFrame('t1', setup([undefined]).ports)).toEqual({ browserControl: 'none', frame: null });
        expect(await readLiveBrowserFrame('t1', setup([row()]).ports))
            .toEqual({ browserControl: 'agent', frame: { image: 'QUJD', url: 'https://a.example/', title: 'A', at: 1000 } });
    });

    it.each(['handing_over', 'user'] as const)('%s 면 데몬에 묻지도 않고 화면 없이 제어권만 준다', async (control) => {
        const { ports, send } = setup([row({ control })]);
        expect(await readLiveBrowserFrame('t1', ports)).toEqual({ browserControl: control, frame: null });
        expect(send).not.toHaveBeenCalled();
    });

    it('찍는 사이 사용자가 넘겨받았으면 그 화면을 버린다', async () => {
        const { ports } = setup([row(), row({ control: 'handing_over', epoch: 2 })]);
        expect(await readLiveBrowserFrame('t1', ports)).toEqual({ browserControl: 'handing_over', frame: null });
    });

    it('넘겨받았다가 바로 돌려준 사이에 찍힌 화면도 버린다(세대가 다르다)', async () => {
        const { ports } = setup([row(), row({ epoch: 2 })]);
        expect((await readLiveBrowserFrame('t1', ports)).frame).toBeNull();
        resetLiveFramesForTest();
        expect((await readLiveBrowserFrame('t1', setup([row()], { epoch: 2 }).ports)).frame).toBeNull();
    });

    it('간격 안에는 다시 찍지 않고, 같은 화면이면 시각을 바꾸지 않는다', async () => {
        const { ports, send, advance } = setup([row()]);
        await readLiveBrowserFrame('t1', ports);
        await readLiveBrowserFrame('t1', ports);
        expect(send).toHaveBeenCalledTimes(1);
        advance(LIVE_VIEW.FRAME_MIN_INTERVAL_MS);
        expect((await readLiveBrowserFrame('t1', ports)).frame?.at).toBe(1000);
        expect(send).toHaveBeenCalledTimes(2);
    });

    it('동시에 물으면 한 번만 찍는다', async () => {
        const { ports, send } = setup([row()]);
        await Promise.all([readLiveBrowserFrame('t1', ports), readLiveBrowserFrame('t1', ports)]);
        expect(send).toHaveBeenCalledTimes(1);
    });

    it('크기 상한을 넘으면 image 만 null, 주소·제목은 2000자·300자로 자른다', async () => {
        const image = Buffer.alloc(LIVE_VIEW.FRAME_MAX_BYTES + 1).toString('base64');
        const { frame } = await readLiveBrowserFrame('t1', setup([row()], { image, url: 'u'.repeat(5000), title: 't'.repeat(1000) }).ports);
        expect(frame).toMatchObject({ image: null, url: 'u'.repeat(2000), title: 't'.repeat(300) });
    });
});

describe('실시간 흐름으로 화면을 받는 동안(skipFrame)', () => {
    it('화면을 찍지 않고 제어권만 읽는다', async () => {
        const frame = jest.fn(withFrame);
        const control = jest.fn(async () => ({ browserControl: 'agent' as const, frame: null }));
        expect(await readLiveView('t1', dir, { skipFrame: true }, frame, control)).toEqual({ browserControl: 'agent', browser: null, terminal: null });
        expect(frame).not.toHaveBeenCalled();
        expect(control).toHaveBeenCalledWith('t1');
    });

    it('제어권을 읽지 못하면 none', async () => {
        const control = jest.fn(async () => { throw new Error('db'); });
        expect((await readLiveView('t1', dir, { skipFrame: true }, noFrame, control)).browserControl).toBe('none');
    });

    it('readLiveBrowserControl 은 세션이 없으면 none, 있으면 그 제어권', async () => {
        const repo = (row: Partial<BrowserSessionRow> | undefined) => ({ getSession: async () => row as BrowserSessionRow | undefined });
        expect(await readLiveBrowserControl('t1', { repo: repo(undefined) })).toEqual({ browserControl: 'none', frame: null });
        expect(await readLiveBrowserControl('t1', { repo: repo({ control: 'user' }) })).toEqual({ browserControl: 'user', frame: null });
    });
});
