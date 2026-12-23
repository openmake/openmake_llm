/**
 * 예약 task 산출물 게시 — 무인 실행 결과를 고정 URL 로 도달시킨다.
 *
 * 예약 task 는 채팅 세션이 없어 아티팩트로 등록되지 않고, 목록은 owner 스코프라
 * 소유자 외에는 보이지 않는다. 산출물도 workspace(/tmp)에만 남아 사실상 도달 불가였다.
 * publish_slug 가 설정된 스케줄은 완료 직후 산출물을 백엔드가 항상 서빙하는 정적 경로로
 * 복사해, 매일 같은 주소(.../<slug>/latest.html)에서 열람할 수 있게 한다.
 *
 * @module services/agent-task/schedule-publish
 */
import { promises as fs } from 'fs';
import path from 'path';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { readWorkspaceFileBounded } from '../task-sandbox/sandbox-workspace-fs';

const logger = createLogger('SchedulePublish');

/** slug 는 URL 경로가 되므로 디렉토리 탈출·구분자를 원천 차단(영숫자/하이픈/밑줄만). */
const SLUG_RE = /^[a-zA-Z0-9_-]{1,64}$/;

/** 게시 파일명의 날짜 — 리포트 기준 TZ 기준(서버가 UTC 라도 날짜가 밀리지 않게). */
function publishDate(now: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_TZ,
        year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(now);
}

/**
 * task workspace 의 산출물을 공개 경로에 게시한다.
 *
 * @returns 게시된 공개 URL 경로. 게시 대상이 아니거나 산출물이 없으면 null.
 */
export async function publishScheduleOutput(
    slug: string | null | undefined,
    workspacePath: string | null | undefined,
    now: Date = new Date(),
): Promise<string | null> {
    if (!slug || !workspacePath) return null;
    if (!SLUG_RE.test(slug)) {
        logger.warn(`[Publish] 잘못된 slug 무시: ${slug}`);
        return null;
    }

    // 게시본은 인증 없이 열린다. 작업 폴더의 파일은 작업이 심링크로 바꿔 둘 수 있으므로 산출물 다운로드와 같은 기준으로 읽는다 —
    // 실경로가 작업 폴더 안인 일반 파일만, 크기 상한까지.
    const file = AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_FILE;
    let html: Buffer;
    try {
        html = await readWorkspaceFileBounded(workspacePath, file, AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_MAX_BYTES);
    } catch (err) {
        // 산출물 미생성(목표 미달성·실패)이거나 게시할 수 없는 파일 — 게시하지 않고 기존 latest 를 유지한다.
        const missing = (err as NodeJS.ErrnoException).code === 'ENOENT';
        logger.warn(`[Publish] ${missing ? '산출물 없음' : '게시할 수 없는 산출물'}, 게시 생략: ${path.join(workspacePath, file)}`
            + (missing ? '' : ` (${err instanceof Error ? err.message : String(err)})`));
        return null;
    }

    const dir = path.join(AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_DIR, slug);
    await fs.mkdir(dir, { recursive: true });
    const dated = `${publishDate(now)}.html`;
    await fs.writeFile(path.join(dir, dated), html);
    await fs.writeFile(path.join(dir, 'latest.html'), html);

    const url = `${AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_URL_PREFIX}/${slug}/latest.html`;
    logger.info(`[Publish] 게시 완료: ${url} (${html.length} bytes, 보관본 ${dated})`);
    return url;
}

/**
 * 게시본 디렉토리(<루트>/<slug>/)를 통째로 지운다 — 계정 삭제 때 그 사용자의 공개 게시본을 거둔다.
 * slug 는 게시와 같은 규칙(SLUG_RE)으로만 받고, 루트 바로 아래의 실제 디렉토리만 지운다(심링크는 따라가지 않는다 —
 * 다른 slug·루트 밖을 가리킬 수 있다). 없으면 false, 규칙 위반은 throw(호출자가 로그).
 */
export async function removePublishedScheduleOutput(slug: string): Promise<boolean> {
    if (!SLUG_RE.test(slug)) throw new Error(`잘못된 게시 slug: ${slug}`);
    const dir = path.join(AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_DIR, slug);
    let st: Awaited<ReturnType<typeof fs.lstat>>;
    try {
        st = await fs.lstat(dir);
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
        throw err;
    }
    if (!st.isDirectory()) throw new Error(`게시 slug 가 실제 디렉토리가 아닙니다(심링크 등): ${slug}`);
    await fs.rm(dir, { recursive: true, force: true });
    logger.info(`[Publish] 게시본 삭제: ${AGENT_TASK_LIMITS.SCHEDULE_PUBLISH_URL_PREFIX}/${slug}/`);
    return true;
}
