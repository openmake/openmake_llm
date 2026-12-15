/**
 * 스킬이 부르는 MCP 서버 안내 — 서버가 바로 이 플러그인에 있을 때(2026-12-15 운영 사례를 가짜 플러그인으로 재현).
 *  ① 막혔거나 고르지 않은 자기 서버를 "제공하는 확장을 먼저 설치" 로 안내하지 않는다
 *  ② 같은 서버의 두 표기(`mcp__<서버>__`·`mcp__plugin_<플러그인>_<서버>__`)는 하나로 센다
 *  ③ 같은 플러그인의 다른 에이전트용 설정(`.codex-plugin` 등)을 먼저 설치할 플러그인으로 권하지 않는다
 */
import { buildMcpDependencyHints, denotesOwnServer, pluginDirOf } from '../mcp-dependency-hint';

/** 저장소 루트에 다른 에이전트용 설정이 있고, 플러그인은 plugins/demo 아래 — 스킬은 두 표기를 모두 쓴다 */
const FILES: Record<string, string> = {
    '.codex-plugin/mcp.json': '{"mcpServers":{"demo-tools":{"command":"node","args":["./start.mjs"]}}}',
    'plugins/demo/.codex-plugin/mcp.json': '{"mcpServers":{"demo-tools":{"command":"node"}}}',
    'plugins/demo/.claude-plugin/plugin.json': '{"name":"demo-tools"}',
    'plugins/demo/skills/s/SKILL.md': 'Use `mcp__demo-tools__ctx_run` or mcp__plugin_demo-tools_demo-tools__ctx_stats.',
    'plugins/helper/.mcp.json': '{"mcpServers":{"helper":{"command":"npx"}}}',
};
const files = {
    entries: Object.keys(FILES).map((path) => ({ path })),
    root: 'plugins/demo/',
    read: async (path: string) => { if (path in FILES) return FILES[path]; throw new Error('404'); },
};
const bodies = [FILES['plugins/demo/skills/s/SKILL.md']];
const plugin = (over: { selected?: boolean; blocked?: { code: string; message: string } } = {}) => ({
    name: 'demo-tools', servers: [{ key: 'demo-tools', selected: over.selected ?? true, ...(over.blocked ? { blocked: over.blocked } : {}) }],
});

describe('자기 플러그인의 서버', () => {
    it('막힌 서버 — 사유를 말하고 한 번만 센다', async () => {
        const hints = await buildMcpDependencyHints(files, {
            bodies, serverNames: [], plugin: plugin({ selected: false, blocked: { code: 'MCP_PLUGIN_VAR_UNSUPPORTED', message: '${CLAUDE_PROJECT_DIR} 경로가 필요한 서버입니다' } }),
        });
        expect(hints).toEqual([
            "MCP_SERVER_IN_PLUGIN_BLOCKED: 스킬이 부르는 MCP 서버 'demo-tools' 은(는) 이 플러그인에 들어 있지만 설치할 수 없습니다 — ${CLAUDE_PROJECT_DIR} 경로가 필요한 서버입니다",
        ]);
    });

    it('고르지 않은 서버 — 고르지 않았다고', async () => {
        const hints = await buildMcpDependencyHints(files, { bodies, serverNames: [], plugin: plugin({ selected: false }) });
        expect(hints).toHaveLength(1);
        expect(hints[0]).toMatch(/^MCP_SERVER_IN_PLUGIN_UNSELECTED: .*'demo-tools'.*고르지 않았습니다/);
    });

    it('고른 서버 — 안내가 없다(두 표기 모두 충족)', async () => {
        expect(await buildMcpDependencyHints(files, { bodies, serverNames: ['demo-tools'], plugin: plugin() })).toEqual([]);
    });

    it('어떤 안내도 다른 에이전트용 설정 폴더나 "먼저 설치" 를 권하지 않는다', async () => {
        for (const p of [plugin({ selected: false }), plugin({ selected: false, blocked: { code: 'X', message: 'y' } })]) {
            const text = (await buildMcpDependencyHints(files, { bodies, serverNames: [], plugin: p })).join('\n');
            expect(text).not.toMatch(/codex|먼저 설치/);
        }
    });
});

describe('플러그인 정보가 없을 때(종전 호출) — 두 표기는 하나로, 같은 플러그인의 에이전트용 설정은 제공자가 아니다', () => {
    it('안내 한 건, 제공 플러그인으로 .codex-plugin·자기 폴더를 권하지 않는다', async () => {
        const hints = await buildMcpDependencyHints(files, { bodies, serverNames: [] });
        expect(hints).toHaveLength(1);
        expect(hints[0]).toMatch(/^MCP_SERVER_MISSING: .*'demo-tools'/);
        // 저장소 루트의 .codex-plugin(이 플러그인의 다른 에이전트판)도, 자기 폴더도 제공자로 들지 않는다
        expect(hints[0]).not.toMatch(/codex|'\.'|plugins\/demo'|플러그인이 이 서버를 제공/);
    });

    it('다른 플러그인이 정의한 서버는 그 플러그인을 알려 준다', async () => {
        const hints = await buildMcpDependencyHints(files, { bodies: ['call mcp__helper__go'], serverNames: [], plugin: plugin() });
        expect(hints).toEqual([expect.stringMatching(/'helper'.*'plugins\/helper' 플러그인이 이 서버를 제공합니다/)]);
    });
});

describe('PURE', () => {
    it('에이전트별 설정 폴더 안의 정의는 그 폴더를 담은 플러그인의 것', () => {
        expect(pluginDirOf('plugins/demo/.codex-plugin/mcp.json')).toBe('plugins/demo');
        expect(pluginDirOf('.codex-plugin/mcp.json')).toBe('');
        expect(pluginDirOf('plugins/helper/.mcp.json')).toBe('plugins/helper');
    });
    it('자기 서버 표기 — 일반·플러그인 이름·폴더 이름', () => {
        const p = { name: 'demo-tools', dir: 'plugins/demo' };
        expect(denotesOwnServer('demo_tools', { key: 'demo-tools' }, p)).toBe(true);
        expect(denotesOwnServer('plugin_demo_tools_demo_tools', { key: 'demo-tools' }, p)).toBe(true);
        expect(denotesOwnServer('plugin_demo_demo_tools', { key: 'demo-tools' }, p)).toBe(true);
        expect(denotesOwnServer('plugin_other_demo_tools', { key: 'demo-tools' }, p)).toBe(false);
        expect(denotesOwnServer('helper', { key: 'demo-tools' }, p)).toBe(false);
    });
});
