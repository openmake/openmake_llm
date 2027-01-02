/**
 * 도구 안에서 자기 패키지를 `npx` 로 다시 부르는 서버(agentic-flow)는 띄우기 전에 설치본의 명령 폴더를 작업 디렉토리에 이어 둔다.
 * 운영 2027-01-02: `npx --yes agentic-flow --list` 가 최신판을 다시 설치하다 메모리 상한(512m)에서 죽어 목록 조회 도구가 모두 실패했다.
 */
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { buildDockerArgs, type SandboxConfig } from '../sandbox-docker';
import { wrapWithSelfNpxLink } from '../sandbox-self-npx';

const cfg: SandboxConfig = {
    enabled: true, dockerPath: 'docker', image: 'img', cacheVolume: 'c', memory: '512m', pidsLimit: 256,
    cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 1, userEgress: true,
};
const dockerArgs = (command: string, args: string[]): string[] => buildDockerArgs({ command, args, serverId: 's', network: 'none' }, cfg);

/** 가짜 npx 로 스크립트를 실제로 돌린다 — `-c` 는 설치본의 명령 경로를 내고, 나머지는 받은 인자를 적는다 */
function runWithFakeNpx(args: string[], found: boolean, before?: (bin: string) => void): { stdout: string; bin: string | null; installed: string; command: string | null } {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'self-npx-')));
    try {
        const installed = path.join(dir, 'cache/_npx/abc/node_modules/.bin');
        const home = path.join(dir, 'home');
        for (const d of [installed, home, path.join(dir, 'fake')]) fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(dir, 'fake/npx'),
            `#!/bin/sh\nfor a in "$@"; do [ "$a" = -c ] && { ${found ? `echo ${installed}/agentic-flow; exit 0` : 'exit 1'}; }; done\necho "server $*"\n`, { mode: 0o755 });
        fs.writeFileSync(path.join(installed, 'agentic-flow'), '');
        const link = path.join(home, 'node_modules/.bin');
        if (before) { fs.mkdirSync(path.dirname(link)); before(link); }
        const [cmd, ...rest] = wrapWithSelfNpxLink('npx', args)!;
        const stdout = execFileSync(cmd, rest, { cwd: home, encoding: 'utf8', env: { PATH: `${path.join(dir, 'fake')}:/usr/bin:/bin` } });
        const target = (p: string): string | null => (fs.lstatSync(p, { throwIfNoEntry: false })?.isSymbolicLink() ? fs.readlinkSync(p) : null);
        const command = path.join(link, 'agentic-flow');
        return { stdout, bin: target(link), installed, command: fs.existsSync(command) ? fs.realpathSync(command) : null };
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

describe('자기 패키지를 npx 로 다시 부르는 서버', () => {
    it('같은 스펙의 설치본을 찾아 잇고 원래 명령을 exec 한다 — stdout 에는 서버 출력만 나간다', () => {
        const r = runWithFakeNpx(['-y', 'agentic-flow@3.4.0', 'mcp', 'start'], true);
        expect(r.bin).toBe(r.installed);
        expect(r.stdout).toBe('server -y agentic-flow@3.4.0 mcp start\n');
    });

    it('설치본을 찾지 못해도 서버는 띄운다', () => {
        const r = runWithFakeNpx(['-y', 'agentic-flow@3.4.0', 'mcp', 'start'], false);
        expect(r.bin).toBeNull();
        expect(r.stdout).toBe('server -y agentic-flow@3.4.0 mcp start\n');
    });

    it('지난번에 이은 것은 새 설치본으로 바꾸고, 찾지 못하면 남기지 않는다', () => {
        const stale = (bin: string): void => fs.symlinkSync('/old/_npx/node_modules/.bin', bin);
        const ok = runWithFakeNpx(['-y', 'agentic-flow@3.4.1'], true, stale);
        expect(ok.bin).toBe(ok.installed);
        expect(runWithFakeNpx(['-y', 'agentic-flow@3.4.1'], false, stale).bin).toBeNull();
    });

    it('그 자리에 진짜 폴더가 있으면 지우지 않고 그 안에 명령을 잇는다', () => {
        const r = runWithFakeNpx(['-y', 'agentic-flow@3.4.0'], true, (bin) => { fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, 'mine'), ''); });
        expect(r.bin).toBeNull();
        expect(r.command).toBe(path.join(r.installed, 'agentic-flow'));
        expect(r.stdout).toBe('server -y agentic-flow@3.4.0\n');
    });

    it('찾을 때 고정한 판과 npx 옵션을 그대로 쓴다', () => {
        const script = dockerArgs('npx', ['--registry', 'https://r.example', 'agentic-flow@3.4.0', 'mcp', 'start']).at(-1)!;
        expect(script).toContain("'npx' '-y' '--registry' 'https://r.example' '--package=agentic-flow@3.4.0' '-c' 'command -v agentic-flow'");
        expect(script).toMatch(/; exec 'npx' '--registry' 'https:\/\/r\.example' 'agentic-flow@3\.4\.0' 'mcp' 'start'$/);
    });

    it('--package 로 준 스펙도 알아본다', () => {
        expect(wrapWithSelfNpxLink('npx', ['-y', '--package=agentic-flow@3.4.0', 'agentic-flow', 'mcp', 'start'])?.at(-1)).toContain("'--package=agentic-flow@3.4.0' '-c'");
    });

    it('메모리 상한은 1g — env 로 바꾸고, 기본 상한이 더 크면 기본값을 쓴다. swap 은 계속 막는다', () => {
        const memory = (command: string, base = '512m'): string[] => {
            const a = buildDockerArgs({ command, args: ['-y', 'agentic-flow@3.4.0'], serverId: 's', network: 'none' }, { ...cfg, memory: base });
            return ['--memory', '--memory-swap', '--pids-limit'].map((k) => a[a.indexOf(k) + 1]);
        };
        expect(memory('npx')).toEqual(['1g', '1g', '256']);
        for (const bigger of ['2048m', '1.5g', '1.5 GB', '2147483648', '0']) expect(memory('npx', bigger)).toEqual([bigger, bigger, '256']);
        expect(memory('uvx')).toEqual(['512m', '512m', '256']);
        try {
            for (const [set, want] of [['1536m', '1536m'], [' 1.5g ', '1.5g'], ['   ', '1g'], ['lots', '1g']]) {
                process.env.MCP_SANDBOX_SELF_NPX_MEMORY = set;
                expect(memory('npx')).toEqual([want, want, '256']);
            }
        } finally {
            delete process.env.MCP_SANDBOX_SELF_NPX_MEMORY;
        }
    });

    it('그 밖의 서버는 원래 명령 그대로', () => {
        for (const [command, args] of [
            ['npx', ['-y', 'ruflo@3.82.0', 'mcp', 'start']],
            ['npx', ['-y', 'agentic-flow-evil']],
            ['npx', ['-y', 'some-mcp', 'agentic-flow']],
            ['uvx', ['agentic-flow']],
        ] as Array<[string, string[]]>) {
            expect(wrapWithSelfNpxLink(command, args)).toBeUndefined();
            expect(dockerArgs(command, args).slice(-args.length - 1)).toEqual([command, ...args]);
        }
    });
});
