/**
 * 도구 호출 이름의 정본화 — 모델이 부른 별칭(`mcp__<서버>__<도구>` 등)을 실제로 실행될 이름(`<서버>::<도구>`)으로 바꾼다.
 *
 * 별칭은 실행 단계에서도 풀리지만 승인 판정·기록은 그보다 먼저 이름을 본다. 판정한 이름과 실행한 이름이 다르면
 * 외부 도구가 승인 없이 나가므로, 도구 루프는 모델 응답을 받은 직후 이 함수를 거치고 그 뒤로는 바뀐 이름만 쓴다.
 *
 * @module tool-contract/canonical-tool-name
 */
import type { ToolRuntime } from '../runtime-ports/tool-runtime';
import { createLogger } from '../utils/logger';

const logger = createLogger('CanonicalToolName');

/**
 * 호출들의 이름을 제자리에서 정본으로 바꾼다. 풀 것이 없는 이름(내장 도구·이미 정본·모르는 이름)은 그대로다.
 * 해석에 실패해도 원래 이름으로 진행한다 — 별칭 꼴은 승인 판정이 외부 도구로 본다(config/tool-policy isThirdPartyTool).
 * @param opts.startServers false 면 이름을 풀려고 쉬던 서버를 띄우지 않는다(외부 도구를 어차피 실행하지 않는 문맥)
 */
export async function canonicalizeToolNames(
    runtime: Pick<ToolRuntime, 'resolveCallName'>, userId: string, calls: ReadonlyArray<{ name: string }>, opts?: { startServers?: boolean },
): Promise<void> {
    if (!runtime.resolveCallName) return;
    for (const call of calls) {
        try {
            call.name = await runtime.resolveCallName(userId, call.name, opts);
        } catch (e) {
            logger.warn(`도구 이름 정본화 실패 — 원래 이름으로 판정한다 [${call.name}]: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
}
