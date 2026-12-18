/**
 * 실시간 작업 화면 읽기 — 터미널은 작업 폴더의 숨김 파일(LIVE_VIEW.TERMINAL_FILE)에서, 브라우저 화면은 공유 브라우저에서.
 *
 * 에이전트 bash 는 작업 폴더를 마음대로 쓸 수 있다 — 숨김 파일을 심링크·거대 파일·FIFO·깨진 JSON·틀린 타입으로
 * 바꿀 수 있다고 가정한다. 실경로 검사(safeRealWorkspacePath)로 폴더 밖을 거부하고, O_NOFOLLOW·O_NONBLOCK 으로
 * 열어(검사 뒤 심링크로 바꿔치기·FIFO 대기 차단) 연 파일의 fstat 으로 종류·크기를 읽기 전에 확인한다.
 * 어떤 실패든 예외가 아니라 그 부분을 null 로 떨어뜨린다.
 *
 * @module services/task-sandbox/live-view
 */
import { open, constants } from 'fs/promises';
import type { BrowserControl } from '@openmake/shared-types';
import { safeRealWorkspacePath } from './sandbox';
import type { LiveTerminalState } from './live-terminal';
import { readLiveBrowserControl, readLiveBrowserFrame } from './live-browser-frame';
import { LIVE_VIEW } from '../../config/agent-task-live-view';

/** 터미널 명령의 길이 상한(자) — 앞부분을 남긴다. */
const TERMINAL_COMMAND_MAX_CHARS = 2000;
/** 터미널 숨김 파일의 크기 상한(byte) — 출력 꼬리(자)에 UTF-8·JSON 이스케이프 여유를 둔다. */
const JSON_MAX_BYTES = 1024 * 1024;

export interface LiveViewData {
    /** 사용자가 넘겨받은 동안(handing_over·user)에는 browser 를 주지 않는다 — 화면은 이 값으로 그 이유를 안내한다. */
    browserControl: BrowserControl;
    /**
     * image = JPEG base64 — 크기 상한을 넘으면 null.
     * unchanged = 요청한 frameAt 이 at 과 같아 이미지를 다시 보내지 않았다(그때만 true 로 붙고 image 는 null).
     */
    browser: { image: string | null; unchanged?: boolean; url: string; title: string; at: number } | null;
    terminal: LiveTerminalState | null;
}

/** 작업 폴더 안의 일반 파일을 maxBytes 이하일 때만 읽는다 — 아니면 null. */
async function readBounded(hostWorkdir: string, rel: string, maxBytes: number): Promise<Buffer | null> {
    try {
        const real = await safeRealWorkspacePath(hostWorkdir, rel);
        const fh = await open(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const st = await fh.stat();
            if (!st.isFile() || st.size > maxBytes) return null;
            const buf = Buffer.alloc(st.size);
            const { bytesRead } = await fh.read(buf, 0, st.size, 0);
            return buf.subarray(0, bytesRead);
        } finally {
            await fh.close();
        }
    } catch {
        return null;
    }
}

async function readJson(hostWorkdir: string, rel: string): Promise<Record<string, unknown> | null> {
    const buf = await readBounded(hostWorkdir, rel, JSON_MAX_BYTES);
    if (!buf) return null;
    try {
        const v: unknown = JSON.parse(buf.toString('utf8'));
        return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
    } catch {
        return null;
    }
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNumOrNull = (v: unknown): v is number | null => v === null || isNum(v);

function toTerminal(j: Record<string, unknown> | null): LiveTerminalState | null {
    if (!j || typeof j.command !== 'string' || typeof j.output !== 'string' || typeof j.truncatedHead !== 'boolean'
        || !isNum(j.startedAt) || !isNumOrNull(j.endedAt) || !isNumOrNull(j.exitCode)) return null;
    // 에이전트가 파일을 부풀려도 응답이 커지지 않게 꼬리 길이로 다시 자른다
    const cut = j.output.length > LIVE_VIEW.TERMINAL_TAIL_CHARS;
    return {
        command: j.command.slice(0, TERMINAL_COMMAND_MAX_CHARS),
        output: cut ? j.output.slice(-LIVE_VIEW.TERMINAL_TAIL_CHARS) : j.output,
        truncatedHead: j.truncatedHead || cut,
        startedAt: j.startedAt, endedAt: j.endedAt, exitCode: j.exitCode,
    };
}

/** opts.frameAt — 화면이 이미 가진 프레임 시각(at). 같으면 이미지를 빼고 답한다(1초 폴링의 응답 크기 줄이기). */
/**
 * opts.skipFrame — 화면이 실시간 흐름으로 프레임을 받는 중이다. 제어권만 읽고 browser 는 null(화면을 다시 찍지 않는다).
 */
export async function readLiveView(
    taskId: string, hostWorkdir: string, opts: { frameAt?: number; skipFrame?: boolean } = {},
    readFrame: typeof readLiveBrowserFrame = readLiveBrowserFrame,
    readControl: typeof readLiveBrowserControl = readLiveBrowserControl,
): Promise<LiveViewData> {
    const [live, terminal] = await Promise.all([
        // 제어권을 읽지 못하면 화면도 주지 않는다 — 사용자가 넘겨받은 화면일 수 있다
        (opts.skipFrame ? readControl(taskId) : readFrame(taskId)).catch(() => ({ browserControl: 'none' as const, frame: null })),
        readJson(hostWorkdir, LIVE_VIEW.TERMINAL_FILE),
    ]);
    const { frame, browserControl } = live;
    const unchanged = frame !== null && opts.frameAt === frame.at;
    return {
        browserControl,
        browser: frame && (unchanged ? { ...frame, image: null, unchanged: true } : { ...frame }),
        terminal: toTerminal(terminal),
    };
}
