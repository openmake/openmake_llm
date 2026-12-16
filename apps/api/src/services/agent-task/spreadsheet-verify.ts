/**
 * 엑셀 결과 검증 — 완료 관문(finalize)의 산출물 검증·테스트 게이트 뒤, goal judge 앞에서 돈다.
 *
 * openpyxl 로 만든 .xlsx 에는 수식의 계산값이 없다. 모델은 수식 글자만 보고 "엑셀에서 열면 같은 값" 이라고 했고, 판정 모델도
 * 틀린 것을 볼 수 없었다(v1.185.4 운영 — 합계 수식이 전표의 첫 품목만 더해 열면 1,522,500 인데 답변은 4,439,000, 빈 칸 48개를
 * "병합 셀" 이라고 했지만 병합 범위 0개, judge 는 achieved). 그래서 작업 공간의 .xlsx 를 계산 엔진(LibreOffice Calc)으로 다시
 * 계산한 임시 사본에서 읽는다 — 수식 오류 칸, 수식 계산값(이름표와 함께), 시트별 줄 수·열별 빈 칸·병합 범위 수.
 *
 * 되돌려 보내기(게이트 `spreadsheet`, 수정 기회 SPREADSHEET_VERIFY.MAX_RETRIES): 새 수식 오류 칸이 있거나, 답변에 적은 큰 숫자가
 * 계산된 칸 값 어디에도 없을 때. 되돌려 보낸 뒤에도 남으면 실패시키지 않는다(정당한 경우가 있다) — inconclusive 로 남기고 judge 가
 * 계산 요약을 보고 정한다. 문제가 없으면 추가 턴·추가 LLM 호출이 없다.
 *
 * 서버 샌드박스에서만 돈다(로컬 실행기의 작업 공간은 사용자 폴더다). 엔진이 없는 이미지·시간 초과·깨진 파일은 not_run/inconclusive
 * 로 넘어간다(fail-open). 절대 throw 하지 않는다. 파일 이름·칸 내용은 셸에 끼우지 않는다 — 스크립트가 작업 공간을 직접 훑고,
 * 서버는 숫자·설정만 base64 로 넘긴다(spreadsheet-verify-script).
 *
 * @module services/agent-task/spreadsheet-verify
 */
import { SPREADSHEET_VERIFY, SPREADSHEET_ANSWER_NUMBERS } from '../../config/agent-task-spreadsheet-verify';
import { TASK_UPLOAD_DIR } from '../../config/task-sandbox';
import { WORKSPACE_LIST_MAX_FILES } from '../task-sandbox/sandbox-workspace-fs';
import {
    getSpreadsheetStepLine, wrapSpreadsheetSummary, SPREADSHEET_SUMMARY_TEXT as T,
} from '../../prompts/agent-task-spreadsheet';
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { createLogger } from '../../utils/logger';
import { SPREADSHEET_VERIFY_MARKER, SPREADSHEET_VERIFY_SCRIPT } from './spreadsheet-verify-script';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { VerificationStatus } from './verification-status';

const logger = createLogger('AgentTaskSpreadsheetVerify');

/** 답변에서 뽑은 숫자 — text 는 답변에 적힌 그대로, values 는 대조할 값(배수 단위가 붙으면 곱한 값도). */
export interface AnswerNumber { text: string; values: number[]; decimals: number }

/** 컨테이너 스크립트가 돌려주는 파일 하나의 결과(spreadsheet-verify-script). 모양은 믿지 않고 읽을 때 다시 확인한다. */
interface SheetInfo { name: unknown; rows: unknown; formulas: unknown; merged: unknown; blanks?: unknown; blankColumns?: unknown }
interface CellInfo { sheet: unknown; cell: unknown; value: unknown; label?: unknown; header?: unknown; formula?: unknown; preexisting?: unknown }
interface FileInfo {
    path: unknown; status?: unknown; sheets?: SheetInfo[]; errors?: CellInfo[]; errorCount?: unknown; values?: CellInfo[]; truncated?: unknown;
}
export interface SpreadsheetReport {
    engine: boolean; reason?: string; files?: FileInfo[]; skipped?: Array<{ path: unknown; reason: unknown }>;
    walkCapped?: boolean; missing?: unknown[]; timedOut?: boolean; error?: string; elapsedMs?: number;
}

export interface SpreadsheetCheck {
    /** 엔진이 파일을 하나라도 다시 계산해 요약을 만들었다 — 판정 입력·스텝 기록 대상. */
    ran: boolean;
    /** 문제가 없을 때의 검증 상태 — 전부 읽었으면 passed, 일부를 못 읽었으면 inconclusive, 엔진 없음·대상 없음은 not_run. */
    status: VerificationStatus;
    /** 되돌려 보낼 문제가 있다(새 수식 오류 칸 또는 답변 숫자 불일치). */
    hasIssues: boolean;
    errorCells: number;
    missingNumbers: string[];
    /** 데이터 블록(<spreadsheet_check>) — 되돌려 보내는 안내와 판정 입력에 싣는다. */
    summary: string;
    stepLine: string;
    stepNumber: number;
}

const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const escapeRe = (s: string): string => s.replace(ESCAPE_RE, '\\$&');
const byLengthDesc = (a: string, b: string): number => b.length - a.length;
const MULTIPLIER_RE = new RegExp(`^\\s?(${Object.keys(SPREADSHEET_ANSWER_NUMBERS.MULTIPLIERS).sort(byLengthDesc).map(escapeRe).join('|')})`);
const UNIT_RE = new RegExp(`^\\s?(?:${[...SPREADSHEET_ANSWER_NUMBERS.UNITS].sort(byLengthDesc).map(escapeRe).join('|')})(?![A-Za-z])`);

function decimalsOf(s: string): number {
    const dot = s.indexOf('.');
    return dot < 0 ? 0 : Math.min(SPREADSHEET_ANSWER_NUMBERS.MAX_DECIMALS, s.length - dot - 1);
}

const roundTo = (v: number, d: number): number => Number(Math.abs(v).toFixed(d));

/**
 * PURE: 답변의 큰 숫자(config SPREADSHEET_ANSWER_NUMBERS) — 쉼표 묶음, 통화가 앞에 붙은 4자리 이상, 통화·수량 단위가 뒤에 붙은
 * 4자리 이상. 날짜·전화번호·연도·쉼표 없는 식별 번호는 뽑지 않는다. 목표(goal)에 이미 있는 값은 사용자가 준 숫자라 뺀다.
 */
export function extractAnswerNumbers(answer: string, goal = ''): AnswerNumber[] {
    const R = SPREADSHEET_ANSWER_NUMBERS;
    const out = new Map<string, AnswerNumber>();
    const add = (raw: string, end: number): void => {
        const value = Number(raw.replace(/,/g, ''));
        if (!Number.isFinite(value) || value === 0) return;
        const mult = MULTIPLIER_RE.exec(answer.slice(end));
        const factor = mult ? R.MULTIPLIERS[mult[1]] : undefined;
        const decimals = decimalsOf(raw);
        const key = `${roundTo(value, decimals)}|${factor ?? 1}`;
        if (out.has(key)) return;
        out.set(key, { text: raw, decimals, values: factor ? [value, value * factor] : [value] });
    };
    for (const m of answer.matchAll(R.GROUPED)) add(m[0], m.index + m[0].length);
    for (const m of answer.matchAll(R.CURRENCY_PREFIXED)) add(m[1], m.index + m[0].length);
    for (const m of answer.matchAll(R.UNIT_SUFFIXED)) {
        const end = m.index + m[0].length;
        const rest = answer.slice(end);
        const mult = MULTIPLIER_RE.exec(rest);
        if (UNIT_RE.test(mult ? rest.slice(mult[0].length) : rest)) add(m[1], end);
    }
    const goalValues = new Set<number>();
    for (const m of goal.matchAll(R.GOAL_NUMBERS)) {
        const v = Number(m[0].replace(/,/g, ''));
        if (Number.isFinite(v)) goalValues.add(Math.abs(v));
    }
    return [...out.values()]
        .filter((n) => !n.values.some((v) => goalValues.has(roundTo(v, n.decimals))))
        .slice(0, SPREADSHEET_VERIFY.MAX_ANSWER_NUMBERS);
}

/** PURE: 컨테이너에서 돌릴 명령 — 스크립트와 설정을 base64 로(셸 안전 글자만) 넘긴다. 파일 이름은 들어가지 않는다. */
export function buildSpreadsheetVerifyCommand(numbers: readonly AnswerNumber[], root = '/workspace'): string {
    const cfg = {
        root,
        engine: SPREADSHEET_VERIFY.ENGINE_COMMAND,
        excludeDirs: [TASK_UPLOAD_DIR],
        uploadsDir: TASK_UPLOAD_DIR,
        maxFiles: SPREADSHEET_VERIFY.MAX_FILES,
        maxBytes: SPREADSHEET_VERIFY.MAX_FILE_BYTES,
        timeoutSec: SPREADSHEET_VERIFY.TIMEOUT_MS / 1000,
        maxWalk: SPREADSHEET_VERIFY.MAX_WALK_ENTRIES,
        maxValues: SPREADSHEET_VERIFY.MAX_VALUE_CELLS,
        maxErrors: SPREADSHEET_VERIFY.MAX_ERROR_CELLS,
        maxSheets: SPREADSHEET_VERIFY.MAX_SHEETS,
        maxBlankColumns: SPREADSHEET_VERIFY.MAX_BLANK_COLUMNS,
        maxScan: SPREADSHEET_VERIFY.MAX_SCAN_CELLS,
        cellChars: SPREADSHEET_VERIFY.CELL_TEXT_MAX_CHARS,
        formulaChars: SPREADSHEET_VERIFY.FORMULA_TEXT_MAX_CHARS,
        labelScan: SPREADSHEET_VERIFY.LABEL_SCAN_CELLS,
        totalLabels: SPREADSHEET_VERIFY.TOTAL_LABELS,
        errorValues: SPREADSHEET_VERIFY.ERROR_VALUES,
        errorPrefixes: SPREADSHEET_VERIFY.ERROR_PREFIXES,
        maxDecimals: SPREADSHEET_ANSWER_NUMBERS.MAX_DECIMALS,
        numbers: numbers.map((n) => ({ values: n.values, decimals: n.decimals })),
    };
    const script = Buffer.from(SPREADSHEET_VERIFY_SCRIPT, 'utf8').toString('base64');
    const conf = Buffer.from(JSON.stringify(cfg), 'utf8').toString('base64');
    return `python3 -c 'import base64,sys;s=sys.argv.pop(1);exec(compile(base64.b64decode(s),"omk-sheetcheck","exec"))' ${script} ${conf}`;
}

/** PURE: 스크립트 출력에서 표식 줄의 JSON. 없거나 깨졌으면 null. */
export function parseSpreadsheetReport(stdout: string): SpreadsheetReport | null {
    const line = stdout.split('\n').reverse().find((l) => l.startsWith(SPREADSHEET_VERIFY_MARKER));
    if (!line) return null;
    try {
        const o = JSON.parse(line.slice(SPREADSHEET_VERIFY_MARKER.length)) as unknown;
        if (!o || typeof o !== 'object' || typeof (o as { engine?: unknown }).engine !== 'boolean') return null;
        return o as SpreadsheetReport;
    } catch {
        return null;
    }
}

/** 데이터 문자열 — 따옴표 JSON(줄바꿈·따옴표 이스케이프), `<` 는 < 로 바꿔 태그를 닫지 못하게. */
function q(v: unknown, cap: number = SPREADSHEET_VERIFY.CELL_TEXT_MAX_CHARS * 2): string {
    return JSON.stringify(String(v ?? '').slice(0, cap)).replace(/</g, '\\u003c');
}
const int = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.trunc(v) : 0);
function fmtValue(v: unknown): string {
    if (typeof v === 'number' && Number.isFinite(v)) return v.toLocaleString('en-US', { maximumFractionDigits: 6 });
    if (typeof v === 'boolean') return String(v).toUpperCase();
    if (v === null || v === undefined) return '(빈 값)';
    return q(v);
}
const cellRef = (c: CellInfo): string => `${q(c.sheet)}!${String(c.cell ?? '').replace(/[^A-Z0-9]/g, '')}`;
const formulaOf = (c: CellInfo): string => (c.formula ? q(c.formula, SPREADSHEET_VERIFY.FORMULA_TEXT_MAX_CHARS + 4) : '');
const isOk = (f: FileInfo): boolean => f.status === 'ok';

function fileLines(f: FileInfo): string[] {
    if (!isOk(f)) return [T.fileFailed(q(f.path), T.failReason[String(f.status)] ?? String(f.status ?? '?').slice(0, 40))];
    const lines = [T.fileOk(q(f.path))];
    for (const s of f.sheets ?? []) {
        lines.push(T.sheet(q(s.name), int(s.rows), int(s.formulas), int(s.merged)));
        const blanks = Array.isArray(s.blanks) ? s.blanks as Array<Record<string, unknown>> : [];
        if (blanks.length > 0) {
            const cols = blanks.map((b) => T.blankColumn(String(b.col ?? '').replace(/[^A-Z]/g, ''), b.header ? q(b.header) : null, int(b.count), int(b.from), int(b.to)));
            lines.push(T.blanks(cols.join(', '), Math.max(0, int(s.blankColumns) - blanks.length)));
        }
    }
    if (f.truncated) lines.push(T.sheetsTruncated);
    const errors = f.errors ?? [];
    if (int(f.errorCount) > 0) {
        lines.push(T.errorsHeader(int(f.errorCount)));
        for (const e of errors) lines.push(T.error(cellRef(e), q(e.value), formulaOf(e), e.preexisting === true));
    }
    const values = f.values ?? [];
    if (values.length > 0) {
        lines.push(T.valuesHeader);
        for (const v of values) lines.push(T.value(cellRef(v), fmtValue(v.value), v.label ? q(v.label) : null, v.header ? q(v.header) : null, formulaOf(v)));
    }
    return lines;
}

/** PURE: 요약 블록 — 문제(답변 숫자 불일치·건너뛴 파일)를 먼저, 파일별 내용을 뒤에. 글자 상한에서 줄 경계로 자른다. */
export function buildSpreadsheetSummary(report: SpreadsheetReport, missingNumbers: readonly string[], maxChars = SPREADSHEET_VERIFY.SUMMARY_MAX_CHARS): string {
    const head: string[] = [];
    if (missingNumbers.length > 0) head.push(T.missing(missingNumbers.join(', ')));
    const skipped = report.skipped ?? [];
    if (skipped.length > 0) head.push(T.skipped(skipped.map((s) => `${q(s.path)}(${T.skippedReason[String(s.reason)] ?? '상한'})`).join(', ')));
    if (report.walkCapped) head.push(T.walkCapped);
    const body = (report.files ?? []).flatMap(fileLines);
    const kept: string[] = [];
    let used = 0;
    for (const line of [...head, ...body]) {
        if (used + line.length + 1 > maxChars) { kept.push(T.truncated); break; }
        kept.push(line);
        used += line.length + 1;
    }
    return wrapSpreadsheetSummary(kept);
}

/** PURE: 되돌려 보낼 문제 — 첨부 원본에 이미 있던 같은 칸의 오류는 뺀다. 답변 숫자 대조는 작업 공간의 엑셀을 전부 읽었을 때만. */
export function spreadsheetIssues(report: SpreadsheetReport, numbers: readonly AnswerNumber[]): { errorCells: number; missingNumbers: string[]; complete: boolean } {
    const files = report.files ?? [];
    const errorCells = files.filter(isOk).reduce((sum, f) => {
        const pre = (f.errors ?? []).filter((e) => e.preexisting === true).length;
        return sum + Math.max(0, int(f.errorCount) - pre);
    }, 0);
    const complete = files.length > 0 && files.every(isOk) && (report.skipped ?? []).length === 0 && !report.walkCapped && !report.timedOut && !report.error;
    const missingNumbers = complete
        ? (report.missing ?? []).map((i) => numbers[int(i)]?.text).filter((t): t is string => typeof t === 'string')
        : [];
    return { errorCells, missingNumbers, complete };
}

/** 작업 공간에 검사할 .xlsx 가 있을 수 있는가 — 호스트 목록으로 먼저 거른다(없으면 컨테이너를 부르지 않는다). 목록이 상한에 닿으면 있다고 본다. */
async function mayHaveSpreadsheets(runtime: TaskRuntime): Promise<boolean> {
    const files = await runtime.listWorkspace();
    if (files.length >= WORKSPACE_LIST_MAX_FILES) return true;
    return files.some((p) => !p.startsWith(`${TASK_UPLOAD_DIR}/`) && p.toLowerCase().endsWith('.xlsx') && !(p.split('/').pop() ?? '').startsWith('~$'));
}

/** 계산 엔진이 이 실행기에 있는가 — 서버 샌드박스에서만 본다. 던지지 않는다(실패는 없음으로). */
export async function spreadsheetEngineAvailable(runtime: TaskRuntime | null): Promise<boolean> {
    try {
        if (!runtime || typeof runtime.localWorkdir !== 'string') return false;
        const r = await runtime.execRaw(`command -v ${SPREADSHEET_VERIFY.ENGINE_COMMAND} >/dev/null 2>&1 && echo yes`);
        return r.exitCode === 0 && r.stdout.trim() === 'yes';
    } catch {
        return false;
    }
}

const notRun = (stepNumber: number, status: VerificationStatus = 'not_run'): SpreadsheetCheck => ({
    ran: false, status, hasIssues: false, errorCells: 0, missingNumbers: [], summary: '', stepLine: '', stepNumber,
});

/**
 * 작업 공간의 .xlsx 를 다시 계산해 검사한다. 검사했으면 스텝 한 줄(spreadsheet_verify)을 남긴다. 절대 throw 하지 않는다.
 */
export async function checkWorkspaceSpreadsheets(
    runtime: TaskRuntime,
    p: { taskId: string; answer: string; goal: string; stepNumber: number; signal?: AbortSignal },
): Promise<SpreadsheetCheck> {
    try {
        // 서버 샌드박스만 — 호스트 작업 공간 경로가 있는 실행기다(로컬 실행기는 null: 작업 공간이 사용자 폴더).
        if (p.signal?.aborted || typeof runtime.localWorkdir !== 'string') return notRun(p.stepNumber);
        // 목록을 못 읽으면 검사한 파일이 없다 — 대상 없음(not_run)과 같다.
        const present = await mayHaveSpreadsheets(runtime).catch((e: unknown) => {
            logger.debug(`[SheetCheck] ${p.taskId}: 파일 목록 조회 실패 — 건너뜀: ${e instanceof Error ? e.message : e}`);
            return false;
        });
        if (!present) return notRun(p.stepNumber);
        const numbers = extractAnswerNumbers(p.answer, p.goal);
        const r = await runtime.execRaw(buildSpreadsheetVerifyCommand(numbers));
        const report = parseSpreadsheetReport(r.stdout);
        if (!report) {
            logger.warn(`[SheetCheck] ${p.taskId}: 결과를 읽지 못함 — fail-open (exit=${r.exitCode}${r.timedOut ? ' TIMEOUT' : ''})`);
            return notRun(p.stepNumber, 'inconclusive');
        }
        if (!report.engine) {
            logger.info(`[SheetCheck] ${p.taskId}: 계산 엔진 없음(${report.reason ?? '?'}) — 건너뜀`);
            return notRun(p.stepNumber);
        }
        const files = report.files ?? [];
        if (files.length === 0) return notRun(p.stepNumber, report.error ? 'inconclusive' : 'not_run');
        const issues = spreadsheetIssues(report, numbers);
        const okFiles = files.filter(isOk).length;
        const summary = buildSpreadsheetSummary(report, issues.missingNumbers);
        const stepLine = getSpreadsheetStepLine({
            checked: okFiles, failedFiles: files.length - okFiles, skipped: (report.skipped ?? []).length,
            errorCells: issues.errorCells, missingNumbers: issues.missingNumbers, timedOut: report.timedOut === true,
        });
        logger.info(`[SheetCheck] ${p.taskId}: ${stepLine} (${report.elapsedMs ?? r.durationMs}ms)`);
        let stepNumber = p.stepNumber;
        try {
            await getUnifiedDatabase().addAgentTaskStep({
                taskId: p.taskId, stepNumber, stepType: 'spreadsheet_verify',
                content: `${stepLine}\n${summary}`.slice(0, SPREADSHEET_VERIFY.STEP_SUMMARY_MAX_CHARS),
            });
            stepNumber++;
        } catch (e) {
            logger.debug(`[SheetCheck] 스텝 기록 실패(무시): ${e instanceof Error ? e.message : e}`);
        }
        const hasIssues = issues.errorCells > 0 || issues.missingNumbers.length > 0;
        return {
            ran: okFiles > 0,
            status: okFiles === files.length ? 'passed' : 'inconclusive',
            hasIssues, errorCells: issues.errorCells, missingNumbers: issues.missingNumbers, summary, stepLine, stepNumber,
        };
    } catch (e) {
        logger.warn(`[SheetCheck] ${p.taskId}: 검사 실패 — fail-open: ${e instanceof Error ? e.message : e}`);
        return notRun(p.stepNumber, 'inconclusive');
    }
}
