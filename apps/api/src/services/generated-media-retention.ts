/**
 * @module services/generated-media-retention
 * @description `/generated` 생성 미디어(이미지·오디오·영상) 보존 스윕 — TTL 초과 파일 삭제. 예약 리포트 게시 디렉토리(reports/) 제외.
 * 사용자 결정(2026-09-12): /generated 구조 유지 + TTL 정리만(소유·접근 제어는 범위 밖). 부팅 1회 + MAINTENANCE_SWEEP_MS 주기.
 * 2026-12-05: 삭제 표시(`generated_artifacts.deleted_at`)된 행의 파일이 디스크에 남아 있으면 TTL 과 무관하게 지운다 —
 * 계정 삭제는 COMMIT 뒤 파일을 바로 지우는데(data/user-manager-file-cleanup), 그때 실패한 파일의 뒤처리다.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { GENERATED_MEDIA_RETENTION } from '../config/capabilities';
import { removeGeneratedFiles, resolveGeneratedDir, resolveGeneratedPrivateDir } from '../tools/generated-media';
import { createLogger } from '../utils/logger';

const logger = createLogger('GeneratedMediaRetention');

/** TTL 이 지난 파일을 지운다 — kept 는 남은 파일 이름(삭제 표시 행 대조용) */
function reapDir(dir: string, now: number): { scanned: number; removed: string[]; kept: string[] } {
    let scanned = 0; const removed: string[] = []; const kept: string[] = [];
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return { scanned, removed, kept }; }
    for (const e of entries) {
        if (!e.isFile()) continue; // 하위 디렉토리(reports/ 등)는 건드리지 않는다
        if (GENERATED_MEDIA_RETENTION.EXCLUDED_DIRS.includes(e.name)) continue;
        scanned++;
        const abs = path.join(dir, e.name);
        try {
            const st = fs.statSync(abs);
            if (now - st.mtimeMs > GENERATED_MEDIA_RETENTION.TTL_MS) { fs.unlinkSync(abs); removed.push(e.name); } else kept.push(e.name);
        } catch { /* 개별 파일 실패 무시 */ }
    }
    return { scanned, removed, kept };
}

/** 삭제 표시된 행의 파일 중 디스크에 남은 것을 지운다 — 경로는 removeGeneratedFiles(locateGeneratedFile)로만 해석한다 */
async function reapDeletedArtifactFiles(names: string[]): Promise<void> {
    if (names.length === 0) return;
    const { getPool } = await import('../data/models/unified-database');
    const { GeneratedArtifactsRepository } = await import('../data/repositories/generated-artifacts-repo');
    const deleted = await new GeneratedArtifactsRepository(getPool()).listDeletedAmong(names);
    if (deleted.length === 0) return;
    const { removed, failed } = await removeGeneratedFiles(deleted);
    if (removed.length > 0) logger.info(`삭제 표시된 산출물 파일 ${removed.length}개 정리`);
    if (failed.length > 0) logger.warn(`삭제 표시된 산출물 파일 ${failed.length}개 정리 실패(다음 주기 재시도): ${failed[0].name} — ${failed[0].error}`);
}

/**
 * 공개 root(종전)와 비공개 디렉토리(P04 신규) 둘 다 스윕한다. 지운 파일은 `generated_artifacts.deleted_at` 에 남기고
 * (삭제된 파일을 링크만으로 되살리지 않는다), 남은 파일 중 삭제 표시된 행의 파일은 지운다. DB 뒤처리는 fire-and-forget 이고
 * 실패는 로그 — `settled` 는 끝을 기다려야 하는 호출자(시험)만 쓴다(거부되지 않는다).
 */
export function reapStaleGeneratedMedia(now = Date.now(), dir = resolveGeneratedDir(), privateDir = resolveGeneratedPrivateDir()): { scanned: number; removed: number; settled: Promise<void> } {
    const a = reapDir(dir, now);
    const b = dir === privateDir ? { scanned: 0, removed: [] as string[], kept: [] as string[] } : reapDir(privateDir, now);
    const removed = [...a.removed, ...b.removed];
    let marked: Promise<unknown> = Promise.resolve();
    if (removed.length > 0) {
        logger.info(`생성 미디어 ${removed.length}개 삭제 (TTL ${Math.round(GENERATED_MEDIA_RETENTION.TTL_MS / 86400000)}일 초과, 검사 ${a.scanned + b.scanned})`);
        marked = (async () => {
            const { getPool } = await import('../data/models/unified-database');
            const { GeneratedArtifactsRepository } = await import('../data/repositories/generated-artifacts-repo');
            await new GeneratedArtifactsRepository(getPool()).markDeleted(removed);
        })().catch((err: unknown) => logger.debug(`삭제 기록 실패(무시): ${err instanceof Error ? err.message : String(err)}`));
    }
    const swept = reapDeletedArtifactFiles([...a.kept, ...b.kept])
        .catch((err: unknown) => logger.warn(`삭제 표시된 산출물 파일 정리 실패(다음 주기 재시도): ${err instanceof Error ? err.message : String(err)}`));
    return { scanned: a.scanned + b.scanned, removed: removed.length, settled: Promise.all([marked, swept]).then(() => undefined) };
}
