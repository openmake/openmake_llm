/**
 * 도구 정책 — 위험 등급표 (로드맵 2단계 "Policy and Approval", 2026-09-16).
 *
 * 종전엔 승인 여부가 도구 **이름 목록**(HIGH_RISK_TOOLS 4개·NO_APPROVAL_TOOLS)으로 정해져
 * "왜 승인이 필요한지"가 코드를 읽어야만 보였고, 새 도구는 등급 없이 정책 'all' 에서만 걸렸다.
 * 여기서는 도구를 **위험 등급**으로 분류하고, 승인 정책(all/high-risk/none)은 등급에 대한 규칙이 된다.
 * LLM 왕복 없는 결정적 표다(판단 경계 A형이 아니다) — 09-01 반려된 "앞단 LLM 정책 엔진"과 다르다.
 *
 * 등급:
 *   read        읽기 전용(파일 보기·코드 탐색·계획 조회)
 *   write       작업 디렉토리 안 파일 생성·수정
 *   destructive 삭제
 *   exec        임의 코드 실행(셸·파이썬·저장 절차 재생)
 *   network     브라우저 등 네트워크 egress
 *   external    호스트에서 도는 내장·MCP 도구(검색·이미지 생성 등 외부 API)
 *   control     제어 시그널·플래닝·위임(부작용 없음)
 *
 * 정책 매핑(현행 판정과 동일 — approval-gate 테스트가 고정):
 *   none      → 없음
 *   high-risk → exec · network · destructive + 자격증명 파일 쓰기(sensitive) + 외부 MCP 서버 도구(isThirdPartyTool)
 *   all       → control 제외 전부
 *   (승인 바닥 — 지시 파일 쓰기·메모리 저장 등 — 은 approval-gate requiresApproval 이 더한다)
 * 웹 승인 방식 힌트(composer.approvalMode.*Hint)는 이 매핑을 말한다 — __tests__/web/approval-mode-hints.test.ts 가 대조.
 *
 * 재분류는 배포 없이 env `TOOL_RISK_OVERRIDES_JSON`('{"도구명":"등급"}') 으로(L1). 표 밖 도구는
 * `external` 이다. 그중 외부 MCP 서버 도구(`server::tool`)는 제3자 코드라 high-risk 에서도 승인하고,
 * 내장 도구는 종전대로 정책 all 에서만 승인한다. 인자를 외부 서버로 보낸다고 선언된 add-on 메타 도구도 제3자 도구로 본다(isThirdPartyTool).
 *
 * @module config/tool-policy
 */
import type { TaskSandboxApprovalPolicy } from './task-sandbox';
import { contributedThirdPartyTools, contributedToolRisk, contributedToolRequires } from '../addon-host/contributions';
import { MCP_NAMESPACE_SEPARATOR } from '../tool-contract/types';
import { MODEL_SWITCH_QUESTION_TOOL } from './role-model-fallback';
import { createLogger } from '../utils/logger';

const logger = createLogger('ToolPolicy');

export type ToolRiskClass = 'read' | 'write' | 'destructive' | 'exec' | 'network' | 'external' | 'control';

export const TOOL_RISK_CLASSES: readonly ToolRiskClass[] = ['read', 'write', 'destructive', 'exec', 'network', 'external', 'control'];

/** 인자에 따라 등급이 갈리는 도구 — 값이 함수면 인자를 본다. */
type RiskRule = ToolRiskClass | ((args: Record<string, unknown>) => ToolRiskClass);

const FILE_OPS_RISK: Record<string, ToolRiskClass> = { read: 'read', list: 'read', tree: 'read', write: 'write', delete: 'destructive' };
const EDITOR_RISK: Record<string, ToolRiskClass> = { view: 'read', create: 'write', str_replace: 'write', insert: 'write' };

const TOOL_RISK: Readonly<Record<string, RiskRule>> = {
    // 샌드박스 도구
    bash: 'exec',
    python_execute: 'exec',
    skill_run: 'exec',
    browser: 'network',
    file_ops: (args) => FILE_OPS_RISK[String(args.op)] ?? 'write',
    str_replace_editor: (args) => EDITOR_RISK[String(args.command)] ?? 'write',
    grep_code: 'read',
    repo_map: 'read',
    // 작업 공간 이미지 보기(task-sandbox/tools-vision) — 작업 공간을 읽어 사용자·관리자가 배정한 비전 모델로 보낸다(작업 모델과 같은 경계).
    // 내부 전용 작업은 내부 비전 모델로만 보낸다(capability-resolver internalOnly) — 그래서 allowedWhenInternalOnly 도 남긴다.
    analyze_image: 'read',
    vision_ocr: 'read',
    // 과거 작업 검색(agent-task/task-history-tool) — 본인 작업 읽기 전용
    task_history: 'read',
    skill_save: 'write',
    // 사용자 메모리 쓰기(agent-task/memory-save-tool) — 어느 정책·자동승인에서도 묻는다(승인 바닥 memory_write)
    memory_save: 'write',
    // 제어·플래닝·위임 — 부작용 없음
    terminate: 'control',
    ask_human: 'control',
    // 외부 MCP 서버의 사용자 입력 요청(F13.10) — ask_human 과 같은 질문 채널
    mcp_elicit: 'control',
    // 역할 모델 전환 질문(config/role-model-fallback) — 모델에게 주는 도구가 아니라 서버가 ApprovalRegistry.request 로 직접 내는 질문이다.
    // 등급은 승인 카드·요청 이벤트의 riskClass 로만 쓰이고 질문은 정책과 무관하게 묻는다. 표 밖(external)이면 질문이 "외부 도구"로
    // 기록됐고, 모델이 이 이름을 지어 부르면 정책 all 에서 그 호출에 승인 카드가 났다(있지도 않은 도구라 실행은 "없는 도구"로 끝난다).
    [MODEL_SWITCH_QUESTION_TOOL]: 'control',
    plan_create: 'control',
    plan_update: 'control',
    plan_view: 'control',
    delegate: 'control',
    spawn_agents: 'control',
};
/** 등급을 정해 둔 도구의 이름 — 작업 환경의 도구와 내장 도구. 이름만 있고 등급이 없는 도구는 외부 것이다 */
export const REGISTERED_TOOL_NAMES: ReadonlySet<string> = new Set(Object.keys(TOOL_RISK));

/** env 재분류 — 잘못된 JSON·모르는 등급은 무시하고 표를 그대로 쓴다(부팅을 막지 않음). 무시한 것은 경고로 남긴다. */
function loadOverrides(): Record<string, ToolRiskClass> {
    const raw = process.env.TOOL_RISK_OVERRIDES_JSON;
    if (!raw) return {};
    try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        const out: Record<string, ToolRiskClass> = {};
        const ignored: string[] = [];
        for (const [name, cls] of Object.entries(parsed)) {
            if (typeof cls === 'string' && (TOOL_RISK_CLASSES as readonly string[]).includes(cls)) out[name] = cls as ToolRiskClass;
            else ignored.push(name);
        }
        if (ignored.length > 0) logger.warn(`TOOL_RISK_OVERRIDES_JSON: 모르는 등급이라 무시한 도구 — ${ignored.join(', ')}`);
        return out;
    } catch (e) {
        logger.warn(`TOOL_RISK_OVERRIDES_JSON 을 읽지 못해 재분류 없이 진행합니다: ${e instanceof Error ? e.message : String(e)}`);
        return {};
    }
}
const OVERRIDES = loadOverrides();

/** add-on 이 기여한 도구 등급(addon-host/contributions) — 모르는 등급 이름은 버린다. 첫 사용 시 한 번 읽는다. */
let contributedCache: Record<string, ToolRiskClass> | null = null;
function contributedRisk(): Record<string, ToolRiskClass> {
    contributedCache ??= Object.fromEntries(
        Object.entries(contributedToolRisk()).filter(([, v]) => (TOOL_RISK_CLASSES as readonly string[]).includes(v)),
    ) as Record<string, ToolRiskClass>;
    return contributedCache;
}

/** PURE: 도구 호출의 위험 등급. 표 밖 도구는 external. */
export function classifyToolRisk(toolName: string, args: Record<string, unknown> = {}): ToolRiskClass {
    const override = OVERRIDES[toolName];
    if (override) return override;
    const rule = TOOL_RISK[toolName] ?? (contributedRisk()[toolName] as ToolRiskClass | undefined);
    if (!rule) return 'external';
    return typeof rule === 'function' ? rule(args) : rule;
}

/** add-on 이 기여한 "결과를 쓰는 데 필요한 도구"(addon-host/contributions) — 비었거나 문자열 배열이 아닌 값은 버린다(빈 목록이
 *  "모두 막힘"으로 읽히지 않게). 첫 사용 시 한 번 읽는다. */
let requiresCache: ReadonlyMap<string, readonly string[]> | null = null;
function contributedRequires(): ReadonlyMap<string, readonly string[]> {
    requiresCache ??= new Map(Object.entries(contributedToolRequires()).filter(
        (e): e is [string, readonly string[]] => Array.isArray(e[1]) && e[1].length > 0 && e[1].every((n) => typeof n === 'string'),
    ));
    return requiresCache;
}

/**
 * PURE: 이 도구의 결과를 쓰는 데 필요한 도구가 선언돼 있고 그것이 모두 막혔는가 — 그렇다면 이 도구만 남겨 봐야
 * 결과를 받아 놓고 쓸 수 없어 모델이 멈춘다. 판정은 이름으로 한다(지금 도구 세트에 있는지로 보면 상한·노출 규칙으로
 * 빠진 것까지 막힌 것으로 섞인다). 선언이 없는 도구는 false.
 */
export function requiredToolsAllBlocked(toolName: string, isBlocked: (name: string) => boolean): boolean {
    const needs = contributedRequires().get(toolName);
    return needs !== undefined && needs.every(isBlocked);
}

/** PURE: 다시 실행하면 부작용이 겹칠 수 있는 호출인가 — 읽기·제어 등급이 아니면 그렇다(표 밖 도구는 external). */
export function hasSideEffects(toolName: string, args: Record<string, unknown> = {}): boolean {
    const risk = classifyToolRisk(toolName, args);
    return risk !== 'read' && risk !== 'control';
}

/**
 * 승인 정책·task 자동승인과 무관하게 **항상 사람의 응답을 기다리는** 도구 — 질문 자체가 목적이다.
 * approval-gate 의 자동승인 예외·HITL 무응답 강등 제거 대상이 이 집합을 쓴다(F13.10 에서 mcp_elicit 추가).
 * `model_switch` 는 모델에게 주는 도구가 아니라 역할 모델 전환 질문(config/role-model-fallback)이다 — 주차·재개 규칙을 질문과 같이 받는다.
 * 웹 `lib/hitl-question.ts` 의 HITL_QUESTION_TOOLS 와 짝.
 */
export const HITL_ALWAYS_WAIT_TOOLS: ReadonlySet<string> = new Set(['ask_human', 'mcp_elicit', MODEL_SWITCH_QUESTION_TOOL]);

/**
 * 답이 없으면 플래그(`AGENT_TASK_HITL_PARK_ON_TIMEOUT`)와 관계없이 **주차하는** 질문 — 만료로 끝내지 않고 주차 상한
 * (`AGENT_TASK_HITL_PARK_MAX_MS`)까지 답을 기다린다. 역할 모델 전환 질문은 답이 없다고 멈추거나 바꾸면 안 된다
 * (사용자 결정 2026-12-18: 기존 주차 상한까지 기다리고 절대 자동 전환하지 않는다). HITL_ALWAYS_WAIT_TOOLS 의 부분집합.
 */
export const HITL_PARK_ALWAYS_TOOLS: ReadonlySet<string> = new Set([MODEL_SWITCH_QUESTION_TOOL]);

/** add-on 이 선언한 "인자를 외부 서버로 보내는" 도구(addon-host/contributions thirdPartyTools). 첫 사용 시 한 번 읽는다. */
let thirdPartyCache: ReadonlySet<string> | null = null;
function contributedThirdParty(): ReadonlySet<string> {
    thirdPartyCache ??= new Set(contributedThirdPartyTools());
    return thirdPartyCache;
}

/** PURE: 외부 MCP 서버가 낸 도구 이름(`server::tool` 꼴, tool-router 와 같은 판정)인가 — 범용 실행기는 들지 않는다. */
export function isMcpServerToolName(toolName: string): boolean {
    return toolName.includes(MCP_NAMESPACE_SEPARATOR);
}

/**
 * 외부 MCP 도구의 별칭 꼴(`mcp__<서버>__<도구>` — 외부 스킬 본문의 표기). 도구 루프가 판정 전에 실제 이름으로 바꾸지만
 * (tool-contract/canonical-tool-name), 바꾸지 못한 별칭도 실행 단계에서 풀릴 수 있어 판정은 외부 도구로 본다.
 */
const MCP_TOOL_ALIAS_NAME = /^mcp__.+__./;

/**
 * PURE: 모델이 고른 인자를 외부 MCP 서버로 보내는 호출인가 — 이름이 `server::tool` 꼴(isMcpServerToolName)이나 그 별칭 꼴이거나,
 * add-on 이 그렇다고 선언한 메타 도구(범용 실행기·리소스 읽기·프롬프트 가져오기)다. 메타 도구는 인자와 무관하게 true —
 * 인자를 모르는 도구 선별(stripApprovalGatedTools 의 `{}` 판정)에서도 걸러지게. args 는 호출 판정 경로의 계약을 맞추려 받는다.
 */
export function isThirdPartyTool(toolName: string, _args: Record<string, unknown> = {}): boolean {
    return isMcpServerToolName(toolName) || MCP_TOOL_ALIAS_NAME.test(toolName) || contributedThirdParty().has(toolName);
}

/** PURE: 이 도구의 결과가 대화를 오염시키는가(W3 S3) — 외부 내용을 들여오는 등급(external·network)이거나 외부 MCP 도구.
 *  채팅 도구 루프와 채팅 서브에이전트(위임 경계, #1469)가 같은 판정을 쓴다. */
export function bringsExternalContent(name: string, args: Record<string, unknown>): boolean {
    const risk = classifyToolRisk(name, args);
    return risk === 'external' || risk === 'network' || isThirdPartyTool(name, args);
}

/** high-risk 정책이 승인으로 올리는 등급. */
const HIGH_RISK_CLASSES: ReadonlySet<ToolRiskClass> = new Set(['exec', 'network', 'destructive']);

/**
 * PURE: 정책 × 등급 → 승인 필요 여부.
 * sensitiveWrite: 자격증명 파일을 바꾸는 호출(approval-gate 가 경로로 판정) — high-risk 에서도 승인.
 * thirdParty: 외부 MCP 서버 도구(isThirdPartyTool) — high-risk 에서도 승인.
 */
export function policyRequiresApproval(policy: TaskSandboxApprovalPolicy, risk: ToolRiskClass, sensitiveWrite = false, thirdParty = false): boolean {
    if (policy === 'none' || risk === 'control') return false;
    if (policy === 'all') return true;
    return HIGH_RISK_CLASSES.has(risk) || sensitiveWrite || thirdParty;
}
