/**
 * 공유 브라우저 호출 결과를 모델에 줄 실행 결과(ExecResult)로 만든다.
 *
 * stdout 은 종전 러너의 JSON(ok·finalUrl·results)을 유지하고 액션별 status·interrupted·notRun·notRunReason·screen 을 더한다.
 * 호출 전체를 실행하지 않았으면 stderr 를 미실행 표지로 시작한다 — 반복 감지·실행 증거가 대화 기록에서 이 결과를 알아본다.
 * 막힌 주소에서 온 내용은 지우고(status 는 남김), 스크린샷은 주소 검사를 통과한 결과만 작업 폴더에 쓴다.
 *
 * @module services/task-sandbox/browser-call-output
 */
import { BROWSER_CALL } from '../../config/agent-task-browser-web';
import {
    BROWSER_NOT_RUN_PREFIX, BROWSER_RESTORED_NOTICE, BROWSER_UNKNOWN_WRITE_NOTICE, getBrowserInterruptedNotice, getBrowserNotRunNotice,
} from '../../prompts/agent-task-browser-session';
import type { BrowserNotRunReason } from '../../utils/browser-call-rules';
import { blockedBrowserUrls, guardBrowserResult, stripBrowserContent } from './browser-result-guard';
import type { ExecResult } from './executor';

export interface BrowserScreen {
    url: string;
    title: string;
    elements: unknown[];
}

/** 데몬이 돌려준 호출 결과(browser-daemon executeCall) */
export interface BrowserRunPayload {
    ok?: boolean;
    finalUrl?: string;
    results?: Array<Record<string, unknown>>;
    interrupted?: 'user_takeover' | 'cancelled' | 'reset';
    notRun?: string[];
}

/** 모델에 준 결과와, 결과 스텝 저장 뒤에 할 일의 판단 근거 */
export interface ShapedBrowserResult {
    exec: ExecResult;
    /** 주소 검사로 내용을 지웠다 — 화면을 본 것으로 치지 않는다 */
    masked: boolean;
    /** 마지막 주소(검사 통과분만) */
    finalUrl?: string;
}

const execOf = (stdout: string, stderr: string, exitCode: number, durationMs: number): ExecResult =>
    ({ stdout, stderr, exitCode, truncated: false, timedOut: false, durationMs });

const topLevel = (actions: readonly unknown[]): Array<{ i: number; type: unknown }> =>
    actions.map((a, i) => ({ i, type: a && typeof a === 'object' ? (a as { type?: unknown }).type : undefined }));

/** 화면 정보에서 주소 검사를 통과한 것만 — 막혔으면 null(화면을 본 것으로 치지 않는다). */
export async function guardScreen(screen: BrowserScreen | null): Promise<BrowserScreen | null> {
    if (!screen) return null;
    return (await blockedBrowserUrls([screen.url])).length > 0 ? null : screen;
}

/** 호출 전체를 실행하지 않은 결과. screen 은 사용자 조작 중이 아닐 때만 넘긴다. */
export function notRunResult(
    actions: readonly unknown[], reason: BrowserNotRunReason, opts: { screen?: BrowserScreen | null; returned?: boolean; restored?: boolean } = {},
): ExecResult {
    const stdout = JSON.stringify({
        ok: false, finalUrl: '',
        results: topLevel(actions).map((a) => ({ ...a, ok: false, status: 'not_run' })),
        notRunReason: reason,
        ...(opts.screen ? { screen: opts.screen } : {}),
    });
    const notes = [`${BROWSER_NOT_RUN_PREFIX} ${getBrowserNotRunNotice(reason, { returned: opts.returned })}`];
    if (opts.restored) notes.push(BROWSER_RESTORED_NOTICE);
    return execOf(stdout, notes.join('\n'), -1, 0);
}

/** 결과 없이 끝난 안내(이미 끝난 호출·결과 유실·브라우저가 사라짐 등) — 실행한 것으로 센다. */
export function noticeResult(message: string, exitCode = -1): ExecResult {
    return execOf('', message, exitCode, 0);
}

function hasUnknown(results: ReadonlyArray<Record<string, unknown>>): boolean {
    return results.some((r) => r.status === 'unknown');
}

/**
 * 데몬 결과 → 모델에 줄 결과. 주소 검사가 막으면 내용만 지우고, 통과한 결과의 스크린샷은 writeShot 으로 작업 폴더에 쓴다
 * (모델에는 경로만). 스크린샷을 쓰지 못한 액션은 failed 로 바꾼다 — 읽기라 외부에 남긴 것이 없다.
 */
export async function shapeRunResult(
    run: BrowserRunPayload, opts: { durationMs: number; restored?: boolean; writeShot: (name: string, data: Buffer) => Promise<void> },
): Promise<ShapedBrowserResult> {
    const results = Array.isArray(run.results) ? run.results.map((r) => ({ ...r })) : [];
    const payload: Record<string, unknown> = { ...run, results };
    const notes: string[] = [];
    if (run.interrupted) notes.push(getBrowserInterruptedNotice(run.interrupted, BROWSER_CALL.CALL_TIMEOUT_MS));
    if (hasUnknown(results)) notes.push(BROWSER_UNKNOWN_WRITE_NOTICE);
    if (opts.restored) notes.push(BROWSER_RESTORED_NOTICE);
    // 이미지 없이 먼저 검사한다 — 막혔으면 쓰지 않는다
    const withoutImages = JSON.stringify(stripImages(payload));
    const guarded = await guardBrowserResult(execOf(withoutImages, notes.join('\n'), run.ok ? 0 : 1, opts.durationMs));
    if (guarded.masked) {
        return { exec: { ...guarded, stdout: JSON.stringify(stripBrowserContent(payload)), stderr: [guarded.stderr, ...notes].filter(Boolean).join('\n') }, masked: true };
    }
    let shotFailed = false;
    for (const r of results) {
        if (typeof r.image !== 'string') continue;
        const name = typeof r.path === 'string' ? r.path : `screenshot-${String(r.i)}.png`;
        try {
            await opts.writeShot(name, Buffer.from(r.image, 'base64'));
        } catch (e) {
            Object.assign(r, { ok: false, status: 'failed', error: `스크린샷 파일 저장 실패: ${e instanceof Error ? e.message : String(e)}` });
            delete r.path;
            shotFailed = true;
        }
        delete r.image;
    }
    // 파일 저장까지 끝난 뒤 전체 결과를 다시 정한다 — 받을 파일이 없는데 ok·종료 코드 0 으로 보고하지 않는다
    if (shotFailed) payload.ok = false;
    const exitCode = shotFailed && guarded.exitCode === 0 ? 1 : guarded.exitCode;
    const finalUrl = typeof run.finalUrl === 'string' && /^https?:\/\//i.test(run.finalUrl) ? run.finalUrl : undefined;
    return { exec: { ...guarded, stdout: JSON.stringify(payload), exitCode }, masked: false, ...(finalUrl ? { finalUrl } : {}) };
}

function stripImages(payload: Record<string, unknown>): Record<string, unknown> {
    const results = (payload.results as Array<Record<string, unknown>>).map(({ image: _image, ...r }) => r);
    return { ...payload, results };
}
