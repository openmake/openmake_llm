/**
 * 서버가 아는 도구의 이름 — 도구 안내(tool_guide)가 가리킬 수 있는 것. 없는 도구를 가리키는 지침은 승인해도 쓸 데가 없고, 이름 칸이 아무 글이나 싣는 자리가 된다.
 *
 * @module rsi/known-tools
 */
import { CODE_AGENT_TOOLS } from '../config/rsi';
import { REGISTERED_TOOL_NAMES } from '../config/tool-policy';
import { getToolRuntime } from '../runtime-ports/tool-runtime';
import type { EvidenceSurface } from './evidence-types';

/**
 * 이 표면에서 쓰이는 도구인가. 채팅은 내장 도구와 서버가 연 외부 도구, 에이전트 작업은 거기에 작업 환경의 도구를 더한 것, 코딩 클라이언트는 평가가 아는 도구다.
 * 사용자 한 명만 연결한 외부 도구는 넣지 않는다 — 다른 사용자에게는 없다.
 */
export async function toolKnown(surface: EvidenceSurface, name: string): Promise<boolean> {
    if (surface === 'code_agent') return (CODE_AGENT_TOOLS as readonly string[]).includes(name);
    if (surface === 'agent_task' && REGISTERED_TOOL_NAMES.has(name)) return true;
    return (await getToolRuntime().listTools()).some((tool) => tool.name === name);
}
