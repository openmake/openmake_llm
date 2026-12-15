/**
 * 동봉 파일로 실행하는 서버의 docker 인자 — 펼친 폴더를 읽기 전용으로 마운트하고 `${CLAUDE_PLUGIN_ROOT}` 를 컨테이너 경로로 바꾼다.
 * 기존 격리 옵션은 하나도 느슨해지지 않는다. 격리할 수 없으면 거절한다.
 */
import { buildSandboxedCommand, MCP_SANDBOX_REQUIRED_CODE, type SandboxConfig } from '../sandbox-docker';

const cfg: SandboxConfig = {
    enabled: true, dockerPath: '/usr/local/bin/docker', image: 'img', cacheVolume: 'cache', memory: '512m', pidsLimit: 256,
    cpus: '1.0', user: '1000:1000', readonly: true, ownerPid: 1, userEgress: true, egress: { network: 'n', proxyUrl: 'http://p:1' },
};
const ROOT = '${CLAUDE_PLUGIN_ROOT}';
const DIR = '/home/u/.openmake/mcp-bundles/s1/abc';
const bundled = (over: Record<string, unknown> = {}) => ({
    command: 'node', args: [`${ROOT}/server.mjs`, '--agent', 'claude-code'], serverId: 's1', ownerScope: 'user' as const,
    env: { CONFIG: `${ROOT}/conf/app.json` }, bundleDir: DIR, ...over,
});

describe('동봉 파일 마운트', () => {
    it('읽기 전용 bind 와 변수 치환 — 인자와 env 모두', () => {
        const sb = buildSandboxedCommand(bundled(), cfg);
        expect(sb.sandboxed).toBe(true);
        expect(sb.args).toContain(`type=bind,source=${DIR},target=/plugin,readonly`);
        expect(sb.args[sb.args.indexOf(`type=bind,source=${DIR},target=/plugin,readonly`) - 1]).toBe('--mount');
        expect(sb.args.slice(-3)).toEqual(['/plugin/server.mjs', '--agent', 'claude-code']);
        expect(sb.args.slice(-4, -3)).toEqual(['node']);
        expect(sb.env).toMatchObject({ CONFIG: '/plugin/conf/app.json' });
        expect(sb.args.join(' ')).not.toContain(ROOT);
    });

    it('기존 격리 옵션을 그대로 둔다 — cap-drop·no-new-privileges·비-root·read-only·memory=memory-swap·egress 망', () => {
        const { args } = buildSandboxedCommand(bundled(), cfg);
        const at = (flag: string) => args[args.indexOf(flag) + 1];
        expect(at('--cap-drop')).toBe('ALL');
        expect(at('--security-opt')).toBe('no-new-privileges');
        expect(at('--user')).toBe('1000:1000');
        expect(args).toContain('--read-only');
        expect(at('--memory')).toBe(at('--memory-swap'));
        expect(at('--network')).toBe('n');
        // 호스트 경로는 이 마운트 하나뿐이고 쓰기 마운트가 아니다
        expect(args.filter((a) => a.startsWith('type=bind'))).toEqual([`type=bind,source=${DIR},target=/plugin,readonly`]);
    });

    it('sandbox_network=none 이면 none 그대로', () => {
        const { args } = buildSandboxedCommand(bundled({ network: 'none' }), cfg);
        expect(args[args.indexOf('--network') + 1]).toBe('none');
    });

    it.each([undefined, null])('펼친 폴더가 없으면(%s) `${CLAUDE_PLUGIN_ROOT}` 를 쓰는 서버는 거절한다(마운트 없이 글자 그대로 실행하지 않는다)', (bundleDir) => {
        expect(() => buildSandboxedCommand(bundled({ bundleDir }), cfg)).toThrow(/^PLUGIN_VAR_UNSUPPORTED: \$\{CLAUDE_PLUGIN_ROOT\}/);
    });

    it('프로젝트 폴더 변수는 동봉 파일이 있어도 거절', () => {
        expect(() => buildSandboxedCommand(bundled({ args: [`${ROOT}/server.mjs`, '${CLAUDE_PROJECT_DIR}'] }), cfg)).toThrow(/CLAUDE_PROJECT_DIR/);
    });

    it.each<[string, Partial<SandboxConfig>, Record<string, unknown>]>([
        ['샌드박스 꺼짐(MCP_SANDBOX_ENABLED=false)', { enabled: false }, {}],
        ['docker 없음', { dockerPath: null }, {}],
        ['관리자 전역 서버의 호스트 실행 opt-out', {}, { ownerScope: 'global', network: 'host' }],
        ['관리자 전역 서버 + 샌드박스 꺼짐', { enabled: false }, { ownerScope: 'global' }],
    ])('격리할 수 없으면 거절 — %s', (_t, cfgOver, inputOver) => {
        let error: unknown;
        try { buildSandboxedCommand(bundled(inputOver), { ...cfg, ...cfgOver }); } catch (e) { error = e; }
        expect((error as { code?: string }).code).toBe(MCP_SANDBOX_REQUIRED_CODE);
    });
});
