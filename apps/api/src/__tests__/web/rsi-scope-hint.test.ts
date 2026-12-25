/**
 * 지침을 직접 쓸 때 보이는 모델 범위의 안내(apps/web/messages 의 adminRsi.write.scopeHint)가 서버의 실제 규칙과 맞는지.
 * 규칙은 modelInScope 이고, 견주는 모델 이름은 표면마다 다르다 — 채팅은 `제공자:모델`, 에이전트 작업은 실행 클라이언트의 이름(제공자 없음).
 */
import type { ExternalKeysRepository } from '../../data/repositories/external-keys-repo';
import { modelInScope } from '../../rsi/guidance';
import { normalizeToFullId } from '../../services/chat-service/provider-gate';
import { resolveRoleClient } from '../../services/model-role-resolver';

const BASE = 'qwen3.6-35b';
const FP8 = `${BASE}-fp8`;
const FREE = `qwen/${BASE}:free`;
const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;

/** 채팅이 지침을 고를 때 넘기는 이름(message-pipeline 의 externalResolved.fullId) */
const inChat = (model: string): string => normalizeToFullId(model, '');
/** 에이전트 작업이 넘기는 이름(AgentTaskService 의 roleState.client.model) */
async function inTask(model: string): Promise<string> {
    const externalKeysRepo = {
        getByUserAndProvider: async () => ({ providerId: 'openrouter', authMethod: 'api_key', enabled: true, isActive: true, baseUrl: 'https://openrouter.ai/api/v1' }),
        decryptKey: async () => 'fixture-key',
    } as unknown as ExternalKeysRepository;
    const { client, degraded } = await resolveRoleClient('agent', { userId: 'u1', userMappingLookup: { getRoleModel: async () => model }, externalKeysRepo });
    expect(degraded).toBeUndefined();
    return client.model;
}

it('견주는 이름: 채팅은 로컬에도 제공자를 붙이고, 에이전트 작업은 외부에도 붙이지 않는다', async () => {
    expect([inChat(BASE), inChat(`openrouter:${FREE}`)]).toEqual([`local-llm:${BASE}`, `openrouter:${FREE}`]);
    expect([await inTask(`local-llm:${BASE}`), await inTask(`openrouter:${FREE}`)]).toEqual([BASE, FREE]);
});

it.each([
    // 채팅 안내의 보기
    ['qwen3', inChat(BASE), true], [BASE, inChat(`openrouter:${FREE}`), true], [BASE, inChat(FP8), true],
    ['openrouter', inChat(`openrouter:${FREE}`), true], ['local-llm', inChat(BASE), true], ['latest', inChat('gemma4:latest'), true],
    // 에이전트 작업 안내의 보기
    ['qwen3', BASE, true], [BASE, FREE, true], [BASE, FP8, true], ['latest', 'gemma4:latest', true], ['openrouter', FREE, false],
    // 코드 에이전트 안내의 보기 — 서버 모델의 id 에만 제공자가 없다
    ['openrouter', `openrouter:${FREE}`, true], [`local-llm:${BASE}`, BASE, false],
    // 이름 안에 들어 있기만 해서는 맞지 않는다: 맨 앞이나 `:`·`/` 뒤에서 시작하고, 뒤에 영문자나 숫자가 없어야 한다
    ['35b', BASE, false], [BASE, `my-${BASE}`, false], [BASE, `${BASE}x`, false], ['qwen', BASE, false], ['fp8', FP8, false],
])('범위 %s 와 모델 %s 는 %s', (scope, model, matches) => {
    expect(modelInScope(scope, model)).toBe(matches);
});

it.each(LOCALES)('%s 안내는 표면마다 그 보기를 적는다', (locale) => {
    const hint = require(`../../../../web/messages/${locale}.json`).adminRsi.write.scopeHint as Record<'model' | 'chatModel' | 'codeAgentModel', string>;
    const parts = {
        model: ['qwen3', ` ${BASE}`, FREE, FP8, 'latest', 'openrouter'],
        chatModel: ['qwen3', `local-llm:${BASE}`, `openrouter:${FREE}`, `local-llm:${FP8}`, 'openrouter', 'local-llm', 'latest'],
        codeAgentModel: ['qwen3', ` ${BASE}`, `openrouter:${FREE}`, FP8, 'latest', 'local-llm:', '0.10.0', '/api/v1/models'],
    };
    for (const [key, list] of Object.entries(parts) as Array<[keyof typeof parts, string[]]>) for (const part of list) expect(hint[key]).toContain(part);
    // 에이전트 작업의 이름에는 제공자가 없다
    expect(hint.model).not.toMatch(/openrouter:|local-llm/);
    // 시작하는 자리를 적는다
    for (const text of Object.values(hint).filter((h) => h.includes(BASE))) expect(text).toMatch(/[(（]:[)）].*[(（]\/[)）]/);
});
