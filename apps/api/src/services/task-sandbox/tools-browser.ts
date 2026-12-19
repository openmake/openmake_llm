/**
 * 브라우저 도구(browser) — tools.ts 에서 분리 (max-lines 가드).
 * 샌드박스: 작업마다 하나인 공유 브라우저 데몬의 chromium(사용자와 함께 씀). 로컬 실행기(P2): 사용자 PC 전용 프로필 Chrome + 사이트 정책.
 *
 * @module services/task-sandbox/tools-browser
 */
import { BROWSER_FLOW_TOOL_NOTE, getBrowserLocalBlockedMessage, getBrowserSiteApprovalRequiredMessage, getLocalBrowserToolDescription } from '../../prompts/agent-task-prompt';
import { getSharedBrowserToolDescription } from '../../prompts/agent-task-browser-session';
import { validateBrowserFlow } from '@openmake/config';
import { getBrowserCallContext } from '../../utils/tool-call-context';
import { approvedHostsOf, approvedUploadsOf, areSiteWritesApproved, browserUploadRefusal, sitePlanNeedsApproval } from './browser-site-approval';
import type { MCPToolDefinition, MCPToolResult, ToolPolicyDenial } from '../../tool-contract/types';
import type { TaskExecutor, ExecResult } from './executor';

/** 이동 주소 검사의 거절 — 문구와, 주소 가드가 막았을 때만 정책 거절 표지(ssrf). 흐름 형태 오류는 표지가 없다. */
export interface BrowserUrlBlock { text: string; denial?: ToolPolicyDenial }

/** tools.ts 의 공용 도우미 — 결과 포맷·주소 검사. */
interface BrowserToolHelpers {
    textResult: (text: string, isError?: boolean, denial?: ToolPolicyDenial) => MCPToolResult;
    formatExec: (r: ExecResult) => MCPToolResult;
    browserUnavailable: string;
    browserUrlBlock: (actions: readonly unknown[]) => Promise<BrowserUrlBlock | null>;
}

export function createBrowserTool(
    sandbox: TaskExecutor,
    browserMetrics: ((stdout: string) => void) | undefined,
    h: BrowserToolHelpers,
): MCPToolDefinition {
    return {
        tool: {
            name: 'browser',
            description: sandbox.runBrowserSpec ? getLocalBrowserToolDescription(sandbox.supportsBrowserUpload === true) : getSharedBrowserToolDescription(BROWSER_FLOW_TOOL_NOTE),
            inputSchema: {
                type: 'object',
                properties: {
                    actions: {
                        type: 'array',
                        items: { type: 'object' },
                        minItems: 1,
                        description: '액션 객체 배열. 예: [{"type":"goto","url":"https://example.com"},{"type":"extractText"}]',
                    },
                    allowlist: {
                        type: 'array',
                        description: '허용 도메인 목록(예 ["example.com"]). 비허용 호스트 요청은 차단됩니다.',
                    },
                },
                required: ['actions'],
            },
        },
        handler: async (args, _user, extra): Promise<MCPToolResult> => {
            if (!sandbox.isBrowserEnabled) {
                return h.textResult(h.browserUnavailable, true);
            }
            // 단일 액션 객체를 넘기는 실수는 배열로 감싼다(계약 유지).
            const actions = Array.isArray(args.actions)
                ? args.actions
                : (args.actions && typeof args.actions === 'object' ? [args.actions] : null);
            if (!actions || actions.length === 0) {
                return h.textResult(
                    Array.isArray(args.actions)
                        ? 'actions 가 빈 배열입니다 — 실제 액션 객체를 최소 1개 넣으세요. '
                            + '예: [{"type":"goto","url":"https://example.com"},{"type":"extractText"}].'
                        : 'actions 배열이 필요합니다 — 예: [{"type":"goto","url":"https://example.com"},{"type":"extractText"}].',
                    true,
                );
            }
            // 제어 흐름(if·repeat) 형태 — 어긋나면 실행하지 않는다. 아래 정책·업로드·주소 검사는 펼친 액션을 훑는다.
            const flowError = validateBrowserFlow(actions);
            if (flowError) return h.textResult(flowError, true);
            const uploadRefusal = browserUploadRefusal(actions, sandbox); // 업로드는 업로드를 아는 로컬 기기에서만(런타임도 묻기 전에 거른다)
            if (uploadRefusal) return h.textResult(uploadRefusal, true);
            // 로컬 브라우저(P2) — 사용자 PC 의 전용 프로필 Chrome 에서 실행한다. 서버용 주소 검사(사설망 차단)는 쓰지 않는다:
            // 사내 사이트가 주된 대상이다. 대신 사이트 정책을 적용하고, 기기가 실제 탭 주소로 다시 판정한다.
            if (sandbox.planBrowserSitePolicy && sandbox.runBrowserSpec) {
                const plan = await sandbox.planBrowserSitePolicy(actions);
                if (plan.blocked.length > 0) return h.textResult(getBrowserLocalBlockedMessage(plan.blocked.map((b) => b.url)), true);
                // 허용 목록 밖 쓰기·업로드는 승인 경로(런타임의 site_write·site_upload 바닥)를 거친 호출만 실행한다.
                if (sitePlanNeedsApproval(plan) && !areSiteWritesApproved(args)) return h.textResult(getBrowserSiteApprovalRequiredMessage(), true);
                const lr = await sandbox.runBrowserSpec({ actions, approvedHosts: approvedHostsOf(plan.offListWrites), ...(plan.uploads.length > 0 ? { approvedUploads: approvedUploadsOf(plan.uploads) } : {}) });
                browserMetrics?.(lr.stdout);
                return h.formatExec(lr);
            }
            if (!sandbox.runBrowserActions) return h.textResult(h.browserUnavailable, true);
            const urlBlock = await h.browserUrlBlock(actions);
            if (urlBlock) return h.textResult(urlBlock.text, true, urlBlock.denial);
            // 작업마다 하나인 공유 브라우저(메인 샌드박스와 분리된 데몬)에서 실행한다. 확인 대기 주차(AgentTaskParked)는 런타임이 다시 던진다
            const r = await sandbox.runBrowserActions({
                actions, ...(Array.isArray(args.allowlist) ? { allowlist: args.allowlist.map(String) } : {}),
            }, { signal: extra?.signal });
            // 실행하지 않은 호출은 실패율 계측에 넣지 않는다
            if (!getBrowserCallContext()?.settlement?.notRun) browserMetrics?.(r.stdout); // Stage 0 계측(fail-open)
            return h.formatExec(r);
        },
    };
}
