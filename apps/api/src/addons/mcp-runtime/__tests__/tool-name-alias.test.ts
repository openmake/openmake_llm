/**
 * 외부 스킬의 MCP 도구 표기 → 이 환경의 실제 이름 (2026-11-25, 확장 보안·연결 1단계).
 * 확장 MCP 서버는 `<확장>-<키>` 로 저장된다 — 스킬 본문의 `mcp__<키>__<도구>`·`<키>::<도구>` 가 그대로는 못 닿았다.
 */
import { looksLikeToolAlias, resolveToolNameAlias, serverMatchesAliasKey } from '../tool-name-alias';

const SEP = '::';

const known = [
    'web_search',
    'apollo-plugin-apollo::search_people',
    'apollo-plugin-apollo::enrich',
    'design-figma-a1b2c3::get_file',
    'github::create_issue',
    'team-a-github::create_issue',
    'team-b-linear::list',
    'team-c-linear::list',
];

describe('resolveToolNameAlias', () => {
    it('Claude Code 표기 mcp__<키>__<도구> → <확장>-<키>::<도구>', () => {
        expect(resolveToolNameAlias('mcp__apollo__search_people', known, SEP)).toEqual({ resolved: 'apollo-plugin-apollo::search_people' });
    });

    it('<키>::<도구> 표기도 같은 규칙으로', () => {
        expect(resolveToolNameAlias('apollo::enrich', known, SEP)).toEqual({ resolved: 'apollo-plugin-apollo::enrich' });
    });

    it('충돌 접미(-xxxxxx)는 떼고 비교한다', () => {
        expect(resolveToolNameAlias('mcp__figma__get_file', known, SEP)).toEqual({ resolved: 'design-figma-a1b2c3::get_file' });
    });

    it('이미 아는 이름은 해석하지 않는다', () => {
        expect(resolveToolNameAlias('github::create_issue', known, SEP)).toEqual({});
        expect(resolveToolNameAlias('web_search', known, SEP)).toEqual({});
    });

    it('서버 부분이 키와 똑같은 후보가 하나면 그것을 고른다', () => {
        expect(resolveToolNameAlias('mcp__github__create_issue', known, SEP)).toEqual({ resolved: 'github::create_issue' });
    });

    it('모호하면(접미 일치 후보 여럿) 잇지 않는다', () => {
        expect(resolveToolNameAlias('mcp__linear__list', known, SEP)).toEqual({
            ambiguous: ['team-b-linear::list', 'team-c-linear::list'],
        });
    });

    it('도구 이름은 추측하지 않는다 — 도구가 다르면 후보 없음', () => {
        expect(resolveToolNameAlias('mcp__apollo__search', known, SEP)).toEqual({});
    });

    it('키가 서버 이름 중간에만 있으면(끝이 아니면) 잇지 않는다', () => {
        expect(resolveToolNameAlias('mcp__plugin__enrich', known, SEP)).toEqual({});
    });

    it('별칭 형태가 아닌 이름은 대상이 아니다', () => {
        expect(looksLikeToolAlias('web_search', SEP)).toBe(false);
        expect(looksLikeToolAlias('mcp__a__b', SEP)).toBe(true);
        expect(looksLikeToolAlias('a::b', SEP)).toBe(true);
        expect(resolveToolNameAlias('nothing_here', known, SEP)).toEqual({});
    });
});

describe('플러그인 표기 mcp__plugin_<플러그인>_<키>__ (ruflo 실측)', () => {
    const call = 'mcp__plugin_ruflo-core_ruflo__swarm_init';

    it('종전 이름(ruflo-core-ruflo)·서버 키 이름(ruflo) 모두 잇는다', () => {
        expect(resolveToolNameAlias(call, ['ruflo-core-ruflo::swarm_init'], SEP)).toEqual({ resolved: 'ruflo-core-ruflo::swarm_init', uncertain: true });
        expect(resolveToolNameAlias(call, ['ruflo::swarm_init', 'other::swarm_init'], SEP)).toEqual({ resolved: 'ruflo::swarm_init', uncertain: true });
        expect(resolveToolNameAlias(call, ['ruflo::swarm_status'], SEP)).toEqual({});
    });
});

describe('serverMatchesAliasKey — 서버 판정만(해석과 같은 서버 규칙)', () => {
    it('정확히 같거나 `_<키>` 로 끝나면 같은 서버, 충돌 접미는 떼고 본다', () => {
        expect(serverMatchesAliasKey('apollo', 'apollo')).toBe(true);
        expect(serverMatchesAliasKey('apollo-plugin-apollo', 'apollo')).toBe(true);
        expect(serverMatchesAliasKey('apollo-plugin-apollo-a1b2c3', 'apollo')).toBe(true);
        expect(serverMatchesAliasKey('Apollo_Plugin.Apollo', 'apollo')).toBe(true);
    });

    it('앞부분만 같거나 키를 품기만 한 이름은 다른 서버다', () => {
        expect(serverMatchesAliasKey('apollo-helper', 'apollo')).toBe(false);
        expect(serverMatchesAliasKey('myapollo', 'apollo')).toBe(false);
        expect(serverMatchesAliasKey('apollo', '')).toBe(false);
    });

    it('resolveToolNameAlias 가 잇는 서버와 같다', () => {
        for (const k of known.filter((n) => n.includes(SEP))) {
            const server = k.slice(0, k.indexOf(SEP));
            const tool = k.slice(k.indexOf(SEP) + SEP.length);
            const { resolved } = resolveToolNameAlias(`apollo${SEP}${tool}`, [k], SEP);
            expect(serverMatchesAliasKey(server, 'apollo')).toBe(resolved === k);
        }
    });
});

describe('원래 선언(serverKey·extensionName) 해석', () => {
    const fleet = { name: 'agentic-qe-fleet-original', serverKey: 'agentic-qe', extensionName: 'agentic-qe-fleet' };
    const plain = { name: 'agentic-qe', serverKey: 'agentic-qe', extensionName: 'agentic-qe' };
    const both = ['agentic-qe::fleet_status', 'agentic-qe-fleet-original::fleet_status'];

    it('플러그인 표기는 선언이 모두 맞는 자기 서버로 간다 — 다른 플러그인 서버가 있어도', () => {
        expect(resolveToolNameAlias('mcp__plugin_agentic-qe-fleet_agentic-qe__fleet_status', both, SEP, [plain, fleet]))
            .toEqual({ resolved: 'agentic-qe-fleet-original::fleet_status' });
    });

    it('플러그인 표기는 다른 서버를 지운 뒤에도 자기 서버로 간다', () => {
        expect(resolveToolNameAlias(
            'mcp__plugin_agentic-qe-fleet_agentic-qe__fleet_status',
            ['agentic-qe-fleet-original::fleet_status'], SEP, [fleet],
        )).toEqual({ resolved: 'agentic-qe-fleet-original::fleet_status' });
    });

    it('키 표기는 이름 규칙으로 먼저 찾고, 후보가 없을 때만 serverKey 로 찾는다', () => {
        // 둘 다 있으면 종전대로 이름이 똑같은 서버
        expect(resolveToolNameAlias('mcp__agentic-qe__fleet_status', both, SEP, [plain, fleet]))
            .toEqual({ resolved: 'agentic-qe::fleet_status' });
        // 지운 뒤에는 serverKey 로 자기 서버를 찾는다
        expect(resolveToolNameAlias(
            'mcp__agentic-qe__fleet_status', ['agentic-qe-fleet-original::fleet_status'], SEP, [fleet],
        )).toEqual({ resolved: 'agentic-qe-fleet-original::fleet_status', uncertain: true });
    });

    it('serverKey 후보가 여럿이면 잇지 않는다', () => {
        const other = { name: 'qe-copy-original', serverKey: 'agentic-qe', extensionName: 'qe-copy' };
        expect(resolveToolNameAlias(
            'mcp__agentic-qe__fleet_status',
            ['agentic-qe-fleet-original::fleet_status', 'qe-copy-original::fleet_status'], SEP, [fleet, other],
        )).toEqual({ ambiguous: ['agentic-qe-fleet-original::fleet_status', 'qe-copy-original::fleet_status'] });
    });

    it('선언이 없는 서버만 있으면 종전 결과 그대로다 (ruflo)', () => {
        const call = 'mcp__plugin_ruflo-core_ruflo__swarm_init';
        expect(resolveToolNameAlias(call, ['ruflo-core-ruflo::swarm_init'], SEP, [{ name: 'ruflo-core-ruflo' }]))
            .toEqual({ resolved: 'ruflo-core-ruflo::swarm_init', uncertain: true });
        expect(resolveToolNameAlias(call, ['ruflo::swarm_init', 'ruflo-core-ruflo::swarm_init'], SEP,
            [{ name: 'ruflo' }, { name: 'ruflo-core-ruflo' }]))
            .toEqual(resolveToolNameAlias(call, ['ruflo::swarm_init', 'ruflo-core-ruflo::swarm_init'], SEP));
    });
});
