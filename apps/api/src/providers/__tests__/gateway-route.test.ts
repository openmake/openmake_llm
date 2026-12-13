import { resolveGatewayRoute } from '../gateway-route';
import { getProviderCatalogEntry } from '../../config/external-providers';

const mockConfig = {
    llmGatewayProviders: ['openrouter', 'ollama-local', 'chatgpt'],
    llmRoleGatewayProviders: [] as string[],
    llmBaseUrl: 'http://127.0.0.1:13401', llmApiKey: 'test-master',
};
jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), getConfig: () => mockConfig }));
const base = getProviderCatalogEntry('openrouter')!.defaultBaseUrl;

beforeEach(() => { mockConfig.llmRoleGatewayProviders = []; });

it('역할 전환 전에는 채팅 설정만 적용한다', () => {
    expect(resolveGatewayRoute('openrouter', 'api_key', base)).toBeDefined();
    expect(resolveGatewayRoute('openrouter', 'api_key', base, 'role')).toBeUndefined();
});
it('역할 목록은 채팅 목록과의 교집합만 적용하고, inherit 은 단독일 때만 전체 상속이다', () => {
    mockConfig.llmRoleGatewayProviders = ['openrouter', 'gemini'];
    expect(resolveGatewayRoute('openrouter', 'api_key', base, 'role')).toBeDefined();
    // gemini 는 채팅 목록에 없다 — 역할 목록만으로 게이트웨이에 편입하지 않는다
    expect(resolveGatewayRoute('gemini', 'api_key', getProviderCatalogEntry('gemini')!.defaultBaseUrl, 'role')).toBeUndefined();
    mockConfig.llmRoleGatewayProviders = ['inherit', 'gemini'];
    expect(resolveGatewayRoute('openrouter', 'api_key', base, 'role')).toBeUndefined();
});
it('역할 전체 편입 시 채팅과 동일한 게이트웨이 계약 및 예외를 사용한다', () => {
    mockConfig.llmRoleGatewayProviders = ['inherit'];
    expect(resolveGatewayRoute('openrouter', 'api_key', base + '/', 'role')).toEqual(
        resolveGatewayRoute('openrouter', 'api_key', base));
    for (const path of ['chat', 'role'] as const) {
        expect(resolveGatewayRoute('openrouter', 'oauth', base, path)).toBeUndefined();
        expect(resolveGatewayRoute('openrouter', 'api_key', 'https://custom.invalid/v1', path)).toBeUndefined();
        expect(resolveGatewayRoute('ollama-local', 'api_key', base, path)).toBeUndefined();
        expect(resolveGatewayRoute('chatgpt', 'api_key', base, path)).toBeUndefined();
        expect(resolveGatewayRoute('hasa', 'api_key', base, path)).toBeUndefined();
    }
});
