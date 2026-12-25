/**
 * ============================================================
 * Schema Initializer — PostgreSQL 스키마 자동 초기화
 * ============================================================
 *
 * unified-database.ts 에서 추출. DB 를 여는 프로세스마다 1회 실행한다(서버·마이그레이션 명령·평가).
 * 끊긴 작업의 정리는 여기서 하지 않는다 — 서버의 부팅만 한다(data/models/interrupted-work).
 *   1. 002-schema.sql 파일 탐색 → 없으면 Fail-Fast(경로 목록을 담은 오류)
 *   2. 전체 스키마 적용 (CREATE TABLE IF NOT EXISTS)
 *   3. agent_usage_logs FK migration (ON DELETE SET NULL)
 *   4. pg_trgm 트라이그램 인덱스 생성 (확장 미지원 시 skip)
 *
 * @module data/models/schema-initializer
 */
import * as fs from 'fs';
import * as path from 'path';
import type { Pool } from 'pg';
import { withRetry } from '../retry-wrapper';
import { createLogger } from '../../utils/logger';
import { isBesideServer } from '../../config/beside-server';

const logger = createLogger('SchemaInitializer');

const SCHEMA_FILE_RELATIVE_PATH = 'db/init/002-schema.sql';

/**
 * 002-schema.sql 파일 탐색 (cwd / __dirname 상대 경로 모두 시도).
 * 못 찾으면 throw 한다 — 앱은 늘 레포 트리(db/init·db/migrations)와 함께 돈다(src·dist 모두 레포 루트의 db/ 로 풀린다).
 * 예전 인라인 폴백(LEGACY_SCHEMA)은 baseline 과 어긋난 옛 스키마를 만들었고, 그런 환경에서는
 * 바로 뒤 마이그레이션 디렉터리도 없어 부팅이 어차피 실패했다.
 */
function getSchemaSql(): { schema: string; source: string } {
    const candidatePaths = [
        path.resolve(process.cwd(), SCHEMA_FILE_RELATIVE_PATH),
        path.resolve(__dirname, '../../../../../db/init/002-schema.sql'),
        path.resolve(__dirname, '../../../../db/init/002-schema.sql'),
    ];

    for (const filePath of candidatePaths) {
        try {
            const schema = fs.readFileSync(filePath, 'utf8');
            return { schema, source: `file:${filePath}` };
        } catch (error: unknown) {
            const err = error as NodeJS.ErrnoException;
            if (err.code !== 'ENOENT') {
                logger.warn(`Failed reading schema file at ${filePath}:`, err);
            }
        }
    }

    throw new Error(
        `Unable to locate baseline schema ${SCHEMA_FILE_RELATIVE_PATH}. Checked: ${candidatePaths.join(', ')}`
    );
}

/**
 * 스키마 초기화 전체 시퀀스 — pool 받아서 1회 실행.
 *
 * 1. schema SQL 적용 (idempotent — IF NOT EXISTS)
 * 2. agent_usage_logs FK 보정 (ON DELETE SET NULL)
 * 3. pg_trgm 확장 + GIN 인덱스 (user_memories.content)
 *
 * 멱등 — 재실행 안전.
 */
export async function initSchema(pool: Pool): Promise<void> {
    // 돌고 있는 서버의 DB 에 붙은 것이다 — 스키마는 서버가 이미 맞춰 두었고, 여기서 다시 고치면 쓰는 중인 테이블을 잠근다
    if (isBesideServer()) return;
    const { schema, source } = getSchemaSql();
    logger.info(`Initializing schema from ${source}`);
    await withRetry(
        () => pool.query(schema),
        { operation: 'initialize schema from SQL source' },
    );

    // Migration: agent_usage_logs FK to use SET NULL on delete
    try {
        await withRetry(
            () => pool.query(`
                ALTER TABLE agent_usage_logs DROP CONSTRAINT IF EXISTS agent_usage_logs_session_id_fkey;
                ALTER TABLE agent_usage_logs ADD CONSTRAINT agent_usage_logs_session_id_fkey
                    FOREIGN KEY (session_id) REFERENCES conversation_sessions(id) ON DELETE SET NULL;
            `),
            { operation: 'agent_usage_logs FK migration' },
        );
    } catch {
        // Constraint may already be correct — ignore
    }

    // agent_tasks resume: end-of-turn conversation 체크포인트 컬럼 (기존 DB ALTER, 멱등)
    try {
        await pool.query(`ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS checkpoint JSONB`);
    } catch {
        // 테이블 미존재(최초 부팅) 등 — 무시
    }

    // pg_trgm GIN 인덱스 (확장 미지원 환경에서는 skip)
    try {
        await pool.query(`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
        await pool.query(`CREATE INDEX IF NOT EXISTS idx_user_memories_content_trgm ON user_memories USING gin (content gin_trgm_ops)`);
        logger.info('pg_trgm 트라이그램 인덱스 생성 완료');
    } catch {
        logger.info('pg_trgm 인덱스 생성 건너뜀 (확장 미지원 환경)');
    }
}
