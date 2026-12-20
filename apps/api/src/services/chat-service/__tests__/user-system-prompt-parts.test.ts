/**
 * 사용자별 시스템 프롬프트 조각(`userSystemPromptPart`) — 모으기(게스트·게이트·실패·시간 상한)와 싣는 자리.
 *
 * 자리: custom instructions 바로 뒤(동적 경계 뒤, 턴마다 바뀌는 조각 앞). 공통 정적 prefix 는 그대로이고, 같은 사용자의
 * 연속 두 턴은 조각까지 글자 하나 다르지 않아야 한다(prefix cache).
 */
const integrationGate = jest.fn();
jest.mock('../../addon/integration-gate', () => ({ integrationGate: (...a: unknown[]) => integrationGate(...a) }));
const isAddonEnabledSync = jest.fn((_id: string) => true);
jest.mock('../../addon/addon-state', () => ({ isAddonEnabledSync: (id: string) => isAddonEnabledSync(id) }));
jest.mock('../../../addon-host/addon-data', () => ({ getAddonDataModules: () => [] }));

import { __setChatTurnIntegrationsForTest, collectUserSystemPromptParts } from '../turn-integrations';
import { buildExternalSystemPromptParts } from '../external-system-prompt';
import { TURN_CONTEXT_TIMEOUT_MS } from '../../../config/service-limits';
import type { ChatMessageRequest } from '../../chat-service-types';
import type { ResolvedProvider } from '../../../providers/provider-router';

const input = { userId: 'u1', toolNames: ['mcp_list_tools', 'mcp_call'] };

afterEach(() => { __setChatTurnIntegrationsForTest(null); jest.useRealTimers(); });
beforeEach(() => {
    integrationGate.mockReset(); integrationGate.mockResolvedValue({ allowed: true });
    isAddonEnabledSync.mockReset(); isAddonEnabledSync.mockImplementation(() => true);
});

describe('collectUserSystemPromptParts', () => {
    it('통합 순서대로 모으고 입력(사용자·이 턴의 도구 이름)을 그대로 넘긴다 — 빈 조각은 뺀다', async () => {
        const seen: unknown[] = [];
        __setChatTurnIntegrationsForTest([
            { id: 'a', userSystemPromptPart: async (i) => { seen.push(i); return '  PART-A  '; } },
            { id: 'none' },
            { id: 'empty', userSystemPromptPart: async () => '   ' },
            { id: 'b', userSystemPromptPart: async () => 'PART-B' },
        ]);
        expect(await collectUserSystemPromptParts(input)).toEqual(['PART-A', 'PART-B']);
        expect(seen).toEqual([input]);
    });

    it('게스트·사용자 없음은 부르지 않는다', async () => {
        const hook = jest.fn(async () => 'X');
        __setChatTurnIntegrationsForTest([{ id: 'a', userSystemPromptPart: hook }]);
        expect(await collectUserSystemPromptParts({ ...input, userId: 'guest' })).toEqual([]);
        expect(await collectUserSystemPromptParts({ ...input, userId: '' })).toEqual([]);
        expect(hook).not.toHaveBeenCalled();
    });

    it('꺼진 add-on·게이트에 막힌 통합은 건너뛴다(조직 사용권 축)', async () => {
        isAddonEnabledSync.mockImplementation((id) => id !== 'off');
        integrationGate.mockImplementation(async (id: string) => ({ allowed: id !== 'denied', reason: 'org' }));
        const denied = jest.fn(async () => 'DENIED');
        __setChatTurnIntegrationsForTest([
            { id: 'off', userSystemPromptPart: async () => 'OFF' },
            { id: 'denied', userSystemPromptPart: denied },
            { id: 'ok', userSystemPromptPart: async () => 'OK' },
        ]);
        expect(await collectUserSystemPromptParts(input)).toEqual(['OK']);
        expect(denied).not.toHaveBeenCalled();
    });

    it('던지거나 시간 상한을 넘긴 통합은 건너뛰고 나머지는 싣는다', async () => {
        jest.useFakeTimers();
        __setChatTurnIntegrationsForTest([
            { id: 'bad', userSystemPromptPart: async () => { throw new Error('boom'); } },
            { id: 'slow', userSystemPromptPart: () => new Promise<string>(() => undefined) },
            { id: 'ok', userSystemPromptPart: async () => 'OK' },
        ]);
        const pending = collectUserSystemPromptParts(input);
        await jest.advanceTimersByTimeAsync(TURN_CONTEXT_TIMEOUT_MS + 1);
        expect(await pending).toEqual(['OK']);
    });
});

describe('싣는 자리', () => {
    const resolved = { fullId: 'local-llm:test-model' } as ResolvedProvider;
    const ctx = {
        resolvedLanguage: 'ko', artifactGuideBlock: 'ARTIFACT_GUIDE', memoryBlock: 'MEMORY_BLOCK', customInstructionsBlock: 'CUSTOM_BLOCK',
    } as never;
    const LIST = '## Connected MCP servers\n<mcp_server_list>\n- law: 법령 검색\n</mcp_server_list>';
    const build = (req: Partial<ChatMessageRequest>, userPromptParts?: string[]) => buildExternalSystemPromptParts({
        req: { message: '안녕', ...req } as ChatMessageRequest, resolved, ctx, ...(userPromptParts ? { userPromptParts } : {}),
    });

    it('custom instructions 바로 뒤, 턴 통합 조각·날짜 앞 — 정적 prefix 는 그대로다', () => {
        const without = build({ turnSystemPromptPart: 'TURN_PART' });
        const withList = build({ turnSystemPromptPart: 'TURN_PART' }, [LIST]);
        expect(withList.staticParts).toEqual(without.staticParts);
        const d = withList.dynamicParts;
        expect(d.indexOf(LIST)).toBe(d.indexOf('CUSTOM_BLOCK') + 1);
        expect(d.indexOf('TURN_PART')).toBe(d.indexOf(LIST) + 1);
        expect(d.filter((p) => p !== LIST)).toEqual(without.dynamicParts);
    });

    it('조각이 없으면 종전과 바이트 단위로 같다', () => {
        expect(build({}, [])).toEqual(build({}));
    });

    it('같은 사용자의 연속 두 턴 — 메시지·검색 문맥이 달라도 목록까지의 앞부분은 글자 하나 다르지 않다', () => {
        const prefixThroughList = (p: { staticParts: string[]; dynamicParts: string[] }) => {
            const all = [...p.staticParts, ...p.dynamicParts];
            return all.slice(0, all.indexOf(LIST) + 1).join('\n\n');
        };
        const turn1 = build({ message: '법령 찾아 줘' }, [LIST]);
        const turn2 = build({ message: '다른 질문', webSearchContext: '검색 결과 문맥' }, [LIST]);
        expect(prefixThroughList(turn1)).toBe(prefixThroughList(turn2));
        expect(prefixThroughList(turn1).endsWith(LIST)).toBe(true);
    });
});
