/**
 * 역할 전송 경로의 판정 범위 격리 — 사용자·키·경로(direct/gateway)가 다르면 도구 판정을 나눠 쓰지 않는다.
 * 키·게이트웨이 마스터키는 판정 범위(toolScope)에 들어가지 않는다. 공급자 이름은 카탈로그 기본값으로만 쓴다.
 */
const mockConfig = {
    llmGatewayProviders: ['openrouter'] as string[],
    llmBaseUrl: 'http://127.0.0.1:13401',
    llmApiKey: 'fixture-master',
};
jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), getConfig: () => mockConfig }));

import { roleTransport } from '../role-transport';
import { lookup, observe, resetToolEvidenceForTest, type ToolScopeBase } from '../external-tool-evidence';
import { getProviderCatalogEntry } from '../../config/external-providers';

const base = getProviderCatalogEntry('openrouter')!.defaultBaseUrl;
const fullId = 'openrouter:vendor/model';
const scoped = (s: ToolScopeBase) => ({ ...s, stream: false, choice: 'implicit-auto' as const });

beforeEach(() => { resetToolEvidenceForTest(); mockConfig.llmGatewayProviders = ['openrouter']; });

describe('roleTransport — 판정 범위와 전송 경로', () => {
    it('같은 모델이라도 사용자·키가 다르면 범위가 다르고, 범위에 키·마스터키가 없다', () => {
        const a = roleTransport('user:a', fullId, base, 'fixture-key-a');
        const b = roleTransport('user:b', fullId, base, 'fixture-key-b');
        expect(a.gateway).toMatchObject({ modelPrefix: 'openrouter', url: mockConfig.llmBaseUrl });
        expect(a.toolScope).toMatchObject({ owner: 'user:a', via: 'gateway', fullId });
        expect(b.toolScope.owner).toBe('user:b');
        expect(a.toolScope.keyRef).not.toBe(b.toolScope.keyRef);
        expect(a.toolScope.endpoint).toBe(b.toolScope.endpoint);
        const raw = JSON.stringify([a.toolScope, b.toolScope]);
        for (const secret of ['fixture-key-a', 'fixture-key-b', 'fixture-master']) expect(raw).not.toContain(secret);
    });

    it('미지원 관찰은 그 사용자·키·경로에만 — 다른 사용자, 같은 사용자의 직결 경로, 키 교체 뒤에는 번지지 않는다', () => {
        const gw = roleTransport('user:a', fullId, base, 'fixture-key-a').toolScope;
        observe(scoped(gw), 'unsupported', Date.now());
        expect(lookup(scoped(gw), Date.now())).toBe('unsupported');
        expect(lookup(scoped(roleTransport('user:b', fullId, base, 'fixture-key-b').toolScope), Date.now())).toBe('unknown');
        expect(lookup(scoped(roleTransport('user:a', fullId, base, 'fixture-key-a2').toolScope), Date.now())).toBe('unknown');
        mockConfig.llmGatewayProviders = []; // 게이트웨이 목록에서 뺀 provider(원복) — 같은 사용자·키라도 직결 범위
        const direct = roleTransport('user:a', fullId, base, 'fixture-key-a').toolScope;
        expect(direct).toMatchObject({ via: 'direct', endpoint: base });
        expect(lookup(scoped(direct), Date.now())).toBe('unknown');
    });

    it('사용자 지정 주소는 게이트웨이 목록에 있어도 직결 — 게이트웨이 옵션을 만들지 않는다', () => {
        const custom = roleTransport('user:a', fullId, 'https://custom.invalid/v1', 'fixture-key-a');
        expect(custom.gateway).toBeUndefined();
        expect(custom.toolScope).toMatchObject({ via: 'direct', endpoint: 'https://custom.invalid/v1' });
    });
});

it('역할 호출은 키 소유자와 무관하게 채팅 게이트웨이 목록을 그대로 따른다 — 역할 전용 목록·카나리가 없다', () => {
    const route = (owner: string) => roleTransport(owner, fullId, base, 'fixture-key').toolScope.via;
    for (const owner of ['global', 'user:trial', 'user:other']) expect(route(owner)).toBe('gateway');
    mockConfig.llmGatewayProviders = [];
    for (const owner of ['global', 'user:trial']) expect(route(owner)).toBe('direct');
});
