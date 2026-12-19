/**
 * 작성기 승인 방식 힌트(apps/web/messages/*.json composer.approvalMode.*Hint) ↔ 실제 승인 판정(config/tool-policy·approval-gate·approval-floor).
 * 2026-12-20: "자동"(high-risk) 힌트가 셸/파이썬/브라우저/삭제만 말해, 외부 MCP 도구의 승인 카드가 결함처럼 읽혔다.
 * 힌트가 가리키는 대상마다 언어별 낱말 하나를 두고 "판정이 그 대상을 묻는가(막는가)" 와 "힌트에 그 낱말이 있는가" 가 같은지 본다 —
 * 판정을 바꾸면 힌트를 고치라고 깨지고, 판정에 없는 대상을 힌트에 적어도 깨진다.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { TOOL_RISK_CLASSES, policyRequiresApproval } from '../../config/tool-policy';
import { requiresApproval } from '../../services/task-sandbox/approval-gate';
import { floorDeniedUnderPolicy } from '../../services/task-sandbox/approval-floor';

const LOCALES = ['ko', 'en', 'ja', 'zh', 'de'] as const;
type Locale = typeof LOCALES[number];
interface ApprovalModeHints { manualHint: string; autoHint: string; skipHint: string }
const hints = (locale: Locale): ApprovalModeHints =>
    (JSON.parse(readFileSync(join(__dirname, '../../../../web/messages', `${locale}.json`), 'utf8')) as { composer: { approvalMode: ApprovalModeHints } })
        .composer.approvalMode;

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

/** 대상마다 대표 호출 — 한 대상 안의 호출은 판정이 같아야 낱말 하나로 말할 수 있다. */
const CALLS: Record<Target, ReadonlyArray<readonly [string, Record<string, unknown>]>> = {
    exec: [['bash', {}], ['python_execute', {}], ['skill_run', {}]],
    network: [['browser', {}]],
    destructive: [['file_ops', { op: 'delete', path: 'notes.txt' }]],
    mcp: [['notion::create_page', {}], ['mcp_call', { server: 's', tool: 't' }]],
    credential: [['file_ops', { op: 'write', path: '.env' }], ['str_replace_editor', { command: 'create', path: 'keys/id_rsa' }]],
    instruction: [['file_ops', { op: 'write', path: 'AGENTS.md' }], ['str_replace_editor', { command: 'str_replace', path: 'CLAUDE.md' }]],
};
const TARGETS = Object.keys(CALLS) as Target[];

/** 대상의 판정 — 대상 안 호출이 서로 다르면 낱말 하나로 말할 수 없으니 그 자체로 실패다. */
function verdict(target: Target, judge: (tool: string, args: Record<string, unknown>) => boolean): boolean {
    const verdicts = CALLS[target].map(([tool, args]) => judge(tool, args));
    expect({ target, verdicts }).toEqual({ target, verdicts: verdicts.map(() => verdicts[0]) });
    return verdicts[0];
}

/** 언어마다 { 대상: 힌트에 낱말이 있는가 } — 기대값(판정)과 한 번에 비교해 어긋난 언어·대상이 diff 로 보이게. */
function mentions(pick: (h: ApprovalModeHints) => string, targets: readonly (keyof typeof WORDS)[]): Record<Locale, Record<string, boolean>> {
    return Object.fromEntries(LOCALES.map((l) => [l, Object.fromEntries(targets.map((t) => [t, pick(hints(l)).includes(WORDS[t][l])]))])) as Record<Locale, Record<string, boolean>>;
}
const forAllLocales = (expected: Record<string, boolean>): Record<Locale, Record<string, boolean>> =>
    Object.fromEntries(LOCALES.map((l) => [l, expected])) as Record<Locale, Record<string, boolean>>;

describe('승인 방식 힌트 ↔ 승인 판정', () => {
    it('"자동"(high-risk) 힌트는 판정이 묻는 대상을 모두, 그리고 그것만 말한다', () => {
        const expected = Object.fromEntries(TARGETS.map((t) => [t, verdict(t, (tool, args) => requiresApproval('high-risk', tool, args))]));
        expect(mentions((h) => h.autoHint, TARGETS)).toEqual(forAllLocales(expected));
    });

    it('"자동" 힌트가 예시로 드는 등급(셸·브라우저·삭제) 밖의 등급은 high-risk 가 묻지 않는다 — 등급을 더하면 힌트와 WORDS 를 함께 고친다', () => {
        expect(TOOL_RISK_CLASSES.filter((c) => policyRequiresApproval('high-risk', c))).toEqual(['destructive', 'exec', 'network']);
        // 힌트에 없는 일반 호출 — 웹 검색 같은 내장 외부 도구·보통 파일 쓰기·읽기는 묻지 않는다
        expect(requiresApproval('high-risk', 'web_search', { query: 'x' })).toBe(false);
        expect(requiresApproval('high-risk', 'file_ops', { op: 'write', path: 'src/app.ts' })).toBe(false);
        expect(requiresApproval('high-risk', 'file_ops', { op: 'read', path: 'src/app.ts' })).toBe(false);
    });

    it('"건너뜀"(none) 힌트는 판정이 막는 대상을 모두, 그리고 그것만 말한다 — 나머지는 묻지 않고 실행한다', () => {
        const blocked = Object.fromEntries(TARGETS.map((t) => [t, verdict(t, (tool, args) => floorDeniedUnderPolicy('none', tool, args) !== null)]));
        expect(mentions((h) => h.skipHint, TARGETS)).toEqual(forAllLocales(blocked));
        for (const t of TARGETS.filter((x) => !blocked[x])) {
            expect({ target: t, asks: verdict(t, (tool, args) => requiresApproval('none', tool, args)) }).toEqual({ target: t, asks: false });
        }
    });

    it('"수동"(all) 힌트는 제어 도구(계획·종료)를 묻지 않는다는 판정과 맞는다', () => {
        const controlSkipped = !requiresApproval('all', 'plan_create', {}) && !requiresApproval('all', 'terminate', {});
        expect(requiresApproval('all', 'file_ops', { op: 'read', path: 'src/app.ts' })).toBe(true);
        expect(mentions((h) => h.manualHint, ['control'])).toEqual(forAllLocales({ control: controlSkipped }));
    });
});
