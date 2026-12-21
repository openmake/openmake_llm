/**
 * 이 대화에서 계속 허용한 서버의 호출(2026-12-21) — 실행부가 도구 카드와 감사에 무엇을 싣는가.
 * 감사(mcp_tool_call)에는 묻지 않고 실행한 호출만 표시하고, 턴이 함께 쓰는 문맥은 바꾸지 않는다.
 */
const executeTool = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool, normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }) }),
}));

import { executeExternalTool } from '../external-tool-exec';
import type { AllowedServer, ToolCallSummary } from '../tool-call-notice';
import type { ExternalProviderDeps } from '../external-provider-types';
import { toolCallPolicyBasis } from '../../../tool-contract/tool-execution-guard';
import type { UserContext } from '../../../tool-contract/types';

const shared: UserContext = { userId: 'u1', role: 'user' };
async function run(allowed?: AllowedServer): Promise<{ summary?: ToolCallSummary; context: UserContext }> {
    let summary: ToolCallSummary | undefined;
    const deps = { currentUserContext: shared, allowedTools: [], mcpToolResultCallback: (d: { summary?: ToolCallSummary }) => { summary = d.summary; } } as unknown as ExternalProviderDeps;
    await executeExternalTool(deps, 'crm::create_record', { name: 'x' }, undefined, undefined, undefined, allowed);
    return { summary, context: executeTool.mock.calls.at(-1)[2] };
}

beforeEach(() => {
    executeTool.mockReset();
    executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
});

it('묻지 않고 실행한 호출 — 감사 근거가 실리고 카드에 서버가 실린다. 공유 문맥은 그대로다', async () => {
    const { summary, context } = await run({ key: 'srv-1', name: 'crm', asked: false });
    expect(toolCallPolicyBasis('crm::create_record', {}, context)).toMatchObject({ approvalBasis: 'chat_server_allowed' });
    expect(summary).toMatchObject({ ok: true, allowedServerKey: 'srv-1', allowedServerName: 'crm' });
    expect(shared).toEqual({ userId: 'u1', role: 'user' });
});

it('카드에서 허용을 고른 그 호출 — 물어서 승인받았으니 감사 근거는 없고 카드 표시만 있다', async () => {
    const { summary, context } = await run({ key: 'srv-1', name: 'crm', asked: true });
    expect(toolCallPolicyBasis('crm::create_record', {}, context)).not.toHaveProperty('approvalBasis');
    expect(summary).toMatchObject({ allowedServerKey: 'srv-1' });
});

it('그 밖의 호출에는 아무 표시도 없다', async () => {
    const { summary, context } = await run();
    expect(toolCallPolicyBasis('crm::create_record', {}, context)).not.toHaveProperty('approvalBasis');
    expect(summary).not.toHaveProperty('allowedServerKey');
    expect(summary).not.toHaveProperty('allowedServerName');
});

it('실패한 호출에도 표시가 남아 거기서 허용을 거둘 수 있다', async () => {
    executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'boom' }], isError: true });
    const { summary } = await run({ key: 'srv-1', name: 'crm', asked: false });
    expect(summary).toMatchObject({ ok: false, allowedServerKey: 'srv-1' });
});
