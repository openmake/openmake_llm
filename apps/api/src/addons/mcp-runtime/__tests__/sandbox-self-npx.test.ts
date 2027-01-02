/**
 * 도구 안에서 자기 패키지를 `npx` 로 다시 부르는 서버(agentic-flow)는 띄우기 전에 설치본의 명령을 전용 전역 prefix 에 이어 둔다.
 * 잇지 않으면 `npx --yes agentic-flow --list` 가 최신판을 다시 설치하다 메모리 상한(512m)에서 죽어 목록 조회 도구가 모두 실패한다.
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

const HEAD = ['-y', 'agentic-flow@3.4.0'];
let dir: string;
let home: string;
beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'self-npx-')));
    home = path.join(dir, 'home');
    for (const d of [home, path.join(dir, 'fake')]) fs.mkdirSync(d);
    fake('mktemp', `printf '%s\\n' "$@" > '${path.join(dir, 'mktemp-args')}'\nPATH=/usr/bin:/bin exec mktemp -d '${path.join(dir, 'prefix.XXXXXX')}'`);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** PATH 맨 앞에 놓는 가짜 명령. 임시 폴더도 가짜 `mktemp` 로 `dir` 안에만 만든다 — 뒷정리는 `dir` 하나만 지운다 */
function fake(name: string, body: string): string {
    const file = path.join(dir, 'fake', name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
}

/** 설치본 하나(`_npx/<판>/node_modules/.bin`)를 만들고 그 안의 agentic-flow 경로를 돌려준다 */
function install(version: string, commands = ['agentic-flow', 'agentdb']): string {
    const bin = path.join(dir, 'cache/_npx', version, 'node_modules/.bin');
    fs.mkdirSync(bin, { recursive: true });
    for (const c of commands) fs.writeFileSync(path.join(bin, c), version, { mode: 0o755 });
    return path.join(bin, 'agentic-flow');
}

/** 가짜 npx 로 스크립트를 실제로 돌린다 — `-c` 는 `looked` 를 남기고 `finds` 를 내며(없으면 실패), 서버 실행은 prefix 와 받은 인자를 하나씩 적는다 */
function start(finds: string | undefined, args = [...HEAD, 'mcp', 'start'], env: Record<string, string> = {}): { prefix: string; args: string[]; linked: Record<string, string> } {
    fake('npx', `for a in "$@"; do [ "$a" = -c ] && { : > '${path.join(dir, 'looked')}'; ${finds === undefined ? 'exit 1' : `printf '%s\\n' '${finds}'; exit 0`}; }; done\n`
        + 'printf \'%s\\0\' "${npm_config_prefix:-}" "$@"');
    const [cmd, ...rest] = wrapWithSelfNpxLink('npx', args)!;
    const out = execFileSync(cmd, rest, { cwd: home, encoding: 'utf8', env: { HOME: home, PATH: `${path.join(dir, 'fake')}:/usr/bin:/bin`, ...env } }).split('\0').slice(0, -1);
    return { prefix: out[0], args: out.slice(1), linked: commandsIn(out[0]) };
}

/** prefix 에 이어진 명령과 그 내용(판) */
function commandsIn(prefix: string): Record<string, string> {
    const bin = path.join(prefix, 'bin');
    return prefix && fs.existsSync(bin) ? Object.fromEntries(fs.readdirSync(bin).map((c) => [c, fs.readFileSync(path.join(bin, c), 'utf8')])) : {};
}

describe('자기 패키지를 npx 로 다시 부르는 서버', () => {
    it('같은 스펙의 설치본을 새 임시 폴더에 잇고 전역 prefix 로 준 뒤 원래 명령을 exec 한다 — stdout 에는 서버 출력만 나간다', () => {
        const r = start(install('3.4.0'));
        expect(path.dirname(r.prefix)).toBe(dir);
        expect(fs.readFileSync(path.join(dir, 'mktemp-args'), 'utf8')).toBe('-d\n/tmp/omk-self-npx.XXXXXX\n');
        expect(r.linked).toEqual({ 'agentic-flow': '3.4.0', agentdb: '3.4.0' });
        expect(r.args).toEqual([...HEAD, 'mcp', 'start']);
    });

    it('인자의 따옴표·빈칸·개행·빈 값을 그대로 넘긴다', () => {
        const odd = ["it's", 'a b', 'line1\nline2', '', '$HOME `id` "q"', '*'];
        expect(start(install('3.4.0'), [...HEAD, ...odd]).args).toEqual([...HEAD, ...odd]);
    });

    it('설치본을 찾지 못하거나 찾은 것이 실행 파일 하나가 아니면 prefix 없이 종전대로 띄운다', () => {
        const ok = install('3.4.0');
        for (const finds of [undefined, '', 'agentic-flow', path.dirname(ok), `notice\n${ok}`]) {
            expect(start(finds)).toEqual({ prefix: '', args: [...HEAD, 'mcp', 'start'], linked: {} });
        }
    });

    it('임시 폴더를 만들거나 잇다가 실패하면 prefix 없이 종전대로 띄운다', () => {
        const ok = install('3.4.0');
        for (const tool of ['ln', 'mkdir', 'mktemp']) {
            const called = path.join(dir, `failed-${tool}`);
            const file = fake(tool, `: > '${called}'\nexit 1`);
            expect(start(ok)).toEqual({ prefix: '', args: [...HEAD, 'mcp', 'start'], linked: {} });
            expect(fs.existsSync(called)).toBe(true);
            fs.rmSync(file);
        }
    });

    it('다시 띄우면 새 판의 명령만 보이고, 먼저 뜬 쪽의 폴더는 그대로다 — 찾지 못하면 옛 판도 쓰지 않는다', () => {
        const first = start(install('3.4.0'));
        const second = start(install('3.4.1', ['agentic-flow']));
        expect(second.prefix).not.toBe(first.prefix);
        expect(second.linked).toEqual({ 'agentic-flow': '3.4.1' });
        expect(commandsIn(first.prefix)).toEqual({ 'agentic-flow': '3.4.0', agentdb: '3.4.0' });
        expect(start(undefined)).toMatchObject({ prefix: '', linked: {} });
    });

    it('서버가 홈에 만든 것은 건드리지 않고, 홈에 아무것도 더하지 않는다', () => {
        const mine = path.join(home, 'node_modules/.bin');
        fs.mkdirSync(mine, { recursive: true });
        fs.writeFileSync(path.join(mine, 'agentic-flow'), 'mine');
        start(install('3.4.0'));
        start(undefined);
        expect(fs.readdirSync(mine)).toEqual(['agentic-flow']);
        expect(fs.readdirSync(home)).toEqual(['node_modules']);
        expect(fs.readFileSync(path.join(mine, 'agentic-flow'), 'utf8')).toBe('mine');
    });

    it('서버 설정이 정한 prefix 는 바꾸지 않고, 설치본도 찾지 않는다', () => {
        const own = path.join(home, 'own');
        fs.mkdirSync(path.join(own, 'bin'), { recursive: true });
        fs.writeFileSync(path.join(own, 'bin/tool'), 'mine');
        expect(start(install('3.4.0'), undefined, { npm_config_prefix: own })).toMatchObject({ prefix: own, linked: { tool: 'mine' } });
        expect(start(install('3.4.0'), undefined, { NPM_CONFIG_PREFIX: own })).toMatchObject({ prefix: '', linked: {} });
        expect(commandsIn(own)).toEqual({ tool: 'mine' });
        expect(fs.existsSync(path.join(dir, 'looked'))).toBe(false);
    });

    it('찾을 때 고정한 판을 쓰고, 설치 확인을 묻지 않게 한다', () => {
        for (const yes of [[], ['-y'], ['--yes']]) {
            const script = dockerArgs('npx', [...yes, 'agentic-flow@3.4.0', 'mcp', 'start']).at(-1)!;
            expect(script).toContain("$('npx' '-y' '--package=agentic-flow@3.4.0' '-c' 'command -v agentic-flow' </dev/null)");
            expect(script.endsWith(`; exec ${['npx', ...yes, 'agentic-flow@3.4.0', 'mcp', 'start'].map((x) => `'${x}'`).join(' ')}`)).toBe(true);
        }
    });

    it('--package 로 준 스펙도 알아본다', () => {
        for (const pkg of [['--package=agentic-flow@3.4.0'], ['--package', 'agentic-flow@3.4.0'], ['-p', 'agentic-flow@3.4.0'], ['-p=agentic-flow@3.4.0']]) {
            expect(wrapWithSelfNpxLink('npx', ['-y', ...pkg, 'agentic-flow', 'mcp', 'start'])?.at(-1)).toContain("'npx' '-y' '--package=agentic-flow@3.4.0' '-c'");
        }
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
            for (const [set, want] of [['1536m', '1536m'], [' 1.5g ', '1.5g'], ['2GiB', '2GiB'], ['   ', '1g'], ['lots', '1g'], ['9i', '1g'], ['0', '1g']]) {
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
            // --package 를 주면 위치 인자는 실행할 명령이다 — 다른 명령이나 여러 패키지, `--` 뒤의 명령은 이 패키지의 서버로 보지 않는다
            ['npx', ['-y', '--package=agentic-flow@3.4.0', 'agentdb', 'mcp']],
            ['npx', ['-y', '--package=agentic-flow@3.4.0']],
            ['npx', ['-y', '-p', 'other-mcp', '-p', 'agentic-flow@3.4.0', 'other-mcp']],
            ['npx', ['-y', '-p', 'agentic-flow@3.4.0', '-p', 'other-mcp', 'agentic-flow']],
            ['npx', ['-y', '--', 'agentic-flow@3.4.0']],
            ['npx', ['-p=other-mcp', 'agentic-flow']],
            ['npx', ['--p=other-mcp', 'agentic-flow']],
            ['npx', ['-p=other-mcp', '--package=agentic-flow@3.4.0', 'agentic-flow']],
            ['npx', ['-p', 'agentic-flow@3.4.0', '-p=other-mcp', 'agentic-flow']],
            // 그 밖의 npx 옵션은 다음 인자를 값으로 가져갈 수 있다 — 어느 것이 패키지인지 확정하지 못하면 대상으로 보지 않는다
            ['npx', ['--tag', 'agentic-flow', 'other-mcp']],
            ['npx', ['-y', '--tag', 'agentic-flow', 'other-mcp']],
            ['npx', ['-y', '--loglevel', 'agentic-flow', 'other-mcp']],
            ['npx', ['--package=agentic-flow@3.4.0', '--tag', 'agentic-flow', 'other-mcp']],
            ['npx', ['-y', '--registry', 'https://r.example', 'agentic-flow@3.4.0']],
            ['npx', ['-y', '--yes=false', 'agentic-flow@3.4.0']],
            ['npx', ['-y', '-p', 'agentic-flow']],
            ['npx', ['-y', '-p']],
            ['npx', ['-y', '--package=', 'agentic-flow']],
        ] as Array<[string, string[]]>) {
            expect(wrapWithSelfNpxLink(command, args)).toBeUndefined();
            const docker = dockerArgs(command, args);
            expect(docker.slice(-args.length - 1)).toEqual([command, ...args]);
            expect(['--memory', '--memory-swap'].map((k) => docker[docker.indexOf(k) + 1])).toEqual(['512m', '512m']);
        }
    });
});
