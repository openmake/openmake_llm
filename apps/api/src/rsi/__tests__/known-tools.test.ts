import { registerToolRuntime, resetToolRuntime, getToolRuntime } from '../../runtime-ports/tool-runtime';
import { toolKnown } from '../known-tools';

afterEach(() => resetToolRuntime());

it('표면마다 서버가 아는 도구만 받는다', async () => {
    const known = async (surface: Parameters<typeof toolKnown>[0], names: string[]) => Promise.all(names.map((name) => toolKnown(surface, name)));
    expect(await known('chat', ['web_search', 'bash', 'no_such_tool', 'exec'])).toEqual([true, false, false, false]);
    // 작업 환경의 도구는 채팅에 없고 에이전트 작업에만 있다
    expect(await known('agent_task', ['web_search', 'bash', 'python_execute', 'no_such_tool'])).toEqual([true, true, true, false]);
    expect(await known('code_agent', ['exec', 'edit', 'web_search', 'bash'])).toEqual([true, true, false, false]);
});

it('서버가 연 외부 도구는 받고, 사용자 한 명만 연결한 것은 받지 않는다', async () => {
    const builtin = getToolRuntime();
    registerToolRuntime({
        ...builtin,
        listTools: async (userContext) => [{ name: 'docs::search', description: '', external: true }, ...(userContext ? [{ name: 'mine::search', description: '', external: true }] : [])],
    });
    expect([await toolKnown('chat', 'docs::search'), await toolKnown('chat', 'mine::search')]).toEqual([true, false]);
});
