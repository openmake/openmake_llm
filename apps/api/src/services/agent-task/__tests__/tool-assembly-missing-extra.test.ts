/**
 * 카탈로그에 없는 extraTools 알림 — 같은 이름은 프로세스당 한 번만, 그 뒤로는 debug.
 * 개인 MCP 서버의 도구(`서버::도구`)는 그 서버를 연결한 사용자의 카탈로그에만 있다 — 서버가 통째로 없으면 설정 오류가 아니라 info 다.
 */
jest.mock('../../../utils/logger', () => {
    const shared = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
    return { createLogger: () => shared, __shared: shared };
});
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    LOAD_SKILL_TOOL_NAME: 'load_skill',
    getSkillRuntime: () => ({ buildProceduralSkillBlock: async () => '', proceduralHooks: () => undefined, applyCatalogToTools: async (tools: unknown[]) => tools }),
}));
jest.mock('../tool-selector', () => ({ selectRelevantTools: () => [] }));
jest.mock('../tool-selector-embedding', () => ({ selectRelevantToolsEmbedding: async () => [] }));

import { assembleAgentTools, __resetMissingExtraToolWarningsForTest } from '../tool-assembly';
import type { ToolDefinition } from '../../../llm/types';
import type { TaskRuntime } from '../../task-sandbox/runtime';
import type { TaskSandboxConfig } from '../../../config/task-sandbox';

const logger = (jest.requireMock('../../../utils/logger') as { __shared: { info: jest.Mock; warn: jest.Mock; debug: jest.Mock } }).__shared;
const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }) as ToolDefinition;
const runtime = { getLLMTools: () => [tool('bash')] } as unknown as TaskRuntime;
const cfg = (extraTools: string[]) => ({ enabled: true, extraTools, internalOnly: false }) as unknown as TaskSandboxConfig;
const run = (extraTools: string[], catalog = ['web_search']) => assembleAgentTools({ mcpTools: catalog.map(tool), taskRuntime: runtime, sandboxCfg: cfg(extraTools), goal: 'g' });
const missingWarns = () => logger.warn.mock.calls.filter(([m]) => String(m).includes('도구 카탈로그에서 찾지 못함'));
const missingDebugs = () => logger.debug.mock.calls.filter(([m]) => String(m).includes('도구 카탈로그에서 찾지 못함'));
const absent = (level: 'info' | 'debug') => logger[level].mock.calls.map(([m]) => String(m)).filter((m) => m.includes('소유자에게 연결돼 있지 않아'));

beforeEach(() => {
    jest.clearAllMocks();
    __resetMissingExtraToolWarningsForTest();
});

describe('assembleAgentTools — 카탈로그에 없는 extraTools', () => {
    it('같은 이름은 첫 작업에서만 warn, 다음 작업부터는 debug', async () => {
        await run(['no_such_tool']);
        await run(['no_such_tool']);
        expect(missingWarns()).toHaveLength(1);
        expect(missingWarns()[0][0]).toContain('TASK_SANDBOX_EXTRA_TOOLS');
        expect(missingDebugs()).toHaveLength(1);
    });

    it('다른 이름은 각각 warn', async () => {
        await run(['a_x']);
        await run(['b_y']);
        expect(missingWarns()).toHaveLength(2);
        expect(missingDebugs()).toHaveLength(0);
    });

    it('소유자에게 그 MCP 서버가 없으면 경고 없이 서버마다 한 줄 info — 다음 작업부터는 debug', async () => {
        const tools = ['open-design::list_projects', 'open-design::write_file', 'other::x'];
        const r = await run(['web_search', ...tools]);
        expect(r.tools.map((t) => t.function.name)).toEqual(['web_search', 'bash']);
        expect(logger.warn).not.toHaveBeenCalled();
        expect(absent('info')).toHaveLength(2);
        expect(absent('info')[0]).toContain("'open-design'");
        expect(absent('info')[0]).toContain('도구 2개(list_projects, write_file)');

        await run(['web_search', ...tools]);
        expect(absent('info')).toHaveLength(2);
        expect(absent('debug')).toHaveLength(2);
    });

    it('서버는 연결돼 있는데 그 도구만 없으면 고칠 설정이므로 warn — 앞선 작업에서 서버가 없다고 알린 뒤에도', async () => {
        await run(['open-design::old_name']);
        expect(missingWarns()).toHaveLength(0);
        await run(['open-design::old_name'], ['web_search', 'open-design::list_projects']);
        expect(missingWarns()).toHaveLength(1);
        expect(missingWarns()[0][0]).toContain("'open-design::old_name'");
    });

    it('그 서버를 연결한 소유자의 작업에는 이름대로 실린다', async () => {
        const r = await run(['open-design::list_projects'], ['web_search', 'open-design::list_projects']);
        expect(r.tools.map((t) => t.function.name)).toEqual(['open-design::list_projects', 'bash']);
        expect(r.extraToolNames.has('open-design::list_projects')).toBe(true);
        expect(absent('info')).toHaveLength(0);
        expect(logger.warn).not.toHaveBeenCalled();
    });

    it('카탈로그에 있는 이름은 경고 없이 합류한다', async () => {
        const r = await run(['web_search']);
        expect(r.tools.map((t) => t.function.name)).toContain('web_search');
        expect(missingWarns()).toHaveLength(0);
    });

    it('리셋하면 다시 warn 한다', async () => {
        await run(['a_x']);
        __resetMissingExtraToolWarningsForTest();
        await run(['a_x']);
        expect(missingWarns()).toHaveLength(2);
    });
});
