/**
 * 디자인 서버 안내는 그 서버를 쓸 수 있는 사용자·턴에만 — 앱 요청 경로(runExternalStream) 그대로, 실제 정적 산출물 안내와
 * 실제 mcp-runtime 채팅 통합으로 모델에게 나가는 시스템 프롬프트를 본다(2026-12-21).
 *
 * 배경: 종전에는 산출물 안내(정적 블록)에 "open-design:: 도구가 있으면 먼저 조회" 문장이 모든 사용자·모든 턴에 실려, 그 서버가
 * 없는 사용자의 산출물 턴에서도 로컬 모델이 없는 서버를 `mcp_list_tools` 로 조회했다(서버 목록 없이 3/4, 있으면 4/4).
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('../../../chat/prompt', () => ({ getExternalProviderSystemGuards: () => '[GUARD]' }));
jest.mock('../../../services/addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));

import { streamFromExternalProvider } from '../../../services/chat-service/external-fallback';
import { __setChatTurnIntegrationsForTest } from '../../../services/chat-service/turn-integrations';
import { getArtifactGuide } from '../../../prompts/artifact-guide';
import { mcpRuntimeChatIntegration } from '../chat-integration';
import { setConnectedServerSource } from '../connected-servers';
import { setServerGuideSource } from '../server-guides';
import { SERVER_ARTIFACT_GUIDES } from '../server-guides-prompt';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });
const GUIDE = SERVER_ARTIFACT_GUIDES['open-design'];
const CUSTOM = 'CUSTOM_BLOCK';

async function systemPromptOf(opts: { servers: string[]; message: string; lang?: 'ko' | 'en'; tools?: string[]; artifactGuide?: boolean; userId?: string }): Promise<string> {
    const lang = opts.lang ?? 'ko';
    setConnectedServerSource({ listConnectedServers: async () => ({
        rows: opts.servers.map((name, i) => ({ id: `s${i}`, name, catalogDescription: null, extensionDescription: null, title: null, serverDescription: `${name} 소개`, instructionsLine: null, toolNames: [] })),
        total: opts.servers.length,
    }) });
    setServerGuideSource({ listConnectedServerNames: async () => opts.servers });
    let system: string | undefined;
    const resolved = {
        providerId: 'local-llm', modelId: 'test-model', fullId: 'local-llm:test-model',
        provider: {
            getCapabilities: () => ({ vision: false, toolCalling: true }),
            streamChat: jest.fn().mockImplementation(async (o: { messages: Array<{ role: string; content: string }> }) => {
                system ??= o.messages.find((m) => m.role === 'system')?.content;
                return { content: 'ok', toolCalls: [], finishReason: 'stop' };
            }),
        },
    } as never;
    const deps = { currentUserContext: null, allowedTools: (opts.tools ?? ['mcp_list_tools', 'mcp_call', 'web_search']).map(tool) } as never;
    const ctx = { resolvedLanguage: lang, customInstructionsBlock: CUSTOM, artifactGuideBlock: opts.artifactGuide === false ? '' : getArtifactGuide(lang) } as never;
    await streamFromExternalProvider(deps, resolved, { message: opts.message, userId: opts.userId ?? 'u1', history: [] } as never, () => {}, ctx);
    if (!system) throw new Error('시스템 프롬프트가 나가지 않았다');
    return system;
}
/** 사용자 사이에 공유하는 정적 블록 — 첫 동적 조각(custom instructions) 앞까지 */
const staticOf = (system: string): string => system.slice(0, system.indexOf(CUSTOM));

const LANDING = '회사 소개 랜딩 페이지를 HTML 한 파일로 만들어줘';
const LAW = '민법 제750조 내용 알려줘';

beforeEach(() => __setChatTurnIntegrationsForTest([mcpRuntimeChatIntegration]));
afterEach(() => { __setChatTurnIntegrationsForTest(null); setConnectedServerSource(null); setServerGuideSource(null); });

describe('그 서버가 없는 사용자 — 시스템 프롬프트 어디에도 그 서버 이름이 없다', () => {
    it.each([['ko', LANDING], ['ko', LAW], ['en', 'Make an HTML landing page for my company']] as const)('%s: %s', async (lang, message) => {
        const system = await systemPromptOf({ servers: ['law-mcp'], message, lang });
        expect(system).toContain('📦 Artifacts'); // 산출물 안내는 그대로 실렸다
        expect(system).toContain('- law-mcp: law-mcp 소개'); // 메타 도구가 실린 턴(목록이 보이는 최악의 조건)
        expect(system).not.toMatch(/open-design/i);
    });

    it('서버가 하나도 없어도 마찬가지', async () => {
        expect(await systemPromptOf({ servers: [], message: LANDING })).not.toMatch(/open-design/i);
    });
});

describe('그 서버가 있는 사용자 — 안내가 실리고, 연속 두 턴의 앞부분이 같다', () => {
    it('custom instructions 뒤(동적 경계 뒤)·서버 목록 다음에 종전 문장 그대로 싣는다', async () => {
        const system = await systemPromptOf({ servers: ['law-mcp', 'open-design'], message: LANDING });
        expect(system).toContain(GUIDE.ko);
        expect(system.indexOf(GUIDE.ko)).toBeGreaterThan(system.indexOf('</mcp_server_list>'));
        expect(system.indexOf('</mcp_server_list>')).toBeGreaterThan(system.indexOf(CUSTOM));
        expect(staticOf(system)).not.toMatch(/open-design/i);
    });

    it('같은 사용자의 연속 두 턴(메시지 다름) — 안내까지의 앞부분이 바이트 동일', async () => {
        const a = await systemPromptOf({ servers: ['law-mcp', 'open-design'], message: LANDING });
        const b = await systemPromptOf({ servers: ['law-mcp', 'open-design'], message: LAW });
        const upTo = (s: string) => s.slice(0, s.indexOf(GUIDE.ko) + GUIDE.ko.length);
        expect(a).toContain(GUIDE.ko);
        expect(b).toContain(GUIDE.ko);
        expect(upTo(a)).toBe(upTo(b));
    });

    it('영어 턴은 영어 문장', async () => {
        const system = await systemPromptOf({ servers: ['open-design'], message: 'Make an HTML landing page', lang: 'en' });
        expect(system).toContain(GUIDE.en);
        expect(system).not.toContain(GUIDE.ko);
    });

    it('산출물 안내가 실리지 않은 턴(산출물을 끈 사용자 등)에는 없다 — 종전과 같다', async () => {
        expect(await systemPromptOf({ servers: ['open-design'], message: LANDING, artifactGuide: false })).not.toMatch(/open-design::get_artifact/);
    });

    it('메타 도구가 없는 턴이라도 그 서버 도구가 직접 실렸으면 싣는다', async () => {
        const system = await systemPromptOf({ servers: [], message: 'open-design 으로 랜딩 페이지 만들어줘', tools: ['open-design::list_projects', 'web_search'] });
        expect(system).toContain(GUIDE.ko);
    });
});

describe('사용자 사이 정적 블록은 바이트 동일', () => {
    it.each(['ko', 'en'] as const)('%s: 서버 없음·다른 서버·그 서버 있음 — 정적 블록이 같다', async (lang) => {
        const none = staticOf(await systemPromptOf({ servers: [], message: LANDING, lang, userId: 'u1' }));
        const other = staticOf(await systemPromptOf({ servers: ['law-mcp'], message: LANDING, lang, userId: 'u2' }));
        const design = staticOf(await systemPromptOf({ servers: ['open-design'], message: LANDING, lang, userId: 'u3' }));
        expect(none.length).toBeGreaterThan(1000);
        expect(other).toBe(none);
        expect(design).toBe(none);
    });
});
