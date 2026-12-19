/**
 * 웹 승인 힌트(apps/web/messages/*.json) ↔ 실제 승인 판정(config/tool-policy·approval-gate·approval-floor).
 * - 작성기 승인 방식 힌트(composer.approvalMode.*Hint) — 2026-12-20: "자동"(high-risk) 힌트가 셸/파이썬/브라우저/삭제만 말해,
 *   외부 MCP 도구의 승인 카드가 결함처럼 읽혔다.
 * - "이 작업 자동 승인" 힌트 세 자리(chat.approvals·agentTasks·approvals.tasks 의 autoApproveHint) — 2026-12-20: 자동 승인 중에도
 *   묻는 것 가운데 메모리 저장·허용 목록 밖 사이트 쓰기·PC 파일 업로드가 빠져 있었다.
 * 힌트가 가리키는 대상마다 언어별 낱말 하나를 두고 "판정이 그 대상을 묻는가(막는가)" 와 "힌트에 그 낱말이 있는가" 가 같은지 본다 —
 * 판정을 바꾸면 힌트를 고치라고 깨지고, 판정에 없는 대상을 힌트에 적어도 깨진다.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import type { BrowserSitePlan } from '@openmake/config';
import { TOOL_RISK_CLASSES, policyRequiresApproval, HITL_ALWAYS_WAIT_TOOLS } from '../../config/tool-policy';
import { APPROVAL_FLOOR_KINDS, type ApprovalFloorKind } from '../../config/agent-task-approval';
import { MEMORY_SAVE_TOOL_NAME } from '../../config/agent-task-skill-memory';
import type { TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import { ApprovalRegistry, requiresApproval } from '../../services/task-sandbox/approval-gate';
import { approvalFloorReason, floorDeniedUnderPolicy } from '../../services/task-sandbox/approval-floor';
import { withSitePlan } from '../../services/task-sandbox/browser-site-approval';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
type Locale = typeof LOCALES[number];
interface ApprovalModeHints { manualHint: string; autoHint: string; skipHint: string }
interface AutoApproveHint { autoApproveHint: string }
interface Messages {
    composer: { approvalMode: ApprovalModeHints };
    chat: { approvals: AutoApproveHint };
    agentTasks: AutoApproveHint;
    approvals: { tasks: AutoApproveHint };
}
const messages = (locale: Locale): Messages =>
    JSON.parse(readFileSync(join(__dirname, '../../../../web/messages', `${locale}.json`), 'utf8')) as Messages;
const hints = (locale: Locale): ApprovalModeHints => messages(locale).composer.approvalMode;

/** 힌트가 대상을 가리키는 낱말 — 언어마다 하나. */
type Words = Record<Locale, string>;
const WORDS = {
    exec: { ko: '셸', en: 'shell', ja: 'シェル', zh: 'shell', de: 'Shell' },
    network: { ko: '브라우저', en: 'browser', ja: 'ブラウザ', zh: '浏览器', de: 'Browser' },
    destructive: { ko: '삭제', en: 'delete', ja: '削除', zh: '删除', de: 'Löschen' },
    mcp: { ko: 'MCP', en: 'MCP', ja: 'MCP', zh: 'MCP', de: 'MCP' },
    credential: { ko: '자격증명', en: 'credential', ja: '認証情報', zh: '凭据', de: 'Zugangsdaten' },
    instruction: { ko: '지시', en: 'instruction', ja: '指示', zh: '指令', de: 'Anweisung' },
    control: { ko: '제어', en: 'control', ja: '制御', zh: '控制', de: 'Steuerung' },
} satisfies Record<string, Words>;
type Target = Exclude<keyof typeof WORDS, 'control'>;

type Calls = ReadonlyArray<readonly [string, Record<string, unknown>]>;
/** 대상마다 대표 호출 — 한 대상 안의 호출은 판정이 같아야 낱말 하나로 말할 수 있다. */
const CALLS: Record<Target, Calls> = {
    exec: [['bash', {}], ['python_execute', {}], ['skill_run', {}]],
    network: [['browser', {}]],
    destructive: [['file_ops', { op: 'delete', path: 'notes.txt' }]],
    mcp: [['notion::create_page', {}], ['mcp_call', { server: 's', tool: 't' }]],
    credential: [['file_ops', { op: 'write', path: '.env' }], ['str_replace_editor', { command: 'create', path: 'keys/id_rsa' }]],
    instruction: [['file_ops', { op: 'write', path: 'AGENTS.md' }], ['str_replace_editor', { command: 'str_replace', path: 'CLAUDE.md' }]],
};
const TARGETS = Object.keys(CALLS) as Target[];

/** 대상의 판정 — 대상 안 호출이 서로 다르면 낱말 하나로 말할 수 없으니 그 자체로 실패다. */
function verdict(target: string, calls: Calls, judge: (tool: string, args: Record<string, unknown>) => boolean): boolean {
    const verdicts = calls.map(([tool, args]) => judge(tool, args));
    expect({ target, verdicts }).toEqual({ target, verdicts: verdicts.map(() => verdicts[0]) });
    return verdicts[0];
}

/** 언어마다 { 대상: 힌트에 낱말이 있는가 } — 기대값(판정)과 한 번에 비교해 어긋난 언어·대상이 diff 로 보이게. */
function mentions<K extends string>(text: (l: Locale) => string, words: Record<K, Words>, targets: readonly K[]): Record<Locale, Record<string, boolean>> {
    return Object.fromEntries(LOCALES.map((l) => [l, Object.fromEntries(targets.map((t) => [t, text(l).includes(words[t][l])]))])) as Record<Locale, Record<string, boolean>>;
}
const forAllLocales = (expected: Record<string, boolean>): Record<Locale, Record<string, boolean>> =>
    Object.fromEntries(LOCALES.map((l) => [l, expected])) as Record<Locale, Record<string, boolean>>;

describe('승인 방식 힌트 ↔ 승인 판정', () => {
    it('"자동"(high-risk) 힌트는 판정이 묻는 대상을 모두, 그리고 그것만 말한다', () => {
        const expected = Object.fromEntries(TARGETS.map((t) => [t, verdict(t, CALLS[t], (tool, args) => requiresApproval('high-risk', tool, args))]));
        expect(mentions((l) => hints(l).autoHint, WORDS, TARGETS)).toEqual(forAllLocales(expected));
    });

    it('"자동" 힌트가 예시로 드는 등급(셸·브라우저·삭제) 밖의 등급은 high-risk 가 묻지 않는다 — 등급을 더하면 힌트와 WORDS 를 함께 고친다', () => {
        expect(TOOL_RISK_CLASSES.filter((c) => policyRequiresApproval('high-risk', c))).toEqual(['destructive', 'exec', 'network']);
        // 힌트에 없는 일반 호출 — 웹 검색 같은 내장 외부 도구·보통 파일 쓰기·읽기는 묻지 않는다
        expect(requiresApproval('high-risk', 'web_search', { query: 'x' })).toBe(false);
        expect(requiresApproval('high-risk', 'file_ops', { op: 'write', path: 'src/app.ts' })).toBe(false);
        expect(requiresApproval('high-risk', 'file_ops', { op: 'read', path: 'src/app.ts' })).toBe(false);
    });

    it('"건너뜀"(none) 힌트는 판정이 막는 대상을 모두, 그리고 그것만 말한다 — 나머지는 묻지 않고 실행한다', () => {
        const blocked = Object.fromEntries(TARGETS.map((t) => [t, verdict(t, CALLS[t], (tool, args) => floorDeniedUnderPolicy('none', tool, args) !== null)]));
        expect(mentions((l) => hints(l).skipHint, WORDS, TARGETS)).toEqual(forAllLocales(blocked));
        for (const t of TARGETS.filter((x) => !blocked[x])) {
            expect({ target: t, asks: verdict(t, CALLS[t], (tool, args) => requiresApproval('none', tool, args)) }).toEqual({ target: t, asks: false });
        }
    });

    it('"수동"(all) 힌트는 제어 도구(계획·종료)를 묻지 않는다는 판정과 맞는다', () => {
        const controlSkipped = !requiresApproval('all', 'plan_create', {}) && !requiresApproval('all', 'terminate', {});
        expect(requiresApproval('all', 'file_ops', { op: 'read', path: 'src/app.ts' })).toBe(true);
        expect(mentions((l) => hints(l).manualHint, WORDS, ['control'])).toEqual(forAllLocales({ control: controlSkipped }));
    });
});

/** "이 작업 자동 승인" 힌트 세 자리(채팅 승인 카드·작업 상세 승인·승인함) — 같은 뜻을 말해야 한다. */
const AUTO_APPROVE_HINTS: Record<string, (m: Messages) => string> = {
    'chat.approvals': (m) => m.chat.approvals.autoApproveHint,
    agentTasks: (m) => m.agentTasks.autoApproveHint,
    'approvals.tasks': (m) => m.approvals.tasks.autoApproveHint,
};

/** 자동 승인 힌트의 낱말 — 질문과 바닥 종류마다 하나. 셸·브라우저·삭제는 자동 승인이 통과시키므로 힌트에 없어야 한다. */
const AUTO_APPROVE_WORDS = {
    question: { ko: '질문', en: 'question', ja: '質問', zh: '提问', de: 'Frage' },
    credential: WORDS.credential,
    instruction: WORDS.instruction,
    mcp: WORDS.mcp,
    memory: { ko: '메모리', en: 'memory', ja: 'メモリ', zh: '记忆', de: 'Erinnerungen' },
    siteWrite: { ko: '허용 목록', en: 'allowlist', ja: '許可リスト', zh: '允许列表', de: 'Zulassungsliste' },
    siteUpload: { ko: 'PC 파일', en: 'upload', ja: 'アップロード', zh: '上传', de: 'Hochladen' },
    exec: WORDS.exec,
    network: WORDS.network,
    destructive: WORDS.destructive,
} satisfies Record<string, Words>;
type AutoApproveTarget = keyof typeof AUTO_APPROVE_WORDS;

/** 바닥 종류 → 힌트 낱말. 종류가 늘면 타입(tsc)과 아래 완전성 시험이 깨진다 — 이 표와 힌트 세 자리를 함께 고친다. */
const FLOOR_TARGET: Record<ApprovalFloorKind, AutoApproveTarget> = {
    credential_write: 'credential',
    instruction_write: 'instruction',
    third_party_tool: 'mcp',
    memory_write: 'memory',
    site_write: 'siteWrite',
    site_upload: 'siteUpload',
};

/** 로컬 브라우저 호출의 승인 판정용 인자 — 런타임처럼 서버가 계산한 사이트 계획을 싣는다(runtime.ts 의 withSitePlan). */
const siteCall = (plan: Partial<BrowserSitePlan>): Record<string, unknown> =>
    withSitePlan({ actions: [{ type: 'click', selector: '#send' }] }, { blocked: [], offListWrites: [], uploads: [], ...plan });

const AUTO_APPROVE_CALLS: Record<AutoApproveTarget, Calls> = {
    // 질문 채널 전부 — 에이전트 질문(ask_human)·외부 MCP 서버의 입력 요청·역할 모델 전환 질문
    question: [...HITL_ALWAYS_WAIT_TOOLS].map((tool) => [tool, {}] as const),
    credential: CALLS.credential,
    instruction: CALLS.instruction,
    mcp: CALLS.mcp,
    memory: [[MEMORY_SAVE_TOOL_NAME, { content: '선호하는 보고서 형식' }]],
    siteWrite: [['browser', siteCall({ offListWrites: [{ index: 0, type: 'click', host: 'example.com', detail: '#send' }] })]],
    siteUpload: [['browser', siteCall({ uploads: [{ index: 0, host: 'example.com', files: ['report.pdf'] }] })]],
    exec: CALLS.exec,
    network: CALLS.network,
    destructive: CALLS.destructive,
};
const AUTO_APPROVE_TARGETS = Object.keys(AUTO_APPROVE_WORDS) as AutoApproveTarget[];

const AUTO_TASK = 'task-auto-approve-hint';
const registry = new ApprovalRegistry();
registry.setAutoApprove(AUTO_TASK, true);
/** 자동 승인 중에도 묻는가 — 게이트에 오르는 호출(질문 도구는 정책과 무관하게 늘 묻는 채널)이 자동 승인으로 통과하지 못하면 묻는다. */
const asksUnderAutoApprove = (policy: TaskSandboxApprovalPolicy) => (tool: string, args: Record<string, unknown>): boolean =>
    (HITL_ALWAYS_WAIT_TOOLS.has(tool) || requiresApproval(policy, tool, args)) && !registry.autoApproves(AUTO_TASK, tool, args);

describe('"이 작업 자동 승인" 힌트 ↔ 자동 승인 판정', () => {
    it.each(['high-risk', 'all'] as const)('정책 %s: 세 자리 힌트는 자동 승인 중에도 묻는 대상을 모두, 그리고 그것만 말한다', (policy) => {
        const expected = Object.fromEntries(AUTO_APPROVE_TARGETS.map((t) => [t, verdict(t, AUTO_APPROVE_CALLS[t], asksUnderAutoApprove(policy))]));
        for (const [place, pick] of Object.entries(AUTO_APPROVE_HINTS)) {
            expect({ place, mentions: mentions((l) => pick(messages(l)), AUTO_APPROVE_WORDS, AUTO_APPROVE_TARGETS) })
                .toEqual({ place, mentions: forAllLocales(expected) });
        }
    });

    it('바닥 종류마다 힌트 낱말이 있다 — 바닥 종류가 늘면 FLOOR_TARGET 과 힌트 세 자리를 함께 고친다', () => {
        expect(Object.keys(FLOOR_TARGET).sort()).toEqual([...APPROVAL_FLOOR_KINDS, 'site_upload'].sort());
        for (const [kind, target] of Object.entries(FLOOR_TARGET)) {
            const calls = AUTO_APPROVE_CALLS[target];
            expect({ kind, floors: calls.map(([tool, args]) => approvalFloorReason(tool, args)) }).toEqual({ kind, floors: calls.map(() => kind) });
        }
    });
});
