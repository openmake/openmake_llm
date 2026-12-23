/**
 * 예약 task 산출물 게시(publishScheduleOutput) — workspace 의 report.html 을 <게시 루트>/<slug>/{날짜,latest}.html 로 복사한다.
 * 게시 대상 아님·잘못된 slug·산출물 없음 → null(throw 없음). 게시 디렉터리 쓰기 실패는 reject 한다 —
 * 호출자(schedule-runner publishCompleted)가 try/catch 로 삼키는 계약이다.
 * 게시본 삭제(removePublishedScheduleOutput, 계정 삭제용) — 루트 바로 아래 실제 디렉토리만 지우고, 잘못된 slug·심링크는 거절한다.
 */
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

const mockLimits = {
    SCHEDULE_PUBLISH_DIR: '',
    SCHEDULE_PUBLISH_URL_PREFIX: '/generated/reports',
    SCHEDULE_PUBLISH_FILE: 'report.html',
    SCHEDULE_PUBLISH_TZ: 'Asia/Seoul',
    SCHEDULE_PUBLISH_MAX_BYTES: 1024,
};
jest.mock('../../../config/runtime-limits', () => ({ get AGENT_TASK_LIMITS() { return mockLimits; } }));
const warn = jest.fn();
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: (m: string) => warn(m), error: jest.fn() }),
}));

import { publishScheduleOutput, removePublishedScheduleOutput } from '../schedule-publish';

let scratch: string;
let workspace: string;
let publishDir: string;
const NOW = new Date('2026-10-14T16:30:00Z'); // 서울 기준 2026-10-15 01:30

beforeEach(async () => {
    jest.clearAllMocks();
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'schedule-publish-test-'));
    workspace = path.join(scratch, 'ws');
    publishDir = path.join(scratch, 'public', 'reports');
    await fs.mkdir(workspace, { recursive: true });
    Object.assign(mockLimits, {
        SCHEDULE_PUBLISH_DIR: publishDir,
        SCHEDULE_PUBLISH_URL_PREFIX: '/generated/reports',
        SCHEDULE_PUBLISH_FILE: 'report.html',
        SCHEDULE_PUBLISH_TZ: 'Asia/Seoul',
        SCHEDULE_PUBLISH_MAX_BYTES: 1024,
    });
});

afterEach(async () => {
    await fs.rm(scratch, { recursive: true, force: true });
});

const exists = (p: string) => fs.access(p).then(() => true, () => false);
const writeReport = (body: string, name = 'report.html') => fs.writeFile(path.join(workspace, name), body);

describe('publishScheduleOutput — 게시 대상이 아니면 아무것도 하지 않는다', () => {
    it.each([
        ['slug null', null, 'ws'],
        ['slug undefined', undefined, 'ws'],
        ['slug 빈 문자열', '', 'ws'],
        ['workspace null', 'daily', null],
        ['workspace undefined', 'daily', undefined],
        ['workspace 빈 문자열', 'daily', ''],
    ])('%s → null, 게시 디렉터리를 만들지 않는다', async (_n, slug, ws) => {
        await writeReport('<p>x</p>');
        const wsPath = ws === 'ws' ? workspace : ws;
        await expect(publishScheduleOutput(slug, wsPath, NOW)).resolves.toBeNull();
        expect(await exists(publishDir)).toBe(false);
        expect(warn).not.toHaveBeenCalled();
    });

    it.each(['../escape', 'a/b', 'a\\b', 'a.b', '한글', 'with space', 'x'.repeat(65)])('잘못된 slug %p 는 무시하고 경고만', async (slug) => {
        await writeReport('<p>x</p>');
        await expect(publishScheduleOutput(slug, workspace, NOW)).resolves.toBeNull();
        expect(await exists(publishDir)).toBe(false);
        expect(await exists(path.join(scratch, 'public', 'escape'))).toBe(false);
        expect(warn.mock.calls[0][0]).toContain('잘못된 slug');
    });

    it('산출물이 없으면 null 이고 기존 latest 를 그대로 둔다', async () => {
        await fs.mkdir(path.join(publishDir, 'daily'), { recursive: true });
        await fs.writeFile(path.join(publishDir, 'daily', 'latest.html'), 'yesterday');
        await expect(publishScheduleOutput('daily', workspace, NOW)).resolves.toBeNull();
        expect(await fs.readFile(path.join(publishDir, 'daily', 'latest.html'), 'utf8')).toBe('yesterday');
        expect(warn.mock.calls[0][0]).toContain('산출물 없음');
    });

    it('workspace 자체가 없어도 throw 하지 않고 null', async () => {
        await expect(publishScheduleOutput('daily', path.join(scratch, 'gone'), NOW)).resolves.toBeNull();
    });
});

describe('publishScheduleOutput — 작업이 바꿔 둘 수 있는 파일은 게시하지 않는다', () => {
    const latest = () => fs.readFile(path.join(publishDir, 'daily', 'latest.html'), 'utf8');
    beforeEach(async () => {
        await fs.mkdir(path.join(publishDir, 'daily'), { recursive: true });
        await fs.writeFile(path.join(publishDir, 'daily', 'latest.html'), 'yesterday');
    });

    it('작업 폴더 밖 파일을 가리키는 심링크는 거절하고 기존 latest 를 그대로 둔다', async () => {
        const secret = path.join(scratch, 'secret.env');
        await fs.writeFile(secret, 'HOST_ONLY=1');
        await fs.symlink(secret, path.join(workspace, 'report.html'));
        await expect(publishScheduleOutput('daily', workspace, NOW)).resolves.toBeNull();
        expect(await latest()).toBe('yesterday');
        expect(await fs.readdir(path.join(publishDir, 'daily'))).toEqual(['latest.html']);
        expect(warn.mock.calls[0][0]).toContain('게시할 수 없는 산출물');
    });

    it('상위 폴더가 밖을 가리키는 심링크여도 거절한다', async () => {
        const outside = path.join(scratch, 'outside');
        await fs.mkdir(outside);
        await fs.writeFile(path.join(outside, 'report.html'), 'HOST_ONLY=1');
        await fs.symlink(outside, path.join(workspace, 'out'));
        mockLimits.SCHEDULE_PUBLISH_FILE = 'out/report.html';
        await expect(publishScheduleOutput('daily', workspace, NOW)).resolves.toBeNull();
        expect(await latest()).toBe('yesterday');
    });

    it('작업 폴더 안을 가리키는 심링크는 그 파일을 게시한다', async () => {
        await writeReport('inside', 'final.html');
        await fs.symlink('final.html', path.join(workspace, 'report.html'));
        await expect(publishScheduleOutput('daily', workspace, NOW)).resolves.toBe('/generated/reports/daily/latest.html');
        expect(await latest()).toBe('inside');
    });

    it.each([
        ['폴더', () => fs.mkdir(path.join(workspace, 'report.html'))],
        ['상한을 넘는 파일', () => writeReport('x'.repeat(1025))],
    ])('%s 는 게시하지 않는다', async (_n, make) => {
        await make();
        await expect(publishScheduleOutput('daily', workspace, NOW)).resolves.toBeNull();
        expect(await latest()).toBe('yesterday');
        expect(warn.mock.calls[0][0]).toContain('게시할 수 없는 산출물');
    });

    it('상한과 같은 크기는 게시한다', async () => {
        await writeReport('x'.repeat(1024));
        await expect(publishScheduleOutput('daily', workspace, NOW)).resolves.not.toBeNull();
    });
});

describe('publishScheduleOutput — 게시', () => {
    it('날짜본과 latest 로 복사하고 공개 URL 을 돌려준다', async () => {
        await writeReport('<h1>리포트</h1>');
        await expect(publishScheduleOutput('daily-news', workspace, NOW)).resolves.toBe('/generated/reports/daily-news/latest.html');
        const dir = path.join(publishDir, 'daily-news');
        expect((await fs.readdir(dir)).sort()).toEqual(['2026-10-15.html', 'latest.html']);
        expect(await fs.readFile(path.join(dir, 'latest.html'), 'utf8')).toBe('<h1>리포트</h1>');
        expect(await fs.readFile(path.join(dir, '2026-10-15.html'), 'utf8')).toBe('<h1>리포트</h1>');
    });

    it('옮기지 않고 복사한다 — workspace 의 원본이 남는다', async () => {
        await writeReport('orig');
        await publishScheduleOutput('daily', workspace, NOW);
        expect(await fs.readFile(path.join(workspace, 'report.html'), 'utf8')).toBe('orig');
    });

    it('바이트를 그대로 옮긴다(이진 내용)', async () => {
        const bin = Buffer.from([0, 255, 1, 254, 0x0a, 0x0d]);
        await fs.writeFile(path.join(workspace, 'report.html'), bin);
        await publishScheduleOutput('bin', workspace, NOW);
        expect(Buffer.compare(await fs.readFile(path.join(publishDir, 'bin', 'latest.html')), bin)).toBe(0);
    });

    it('날짜는 게시 TZ 기준이다', async () => {
        await writeReport('a');
        mockLimits.SCHEDULE_PUBLISH_TZ = 'UTC';
        await publishScheduleOutput('utc', workspace, NOW);
        expect(await exists(path.join(publishDir, 'utc', '2026-10-14.html'))).toBe(true);
    });

    it('다음 날 게시는 latest 를 덮고 전날 날짜본은 남긴다', async () => {
        await writeReport('day1');
        await publishScheduleOutput('daily', workspace, NOW);
        await writeReport('day2');
        await publishScheduleOutput('daily', workspace, new Date(NOW.getTime() + 24 * 3600 * 1000));
        const dir = path.join(publishDir, 'daily');
        expect(await fs.readFile(path.join(dir, 'latest.html'), 'utf8')).toBe('day2');
        expect(await fs.readFile(path.join(dir, '2026-10-15.html'), 'utf8')).toBe('day1');
        expect(await fs.readFile(path.join(dir, '2026-10-16.html'), 'utf8')).toBe('day2');
    });

    it('같은 날 다시 게시하면 그날 날짜본도 덮는다', async () => {
        await writeReport('first');
        await publishScheduleOutput('daily', workspace, NOW);
        await writeReport('second');
        await publishScheduleOutput('daily', workspace, NOW);
        expect(await fs.readFile(path.join(publishDir, 'daily', '2026-10-15.html'), 'utf8')).toBe('second');
    });

    it('경계 slug(영숫자·하이픈·밑줄, 64자)는 받는다', async () => {
        await writeReport('a');
        const slug = 'A_b-9'.padEnd(64, 'z');
        await expect(publishScheduleOutput(slug, workspace, NOW)).resolves.toBe(`/generated/reports/${slug}/latest.html`);
    });

    it('설정한 파일 이름·URL 접두사를 쓴다', async () => {
        mockLimits.SCHEDULE_PUBLISH_FILE = 'out/index.html';
        mockLimits.SCHEDULE_PUBLISH_URL_PREFIX = '/r';
        await fs.mkdir(path.join(workspace, 'out'));
        await writeReport('nested', 'out/index.html');
        await expect(publishScheduleOutput('s', workspace, NOW)).resolves.toBe('/r/s/latest.html');
        expect(await fs.readFile(path.join(publishDir, 's', 'latest.html'), 'utf8')).toBe('nested');
    });

    it('게시 디렉터리를 만들 수 없으면 reject 한다(호출자가 삼키는 계약)', async () => {
        await writeReport('a');
        const blocker = path.join(scratch, 'blocker');
        await fs.writeFile(blocker, 'not a dir');
        mockLimits.SCHEDULE_PUBLISH_DIR = path.join(blocker, 'reports');
        await expect(publishScheduleOutput('daily', workspace, NOW)).rejects.toThrow(/ENOTDIR|EEXIST/);
    });
});

describe('removePublishedScheduleOutput — 계정 삭제 때 게시본 디렉토리를 지운다', () => {
    it('그 slug 의 디렉토리를 통째로 지우고 true — 다른 slug 는 남는다', async () => {
        await writeReport('a');
        await publishScheduleOutput('mine', workspace, NOW);
        await publishScheduleOutput('other', workspace, NOW);
        await expect(removePublishedScheduleOutput('mine')).resolves.toBe(true);
        expect(await exists(path.join(publishDir, 'mine'))).toBe(false);
        expect(await exists(path.join(publishDir, 'other', 'latest.html'))).toBe(true);
    });

    it('없으면 false(게시 루트가 없어도)', async () => {
        await expect(removePublishedScheduleOutput('never')).resolves.toBe(false);
    });

    it.each(['../escape', 'a/b', '', 'a.b'])('잘못된 slug %p 는 거절하고 아무것도 지우지 않는다', async (slug) => {
        await fs.mkdir(path.join(scratch, 'public', 'escape'), { recursive: true });
        await expect(removePublishedScheduleOutput(slug)).rejects.toThrow(/잘못된 게시 slug/);
        expect(await exists(path.join(scratch, 'public', 'escape'))).toBe(true);
    });

    it('slug 가 심링크면 따라가지 않고 거절한다 — 가리키는 디렉토리는 남는다', async () => {
        await writeReport('a');
        await publishScheduleOutput('target', workspace, NOW);
        await fs.symlink(path.join(publishDir, 'target'), path.join(publishDir, 'link'));
        await expect(removePublishedScheduleOutput('link')).rejects.toThrow(/실제 디렉토리가 아닙니다/);
        expect(await exists(path.join(publishDir, 'target', 'latest.html'))).toBe(true);
    });
});
