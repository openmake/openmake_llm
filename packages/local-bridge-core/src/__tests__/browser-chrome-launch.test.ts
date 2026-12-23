/**
 * launchChrome — 인자(설계 B-9: 띄우는 프로필과 기동 전에 고치는 `Default/Preferences` 가 같아야 한다)와 디버깅 파이프(보안 점검 F-1).
 * Chrome 대신 받은 인자를 기록하고 fd 3·4 로 답하는 가짜 실행 파일(OMK_BRIDGE_CHROME)로 확인한다(Chrome 불필요).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { PassThrough } from 'stream';
import { CdpClient } from '../browser/cdp';
import { launchChrome } from '../browser/chrome';

const posix = process.platform === 'win32' ? describe.skip : describe;

posix('launchChrome', () => {
    let tmp = '';
    let profile = '';
    const saved = process.env.OMK_BRIDGE_CHROME;
    /** 셸 몇 줄짜리 가짜 Chrome — `$d` 는 프로필 폴더. */
    const fake = (...body: string[]): void => {
        const bin = path.join(tmp, 'fake-chrome');
        fs.writeFileSync(bin, ['#!/bin/sh', 'for a in "$@"; do case "$a" in --user-data-dir=*) d="${a#--user-data-dir=}";; esac; done', ...body].join('\n'), { mode: 0o755 });
        process.env.OMK_BRIDGE_CHROME = bin;
    };
    const READY = 'printf \'{"id":1,"result":{}}\\000\' >&4';
    beforeEach(() => {
        tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-chromeargs-')));
        profile = path.join(tmp, 'profile');
        fs.mkdirSync(profile);
    });
    afterEach(() => {
        if (saved === undefined) delete process.env.OMK_BRIDGE_CHROME; else process.env.OMK_BRIDGE_CHROME = saved;
        fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('Local State 의 마지막 사용 프로필과 무관하게 Default 프로필로, 포트 없이 파이프로 띄운다', async () => {
        fake('printf \'%s\\n\' "$@" > "$d/args.txt"', READY, 'exec sleep 30');
        fs.writeFileSync(path.join(profile, 'Local State'), JSON.stringify({ profile: { last_used: 'Profile 1' } }));
        const { cdp, proc } = await launchChrome(profile);
        try {
            expect(cdp.isOpen).toBe(true);
            const args = fs.readFileSync(path.join(profile, 'args.txt'), 'utf8').split('\n');
            expect(args).toContain('--profile-directory=Default');
            expect(args).toContain(`--user-data-dir=${profile}`);
            expect(args).toContain('--remote-debugging-pipe');
            expect(args.filter((a) => a.startsWith('--remote-debugging-port'))).toEqual([]);
        } finally {
            cdp.close();
            proc.kill();
        }
    });

    it('띄우자마자 끝나면(같은 프로필이 이미 떠 있음) 그 사유로 실패한다', async () => {
        fake('exit 0');
        await expect(launchChrome(profile)).rejects.toThrow('시작 직후 종료됐습니다');
    });

    it('답하기 전에 그만두면(dispose) 띄운 것을 끈다', async () => {
        fake('exec sleep 30');
        const stop = new AbortController();
        const spawned: Array<import('child_process').ChildProcess> = [];
        const launching = launchChrome(profile, stop.signal, (p) => { spawned.push(p); });
        const gone = new Promise((r) => { spawned[0].once('exit', r); });
        stop.abort();
        await expect(launching).rejects.toThrow('그만뒀습니다');
        await gone;
    });

    it('띄운 뒤 끝나면 기다리던 명령이 곧바로 실패하고 연결이 닫힌다', async () => {
        fake(READY, 'sleep 0.3');
        const { cdp } = await launchChrome(profile);
        await expect(cdp.send('Target.getTargets')).rejects.toThrow('브라우저 연결이 끊어졌습니다');
        expect(cdp.isOpen).toBe(false);
    });
});

describe('CdpClient — 파이프 틀(NUL 로 끊은 JSON)', () => {
    const pipes = () => {
        const p = { toChrome: new PassThrough(), fromChrome: new PassThrough() };
        return { ...p, cdp: new CdpClient(p) };
    };

    it('명령은 NUL 로 끝맺고, 글자 중간에서 잘리거나 한 조각에 여럿이 와도 순서대로 읽는다', async () => {
        const { toChrome, fromChrome, cdp } = pipes();
        let sent = '';
        toChrome.on('data', (d: Buffer) => { sent += d.toString(); });
        const first = cdp.send('A.one', { t: '가' }, 'S1');
        const second = cdp.send('A.two');
        await new Promise((r) => setImmediate(r));
        expect(sent).toBe('{"id":1,"method":"A.one","params":{"t":"가"},"sessionId":"S1"}\0{"id":2,"method":"A.two","params":{}}\0');
        const seen: unknown[] = [];
        cdp.on('E.x', (p, sid) => seen.push([p, sid]));
        const wire = Buffer.from('{"id":1,"result":{"v":"한글"}}\0{"method":"E.x","params":{"n":1},"sessionId":"S1"}\0{"id":2,"error":{"message":"안 됨"}}\0');
        const cut = wire.indexOf(Buffer.from('글')) + 1; // '글' 의 첫 바이트 뒤
        fromChrome.write(wire.subarray(0, cut));
        fromChrome.write(wire.subarray(cut));
        await expect(first).resolves.toEqual({ v: '한글' });
        await expect(second).rejects.toThrow('안 됨');
        expect(seen).toEqual([[{ n: 1 }, 'S1']]);
        cdp.close();
    });

    it('닫으면 두 파이프를 끊고(Chrome 이 스스로 끝난다) 이후 명령은 거절한다', async () => {
        const { toChrome, fromChrome, cdp } = pipes();
        const pending = cdp.send('A.one');
        cdp.close();
        await expect(pending).rejects.toThrow('연결을 닫았습니다');
        expect([toChrome.destroyed, fromChrome.destroyed, cdp.isOpen]).toEqual([true, true, false]);
        await expect(cdp.send('A.two')).rejects.toThrow('닫혀 있습니다');
    });
});
