/**
 * 계정 삭제 때 그 사용자의 디스크 파일을 거둔다 — 생성 산출물(`/generated/<name>`)과 공개 게시한 예약 리포트(`/generated/reports/<slug>/`).
 * user-manager.ts 에서 분리(파일 크기 가드).
 *
 * 두 단계다.
 *  ① 트랜잭션 안(사용자 행을 지우기 전): 대상을 모은다 — 산출물은 삭제 표시(deleted_at)하며 파일명을 받고, 예약 리포트 slug 는
 *     스케줄 행이 사용자 행과 함께 CASCADE 로 지워지기 전에 읽는다.
 *  ② COMMIT 뒤: 파일을 지운다 — 파일 시스템은 되돌릴 수 없어 DB 가 확정된 뒤에만 건드리고, 실패해도 계정 삭제는 성공으로 둔다(로그).
 *     지우지 못한 산출물 파일은 보존 스윕이 삭제 표시를 보고 지운다(services/generated-media-retention).
 *
 * @module data/user-manager-file-cleanup
 */
import type { PoolClient } from 'pg';
import { removeGeneratedFiles } from '../tools/generated-media';
import { removePublishedScheduleOutput } from '../services/agent-task/schedule-publish';
import { createLogger } from '../utils/logger';

const logger = createLogger('UserManager');

export interface DeletedUserFiles {
    /** 삭제 표시한 생성 산출물 파일명 */
    artifactFiles: string[];
    /** 지울 예약 리포트 게시 slug — 다른 사용자(또는 소유자 없는) 스케줄도 쓰는 slug 는 빠져 있다(224 인덱스가 있으면 그런 slug 는 없다) */
    publishSlugs: string[];
}

/** ① 트랜잭션 안 — 사용자 행을 지우기 전에 부른다 */
export async function collectDeletedUserFiles(client: PoolClient, userId: string): Promise<DeletedUserFiles> {
    // 생성 산출물 — 링크가 바로 404(deleted)가 되게 삭제 표시한다. 공개 여부는 owner_kind 로 정해져(223) 소유자가 NULL 이 돼도
    // 공개되지는 않지만, 표시가 즉시 404 와 보존 스윕 뒤처리의 근거다.
    const artifacts = await client.query<{ file_name: string }>(
        'UPDATE generated_artifacts SET deleted_at = NOW() WHERE owner_user_id = $1 AND deleted_at IS NULL RETURNING file_name',
        [userId],
    );
    // 예약 리포트 게시본 — slug 는 스케줄 하나만 쓴다(224, 대소문자 무시 유일 인덱스) — 그 사용자 스케줄의 slug 디렉토리는
    // 그 사용자 것뿐이다.
    // NOT EXISTS 는 방어 분기다 — 224 인덱스가 있으면 닿지 않는다(다른 스케줄이 같은 slug 를 가질 수 없다). 224 만 롤백되고 이 코드가
    // 남았거나 인덱스가 없는 환경에서 다른 사용자(또는 소유자 없는) 스케줄도 같은 slug 를 쓰면, 그 디렉토리는 그쪽 게시본이기도 해서
    // 남긴다. 비교는 224 처럼 대소문자를 가리지 않는다(운영 Mac 의 APFS 에선 `Daily`·`daily` 가 같은 디렉토리). DISTINCT 도 인덱스가
    // 없을 때만 의미가 있다(한 사용자의 두 스케줄이 같은 slug).
    const slugs = await client.query<{ publish_slug: string }>(
        `SELECT DISTINCT s.publish_slug FROM agent_task_schedules s
          WHERE s.user_id = $1 AND s.publish_slug IS NOT NULL
            AND NOT EXISTS (
                SELECT 1 FROM agent_task_schedules o
                 WHERE lower(o.publish_slug) = lower(s.publish_slug) AND o.user_id IS DISTINCT FROM $1
            )`,
        [userId],
    );
    return { artifactFiles: artifacts.rows.map((r) => r.file_name), publishSlugs: slugs.rows.map((r) => r.publish_slug) };
}

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** ② COMMIT 뒤 — 던지지 않는다(실패는 로그) */
export async function removeDeletedUserFiles(userId: string, files: DeletedUserFiles): Promise<void> {
    try {
        const { removed, failed } = await removeGeneratedFiles(files.artifactFiles);
        if (removed.length > 0) logger.info(`[UserManager] 삭제한 계정의 생성 산출물 파일 ${removed.length}개 삭제 (userId=${userId})`);
        if (failed.length > 0) {
            logger.warn(`[UserManager] 삭제한 계정의 생성 산출물 파일 ${failed.length}개를 지우지 못함 — 보존 스윕이 뒤처리 (userId=${userId}): ${failed[0].name} — ${failed[0].error}`);
        }
    } catch (err) {
        logger.warn(`[UserManager] 삭제한 계정의 생성 산출물 파일 정리 실패 — 보존 스윕이 뒤처리 (userId=${userId}): ${errText(err)}`);
    }
    for (const slug of files.publishSlugs) {
        try {
            await removePublishedScheduleOutput(slug);
        } catch (err) {
            logger.warn(`[UserManager] 삭제한 계정의 예약 리포트 게시본(${slug})을 지우지 못함 (userId=${userId}): ${errText(err)}`);
        }
    }
}
