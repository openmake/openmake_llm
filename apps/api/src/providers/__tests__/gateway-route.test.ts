import { resolveGatewayRoute } from '../gateway-route';
import { getProviderCatalogEntry } from '../../config/external-providers';

const mockConfig = {
    llmGatewayProviders: ['openrouter', 'ollama-local', 'chatgpt'],
    llmBaseUrl: 'http://127.0.0.1:13401', llmApiKey: 'test-master',
};
jest.mock('../../config', () => ({ ...jest.requireActual('../../config'), getConfig: () => mockConfig }));
const base = getProviderCatalogEntry('openrouter')!.defaultBaseUrl;

it('목록에 있는 API 키 provider 는 게이트웨이 계약(서버 주소·마스터 키·모델 접두)을 돌려준다', () => {
    expect(resolveGatewayRoute('openrouter', 'api_key', base)).toEqual(
        { url: 'http://127.0.0.1:13401', masterKey: 'test-master', modelPrefix: 'openrouter' });
    // 끝 `/` 차이는 같은 주소로 본다
    expect(resolveGatewayRoute('openrouter', 'api_key', base + '/')).toEqual(resolveGatewayRoute('openrouter', 'api_key', base));
});

it('목록 밖·OAuth·사용자 지정 주소·카탈로그 밖·OAuth 전용 provider 는 직결이다', () => {
    // gemini 는 카탈로그에 있으나 이 설정의 목록 밖
    expect(resolveGatewayRoute('gemini', 'api_key', getProviderCatalogEntry('gemini')!.defaultBaseUrl)).toBeUndefined();
    expect(resolveGatewayRoute('openrouter', 'oauth', base)).toBeUndefined();
    expect(resolveGatewayRoute('openrouter', 'api_key', 'https://custom.invalid/v1')).toBeUndefined();
    expect(resolveGatewayRoute('ollama-local', 'api_key', base)).toBeUndefined();
    expect(resolveGatewayRoute('chatgpt', 'api_key', base)).toBeUndefined();
    expect(resolveGatewayRoute('hasa', 'api_key', base)).toBeUndefined();
});
