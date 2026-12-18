/**
 * 실시간 작업 화면의 브라우저 프레임 — 공유 브라우저 데몬에서 찍는다. 에이전트가 쓰는 동안에만 준다.
 *
 * 화면이 1초마다 묻고 창이 여럿일 수 있어, 작업마다 마지막 프레임을 잠시 두고 함께 쓴다. 같은 화면이면 시각(at)을 바꾸지 않아
 * 응답에서 이미지를 뺄 수 있게 한다. 넘겨받은 뒤에는 앞 세대로 찍은 화면도 주지 않는다 — 사용자의 로그인 화면이 비칠 수 있다.
 *
 * @module services/task-sandbox/live-browser-frame
 */
import type { BrowserControl } from '@openmake/shared-types';
import { LIVE_VIEW } from '../../config/agent-task-live-view';
import { getPool } from '../../data/models/unified-database';
import { AgentTaskBrowserRepository, STOPPED_BROWSER_INSTANCE } from '../../data/repositories/agent-task-browser-repository';
import { sendBrowserDaemonCommand } from './browser-daemon-client';
import { fenceOf } from './browser-session-service';

const URL_MAX_CHARS = 2000;
const TITLE_MAX_CHARS = 300;
/** 프레임을 두는 작업 수 상한 — 보는 사람이 없어진 작업의 것부터 버린다 */
const MAX_CACHED_TASKS = 50;

/** image 는 JPEG base64 — 크기 상한을 넘으면 null(주소·제목은 남는다) */
export interface LiveBrowserFrame { image: string | null; url: string; title: string; at: number }
interface Cached { epoch: number; takenAt: number; frame: LiveBrowserFrame | null; taking?: Promise<LiveBrowserFrame | null> }
const cache = new Map<string, Cached>();

export interface LiveFramePorts {
    repo: Pick<AgentTaskBrowserRepository, 'getSession'>;
    send: (...args: Parameters<typeof sendBrowserDaemonCommand>) => ReturnType<typeof sendBrowserDaemonCommand>;
    now: () => number;
}
const defaultPorts = (): LiveFramePorts => ({ repo: new AgentTaskBrowserRepository(getPool()), send: sendBrowserDaemonCommand, now: Date.now });

/** 제어권만 읽는다 — 화면이 실시간 흐름(SSE)으로 프레임을 받는 동안 조회가 화면을 다시 찍지 않게 */
export async function readLiveBrowserControl(
    taskId: string, ports: Pick<LiveFramePorts, 'repo'> = defaultPorts(),
): Promise<{ browserControl: BrowserControl; frame: null }> {
    const row = await ports.repo.getSession(taskId);
    return { browserControl: row?.control ?? 'none', frame: null };
}

export async function readLiveBrowserFrame(
    taskId: string, ports: LiveFramePorts = defaultPorts(),
): Promise<{ browserControl: BrowserControl; frame: LiveBrowserFrame | null }> {
    const row = await ports.repo.getSession(taskId);
    if (!row) return { browserControl: 'none', frame: null };
    if (row.control !== 'agent' || !row.instance_id || row.instance_id === STOPPED_BROWSER_INSTANCE) {
        cache.delete(taskId);
        return { browserControl: row.control, frame: null };
    }
    let entry = cache.get(taskId);
    if (entry?.epoch !== row.epoch) entry = { epoch: row.epoch, takenAt: -Infinity, frame: null };
    cache.delete(taskId);
    cache.set(taskId, entry);
    if (cache.size > MAX_CACHED_TASKS) cache.delete(cache.keys().next().value as string);
    const current = entry;
    if (!current.taking && ports.now() - current.takenAt >= LIVE_VIEW.FRAME_MIN_INTERVAL_MS) {
        current.taking = take(taskId, current, fenceOf(row), ports).finally(() => { current.taking = undefined; });
    }
    const frame = current.taking ? await current.taking : current.frame;
    // 찍는 사이 사용자가 넘겨받았으면 그 화면을 주지 않는다
    const now = await ports.repo.getSession(taskId);
    const control = now?.control ?? 'none';
    return { browserControl: control, frame: control === 'agent' && now!.epoch === row.epoch ? frame : null };
}

async function take(taskId: string, entry: Cached, fence: ReturnType<typeof fenceOf>, ports: LiveFramePorts): Promise<LiveBrowserFrame | null> {
    const out = await ports.send(taskId, fence, { op: 'shot' });
    entry.takenAt = ports.now();
    // 이동 중이라 찍지 못한 것은 앞 화면을 그대로 둔다
    if (out.kind !== 'reply' || !out.reply.ok || typeof out.reply.image !== 'string') return entry.frame;
    if (out.reply.epoch > entry.epoch) return null;
    const image = Buffer.byteLength(out.reply.image, 'base64') > LIVE_VIEW.FRAME_MAX_BYTES ? null : out.reply.image;
    const url = String(out.reply.url ?? '').slice(0, URL_MAX_CHARS);
    const title = String(out.reply.title ?? '').slice(0, TITLE_MAX_CHARS);
    const same = entry.frame?.image === image && entry.frame.url === url && entry.frame.title === title;
    entry.frame = same ? entry.frame : { image, url, title, at: entry.takenAt };
    return entry.frame;
}

/** 시험 전용 */
export function resetLiveFramesForTest(): void { cache.clear(); }
